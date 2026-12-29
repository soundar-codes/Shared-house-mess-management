const db = require('../utils/db');
const {
    normalizeIndianPhoneNumber,
    validateWhatsAppGroupLink,
    buildWhatsAppClickToChatUrl,
    normalizeAffectedMeals,
    extractPlaceholders,
    renderTemplate,
    formatKolkataDate,
    formatMonthDisplay,
    formatAmountRupees
} = require('../utils/whatsappUtils');

const NOTIFICATION_TYPES = [
    'PAYMENT_RECEIVED',
    'MESS_UNAVAILABLE',
    'MESS_UNAVAILABLE_REVOKED',
    'LEAVE_CREATED',
    'LEAVE_UPDATED',
    'LEAVE_CANCELLED',
    'CUSTOM_ANNOUNCEMENT'
];

const RECIPIENT_MODES = [
    'GROUP',
    'INDIVIDUAL',
    'MULTIPLE',
    'ALL',
    'GROUP_AND_INDIVIDUALS'
];

const NOTIFICATION_STATUSES = [
    'DRAFT',
    'PREPARED',
    'WHATSAPP_OPENED',
    'MANUALLY_CONFIRMED',
    'CANCELLED'
];

const ALLOWED_UPDATE_STATUS_TRANSITIONS = {
    DRAFT: ['DRAFT', 'PREPARED'],
    PREPARED: ['PREPARED'],
    WHATSAPP_OPENED: ['WHATSAPP_OPENED'],
    MANUALLY_CONFIRMED: ['MANUALLY_CONFIRMED'],
    CANCELLED: []
};

function parsePositiveEntityId(rawId, label = 'relatedEntityId') {
    const str = String(rawId ?? '').trim();
    if (!/^\d+$/.test(str)) {
        const err = new Error(`Invalid ${label}: must be a positive integer`);
        err.status = 400;
        throw err;
    }
    const parsed = parseInt(str, 10);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        const err = new Error(`Invalid ${label}: must be a positive integer`);
        err.status = 400;
        throw err;
    }
    return parsed;
}

const DEFAULT_TEMPLATES = {
    PAYMENT_RECEIVED: {
        name: 'Payment Received',
        titleTemplate: 'Mess Payment Received',
        bodyTemplate:
            'Hello {member_name},\n\nYour mess payment of ₹{amount} has been received successfully.\n\nPayment Date: {payment_date}\nPayment Month: {month}\n\nThank you!',
        defaultRecipientMode: 'INDIVIDUAL'
    },
    MESS_UNAVAILABLE: {
        name: 'Mess Unavailable',
        titleTemplate: 'Mess Unavailability Notice',
        bodyTemplate:
            'Hello everyone,\n\nThe mess will be unavailable on {date}.\n\nAffected Meals: {meals}\nReason: {reason}\n\nPlease make the necessary arrangements.',
        defaultRecipientMode: 'GROUP'
    },
    MESS_UNAVAILABLE_REVOKED: {
        name: 'Mess Unavailability Revoked',
        titleTemplate: 'Mess Resumed Notice',
        bodyTemplate:
            'Hello everyone,\n\nMess unavailability for {date} ({meals}) has been cancelled. The mess will be available as usual.\n\nReason: {reason}',
        defaultRecipientMode: 'GROUP'
    },
    LEAVE_CREATED: {
        name: 'Leave Created',
        titleTemplate: 'Mess Leave Recorded',
        bodyTemplate:
            'Hello {member_name},\n\nYour mess leave has been recorded.\n\nFrom: {start_date}\nTo: {end_date}\nMeals: {meals}\nReason: {reason}',
        defaultRecipientMode: 'INDIVIDUAL'
    },
    LEAVE_UPDATED: {
        name: 'Leave Updated',
        titleTemplate: 'Mess Leave Updated',
        bodyTemplate:
            'Hello {member_name},\n\nYour mess leave details have been updated.\n\nUpdated Period: {start_date} to {end_date}\nMeals: {meals}',
        defaultRecipientMode: 'INDIVIDUAL'
    },
    LEAVE_CANCELLED: {
        name: 'Leave Cancelled',
        titleTemplate: 'Mess Leave Cancelled',
        bodyTemplate:
            'Hello {member_name},\n\nYour mess leave request for {start_date} to {end_date} has been cancelled.',
        defaultRecipientMode: 'INDIVIDUAL'
    },
    CUSTOM_ANNOUNCEMENT: {
        name: 'Custom Announcement',
        titleTemplate: 'Household Announcement',
        bodyTemplate: 'Hello everyone,\n\n{message}',
        defaultRecipientMode: 'GROUP'
    }
};

function mapNotificationRow(row) {
    return {
        id: row.id,
        householdId: row.household_id,
        notificationType: row.notification_type,
        title: row.title,
        messageContent: row.message_content,
        relatedEntityType: row.related_entity_type,
        relatedEntityId: row.related_entity_id,
        eventKey: row.event_key,
        recipientMode: row.recipient_mode,
        includeGroup: Boolean(row.include_group),
        selectedRecipients: Array.isArray(row.selected_recipients) ? row.selected_recipients : [],
        metadata: row.metadata || {},
        status: row.status,
        whatsappOpenCount: row.whatsapp_open_count || 0,
        lastOpenedAt: row.last_opened_at,
        openedRecipients: Array.isArray(row.opened_recipients) ? row.opened_recipients : [],
        manuallyConfirmedAt: row.manually_confirmed_at,
        manuallyConfirmedBy: row.manually_confirmed_by,
        manuallyConfirmedByName: row.manually_confirmed_by_name || null,
        confirmationNote: row.confirmation_note,
        createdBy: row.created_by,
        createdByName: row.created_by_name || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

async function ensureDefaultTemplates(householdId, client = db) {
    for (const type of NOTIFICATION_TYPES) {
        const tpl = DEFAULT_TEMPLATES[type];
        await client.query(
            `INSERT INTO whatsapp_templates (household_id, notification_type, name, title_template, body_template, default_recipient_mode)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (household_id, notification_type) DO NOTHING`,
            [householdId, type, tpl.name, tpl.titleTemplate, tpl.bodyTemplate, tpl.defaultRecipientMode]
        );
    }
}

async function getMemberWhatsAppContacts(householdId, client = db) {
    const res = await client.query(
        `SELECT u.id, u.name, u.whatsapp_phone, hm.role, hm.is_active,
                COALESCE(u.sms_consent, FALSE) AS sms_consent,
                COALESCE(u.sms_opted_out, FALSE) AS sms_opted_out,
                COALESCE(u.sms_phone_verified, FALSE) AS sms_phone_verified
         FROM household_memberships hm
         JOIN users u ON hm.user_id = u.id
         WHERE hm.household_id = $1
         ORDER BY u.name ASC`,
        [householdId]
    );
    return res.rows.map(r => ({
        userId: r.id,
        name: r.name,
        role: r.role,
        isActive: Boolean(r.is_active),
        whatsappPhone: r.whatsapp_phone || null,
        hasPhone: Boolean(r.whatsapp_phone),
        smsConsent: Boolean(r.sms_consent),
        smsOptedOut: Boolean(r.sms_opted_out),
        smsPhoneVerified: Boolean(r.sms_phone_verified)
    }));
}

async function updateMemberWhatsAppPhone(householdId, targetUserId, rawPhone, actingUser) {
    if (!actingUser || actingUser.role !== 'ADMIN') {
        const err = new Error('Forbidden: Only administrators can manage member WhatsApp numbers');
        err.status = 403;
        throw err;
    }

    const normalizedPhone = normalizeIndianPhoneNumber(rawPhone);

    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');

        const memberRes = await client.query(
            `SELECT u.id, u.name, u.whatsapp_phone
             FROM household_memberships hm
             JOIN users u ON hm.user_id = u.id
             WHERE hm.household_id = $1 AND hm.user_id = $2
             FOR UPDATE`,
            [householdId, targetUserId]
        );

        if (memberRes.rows.length === 0) {
            const err = new Error('Member not found in this household');
            err.status = 404;
            throw err;
        }

        const prev = memberRes.rows[0];

        await client.query(
            `UPDATE users SET whatsapp_phone = $1 WHERE id = $2`,
            [normalizedPhone, targetUserId]
        );

        await client.query(
            `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, reason, details)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
                actingUser.id,
                'UPDATE_MEMBER_WHATSAPP_PHONE',
                'user',
                targetUserId,
                normalizedPhone ? 'Updated member WhatsApp phone number' : 'Cleared member WhatsApp phone number',
                JSON.stringify({
                    householdId,
                    targetUserId,
                    hadPreviousPhone: Boolean(prev.whatsapp_phone),
                    hasNewPhone: Boolean(normalizedPhone)
                })
            ]
        );

        await client.query('COMMIT');
        return {
            userId: prev.id,
            name: prev.name,
            whatsappPhone: normalizedPhone,
            hasPhone: Boolean(normalizedPhone)
        };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function getGroupSettings(householdId, client = db) {
    const res = await client.query(
        `SELECT id, name, whatsapp_group_name, whatsapp_group_link
         FROM households
         WHERE id = $1`,
        [householdId]
    );
    if (res.rows.length === 0) {
        const err = new Error('Household not found');
        err.status = 404;
        throw err;
    }
    const row = res.rows[0];
    return {
        householdId: row.id,
        householdName: row.name,
        groupName: row.whatsapp_group_name || `${row.name} Group`,
        groupLink: row.whatsapp_group_link || null,
        isConfigured: Boolean(row.whatsapp_group_link)
    };
}

async function updateGroupSettings(householdId, { groupName, groupLink }, actingUser) {
    if (!actingUser || actingUser.role !== 'ADMIN') {
        const err = new Error('Forbidden: Only administrators can update WhatsApp group settings');
        err.status = 403;
        throw err;
    }

    const validatedLink = validateWhatsAppGroupLink(groupLink);
    const cleanedName = groupName ? String(groupName).trim() : null;

    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');

        const res = await client.query(
            `UPDATE households
             SET whatsapp_group_name = COALESCE($1, whatsapp_group_name),
                 whatsapp_group_link = $2
             WHERE id = $3
             RETURNING id, name, whatsapp_group_name, whatsapp_group_link`,
            [cleanedName, validatedLink, householdId]
        );

        if (res.rows.length === 0) {
            const err = new Error('Household not found');
            err.status = 404;
            throw err;
        }

        await client.query(
            `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, reason, details)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
                actingUser.id,
                'UPDATE_WHATSAPP_GROUP_SETTINGS',
                'household',
                String(householdId),
                'Updated common WhatsApp group configuration',
                JSON.stringify({
                    householdId,
                    groupName: res.rows[0].whatsapp_group_name,
                    hasGroupLink: Boolean(res.rows[0].whatsapp_group_link)
                })
            ]
        );

        await client.query('COMMIT');
        const row = res.rows[0];
        return {
            householdId: row.id,
            householdName: row.name,
            groupName: row.whatsapp_group_name || `${row.name} Group`,
            groupLink: row.whatsapp_group_link || null,
            isConfigured: Boolean(row.whatsapp_group_link)
        };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function getTemplates(householdId, client = db) {
    await ensureDefaultTemplates(householdId, client);
    const res = await client.query(
        `SELECT id, household_id, notification_type, name, title_template, body_template, default_recipient_mode, updated_by, updated_at
         FROM whatsapp_templates
         WHERE household_id = $1
         ORDER BY id ASC`,
        [householdId]
    );

    return res.rows.map(r => ({
        id: r.id,
        householdId: r.household_id,
        notificationType: r.notification_type,
        name: r.name,
        titleTemplate: r.title_template,
        bodyTemplate: r.body_template,
        defaultRecipientMode: r.default_recipient_mode,
        updatedBy: r.updated_by,
        updatedAt: r.updated_at
    }));
}

async function updateTemplate(householdId, notificationType, { name, titleTemplate, bodyTemplate, defaultRecipientMode }, actingUser) {
    if (!actingUser || actingUser.role !== 'ADMIN') {
        const err = new Error('Forbidden: Only administrators can update WhatsApp templates');
        err.status = 403;
        throw err;
    }

    if (!NOTIFICATION_TYPES.includes(notificationType)) {
        const err = new Error(`Unsupported notification type: ${notificationType}`);
        err.status = 400;
        throw err;
    }

    if (!bodyTemplate || String(bodyTemplate).trim().length === 0) {
        const err = new Error('Template message body cannot be empty');
        err.status = 400;
        throw err;
    }

    if (defaultRecipientMode && !RECIPIENT_MODES.includes(defaultRecipientMode)) {
        const err = new Error(`Invalid recipient mode: ${defaultRecipientMode}`);
        err.status = 400;
        throw err;
    }

    await ensureDefaultTemplates(householdId);

    const res = await db.query(
        `UPDATE whatsapp_templates
         SET name = COALESCE($1, name),
             title_template = COALESCE($2, title_template),
             body_template = $3,
             default_recipient_mode = COALESCE($4, default_recipient_mode),
             updated_by = $5,
             updated_at = CURRENT_TIMESTAMP
         WHERE household_id = $6 AND notification_type = $7
         RETURNING id, household_id, notification_type, name, title_template, body_template, default_recipient_mode, updated_by, updated_at`,
        [
            name ? String(name).trim() : null,
            titleTemplate !== undefined ? String(titleTemplate).trim() : null,
            String(bodyTemplate),
            defaultRecipientMode || null,
            actingUser.id,
            householdId,
            notificationType
        ]
    );

    const row = res.rows[0];
    return {
        id: row.id,
        householdId: row.household_id,
        notificationType: row.notification_type,
        name: row.name,
        titleTemplate: row.title_template,
        bodyTemplate: row.body_template,
        defaultRecipientMode: row.default_recipient_mode,
        updatedBy: row.updated_by,
        updatedAt: row.updated_at
    };
}

async function resetTemplate(householdId, notificationType, actingUser) {
    if (!NOTIFICATION_TYPES.includes(notificationType)) {
        const err = new Error(`Unsupported notification type: ${notificationType}`);
        err.status = 400;
        throw err;
    }
    const defaults = DEFAULT_TEMPLATES[notificationType];
    return updateTemplate(
        householdId,
        notificationType,
        {
            name: defaults.name,
            titleTemplate: defaults.titleTemplate,
            bodyTemplate: defaults.bodyTemplate,
            defaultRecipientMode: defaults.defaultRecipientMode
        },
        actingUser
    );
}

/**
 * Validates and resolves selected recipients against actual household members and group option.
 */
const PERSONAL_NOTIFICATION_TYPES = ['PAYMENT_RECEIVED', 'LEAVE_CREATED', 'LEAVE_UPDATED', 'LEAVE_CANCELLED'];

async function resolvePaymentOwnerId(householdId, relatedEntityType, relatedEntityId, client = db) {
    if (relatedEntityType !== 'PAYMENT' || !relatedEntityId) return null;
    const pid = parseInt(relatedEntityId, 10);
    if (isNaN(pid)) return null;
    const res = await client.query(
        `SELECT b.user_id
         FROM payments p
         JOIN bills b ON p.bill_id = b.id
         WHERE p.id = $1 AND b.household_id = $2`,
        [pid, householdId]
    );
    return res.rows[0]?.user_id || null;
}

async function resolveRecipients(
    householdId,
    { recipientMode, recipientUserIds = [], includeGroup = false, notificationType = null, relatedEntityType = null, relatedEntityId = null },
    client = db
) {
    if (!RECIPIENT_MODES.includes(recipientMode)) {
        const err = new Error(`Invalid recipient mode: ${recipientMode}`);
        err.status = 400;
        throw err;
    }

    const members = await getMemberWhatsAppContacts(householdId, client);
    const memberMap = new Map(members.map(m => [m.userId, m]));
    const isPersonalType = PERSONAL_NOTIFICATION_TYPES.includes(notificationType);

    if (isPersonalType && (recipientMode === 'GROUP' || recipientMode === 'GROUP_AND_INDIVIDUALS')) {
        const err = new Error(`Personal notification type ${notificationType} cannot target common group.`);
        err.status = 400;
        throw err;
    }

    let finalIncludeGroup = false;
    let targetIds = [];

    if (recipientMode === 'GROUP') {
        finalIncludeGroup = true;
        targetIds = [];
    } else if (recipientMode === 'ALL') {
        finalIncludeGroup = false;
        targetIds = members.filter(m => m.isActive).map(m => m.userId);
    } else if (recipientMode === 'GROUP_AND_INDIVIDUALS') {
        finalIncludeGroup = true;
        targetIds = Array.isArray(recipientUserIds) ? recipientUserIds : [];
        if (targetIds.length === 0) {
            targetIds = members.filter(m => m.isActive).map(m => m.userId);
        }
    } else if (recipientMode === 'INDIVIDUAL') {
        // Strictly ignore conflicting includeGroup flags and require exactly 1 active member
        finalIncludeGroup = false;
        targetIds = Array.isArray(recipientUserIds) ? recipientUserIds : [];
    } else {
        // MULTIPLE: explicitly selected members only, never includeGroup
        finalIncludeGroup = false;
        targetIds = Array.isArray(recipientUserIds) ? recipientUserIds : [];
    }

    const uniqueIds = Array.from(new Set(targetIds.filter(Boolean)));
    if (recipientMode === 'INDIVIDUAL' && uniqueIds.length !== 1) {
        const err = new Error('INDIVIDUAL recipient mode requires exactly one active household member.');
        err.status = 400;
        throw err;
    }

    // Payment receipt privacy: restrict to the actual payment owner
    if (notificationType === 'PAYMENT_RECEIVED') {
        const paymentOwnerId = await resolvePaymentOwnerId(householdId, relatedEntityType, relatedEntityId, client);
        if (paymentOwnerId) {
            if (uniqueIds.length !== 1 || uniqueIds[0] !== paymentOwnerId) {
                const err = new Error('Payment receipt notifications can only be sent to the actual payment owner.');
                err.status = 403;
                throw err;
            }
        }
    }

    const selectedRecipients = [];
    for (const uId of uniqueIds) {
        const member = memberMap.get(uId);
        if (!member) {
            const err = new Error(`Recipient '${uId}' is not a valid member of this household.`);
            err.status = 400;
            throw err;
        }
        if (!member.isActive) {
            const err = new Error(`Recipient '${member.name}' is inactive and cannot receive notifications.`);
            err.status = 400;
            throw err;
        }
        selectedRecipients.push({
            userId: member.userId,
            name: member.name,
            hasPhone: member.hasPhone
        });
    }

    if (!finalIncludeGroup && selectedRecipients.length === 0) {
        const err = new Error('Please select at least one recipient (member or common WhatsApp group).');
        err.status = 400;
        throw err;
    }

    return {
        recipientMode,
        includeGroup: finalIncludeGroup,
        selectedRecipients
    };
}

/**
 * Builds Click-to-Chat launch actions for a notification without claiming delivery.
 */
async function buildClickToChatActions(householdId, notificationRow, client = db) {
    const groupSettings = await getGroupSettings(householdId, client);
    const members = await getMemberWhatsAppContacts(householdId, client);
    const memberMap = new Map(members.map(m => [m.userId, m]));

    const selected = Array.isArray(notificationRow.selected_recipients) ? notificationRow.selected_recipients : [];
    const message = notificationRow.message_content || '';

    const individualActions = selected.map(rec => {
        const member = memberMap.get(rec.userId);
        const name = member?.name || rec.name || rec.userId;
        const phone = member?.whatsappPhone || null;

        // Personalize {member_name} if admin kept placeholder for multi-individual broadcast
        const personalized = message.includes('{member_name}')
            ? message.replace(/\{member_name\}/g, name)
            : message;
        const unresolved = extractPlaceholders(personalized);

        if (!phone) {
            return {
                userId: rec.userId,
                name,
                hasPhone: false,
                maskedPhone: null,
                waUrl: null,
                unresolvedPlaceholders: unresolved,
                warning: `WhatsApp number not configured for ${name}.`
            };
        }

        return {
            userId: rec.userId,
            name,
            hasPhone: true,
            phone,
            waUrl: buildWhatsAppClickToChatUrl(phone, personalized),
            renderedMessage: personalized,
            unresolvedPlaceholders: unresolved,
            warning: unresolved.length > 0 ? `Unresolved placeholders: ${unresolved.join(', ')}` : null
        };
    });

    const groupUnresolved = extractPlaceholders(message);
    const groupAction = notificationRow.include_group
        ? {
            enabled: true,
            configured: groupSettings.isConfigured,
            groupName: groupSettings.groupName,
            groupLink: groupSettings.groupLink,
            copyText: message,
            unresolvedPlaceholders: groupUnresolved,
            warning: !groupSettings.isConfigured
                ? 'Common WhatsApp group link is not configured. Configure it in Group Settings or copy the message manually.'
                : (groupUnresolved.length > 0 ? `Unresolved placeholders: ${groupUnresolved.join(', ')}` : null)
        }
        : null;

    return {
        individualActions,
        groupAction,
        unresolvedPlaceholders: extractPlaceholders(message)
    };
}

async function getSourceRecordsForComposer(householdId, client = db) {
    const [paymentsRes, unavailRes, leavesRes] = await Promise.all([
        client.query(
            `SELECT p.id, p.bill_id, p.amount_paise, p.created_at,
                    b.user_id, b.billing_month,
                    TO_CHAR(b.period_start, 'YYYY-MM-DD') as period_start,
                    TO_CHAR(b.period_end, 'YYYY-MM-DD') as period_end,
                    u.name as member_name
             FROM payments p
             JOIN bills b ON p.bill_id = b.id
             JOIN users u ON b.user_id = u.id
             WHERE b.household_id = $1 AND p.status = 'VALID'
             ORDER BY p.created_at DESC, p.id DESC
             LIMIT 25`,
            [householdId]
        ),
        client.query(
            `SELECT id, TO_CHAR(declaration_date, 'YYYY-MM-DD') as declaration_date,
                    reason, status, COALESCE(affected_meals, 'all') as affected_meals,
                    revocation_reason, created_at, updated_at
             FROM mess_unavailability_declarations
             WHERE household_id = $1
             ORDER BY declaration_date DESC, id DESC
             LIMIT 25`,
            [householdId]
        ),
        client.query(
            `SELECT l.id, l.user_id, u.name as member_name,
                    TO_CHAR(l.start_date, 'YYYY-MM-DD') as start_date,
                    TO_CHAR(l.end_date, 'YYYY-MM-DD') as end_date,
                    l.reason, l.status, COALESCE(l.affected_meals, 'all') as affected_meals,
                    l.cancellation_reason, l.created_at, l.updated_at
             FROM member_leaves l
             JOIN users u ON l.user_id = u.id
             WHERE l.household_id = $1
             ORDER BY l.created_at DESC, l.id DESC
             LIMIT 25`,
            [householdId]
        )
    ]);

    return {
        payments: paymentsRes.rows.map(r => ({
            id: r.id,
            billId: r.bill_id,
            userId: r.user_id,
            memberName: r.member_name,
            amountPaise: r.amount_paise,
            amountRupees: formatAmountRupees(r.amount_paise),
            billingMonth: r.billing_month,
            periodStart: r.period_start,
            periodEnd: r.period_end,
            paymentDate: formatKolkataDate(r.created_at)
        })),
        messUnavailability: unavailRes.rows.map(r => ({
            id: r.id,
            declarationDate: r.declaration_date,
            reason: r.reason,
            status: r.status,
            affectedMeals: r.affected_meals,
            revocationReason: r.revocation_reason
        })),
        leaves: leavesRes.rows.map(r => ({
            id: r.id,
            userId: r.user_id,
            memberName: r.member_name,
            startDate: r.start_date,
            endDate: r.end_date,
            reason: r.reason,
            status: r.status,
            affectedMeals: r.affected_meals,
            cancellationReason: r.cancellation_reason
        }))
    };
}

/**
 * Loads DB data for a given notification type + optional relatedEntityId and renders template draft.
 */
async function composeFromDatabase(householdId, { notificationType, relatedEntityId, customValues = {} }) {
    if (!NOTIFICATION_TYPES.includes(notificationType)) {
        const err = new Error(`Unsupported notification type: ${notificationType}`);
        err.status = 400;
        throw err;
    }

    const templates = await getTemplates(householdId);
    const tpl = templates.find(t => t.notificationType === notificationType) || DEFAULT_TEMPLATES[notificationType];

    let values = { ...customValues };
    let relatedEntityType = null;
    let resolvedEntityId = relatedEntityId ? String(relatedEntityId) : null;
    let defaultRecipientMode = tpl.defaultRecipientMode || 'INDIVIDUAL';
    let defaultRecipientUserIds = [];
    let defaultIncludeGroup = defaultRecipientMode === 'GROUP' || defaultRecipientMode === 'GROUP_AND_INDIVIDUALS';

    if (notificationType === 'PAYMENT_RECEIVED' && resolvedEntityId) {
        const paymentEntityId = parsePositiveEntityId(resolvedEntityId, 'payment ID');
        const payRes = await db.query(
            `SELECT p.id, p.amount_paise, p.status, p.created_at, b.user_id, b.billing_month,
                    TO_CHAR(b.period_start, 'YYYY-MM-DD') as period_start,
                    TO_CHAR(b.period_end, 'YYYY-MM-DD') as period_end,
                    u.name as member_name
             FROM payments p
             JOIN bills b ON p.bill_id = b.id
             JOIN users u ON b.user_id = u.id
             WHERE b.household_id = $1 AND p.id = $2`,
            [householdId, paymentEntityId]
        );
        if (payRes.rows.length === 0) {
            const err = new Error('Valid payment record not found for notification');
            err.status = 404;
            throw err;
        }
        const p = payRes.rows[0];
        if (p.status !== 'VALID') {
            const err = new Error('Notifications can only be created for valid received payments');
            err.status = 400;
            throw err;
        }
        relatedEntityType = 'payment';
        defaultRecipientMode = 'INDIVIDUAL';
        defaultIncludeGroup = false;
        defaultRecipientUserIds = [p.user_id];
        const monthText = p.billing_month ? formatMonthDisplay(p.billing_month) : `${p.period_start} to ${p.period_end}`;
        values = {
            member_name: p.member_name,
            amount: formatAmountRupees(p.amount_paise),
            payment_date: formatKolkataDate(p.created_at),
            month: monthText,
            ...customValues
        };
    } else if ((notificationType === 'MESS_UNAVAILABLE' || notificationType === 'MESS_UNAVAILABLE_REVOKED') && resolvedEntityId) {
        const unavailEntityId = parsePositiveEntityId(resolvedEntityId, 'mess unavailability ID');
        const unavailRes = await db.query(
            `SELECT id, TO_CHAR(declaration_date, 'YYYY-MM-DD') as declaration_date,
                    reason, status, COALESCE(affected_meals, 'all') as affected_meals, revocation_reason
             FROM mess_unavailability_declarations
             WHERE household_id = $1 AND id = $2`,
            [householdId, unavailEntityId]
        );
        if (unavailRes.rows.length === 0) {
            const err = new Error('Mess unavailability record not found');
            err.status = 404;
            throw err;
        }
        const u = unavailRes.rows[0];
        relatedEntityType = 'mess_unavailability';
        defaultRecipientMode = 'GROUP';
        defaultIncludeGroup = true;
        const meals = normalizeAffectedMeals(u.affected_meals).displayLabel;
        values = {
            date: formatKolkataDate(u.declaration_date),
            meals,
            reason: notificationType === 'MESS_UNAVAILABLE_REVOKED' ? (u.revocation_reason || u.reason) : u.reason,
            ...customValues
        };
    } else if (['LEAVE_CREATED', 'LEAVE_UPDATED', 'LEAVE_CANCELLED'].includes(notificationType) && resolvedEntityId) {
        const leaveEntityId = parsePositiveEntityId(resolvedEntityId, 'leave ID');
        const leaveRes = await db.query(
            `SELECT l.id, l.user_id, u.name as member_name,
                    TO_CHAR(l.start_date, 'YYYY-MM-DD') as start_date,
                    TO_CHAR(l.end_date, 'YYYY-MM-DD') as end_date,
                    l.reason, COALESCE(l.affected_meals, 'all') as affected_meals, l.cancellation_reason
             FROM member_leaves l
             JOIN users u ON l.user_id = u.id
             WHERE l.household_id = $1 AND l.id = $2`,
            [householdId, leaveEntityId]
        );
        if (leaveRes.rows.length === 0) {
            const err = new Error('Leave record not found');
            err.status = 404;
            throw err;
        }
        const l = leaveRes.rows[0];
        relatedEntityType = 'member_leave';
        defaultRecipientMode = 'INDIVIDUAL';
        defaultIncludeGroup = false;
        defaultRecipientUserIds = [l.user_id];
        values = {
            member_name: l.member_name,
            start_date: formatKolkataDate(l.start_date),
            end_date: formatKolkataDate(l.end_date),
            meals: normalizeAffectedMeals(l.affected_meals).displayLabel,
            reason: notificationType === 'LEAVE_CANCELLED' ? (l.cancellation_reason || l.reason) : (l.reason || 'Scheduled Leave'),
            ...customValues
        };
    } else if (notificationType === 'CUSTOM_ANNOUNCEMENT') {
        values = {
            message: customValues.message || '',
            ...customValues
        };
    }

    const renderedBody = renderTemplate(tpl.bodyTemplate, values);
    const renderedTitle = renderTemplate(tpl.titleTemplate || tpl.name, values);

    return {
        notificationType,
        title: customValues.title || renderedTitle.text,
        messageContent: renderedBody.text,
        unresolvedPlaceholders: renderedBody.unresolvedPlaceholders,
        relatedEntityType,
        relatedEntityId: resolvedEntityId,
        defaultRecipientMode,
        defaultIncludeGroup,
        defaultRecipientUserIds,
        values
    };
}

async function createNotificationRecord(householdId, payload, actingUser, { allowExistingOnDuplicate = false } = {}) {
    const {
        notificationType,
        title,
        messageContent,
        relatedEntityType = null,
        relatedEntityId = null,
        eventKey = null,
        recipientMode = 'INDIVIDUAL',
        recipientUserIds = [],
        includeGroup = false,
        status = 'PREPARED',
        metadata = {}
    } = payload;

    if (!NOTIFICATION_TYPES.includes(notificationType)) {
        const err = new Error(`Unsupported notification type: ${notificationType}`);
        err.status = 400;
        throw err;
    }

    if (!messageContent || String(messageContent).trim().length === 0) {
        const err = new Error('Notification message content cannot be empty');
        err.status = 400;
        throw err;
    }

    if (!['DRAFT', 'PREPARED'].includes(status)) {
        const err = new Error('Initial notification status must be DRAFT or PREPARED');
        err.status = 400;
        throw err;
    }

    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');

        if (eventKey) {
            const dupRes = await client.query(
                `SELECT wn.*, u1.name as created_by_name, u2.name as manually_confirmed_by_name
                 FROM whatsapp_notifications wn
                 LEFT JOIN users u1 ON wn.created_by = u1.id
                 LEFT JOIN users u2 ON wn.manually_confirmed_by = u2.id
                 WHERE wn.household_id = $1 AND wn.event_key = $2 AND wn.status <> 'CANCELLED'
                 LIMIT 1`,
                [householdId, eventKey]
            );
            if (dupRes.rows.length > 0) {
                if (allowExistingOnDuplicate) {
                    const existing = mapNotificationRow(dupRes.rows[0]);
                    existing.actions = await buildClickToChatActions(householdId, dupRes.rows[0], client);
                    await client.query('COMMIT');
                    return { notification: existing, isDuplicate: true };
                }
                const err = new Error('A WhatsApp notification has already been prepared for this event.');
                err.status = 409;
                throw err;
            }
        }

        const resolved = await resolveRecipients(
            householdId,
            { recipientMode, recipientUserIds, includeGroup, notificationType, relatedEntityType, relatedEntityId },
            client
        );
        const unresolved = extractPlaceholders(messageContent);
        const enrichedMetadata = {
            ...metadata,
            unresolvedPlaceholders: unresolved
        };

        const insertRes = await client.query(
            `INSERT INTO whatsapp_notifications (
                household_id, notification_type, title, message_content,
                related_entity_type, related_entity_id, event_key,
                recipient_mode, include_group, selected_recipients,
                metadata, status, created_by
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             RETURNING *`,
            [
                householdId,
                notificationType,
                title ? String(title).trim() : DEFAULT_TEMPLATES[notificationType].name,
                String(messageContent),
                relatedEntityType,
                relatedEntityId ? String(relatedEntityId) : null,
                eventKey,
                resolved.recipientMode,
                resolved.includeGroup,
                JSON.stringify(resolved.selectedRecipients),
                JSON.stringify(enrichedMetadata),
                status,
                actingUser?.id || null
            ]
        );

        const row = insertRes.rows[0];

        if (actingUser?.id) {
            await client.query(
                `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, reason, details)
                 VALUES ($1, $2, $3, $4, $5, $6)`,
                [
                    actingUser.id,
                    'CREATE_WHATSAPP_NOTIFICATION',
                    'whatsapp_notification',
                    String(row.id),
                    `Prepared ${notificationType} WhatsApp notification`,
                    JSON.stringify({
                        notificationId: row.id,
                        notificationType,
                        recipientMode: resolved.recipientMode,
                        includeGroup: resolved.includeGroup,
                        recipientCount: resolved.selectedRecipients.length
                    })
                ]
            );
        }

        const actions = await buildClickToChatActions(householdId, row, client);
        await client.query('COMMIT');

        const mapped = mapNotificationRow(row);
        mapped.actions = actions;
        return { notification: mapped, isDuplicate: false };
    } catch (err) {
        await client.query('ROLLBACK');
        if (err.code === '23505') {
            const dupErr = new Error('Duplicate WhatsApp notification event prevented.');
            dupErr.status = 409;
            throw dupErr;
        }
        throw err;
    } finally {
        client.release();
    }
}

async function updateNotificationRecord(householdId, notificationId, updates, actingUser) {
    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');

        const existingRes = await client.query(
            `SELECT * FROM whatsapp_notifications WHERE id = $1 AND household_id = $2 FOR UPDATE`,
            [notificationId, householdId]
        );
        if (existingRes.rows.length === 0) {
            const err = new Error('WhatsApp notification not found');
            err.status = 404;
            throw err;
        }

        const current = existingRes.rows[0];
        if (current.status === 'CANCELLED') {
            const err = new Error('Cancelled notifications cannot be edited');
            err.status = 400;
            throw err;
        }

        const nextTitle = updates.title !== undefined ? String(updates.title).trim() : current.title;
        const nextMessage = updates.messageContent !== undefined ? String(updates.messageContent) : current.message_content;
        if (!nextMessage || nextMessage.trim().length === 0) {
            const err = new Error('Notification message content cannot be empty');
            err.status = 400;
            throw err;
        }

        let nextMode = current.recipient_mode;
        let nextIncludeGroup = current.include_group;
        let nextRecipients = current.selected_recipients;

        if (updates.recipientMode !== undefined || updates.recipientUserIds !== undefined || updates.includeGroup !== undefined) {
            const resolved = await resolveRecipients(
                householdId,
                {
                    recipientMode: updates.recipientMode || current.recipient_mode,
                    recipientUserIds: updates.recipientUserIds !== undefined
                        ? updates.recipientUserIds
                        : (Array.isArray(current.selected_recipients) ? current.selected_recipients.map(r => r.userId) : []),
                    includeGroup: updates.includeGroup !== undefined ? updates.includeGroup : current.include_group,
                    notificationType: current.notification_type,
                    relatedEntityType: current.related_entity_type,
                    relatedEntityId: current.related_entity_id
                },
                client
            );
            nextMode = resolved.recipientMode;
            nextIncludeGroup = resolved.includeGroup;
            nextRecipients = resolved.selectedRecipients;
        }

        let nextStatus;
        if (updates.status !== undefined) {
            if (!NOTIFICATION_STATUSES.includes(updates.status)) {
                const err = new Error(`Invalid notification status: ${updates.status}`);
                err.status = 400;
                throw err;
            }
            const allowedTargets = ALLOWED_UPDATE_STATUS_TRANSITIONS[current.status] || [];
            if (!allowedTargets.includes(updates.status)) {
                const err = new Error(`Invalid status transition from ${current.status} to ${updates.status}`);
                err.status = 400;
                throw err;
            }
            nextStatus = updates.status;
        } else {
            nextStatus = current.status === 'DRAFT' ? 'PREPARED' : current.status;
        }

        const nextMetadata = {
            ...(current.metadata || {}),
            unresolvedPlaceholders: extractPlaceholders(nextMessage)
        };

        const updateRes = await client.query(
            `UPDATE whatsapp_notifications
             SET title = $1,
                 message_content = $2,
                 recipient_mode = $3,
                 include_group = $4,
                 selected_recipients = $5,
                 metadata = $6,
                 status = $7,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $8 AND household_id = $9
             RETURNING *`,
            [
                nextTitle,
                nextMessage,
                nextMode,
                nextIncludeGroup,
                JSON.stringify(nextRecipients),
                JSON.stringify(nextMetadata),
                nextStatus,
                notificationId,
                householdId
            ]
        );

        const row = updateRes.rows[0];
        const actions = await buildClickToChatActions(householdId, row, client);
        await client.query('COMMIT');

        const mapped = mapNotificationRow(row);
        mapped.actions = actions;
        return mapped;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function recordWhatsAppOpened(householdId, notificationId, { targetType = 'INDIVIDUAL', targetUserId = null }, actingUser) {
    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');

        const existingRes = await client.query(
            `SELECT * FROM whatsapp_notifications WHERE id = $1 AND household_id = $2 FOR UPDATE`,
            [notificationId, householdId]
        );
        if (existingRes.rows.length === 0) {
            const err = new Error('WhatsApp notification not found');
            err.status = 404;
            throw err;
        }
        const current = existingRes.rows[0];
        if (current.status === 'CANCELLED') {
            const err = new Error('Cannot open WhatsApp for a cancelled notification');
            err.status = 400;
            throw err;
        }

        const openEvent = {
            targetType,
            targetUserId: targetUserId || null,
            openedAt: new Date().toISOString(),
            openedBy: actingUser.id
        };

        const updatedHistory = Array.isArray(current.opened_recipients)
            ? [...current.opened_recipients, openEvent]
            : [openEvent];

        const nextStatus = current.status === 'MANUALLY_CONFIRMED' ? 'MANUALLY_CONFIRMED' : 'WHATSAPP_OPENED';

        const updateRes = await client.query(
            `UPDATE whatsapp_notifications
             SET status = $1,
                 whatsapp_open_count = whatsapp_open_count + 1,
                 last_opened_at = CURRENT_TIMESTAMP,
                 opened_recipients = $2,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $3 AND household_id = $4
             RETURNING *`,
            [nextStatus, JSON.stringify(updatedHistory), notificationId, householdId]
        );

        await client.query(
            `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, reason, details)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
                actingUser.id,
                'OPEN_WHATSAPP_NOTIFICATION',
                'whatsapp_notification',
                String(notificationId),
                `Opened WhatsApp Click-to-Chat (${targetType})`,
                JSON.stringify(openEvent)
            ]
        );

        const row = updateRes.rows[0];
        const actions = await buildClickToChatActions(householdId, row, client);
        await client.query('COMMIT');

        const mapped = mapNotificationRow(row);
        mapped.actions = actions;
        return mapped;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function confirmManualSend(householdId, notificationId, { note = null }, actingUser) {
    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');

        const existingRes = await client.query(
            `SELECT * FROM whatsapp_notifications WHERE id = $1 AND household_id = $2 FOR UPDATE`,
            [notificationId, householdId]
        );
        if (existingRes.rows.length === 0) {
            const err = new Error('WhatsApp notification not found');
            err.status = 404;
            throw err;
        }
        const current = existingRes.rows[0];
        if (current.status === 'CANCELLED') {
            const err = new Error('Cannot confirm a cancelled notification');
            err.status = 400;
            throw err;
        }

        const updateRes = await client.query(
            `UPDATE whatsapp_notifications
             SET status = 'MANUALLY_CONFIRMED',
                 manually_confirmed_at = CURRENT_TIMESTAMP,
                 manually_confirmed_by = $1,
                 confirmation_note = $2,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $3 AND household_id = $4
             RETURNING *`,
            [actingUser.id, note ? String(note).trim() : null, notificationId, householdId]
        );

        await client.query(
            `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, reason, details)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
                actingUser.id,
                'CONFIRM_WHATSAPP_NOTIFICATION',
                'whatsapp_notification',
                String(notificationId),
                note ? String(note).trim() : 'Admin manually confirmed message sent via WhatsApp',
                JSON.stringify({ notificationId })
            ]
        );

        const row = updateRes.rows[0];
        const actions = await buildClickToChatActions(householdId, row, client);
        await client.query('COMMIT');

        const mapped = mapNotificationRow(row);
        mapped.actions = actions;
        return mapped;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function cancelNotification(householdId, notificationId, { reason = null }, actingUser) {
    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');

        const existingRes = await client.query(
            `SELECT * FROM whatsapp_notifications WHERE id = $1 AND household_id = $2 FOR UPDATE`,
            [notificationId, householdId]
        );
        if (existingRes.rows.length === 0) {
            const err = new Error('WhatsApp notification not found');
            err.status = 404;
            throw err;
        }

        const updateRes = await client.query(
            `UPDATE whatsapp_notifications
             SET status = 'CANCELLED',
                 confirmation_note = COALESCE($1, confirmation_note),
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $2 AND household_id = $3
             RETURNING *`,
            [reason ? String(reason).trim() : null, notificationId, householdId]
        );

        await client.query(
            `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, reason, details)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
                actingUser.id,
                'CANCEL_WHATSAPP_NOTIFICATION',
                'whatsapp_notification',
                String(notificationId),
                reason ? String(reason).trim() : 'Cancelled WhatsApp notification',
                JSON.stringify({ notificationId })
            ]
        );

        await client.query('COMMIT');
        return mapNotificationRow(updateRes.rows[0]);
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function getNotificationHistory(householdId, filters = {}) {
    const {
        search = '',
        type = '',
        status = '',
        dateFrom = '',
        dateTo = '',
        recipientUserId = '',
        limit = 50,
        offset = 0
    } = filters;

    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
    const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);

    let query = `
        SELECT wn.*, u1.name as created_by_name, u2.name as manually_confirmed_by_name
        FROM whatsapp_notifications wn
        LEFT JOIN users u1 ON wn.created_by = u1.id
        LEFT JOIN users u2 ON wn.manually_confirmed_by = u2.id
        WHERE wn.household_id = $1
    `;
    const params = [householdId];

    if (type && NOTIFICATION_TYPES.includes(type)) {
        params.push(type);
        query += ` AND wn.notification_type = $${params.length}`;
    }

    if (status && NOTIFICATION_STATUSES.includes(status)) {
        params.push(status);
        query += ` AND wn.status = $${params.length}`;
    }

    if (dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
        params.push(dateFrom);
        query += ` AND (wn.created_at AT TIME ZONE 'Asia/Kolkata')::date >= $${params.length}::date`;
    }

    if (dateTo && /^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
        params.push(dateTo);
        query += ` AND (wn.created_at AT TIME ZONE 'Asia/Kolkata')::date <= $${params.length}::date`;
    }

    if (recipientUserId) {
        if (recipientUserId === 'GROUP') {
            query += ` AND wn.include_group = TRUE`;
        } else {
            params.push(JSON.stringify([{ userId: recipientUserId }]));
            query += ` AND wn.selected_recipients @> $${params.length}::jsonb`;
        }
    }

    if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        const idx = params.length;
        query += ` AND (
            wn.title ILIKE $${idx}
            OR wn.message_content ILIKE $${idx}
            OR COALESCE(wn.related_entity_id, '') ILIKE $${idx}
            OR wn.selected_recipients::text ILIKE $${idx}
        )`;
    }

    query += ` ORDER BY wn.created_at DESC, wn.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    params.push(safeLimit, safeOffset);

    const res = await db.query(query, params);

    const notifications = await Promise.all(
        res.rows.map(async row => {
            const mapped = mapNotificationRow(row);
            mapped.actions = await buildClickToChatActions(householdId, row);
            return mapped;
        })
    );

    return notifications;
}

async function getNotificationById(householdId, notificationId) {
    const res = await db.query(
        `SELECT wn.*, u1.name as created_by_name, u2.name as manually_confirmed_by_name
         FROM whatsapp_notifications wn
         LEFT JOIN users u1 ON wn.created_by = u1.id
         LEFT JOIN users u2 ON wn.manually_confirmed_by = u2.id
         WHERE wn.household_id = $1 AND wn.id = $2`,
        [householdId, notificationId]
    );

    if (res.rows.length === 0) {
        const err = new Error('WhatsApp notification not found');
        err.status = 404;
        throw err;
    }

    const row = res.rows[0];
    const mapped = mapNotificationRow(row);
    mapped.actions = await buildClickToChatActions(householdId, row);
    return mapped;
}

async function getWhatsAppDashboardData(householdId) {
    const [members, groupSettings, templates, countsRes, recentNotifications, sources] = await Promise.all([
        getMemberWhatsAppContacts(householdId),
        getGroupSettings(householdId),
        getTemplates(householdId),
        db.query(
            `SELECT status, COUNT(*)::int as count
             FROM whatsapp_notifications
             WHERE household_id = $1
             GROUP BY status`,
            [householdId]
        ),
        getNotificationHistory(householdId, { limit: 15, offset: 0 }),
        getSourceRecordsForComposer(householdId)
    ]);

    const statusCounts = {
        DRAFT: 0,
        PREPARED: 0,
        WHATSAPP_OPENED: 0,
        MANUALLY_CONFIRMED: 0,
        CANCELLED: 0
    };
    let totalCount = 0;
    countsRes.rows.forEach(r => {
        statusCounts[r.status] = r.count;
        totalCount += r.count;
    });

    const missingPhoneMembers = members.filter(m => m.isActive && !m.hasPhone);

    return {
        stats: {
            total: totalCount,
            ...statusCounts,
            membersTotal: members.length,
            membersWithPhone: members.filter(m => m.hasPhone).length,
            membersMissingPhoneCount: missingPhoneMembers.length
        },
        members,
        groupSettings,
        templates,
        recentNotifications,
        sources
    };
}

/**
 * Automatic event preparation helpers (called post-commit by Payment, Mess Unavailability, and Leave flows).
 */
async function preparePaymentNotification(householdId, paymentId, actingUser) {
    const composed = await composeFromDatabase(householdId, {
        notificationType: 'PAYMENT_RECEIVED',
        relatedEntityId: paymentId
    });

    const { notification } = await createNotificationRecord(
        householdId,
        {
            notificationType: 'PAYMENT_RECEIVED',
            title: composed.title,
            messageContent: composed.messageContent,
            relatedEntityType: 'payment',
            relatedEntityId: String(paymentId),
            eventKey: `payment_${paymentId}`,
            recipientMode: composed.defaultRecipientMode,
            recipientUserIds: composed.defaultRecipientUserIds,
            includeGroup: composed.defaultIncludeGroup,
            status: 'PREPARED',
            metadata: { sourceValues: composed.values }
        },
        actingUser,
        { allowExistingOnDuplicate: true }
    );

    return notification;
}

async function prepareMessUnavailableNotification(householdId, declarationId, actingUser, { isRevoked = false } = {}) {
    const notificationType = isRevoked ? 'MESS_UNAVAILABLE_REVOKED' : 'MESS_UNAVAILABLE';
    const composed = await composeFromDatabase(householdId, {
        notificationType,
        relatedEntityId: declarationId
    });

    const eventKey = isRevoked
        ? `mess_unavail_revoked_${declarationId}`
        : `mess_unavail_${declarationId}`;

    const { notification } = await createNotificationRecord(
        householdId,
        {
            notificationType,
            title: composed.title,
            messageContent: composed.messageContent,
            relatedEntityType: 'mess_unavailability',
            relatedEntityId: String(declarationId),
            eventKey,
            recipientMode: composed.defaultRecipientMode,
            recipientUserIds: composed.defaultRecipientUserIds,
            includeGroup: composed.defaultIncludeGroup,
            status: 'PREPARED',
            metadata: { sourceValues: composed.values }
        },
        actingUser,
        { allowExistingOnDuplicate: true }
    );

    return notification;
}

async function prepareLeaveNotification(householdId, leaveId, eventType, actingUser, eventVersion = '') {
    if (!['LEAVE_CREATED', 'LEAVE_UPDATED', 'LEAVE_CANCELLED'].includes(eventType)) {
        const err = new Error(`Invalid leave notification eventType: ${eventType}`);
        err.status = 400;
        throw err;
    }

    const composed = await composeFromDatabase(householdId, {
        notificationType: eventType,
        relatedEntityId: leaveId
    });

    const suffix = eventVersion ? `_${eventVersion}` : '';
    const eventKey = `${eventType.toLowerCase()}_${leaveId}${suffix}`;

    const { notification } = await createNotificationRecord(
        householdId,
        {
            notificationType: eventType,
            title: composed.title,
            messageContent: composed.messageContent,
            relatedEntityType: 'member_leave',
            relatedEntityId: String(leaveId),
            eventKey,
            recipientMode: composed.defaultRecipientMode,
            recipientUserIds: composed.defaultRecipientUserIds,
            includeGroup: composed.defaultIncludeGroup,
            status: 'PREPARED',
            metadata: { sourceValues: composed.values }
        },
        actingUser,
        { allowExistingOnDuplicate: true }
    );

    return notification;
}

module.exports = {
    NOTIFICATION_TYPES,
    RECIPIENT_MODES,
    NOTIFICATION_STATUSES,
    DEFAULT_TEMPLATES,
    ensureDefaultTemplates,
    getMemberWhatsAppContacts,
    updateMemberWhatsAppPhone,
    getGroupSettings,
    updateGroupSettings,
    getTemplates,
    updateTemplate,
    resetTemplate,
    resolveRecipients,
    buildClickToChatActions,
    composeFromDatabase,
    createNotificationRecord,
    updateNotificationRecord,
    recordWhatsAppOpened,
    confirmManualSend,
    cancelNotification,
    getNotificationHistory,
    getNotificationById,
    getWhatsAppDashboardData,
    preparePaymentNotification,
    prepareMessUnavailableNotification,
    prepareLeaveNotification
};
