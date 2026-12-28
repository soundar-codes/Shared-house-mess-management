const db = require('../utils/db');

function getCloudConfig() {
    const token = (process.env.WHATSAPP_CLOUD_API_TOKEN || '').trim();
    const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
    const apiVersion = (process.env.WHATSAPP_API_VERSION || 'v21.0').trim();
    const templateName = (process.env.WHATSAPP_DEFAULT_TEMPLATE || '').trim();
    const templateLang = (process.env.WHATSAPP_TEMPLATE_LANG || 'en').trim();

    return {
        configured: Boolean(token && phoneNumberId),
        token,
        phoneNumberId,
        apiVersion,
        templateName,
        templateLang
    };
}

function getNextScheduledISTSlot(now = new Date()) {
    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    });
    const parts = Object.fromEntries(formatter.formatToParts(now).map(p => [p.type, p.value]));
    const curMin = (parseInt(parts.hour, 10) % 24) * 60 + parseInt(parts.minute, 10);

    const slots = [
        { slot: 'morning_duties', time: '07:00 AM IST', minutes: 7 * 60, label: "Today's cleaning duties" },
        { slot: 'morning_menu', time: '08:00 AM IST', minutes: 8 * 60, label: "Today's food menu" },
        { slot: 'evening_duties', time: '06:00 PM IST', minutes: 18 * 60, label: 'Incomplete cleaning duties' },
        { slot: 'evening_payments', time: '08:00 PM IST', minutes: 20 * 60, label: 'Outstanding payment reminders' },
        { slot: 'night_food', time: '09:30 PM IST', minutes: 21 * 60 + 30, label: "Tomorrow's food confirmation reminder" }
    ];

    const upcoming = slots.find(s => s.minutes > curMin) || { ...slots[0], nextDay: true };
    return {
        next: upcoming,
        schedule: slots
    };
}

async function getAutomationSettings(householdId) {
    const res = await db.query(
        `SELECT * FROM notification_automation_settings WHERE household_id = $1`,
        [householdId]
    );
    if (res.rowCount === 0) {
        return {
            householdId,
            autoEnabled: true,
            whatsappAutoEnabled: false,
            categories: {
                food: true,
                chores: true,
                payments: true,
                expenses: true,
                menus: true,
                announcements: true
            }
        };
    }
    const r = res.rows[0];
    return {
        householdId: r.household_id,
        autoEnabled: Boolean(r.auto_enabled),
        whatsappAutoEnabled: Boolean(r.whatsapp_auto_enabled),
        categories: {
            food: Boolean(r.cat_food),
            chores: Boolean(r.cat_chores),
            payments: Boolean(r.cat_payments),
            expenses: Boolean(r.cat_expenses),
            menus: Boolean(r.cat_menus),
            announcements: Boolean(r.cat_announcements)
        },
        updatedAt: r.updated_at
    };
}

async function updateAutomationSettings(householdId, actorId, payload = {}) {
    const current = await getAutomationSettings(householdId);
    const cfg = getCloudConfig();
    const cats = payload.categories || {};
    const next = {
        autoEnabled: payload.autoEnabled !== undefined ? Boolean(payload.autoEnabled) : current.autoEnabled,
        whatsappAutoEnabled: cfg.configured
            ? (payload.whatsappAutoEnabled !== undefined ? Boolean(payload.whatsappAutoEnabled) : current.whatsappAutoEnabled)
            : false,
        food: cats.food !== undefined ? Boolean(cats.food) : current.categories.food,
        chores: cats.chores !== undefined ? Boolean(cats.chores) : current.categories.chores,
        payments: cats.payments !== undefined ? Boolean(cats.payments) : current.categories.payments,
        expenses: cats.expenses !== undefined ? Boolean(cats.expenses) : current.categories.expenses,
        menus: cats.menus !== undefined ? Boolean(cats.menus) : current.categories.menus,
        announcements: cats.announcements !== undefined ? Boolean(cats.announcements) : current.categories.announcements
    };

    await db.query(
        `INSERT INTO notification_automation_settings (
            household_id, auto_enabled, whatsapp_auto_enabled,
            cat_food, cat_chores, cat_payments, cat_expenses, cat_menus, cat_announcements, updated_by, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CURRENT_TIMESTAMP)
         ON CONFLICT (household_id) DO UPDATE SET
            auto_enabled = EXCLUDED.auto_enabled,
            whatsapp_auto_enabled = EXCLUDED.whatsapp_auto_enabled,
            cat_food = EXCLUDED.cat_food,
            cat_chores = EXCLUDED.cat_chores,
            cat_payments = EXCLUDED.cat_payments,
            cat_expenses = EXCLUDED.cat_expenses,
            cat_menus = EXCLUDED.cat_menus,
            cat_announcements = EXCLUDED.cat_announcements,
            updated_by = EXCLUDED.updated_by,
            updated_at = CURRENT_TIMESTAMP`,
        [
            householdId,
            next.autoEnabled,
            next.whatsappAutoEnabled,
            next.food,
            next.chores,
            next.payments,
            next.expenses,
            next.menus,
            next.announcements,
            actorId
        ]
    );

    return getAutomationSettings(householdId);
}

function isCategoryEnabled(settings, category = 'GENERAL') {
    if (!settings.autoEnabled) return false;
    const c = String(category || 'GENERAL').toUpperCase();
    if (c.includes('FOOD') || c.includes('LEAVE')) return settings.categories.food;
    if (c.includes('MENU')) return settings.categories.menus;
    if (c.includes('CHORE') || c.includes('DUTY')) return settings.categories.chores;
    if (c.includes('PAYMENT') || c.includes('BILL')) return settings.categories.payments;
    if (c.includes('EXPENSE')) return settings.categories.expenses;
    if (c.includes('ANNOUNCEMENT') || c.includes('EMERGENCY')) return settings.categories.announcements;
    return true;
}

async function getMemberConsent(userId) {
    const res = await db.query(
        `SELECT id, whatsapp_phone, whatsapp_consent, whatsapp_consent_at, whatsapp_opted_out, whatsapp_phone_verified
         FROM users WHERE id = $1`,
        [userId]
    );
    if (res.rowCount === 0) return null;
    const r = res.rows[0];
    return {
        userId: r.id,
        hasPhone: Boolean(r.whatsapp_phone),
        phoneVerified: Boolean(r.whatsapp_phone_verified),
        consent: Boolean(r.whatsapp_consent),
        consentAt: r.whatsapp_consent_at,
        optedOut: Boolean(r.whatsapp_opted_out)
    };
}

async function updateMemberConsent(userId, { consent, optedOut }) {
    const nextOptedOut = optedOut !== undefined ? Boolean(optedOut) : !Boolean(consent);
    const nextConsent = nextOptedOut ? false : Boolean(consent);

    await db.query(
        `UPDATE users
         SET whatsapp_consent = $2,
             whatsapp_opted_out = $3,
             whatsapp_consent_at = CASE WHEN $2 THEN COALESCE(whatsapp_consent_at, CURRENT_TIMESTAMP) ELSE whatsapp_consent_at END
         WHERE id = $1`,
        [userId, nextConsent, nextOptedOut]
    );
    return getMemberConsent(userId);
}

async function sendCloudApiRequest({ toPhoneE164, title, messageBody }) {
    const cfg = getCloudConfig();
    if (!cfg.configured) {
        return { ok: false, status: 'SKIPPED_NOT_CONFIGURED', error: 'WhatsApp Cloud API credentials not configured' };
    }

    const toDigits = String(toPhoneE164 || '').replace(/\D/g, '');
    if (!toDigits) {
        return { ok: false, status: 'FAILED', error: 'Invalid recipient phone number' };
    }

    const url = `https://graph.facebook.com/${cfg.apiVersion}/${cfg.phoneNumberId}/messages`;
    const payload = cfg.templateName
        ? {
            messaging_product: 'whatsapp',
            to: toDigits,
            type: 'template',
            template: {
                name: cfg.templateName,
                language: { code: cfg.templateLang },
                components: [
                    {
                        type: 'body',
                        parameters: [
                            { type: 'text', text: String(title || 'Shared House').slice(0, 120) },
                            { type: 'text', text: String(messageBody || '').slice(0, 900) }
                        ]
                    }
                ]
            }
        }
        : {
            messaging_product: 'whatsapp',
            to: toDigits,
            type: 'text',
            text: { body: `*${title}*\n\n${messageBody}`.slice(0, 4096) }
        };

    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${cfg.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            return {
                ok: false,
                status: 'FAILED',
                error: data?.error?.message || `Meta Cloud API HTTP ${res.status}`
            };
        }
        return {
            ok: true,
            status: 'SENT',
            messageId: data?.messages?.[0]?.id || null
        };
    } catch (err) {
        return {
            ok: false,
            status: 'FAILED',
            error: err.message || 'Network error calling Meta Cloud API'
        };
    }
}

async function dispatchWhatsAppForUser({
    householdId,
    userId,
    notificationId = null,
    title,
    message,
    category = 'GENERAL',
    deduplicationKey = null
}) {
    if (!householdId || !userId) return null;

    const settings = await getAutomationSettings(householdId);
    if (!settings.autoEnabled || !settings.whatsappAutoEnabled || !isCategoryEnabled(settings, category)) {
        return { skipped: true, reason: 'AUTOMATION_DISABLED' };
    }

    const userRes = await db.query(
        `SELECT u.whatsapp_phone, u.whatsapp_consent, u.whatsapp_opted_out, u.whatsapp_phone_verified,
                hm.role AS member_role
         FROM users u
         LEFT JOIN household_memberships hm ON hm.user_id = u.id AND hm.household_id = $2
         WHERE u.id = $1`,
        [userId, householdId]
    );
    if (userRes.rowCount === 0) return null;
    const u = userRes.rows[0];

    let initialStatus = 'QUEUED';
    let skipReason = null;
    if (!u.member_role) {
        initialStatus = 'SKIPPED_NO_CONSENT';
        skipReason = 'User is not an active member of this household';
    } else if (u.whatsapp_opted_out) {
        initialStatus = 'SKIPPED_OPTED_OUT';
        skipReason = 'Member opted out of automated WhatsApp messages';
    } else if (!u.whatsapp_consent || !u.whatsapp_phone || !u.whatsapp_phone_verified) {
        initialStatus = 'SKIPPED_NO_CONSENT';
        skipReason = !u.whatsapp_phone ? 'No phone number' : (!u.whatsapp_phone_verified ? 'Phone number not verified' : 'Member consent not granted');
    }

    const qRes = await db.query(
        `INSERT INTO whatsapp_delivery_queue (
            household_id, user_id, notification_id, phone_e164, category, title, message_body, deduplication_key, status, last_error
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (user_id, deduplication_key) WHERE deduplication_key IS NOT NULL DO NOTHING
         RETURNING *`,
        [
            householdId,
            userId,
            notificationId,
            u.whatsapp_phone || null,
            String(category || 'GENERAL').toUpperCase(),
            String(title || '').slice(0, 255),
            String(message || ''),
            deduplicationKey,
            initialStatus,
            skipReason
        ]
    );

    if (qRes.rowCount === 0) {
        return { deduplicated: true };
    }

    const row = qRes.rows[0];
    if (initialStatus !== 'QUEUED') {
        return { id: row.id, status: initialStatus };
    }

    const result = await sendCloudApiRequest({
        toPhoneE164: u.whatsapp_phone,
        title,
        messageBody: message
    });

    if (result.ok) {
        await db.query(
            `UPDATE whatsapp_delivery_queue
             SET status = 'SENT', attempts = attempts + 1, provider_message_id = $2, sent_at = CURRENT_TIMESTAMP, last_error = NULL, updated_at = CURRENT_TIMESTAMP
             WHERE id = $1`,
            [row.id, result.messageId]
        );
        return { id: row.id, status: 'SENT', messageId: result.messageId };
    }

    const nextStatus = result.status === 'SKIPPED_NOT_CONFIGURED' ? 'SKIPPED_NOT_CONFIGURED' : 'FAILED';
    await db.query(
        `UPDATE whatsapp_delivery_queue
         SET status = $2::varchar(40),
             attempts = attempts + 1,
             last_error = $3,
             next_retry_at = CASE WHEN $2::text = 'FAILED' THEN CURRENT_TIMESTAMP + INTERVAL '5 minutes' ELSE NULL END,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [row.id, nextStatus, String(result.error || '').slice(0, 500)]
    );
    return { id: row.id, status: nextStatus, error: result.error };
}

async function retryFailedWhatsApp() {
    const client = await db.pool.connect();
    let claimedRows = [];
    try {
        await client.query('BEGIN');
        const claimRes = await client.query(
            `UPDATE whatsapp_delivery_queue
             SET status = 'QUEUED', updated_at = CURRENT_TIMESTAMP
             WHERE id IN (
                 SELECT id FROM whatsapp_delivery_queue
                 WHERE status = 'FAILED'
                   AND attempts < max_attempts
                   AND (next_retry_at IS NULL OR next_retry_at <= CURRENT_TIMESTAMP)
                 ORDER BY created_at ASC
                 LIMIT 50
                 FOR UPDATE SKIP LOCKED
             )
             RETURNING *`
        );
        claimedRows = claimRes.rows;
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    const cfg = getCloudConfig();
    const outcomes = [];
    for (const row of claimedRows) {
        // Recheck live membership, consent, opt-out, verified phone, automation settings, and notification preferences
        if (!cfg.configured) {
            await db.query(
                `UPDATE whatsapp_delivery_queue SET status = 'SKIPPED_NOT_CONFIGURED', last_error = 'Cloud API not configured', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                [row.id]
            );
            outcomes.push({ id: row.id, status: 'SKIPPED_NOT_CONFIGURED' });
            continue;
        }

        const checkRes = await db.query(
            `SELECT u.whatsapp_phone, u.whatsapp_consent, u.whatsapp_opted_out, u.whatsapp_phone_verified,
                    hm.role AS member_role,
                    np.push_enabled, np.food_reminders, np.chore_reminders, np.payment_reminders, np.expense_updates, np.announcements
             FROM users u
             LEFT JOIN household_memberships hm ON hm.user_id = u.id AND hm.household_id = $2
             LEFT JOIN notification_preferences np ON np.user_id = u.id
             WHERE u.id = $1`,
            [row.user_id, row.household_id]
        );
        const u = checkRes.rows[0];
        const settings = await getAutomationSettings(row.household_id);

        if (!u || !u.member_role || !settings.autoEnabled || !settings.whatsappAutoEnabled || !isCategoryEnabled(settings, row.category)) {
            await db.query(
                `UPDATE whatsapp_delivery_queue SET status = 'SKIPPED_NO_CONSENT', last_error = 'Inactive membership or automation disabled', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                [row.id]
            );
            outcomes.push({ id: row.id, status: 'SKIPPED_NO_CONSENT' });
            continue;
        }

        if (u.whatsapp_opted_out) {
            await db.query(
                `UPDATE whatsapp_delivery_queue SET status = 'SKIPPED_OPTED_OUT', last_error = 'Member opted out', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                [row.id]
            );
            outcomes.push({ id: row.id, status: 'SKIPPED_OPTED_OUT' });
            continue;
        }

        if (!u.whatsapp_consent || !u.whatsapp_phone || !u.whatsapp_phone_verified) {
            await db.query(
                `UPDATE whatsapp_delivery_queue SET status = 'SKIPPED_NO_CONSENT', last_error = 'Missing consent or verified phone', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                [row.id]
            );
            outcomes.push({ id: row.id, status: 'SKIPPED_NO_CONSENT' });
            continue;
        }

        const result = await sendCloudApiRequest({
            toPhoneE164: u.whatsapp_phone,
            title: row.title,
            messageBody: row.message_body
        });
        if (result.ok) {
            await db.query(
                `UPDATE whatsapp_delivery_queue
                 SET status = 'SENT', attempts = attempts + 1, provider_message_id = $2, sent_at = CURRENT_TIMESTAMP, last_error = NULL, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $1`,
                [row.id, result.messageId]
            );
            outcomes.push({ id: row.id, status: 'SENT' });
        } else {
            await db.query(
                `UPDATE whatsapp_delivery_queue
                 SET status = 'FAILED', attempts = attempts + 1, last_error = $2, next_retry_at = CURRENT_TIMESTAMP + INTERVAL '10 minutes', updated_at = CURRENT_TIMESTAMP
                 WHERE id = $1`,
                [row.id, String(result.error || '').slice(0, 500)]
            );
            outcomes.push({ id: row.id, status: 'FAILED' });
        }
    }
    return outcomes;
}

async function getAutomationDashboard(householdId) {
    const cfg = getCloudConfig();
    const settings = await getAutomationSettings(householdId);
    const scheduleInfo = getNextScheduledISTSlot();

    const [membersRes, statsRes, queueRes, hhRes, pushStatsRes, notifStatsRes] = await Promise.all([
        db.query(
            `SELECT u.id, u.name, hm.role, u.whatsapp_phone, u.whatsapp_consent, u.whatsapp_opted_out, u.whatsapp_phone_verified
             FROM household_memberships hm
             JOIN users u ON u.id = hm.user_id
             WHERE hm.household_id = $1
             ORDER BY u.name ASC`,
            [householdId]
        ),
        db.query(
            `SELECT status, COUNT(*)::int AS count
             FROM whatsapp_delivery_queue
             WHERE household_id = $1
             GROUP BY status`,
            [householdId]
        ),
        db.query(
            `SELECT wdq.id, wdq.user_id, u.name AS user_name, wdq.category, wdq.title, wdq.status, wdq.attempts, wdq.last_error, wdq.sent_at, wdq.created_at
             FROM whatsapp_delivery_queue wdq
             JOIN users u ON u.id = wdq.user_id
             WHERE wdq.household_id = $1
             ORDER BY wdq.created_at DESC, wdq.id DESC
             LIMIT 30`,
            [householdId]
        ),
        db.query(
            `SELECT whatsapp_group_name, whatsapp_group_link FROM households WHERE id = $1`,
            [householdId]
        ),
        db.query(
            `SELECT status, COUNT(*)::int AS count
             FROM push_queue pq
             JOIN household_memberships hm ON hm.user_id = pq.user_id
             WHERE hm.household_id = $1
             GROUP BY status`,
            [householdId]
        ),
        db.query(
            `SELECT COUNT(*)::int AS created_count,
                    COUNT(*) FILTER (WHERE is_read = TRUE)::int AS read_count
             FROM notifications n
             JOIN household_memberships hm ON hm.user_id = n.user_id
             WHERE hm.household_id = $1`,
            [householdId]
        )
    ]);

    const waCounts = { QUEUED: 0, SENT: 0, FAILED: 0, SKIPPED_NO_CONSENT: 0, SKIPPED_NOT_CONFIGURED: 0, SKIPPED_OPTED_OUT: 0 };
    for (const r of statsRes.rows) waCounts[r.status] = r.count;

    const pushCounts = { QUEUED: 0, ACCEPTED: 0, FAILED: 0, EXPIRED_DEVICE: 0 };
    for (const r of pushStatsRes.rows) pushCounts[r.status] = r.count;

    const notifRow = notifStatsRes.rows[0] || { created_count: 0, read_count: 0 };
    const hh = hhRes.rows[0] || {};

    return {
        cloudApi: {
            configured: cfg.configured,
            existingGroupApiSupported: false,
            groupApiNotice: 'Meta WhatsApp Cloud API does not support posting into existing personal chat.whatsapp.com groups. Group events are delivered automatically via In-App + Browser Web Push, and individually to consenting members when Cloud API is configured.'
        },
        householdGroup: {
            groupName: hh.whatsapp_group_name || 'Not configured',
            hasInviteLink: Boolean(hh.whatsapp_group_link)
        },
        settings,
        scheduleInfo,
        waCounts,
        pushCounts,
        deliveryMetrics: {
            created: notifRow.created_count || 0,
            read: notifRow.read_count || 0,
            push: {
                queued: pushCounts.QUEUED || 0,
                providerAccepted: pushCounts.ACCEPTED || 0,
                delivered: 0,
                failed: (pushCounts.FAILED || 0) + (pushCounts.EXPIRED_DEVICE || 0),
                skipped: 0
            },
            whatsapp: {
                queued: waCounts.QUEUED || 0,
                providerAccepted: waCounts.SENT || 0,
                delivered: 0,
                failed: waCounts.FAILED || 0,
                skipped: (waCounts.SKIPPED_NO_CONSENT || 0) + (waCounts.SKIPPED_NOT_CONFIGURED || 0) + (waCounts.SKIPPED_OPTED_OUT || 0)
            },
            deliveryEvidenceNote: 'Delivered counts remain 0 until verified by a client/webhook delivery receipt. Provider Accepted indicates HTTP 2xx from the push or WhatsApp endpoint.'
        },
        members: membersRes.rows.map(m => ({
            userId: m.id,
            name: m.name,
            role: m.role,
            phone: m.whatsapp_phone || null,
            phoneVerified: Boolean(m.whatsapp_phone_verified),
            consent: Boolean(m.whatsapp_consent),
            optedOut: Boolean(m.whatsapp_opted_out)
        })),
        recentDeliveries: queueRes.rows
    };
}

module.exports = {
    getCloudConfig,
    getNextScheduledISTSlot,
    getAutomationSettings,
    updateAutomationSettings,
    isCategoryEnabled,
    getMemberConsent,
    updateMemberConsent,
    dispatchWhatsAppForUser,
    retryFailedWhatsApp,
    getAutomationDashboard
};
