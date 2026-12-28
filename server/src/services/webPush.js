const db = require('../utils/db');

let webpushClient = null;
let vapidConfigured = false;
let lastVapidSignature = '';

async function getWebPush() {
    if (!webpushClient) {
        const mod = await import('web-push');
        webpushClient = mod.default || mod;
    }
    return webpushClient;
}

function setWebPushClient(client) {
    webpushClient = client;
    vapidConfigured = false;
}

async function ensureVapidConfigured() {
    const publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
    const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
    const subject = (process.env.VAPID_SUBJECT || 'mailto:admin@sharedhouse.local').trim();

    if (!publicKey || !privateKey) {
        vapidConfigured = false;
        return false;
    }

    const sig = `${publicKey}:${subject}`;
    if (!vapidConfigured || lastVapidSignature !== sig) {
        const wp = await getWebPush();
        wp.setVapidDetails(subject, publicKey, privateKey);
        vapidConfigured = true;
        lastVapidSignature = sig;
    }
    return true;
}

function getPublicVapidKey() {
    const publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
    const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
    return {
        configured: Boolean(publicKey && privateKey),
        publicKey: publicKey || null
    };
}

function validatePushSubscription(subscription) {
    if (!subscription || typeof subscription !== 'object') {
        return { valid: false, error: 'Subscription object is required' };
    }
    const { endpoint, keys } = subscription;
    if (!endpoint || typeof endpoint !== 'string') {
        return { valid: false, error: 'Valid push endpoint is required' };
    }
    let parsed;
    try {
        parsed = new URL(endpoint);
    } catch {
        return { valid: false, error: 'Push endpoint must be a valid URL' };
    }
    const isHttps = parsed.protocol === 'https:';
    const isLocalhost = parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (!isHttps && !isLocalhost) {
        return { valid: false, error: 'Push endpoint must use HTTPS' };
    }
    if (!keys || typeof keys.p256dh !== 'string' || !keys.p256dh.trim() || typeof keys.auth !== 'string' || !keys.auth.trim()) {
        return { valid: false, error: 'Subscription keys (p256dh and auth) are required' };
    }
    return { valid: true };
}

async function registerDevice({ userId, householdId, subscription, deviceLabel = null, userAgent = null }) {
    const validation = validatePushSubscription(subscription);
    if (!validation.valid) {
        const err = new Error(validation.error);
        err.status = 400;
        throw err;
    }

    const res = await db.query(
        `INSERT INTO browser_devices (
            user_id, household_id, endpoint, p256dh_key, auth_key, device_label, user_agent, is_active, last_seen_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, CURRENT_TIMESTAMP)
         ON CONFLICT (endpoint) DO UPDATE SET
            user_id = EXCLUDED.user_id,
            household_id = EXCLUDED.household_id,
            p256dh_key = EXCLUDED.p256dh_key,
            auth_key = EXCLUDED.auth_key,
            device_label = COALESCE(EXCLUDED.device_label, browser_devices.device_label),
            user_agent = COALESCE(EXCLUDED.user_agent, browser_devices.user_agent),
            is_active = TRUE,
            last_seen_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
         RETURNING id, user_id, household_id, endpoint, device_label, is_active, last_seen_at, created_at`,
        [
            userId,
            householdId,
            subscription.endpoint.trim(),
            subscription.keys.p256dh.trim(),
            subscription.keys.auth.trim(),
            deviceLabel ? String(deviceLabel).slice(0, 255) : null,
            userAgent ? String(userAgent).slice(0, 500) : null
        ]
    );

    return res.rows[0];
}

async function unregisterDevice(userId, endpoint = null) {
    if (endpoint) {
        const res = await db.query(
            `UPDATE browser_devices
             SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP
             WHERE user_id = $1 AND endpoint = $2
             RETURNING id`,
            [userId, endpoint]
        );
        return res.rowCount;
    }
    const res = await db.query(
        `UPDATE browser_devices
         SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND is_active = TRUE
         RETURNING id`,
        [userId]
    );
    return res.rowCount;
}

async function listUserDevices(userId) {
    const res = await db.query(
        `SELECT id, device_label, user_agent, is_active, last_seen_at, created_at
         FROM browser_devices
         WHERE user_id = $1 AND is_active = TRUE
         ORDER BY last_seen_at DESC, id DESC`,
        [userId]
    );
    return res.rows.map(r => ({
        id: r.id,
        deviceLabel: r.device_label || 'Browser Device',
        userAgent: r.user_agent,
        isActive: Boolean(r.is_active),
        lastSeenAt: r.last_seen_at,
        createdAt: r.created_at
    }));
}

async function shouldSendPushForUser(userId, category = 'GENERAL') {
    const res = await db.query(
        `SELECT push_enabled, food_reminders, chore_reminders, payment_reminders, expense_updates, announcements
         FROM notification_preferences
         WHERE user_id = $1`,
        [userId]
    );
    if (res.rowCount === 0) return true;
    const prefs = res.rows[0];
    if (!prefs.push_enabled) return false;

    const cat = String(category || 'GENERAL').toUpperCase();
    if (cat.includes('FOOD') || cat.includes('MENU') || cat.includes('LEAVE')) return prefs.food_reminders;
    if (cat.includes('CHORE') || cat.includes('DUTY')) return prefs.chore_reminders;
    if (cat.includes('PAYMENT') || cat.includes('BILL')) return prefs.payment_reminders;
    if (cat.includes('EXPENSE')) return prefs.expense_updates;
    if (cat.includes('ANNOUNCEMENT') || cat.includes('EMERGENCY')) return prefs.announcements;
    return true;
}

async function sendQueueItem(queueRow, deviceRow) {
    if (!(await ensureVapidConfigured())) {
        await db.query(
            `UPDATE push_queue
             SET status = 'FAILED', attempts = attempts + 1, last_error = 'VAPID keys not configured', updated_at = CURRENT_TIMESTAMP
             WHERE id = $1`,
            [queueRow.id]
        );
        return { status: 'FAILED', reason: 'VAPID_NOT_CONFIGURED' };
    }

    const subscription = {
        endpoint: deviceRow.endpoint,
        keys: {
            p256dh: deviceRow.p256dh_key,
            auth: deviceRow.auth_key
        }
    };

    try {
        const wp = await getWebPush();
        const result = await wp.sendNotification(subscription, JSON.stringify(queueRow.payload), {
            TTL: 86400
        });
        const statusCode = result?.statusCode || 201;
        await db.query(
            `UPDATE push_queue
             SET status = 'ACCEPTED', attempts = attempts + 1, provider_status_code = $2, sent_at = CURRENT_TIMESTAMP, last_error = NULL, updated_at = CURRENT_TIMESTAMP
             WHERE id = $1`,
            [queueRow.id, statusCode]
        );
        return { status: 'ACCEPTED', statusCode };
    } catch (err) {
        const statusCode = err?.statusCode || null;
        if (statusCode === 404 || statusCode === 410) {
            await db.query(
                `UPDATE browser_devices SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                [deviceRow.id]
            );
            await db.query(
                `UPDATE push_queue
                 SET status = 'EXPIRED_DEVICE', attempts = attempts + 1, provider_status_code = $2, last_error = $3, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $1`,
                [queueRow.id, statusCode, String(err.message || 'Expired subscription').slice(0, 500)]
            );
            return { status: 'EXPIRED_DEVICE', statusCode };
        }

        await db.query(
            `UPDATE push_queue
             SET status = 'FAILED',
                 attempts = attempts + 1,
                 provider_status_code = $2,
                 last_error = $3,
                 next_retry_at = CURRENT_TIMESTAMP + INTERVAL '5 minutes',
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $1`,
            [queueRow.id, statusCode, String(err.message || 'Push delivery failed').slice(0, 500)]
        );
        return { status: 'FAILED', statusCode, error: err.message };
    }
}

async function enqueueAndSendPush({
    notificationId = null,
    userId,
    title,
    body,
    category = 'GENERAL',
    linkUrl = '/notifications',
    tag = null
}) {
    const allowed = await shouldSendPushForUser(userId, category);
    if (!allowed) {
        return { skipped: true, reason: 'USER_PREFERENCE_DISABLED', sent: 0, queued: 0 };
    }

    const devicesRes = await db.query(
        `SELECT id, endpoint, p256dh_key, auth_key
         FROM browser_devices
         WHERE user_id = $1 AND is_active = TRUE`,
        [userId]
    );

    if (devicesRes.rowCount === 0) {
        return { skipped: false, reason: 'NO_ACTIVE_DEVICES', sent: 0, queued: 0 };
    }

    // Privacy-friendly lock-screen payload: concise and non-sensitive
    const payload = {
        title: String(title || 'Shared House').slice(0, 120),
        body: String(body || 'You have a new household update.').slice(0, 240),
        url: linkUrl || '/notifications',
        category,
        tag: tag || (notificationId ? `notif-${notificationId}` : `cat-${category}`),
        notificationId
    };

    const results = [];
    for (const device of devicesRes.rows) {
        const qRes = await db.query(
            `INSERT INTO push_queue (notification_id, user_id, device_id, payload, status)
             VALUES ($1, $2, $3, $4, 'QUEUED')
             RETURNING *`,
            [notificationId, userId, device.id, JSON.stringify(payload)]
        );
        const delivery = await sendQueueItem(qRes.rows[0], device);
        results.push(delivery);
    }

    return {
        skipped: false,
        queued: results.length,
        accepted: results.filter(r => r.status === 'ACCEPTED').length,
        failed: results.filter(r => r.status === 'FAILED').length,
        expired: results.filter(r => r.status === 'EXPIRED_DEVICE').length
    };
}

async function retryFailedPushes() {
    const client = await db.pool.connect();
    let claimedRows = [];
    try {
        await client.query('BEGIN');
        const claimRes = await client.query(
            `UPDATE push_queue pq
             SET status = 'QUEUED', updated_at = CURRENT_TIMESTAMP
             FROM browser_devices bd
             WHERE pq.device_id = bd.id
               AND pq.id IN (
                   SELECT pq2.id
                   FROM push_queue pq2
                   JOIN browser_devices bd2 ON bd2.id = pq2.device_id
                   WHERE pq2.status = 'FAILED'
                     AND pq2.attempts < pq2.max_attempts
                     AND bd2.is_active = TRUE
                     AND (pq2.next_retry_at IS NULL OR pq2.next_retry_at <= CURRENT_TIMESTAMP)
                   ORDER BY pq2.created_at ASC
                   LIMIT 50
                   FOR UPDATE OF pq2 SKIP LOCKED
               )
             RETURNING pq.*, bd.endpoint, bd.p256dh_key, bd.auth_key`
        );
        claimedRows = claimRes.rows;
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    const outcomes = [];
    for (const row of claimedRows) {
        const outcome = await sendQueueItem(row, {
            id: row.device_id,
            endpoint: row.endpoint,
            p256dh_key: row.p256dh_key,
            auth_key: row.auth_key
        });
        outcomes.push({ queueId: row.id, ...outcome });
    }
    return outcomes;
}

async function getPushDeliveryStats(userId) {
    const [statsRes, notifRes, recentRes] = await Promise.all([
        db.query(
            `SELECT status, COUNT(*)::int AS count
             FROM push_queue
             WHERE user_id = $1
             GROUP BY status`,
            [userId]
        ),
        db.query(
            `SELECT COUNT(*)::int AS created_count,
                    COUNT(*) FILTER (WHERE is_read = TRUE)::int AS read_count
             FROM notifications
             WHERE user_id = $1`,
            [userId]
        ),
        db.query(
            `SELECT id, notification_id, status, attempts, provider_status_code, last_error, sent_at, created_at
             FROM push_queue
             WHERE user_id = $1
             ORDER BY created_at DESC, id DESC
             LIMIT 20`,
            [userId]
        )
    ]);

    const counts = { QUEUED: 0, ACCEPTED: 0, FAILED: 0, EXPIRED_DEVICE: 0 };
    for (const r of statsRes.rows) {
        counts[r.status] = r.count;
    }
    const notifRow = notifRes.rows[0] || { created_count: 0, read_count: 0 };

    return {
        counts,
        metrics: {
            created: notifRow.created_count || 0,
            queued: counts.QUEUED || 0,
            providerAccepted: counts.ACCEPTED || 0,
            delivered: 0,
            read: notifRow.read_count || 0,
            failed: (counts.FAILED || 0) + (counts.EXPIRED_DEVICE || 0),
            skipped: 0
        },
        recent: recentRes.rows.map(r => ({
            id: r.id,
            notificationId: r.notification_id,
            status: r.status,
            attempts: r.attempts,
            providerStatusCode: r.provider_status_code,
            lastError: r.last_error,
            sentAt: r.sent_at,
            createdAt: r.created_at
        }))
    };
}

module.exports = {
    getWebPush,
    setWebPushClient,
    ensureVapidConfigured,
    getPublicVapidKey,
    validatePushSubscription,
    registerDevice,
    unregisterDevice,
    listUserDevices,
    shouldSendPushForUser,
    enqueueAndSendPush,
    retryFailedPushes,
    getPushDeliveryStats
};
