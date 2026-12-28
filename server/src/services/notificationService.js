const db = require('../utils/db');
const webPushService = require('./webPush');
const whatsappCloud = require('./whatsappCloud');

function mapNotificationRow(row) {
    return {
        id: row.id,
        userId: row.user_id,
        householdId: row.household_id || null,
        title: row.title,
        message: row.message,
        scope: row.scope || 'PERSONAL',
        category: row.category || 'GENERAL',
        linkUrl: row.link_url || '/notifications',
        metadata: row.metadata || {},
        deduplicationKey: row.deduplication_key,
        isRead: Boolean(row.is_read),
        readAt: row.read_at || null,
        senderId: row.sender_id || null,
        createdAt: row.created_at,
        deliveryStatus: row.delivery_status || (row.is_read ? 'READ' : 'IN_APP')
    };
}

/**
 * Fetch notifications strictly isolated to a specific user.
 */
async function getUserNotifications(userId, { unreadOnly = false, scope = null, category = null, limit = 50, offset = 0 } = {}) {
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
    const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);

    let queryText = `
        SELECT id, user_id, household_id, title, message, scope, category,
               link_url, metadata, deduplication_key, is_read, read_at, sender_id, created_at,
               (
                   SELECT pq.status
                   FROM push_queue pq
                   WHERE pq.notification_id = notifications.id AND pq.user_id = notifications.user_id
                   ORDER BY pq.id DESC
                   LIMIT 1
               ) AS delivery_status
        FROM notifications
        WHERE user_id = $1
    `;
    const params = [userId];

    if (unreadOnly) {
        queryText += ` AND is_read = FALSE`;
    }
    if (scope && ['PERSONAL', 'GROUP', 'EMERGENCY'].includes(String(scope).toUpperCase())) {
        params.push(String(scope).toUpperCase());
        queryText += ` AND scope = $${params.length}`;
    }
    if (category) {
        params.push(String(category).toUpperCase());
        queryText += ` AND UPPER(category) = $${params.length}`;
    }

    params.push(safeLimit, safeOffset);
    queryText += ` ORDER BY created_at DESC, id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`;

    const res = await db.query(queryText, params);
    return res.rows.map(mapNotificationRow);
}

/**
 * Get count of unread notifications for a user.
 */
async function getUnreadCount(userId) {
    const res = await db.query(
        `SELECT COUNT(*)::int AS count FROM notifications WHERE user_id = $1 AND is_read = FALSE`,
        [userId]
    );
    return res.rows[0]?.count || 0;
}

/**
 * Mark a single notification as read for a given user (strictly isolated).
 */
async function markAsRead(userId, notificationId) {
    const res = await db.query(
        `UPDATE notifications
         SET is_read = TRUE, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
         WHERE id = $1 AND user_id = $2
         RETURNING id, user_id, household_id, title, message, scope, category, link_url, metadata, deduplication_key, is_read, read_at, sender_id, created_at`,
        [notificationId, userId]
    );

    if (res.rowCount === 0) {
        return null;
    }
    return mapNotificationRow(res.rows[0]);
}

/**
 * Mark all notifications as read for a given user.
 */
async function markAllAsRead(userId) {
    const res = await db.query(
        `UPDATE notifications
         SET is_read = TRUE, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
         WHERE user_id = $1 AND is_read = FALSE`,
        [userId]
    );
    return res.rowCount || 0;
}

/**
 * Create a new notification, safely deduplicating if a key is provided.
 * Preserves backward-compatible positional signature while also supporting options object as 5th/6th arg.
 */
async function createNotification(userId, title, message, deduplicationKey = null, clientOrOptions = db, maybeOptions = {}) {
    let client = db;
    let options = {};

    if (clientOrOptions && typeof clientOrOptions.query === 'function') {
        client = clientOrOptions;
        options = maybeOptions || {};
    } else if (clientOrOptions && typeof clientOrOptions === 'object') {
        options = clientOrOptions;
    }

    const {
        householdId = null,
        scope = 'PERSONAL',
        category = 'GENERAL',
        linkUrl = '/notifications',
        metadata = {},
        senderId = null,
        sendPush = true
    } = options;

    const normalizedScope = ['PERSONAL', 'GROUP', 'EMERGENCY'].includes(String(scope).toUpperCase())
        ? String(scope).toUpperCase()
        : 'PERSONAL';

    const res = await client.query(
        `INSERT INTO notifications (
            user_id, household_id, title, message, scope, category, link_url, metadata, deduplication_key, sender_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (user_id, deduplication_key) WHERE deduplication_key IS NOT NULL DO NOTHING
         RETURNING id, user_id, household_id, title, message, scope, category, link_url, metadata, deduplication_key, is_read, read_at, sender_id, created_at`,
        [
            userId,
            householdId,
            title,
            message,
            normalizedScope,
            String(category || 'GENERAL').toUpperCase(),
            linkUrl || '/notifications',
            JSON.stringify(metadata || {}),
            deduplicationKey,
            senderId
        ]
    );

    if (res.rowCount === 0) {
        return null;
    }

    const created = mapNotificationRow(res.rows[0]);

    // Trigger Web Push & Official WhatsApp Cloud API asynchronously/non-blocking if using default pool
    if (client === db) {
        if (sendPush) {
            try {
                await webPushService.enqueueAndSendPush({
                    notificationId: created.id,
                    userId: created.userId,
                    title: created.title,
                    body: created.message,
                    category: created.category,
                    linkUrl: created.linkUrl,
                    tag: created.deduplicationKey || `notif-${created.id}`
                });
            } catch (err) {
                console.error('Web push dispatch error:', err.message);
            }
        }
        if (options.sendWhatsApp !== false && created.householdId) {
            try {
                await whatsappCloud.dispatchWhatsAppForUser({
                    householdId: created.householdId,
                    userId: created.userId,
                    notificationId: created.id,
                    title: created.title,
                    message: created.message,
                    category: created.category,
                    deduplicationKey: created.deduplicationKey || `wa-notif-${created.id}`
                });
            } catch (err) {
                console.error('WhatsApp Cloud dispatch error:', err.message);
            }
        }
    }

    return created;
}

/**
 * Send a personal notification strictly to one user.
 */
async function sendPersonalNotification({
    userId,
    householdId = null,
    title,
    message,
    category = 'GENERAL',
    linkUrl = '/notifications',
    deduplicationKey = null,
    metadata = {},
    senderId = null,
    sendPush = true
}) {
    return createNotification(userId, title, message, deduplicationKey, db, {
        householdId,
        scope: 'PERSONAL',
        category,
        linkUrl,
        metadata,
        senderId,
        sendPush
    });
}

/**
 * Send a group/emergency notification to every active member of the same household (including ADMIN).
 * Strictly isolated to householdId.
 */
async function sendGroupNotification({
    householdId,
    title,
    message,
    category = 'ANNOUNCEMENT',
    linkUrl = '/notifications',
    deduplicationKeyPrefix = null,
    scope = 'GROUP',
    metadata = {},
    senderId = null,
    excludeUserIds = [],
    sendPush = true
}) {
    const membersRes = await db.query(
        `SELECT user_id FROM household_memberships WHERE household_id = $1 ORDER BY user_id ASC`,
        [householdId]
    );

    const excluded = new Set(excludeUserIds || []);
    const recipients = membersRes.rows.map(r => r.user_id).filter(id => !excluded.has(id));
    const created = [];

    for (const recipientId of recipients) {
        const dedupKey = deduplicationKeyPrefix ? `${deduplicationKeyPrefix}:${recipientId}` : null;
        const notif = await createNotification(recipientId, title, message, dedupKey, db, {
            householdId,
            scope: scope === 'EMERGENCY' ? 'EMERGENCY' : 'GROUP',
            category,
            linkUrl,
            metadata,
            senderId,
            sendPush
        });
        if (notif) created.push(notif);
    }

    return {
        recipientCount: recipients.length,
        deliveredCount: created.length,
        notifications: created
    };
}

/**
 * Send a notification to explicitly selected members within the same household.
 * Rejects any user IDs outside the household.
 */
async function sendSelectedNotification({
    householdId,
    recipientUserIds = [],
    title,
    message,
    category = 'ADMIN_MESSAGE',
    linkUrl = '/notifications',
    deduplicationKeyPrefix = null,
    scope = 'PERSONAL',
    metadata = {},
    senderId = null,
    sendPush = true
}) {
    const uniqueIds = [...new Set((recipientUserIds || []).filter(Boolean))];
    if (uniqueIds.length === 0) {
        const err = new Error('At least one recipient must be selected');
        err.status = 400;
        throw err;
    }

    const validRes = await db.query(
        `SELECT user_id FROM household_memberships WHERE household_id = $1 AND user_id = ANY($2::text[])`,
        [householdId, uniqueIds]
    );
    const validSet = new Set(validRes.rows.map(r => r.user_id));

    if (validSet.size !== uniqueIds.length) {
        const err = new Error('One or more selected recipients do not belong to this household');
        err.status = 403;
        throw err;
    }

    const created = [];
    for (const recipientId of uniqueIds) {
        const dedupKey = deduplicationKeyPrefix ? `${deduplicationKeyPrefix}:${recipientId}` : null;
        const notif = await createNotification(recipientId, title, message, dedupKey, db, {
            householdId,
            scope,
            category,
            linkUrl,
            metadata,
            senderId,
            sendPush
        });
        if (notif) created.push(notif);
    }

    return {
        recipientCount: uniqueIds.length,
        deliveredCount: created.length,
        notifications: created
    };
}

/**
 * Send individual contribution notifications for a shared expense.
 * Each participant receives only their own share amount.
 */
async function sendSharedExpenseNotifications({
    householdId,
    expenseId,
    expenseTitle,
    category,
    shares,
    paidByUserId,
    senderId = null
}) {
    const results = [];
    for (const share of shares) {
        if (share.userId === paidByUserId) continue; // Payer doesn't owe themselves
        if (share.shareAmountPaise <= 0) continue;

        const rupees = (share.shareAmountPaise / 100).toFixed(2);
        const notif = await sendPersonalNotification({
            userId: share.userId,
            householdId,
            title: `Shared Expense: ${expenseTitle}`,
            message: `Your individual share for ${expenseTitle} (${category}) is ₹${rupees}.`,
            category: 'EXPENSE',
            linkUrl: `/billing?tab=expenses&expenseId=${expenseId}`,
            deduplicationKey: `expense_share:${expenseId}:${share.userId}`,
            metadata: {
                expenseId,
                shareAmountPaise: share.shareAmountPaise,
                category
            },
            senderId
        });
        if (notif) results.push(notif);
    }
    return results;
}

async function getPreferences(userId) {
    const res = await db.query(
        `SELECT user_id, push_enabled, food_reminders, chore_reminders, payment_reminders, expense_updates, announcements, updated_at
         FROM notification_preferences
         WHERE user_id = $1`,
        [userId]
    );
    if (res.rowCount === 0) {
        return {
            userId,
            pushEnabled: true,
            foodReminders: true,
            choreReminders: true,
            paymentReminders: true,
            expenseUpdates: true,
            announcements: true
        };
    }
    const r = res.rows[0];
    return {
        userId: r.user_id,
        pushEnabled: Boolean(r.push_enabled),
        foodReminders: Boolean(r.food_reminders),
        choreReminders: Boolean(r.chore_reminders),
        paymentReminders: Boolean(r.payment_reminders),
        expenseUpdates: Boolean(r.expense_updates),
        announcements: Boolean(r.announcements),
        updatedAt: r.updated_at
    };
}

async function updatePreferences(userId, prefs = {}) {
    const current = await getPreferences(userId);
    const next = {
        pushEnabled: prefs.pushEnabled !== undefined ? Boolean(prefs.pushEnabled) : current.pushEnabled,
        foodReminders: prefs.foodReminders !== undefined ? Boolean(prefs.foodReminders) : current.foodReminders,
        choreReminders: prefs.choreReminders !== undefined ? Boolean(prefs.choreReminders) : current.choreReminders,
        paymentReminders: prefs.paymentReminders !== undefined ? Boolean(prefs.paymentReminders) : current.paymentReminders,
        expenseUpdates: prefs.expenseUpdates !== undefined ? Boolean(prefs.expenseUpdates) : current.expenseUpdates,
        announcements: prefs.announcements !== undefined ? Boolean(prefs.announcements) : current.announcements
    };

    const res = await db.query(
        `INSERT INTO notification_preferences (
            user_id, push_enabled, food_reminders, chore_reminders, payment_reminders, expense_updates, announcements, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP)
         ON CONFLICT (user_id) DO UPDATE SET
            push_enabled = EXCLUDED.push_enabled,
            food_reminders = EXCLUDED.food_reminders,
            chore_reminders = EXCLUDED.chore_reminders,
            payment_reminders = EXCLUDED.payment_reminders,
            expense_updates = EXCLUDED.expense_updates,
            announcements = EXCLUDED.announcements,
            updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [
            userId,
            next.pushEnabled,
            next.foodReminders,
            next.choreReminders,
            next.paymentReminders,
            next.expenseUpdates,
            next.announcements
        ]
    );
    const r = res.rows[0];
    return {
        userId: r.user_id,
        pushEnabled: Boolean(r.push_enabled),
        foodReminders: Boolean(r.food_reminders),
        choreReminders: Boolean(r.chore_reminders),
        paymentReminders: Boolean(r.payment_reminders),
        expenseUpdates: Boolean(r.expense_updates),
        announcements: Boolean(r.announcements),
        updatedAt: r.updated_at
    };
}

module.exports = {
    getUserNotifications,
    getUnreadCount,
    markAsRead,
    markAllAsRead,
    createNotification,
    sendPersonalNotification,
    sendGroupNotification,
    sendSelectedNotification,
    sendSharedExpenseNotifications,
    getPreferences,
    updatePreferences
};
