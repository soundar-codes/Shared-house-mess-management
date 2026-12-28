const db = require('../utils/db');
const notificationService = require('./notificationService');

const VALID_CATEGORIES = [
    'Rent', 'Groceries', 'Electricity', 'Water', 'Gas',
    'Wi-Fi', 'Cleaning', 'Maintenance', 'Emergency', 'Other'
];

const UPI_REGEX = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/;

function computeShares({ totalAmountPaise, splitType, participantUserIds, customShares }) {
    const normalizedType = String(splitType || 'EQUAL').toUpperCase();
    if (normalizedType === 'CUSTOM') {
        if (!Array.isArray(customShares) || customShares.length === 0) {
            const err = new Error('customShares array is required for CUSTOM split');
            err.status = 400;
            throw err;
        }
        let sum = 0;
        const shares = customShares.map(item => {
            const amt = parseInt(item.shareAmountPaise, 10);
            if (!item.userId || isNaN(amt) || amt < 0) {
                const err = new Error('Each custom share must have a valid userId and non-negative integer shareAmountPaise');
                err.status = 400;
                throw err;
            }
            sum += amt;
            return { userId: item.userId, shareAmountPaise: amt };
        });
        if (sum !== totalAmountPaise) {
            const err = new Error(`Custom shares sum (${sum} paise) must equal totalAmountPaise (${totalAmountPaise} paise)`);
            err.status = 400;
            throw err;
        }
        return shares;
    }

    const uniqueParticipants = [...new Set((participantUserIds || []).filter(Boolean))];
    if (uniqueParticipants.length === 0) {
        const err = new Error('At least one participant is required');
        err.status = 400;
        throw err;
    }

    const count = uniqueParticipants.length;
    const base = Math.floor(totalAmountPaise / count);
    const remainder = totalAmountPaise % count;

    return uniqueParticipants.map((userId, idx) => ({
        userId,
        shareAmountPaise: base + (idx < remainder ? 1 : 0)
    }));
}

async function validateHouseholdUsers(client, householdId, userIds) {
    const unique = [...new Set(userIds.filter(Boolean))];
    if (unique.length === 0) return;
    const res = await client.query(
        `SELECT user_id FROM household_memberships WHERE household_id = $1 AND user_id = ANY($2::text[])`,
        [householdId, unique]
    );
    if (res.rowCount !== unique.length) {
        const err = new Error('One or more users do not belong to this household');
        err.status = 403;
        throw err;
    }
}

async function createExpense({
    householdId,
    actorId,
    title,
    description = '',
    category,
    totalAmountPaise,
    paidByUserId,
    splitType = 'EQUAL',
    participantUserIds = [],
    customShares = [],
    expenseDate = null,
    idempotencyKey = null
}) {
    if (!title || !String(title).trim()) {
        const err = new Error('Expense title is required');
        err.status = 400;
        throw err;
    }
    if (!VALID_CATEGORIES.includes(category)) {
        const err = new Error(`Invalid category. Must be one of: ${VALID_CATEGORIES.join(', ')}`);
        err.status = 400;
        throw err;
    }
    const amountInt = parseInt(totalAmountPaise, 10);
    if (isNaN(amountInt) || amountInt <= 0) {
        const err = new Error('totalAmountPaise must be a positive integer');
        err.status = 400;
        throw err;
    }
    if (!paidByUserId) {
        const err = new Error('paidByUserId is required');
        err.status = 400;
        throw err;
    }

    const shares = computeShares({
        totalAmountPaise: amountInt,
        splitType,
        participantUserIds,
        customShares
    });

    const client = await db.pool.connect();
    let createdExpense;
    try {
        await client.query('BEGIN');

        await validateHouseholdUsers(client, householdId, [paidByUserId, ...shares.map(s => s.userId)]);

        if (idempotencyKey) {
            const existing = await client.query(
                `SELECT id FROM shared_expenses WHERE household_id = $1 AND idempotency_key = $2 AND status = 'ACTIVE'`,
                [householdId, idempotencyKey]
            );
            if (existing.rowCount > 0) {
                await client.query('ROLLBACK');
                return getExpenseDetails(householdId, existing.rows[0].id);
            }
        }

        const expRes = await client.query(
            `INSERT INTO shared_expenses (
                household_id, title, description, category, total_amount_paise,
                paid_by_user_id, split_type, expense_date, idempotency_key, created_by
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8::date, CURRENT_DATE), $9, $10)
             RETURNING *`,
            [
                householdId,
                String(title).trim(),
                description ? String(description).trim() : '',
                category,
                amountInt,
                paidByUserId,
                String(splitType || 'EQUAL').toUpperCase(),
                expenseDate || null,
                idempotencyKey || null,
                actorId
            ]
        );
        createdExpense = expRes.rows[0];

        for (const s of shares) {
            const isPayer = s.userId === paidByUserId;
            await client.query(
                `INSERT INTO expense_shares (
                    expense_id, user_id, share_amount_paise, paid_amount_paise, payment_status, confirmed_by, confirmed_at
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [
                    createdExpense.id,
                    s.userId,
                    s.shareAmountPaise,
                    isPayer ? s.shareAmountPaise : 0,
                    isPayer ? 'PAID' : 'PENDING',
                    isPayer ? actorId : null,
                    isPayer ? new Date() : null
                ]
            );
        }

        await client.query(
            `INSERT INTO expense_audit_history (expense_id, actor_id, action, new_data)
             VALUES ($1, $2, 'CREATED', $3)`,
            [createdExpense.id, actorId, JSON.stringify({ title: createdExpense.title, totalAmountPaise: amountInt, category, shares })]
        );

        await client.query(
            `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, details)
             VALUES ($1, 'EXPENSE_CREATED', 'shared_expenses', $2, $3)`,
            [actorId, String(createdExpense.id), JSON.stringify({ title: createdExpense.title, totalAmountPaise: amountInt, category })]
        );

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    // Send individual contribution notifications outside transaction
    await notificationService.sendSharedExpenseNotifications({
        householdId,
        expenseId: createdExpense.id,
        expenseTitle: createdExpense.title,
        category: createdExpense.category,
        shares,
        paidByUserId,
        senderId: actorId
    });

    return getExpenseDetails(householdId, createdExpense.id);
}

async function updateExpense({
    householdId,
    expenseId,
    actorId,
    actorRole,
    title,
    description,
    category,
    totalAmountPaise,
    paidByUserId,
    splitType,
    participantUserIds,
    customShares,
    expenseDate,
    reason = 'Updated expense'
}) {
    const existing = await getExpenseDetails(householdId, expenseId);
    if (!existing) {
        const err = new Error('Expense not found');
        err.status = 404;
        throw err;
    }
    if (existing.status === 'REVERSED') {
        const err = new Error('Cannot edit a reversed expense');
        err.status = 400;
        throw err;
    }
    if (actorRole !== 'ADMIN' && existing.createdBy !== actorId && existing.paidByUserId !== actorId) {
        const err = new Error('Only the creator, payer, or an admin can edit this expense');
        err.status = 403;
        throw err;
    }

    const nextTitle = title !== undefined ? String(title).trim() : existing.title;
    const nextDesc = description !== undefined ? String(description).trim() : existing.description;
    const nextCat = category !== undefined ? category : existing.category;
    const nextAmount = totalAmountPaise !== undefined ? parseInt(totalAmountPaise, 10) : existing.totalAmountPaise;
    const nextPayer = paidByUserId !== undefined ? paidByUserId : existing.paidByUserId;
    const nextSplit = splitType !== undefined ? String(splitType).toUpperCase() : existing.splitType;
    const nextDate = expenseDate !== undefined ? expenseDate : existing.expenseDate;

    if (!VALID_CATEGORIES.includes(nextCat)) {
        const err = new Error('Invalid expense category');
        err.status = 400;
        throw err;
    }
    if (isNaN(nextAmount) || nextAmount <= 0) {
        const err = new Error('totalAmountPaise must be a positive integer');
        err.status = 400;
        throw err;
    }

    const nextParticipants = participantUserIds || existing.shares.map(s => s.userId);
    const shares = computeShares({
        totalAmountPaise: nextAmount,
        splitType: nextSplit,
        participantUserIds: nextParticipants,
        customShares
    });

    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');
        await validateHouseholdUsers(client, householdId, [nextPayer, ...shares.map(s => s.userId)]);

        await client.query(
            `UPDATE shared_expenses
             SET title = $1, description = $2, category = $3, total_amount_paise = $4,
                 paid_by_user_id = $5, split_type = $6, expense_date = $7::date, updated_at = CURRENT_TIMESTAMP
             WHERE id = $8 AND household_id = $9`,
            [nextTitle, nextDesc, nextCat, nextAmount, nextPayer, nextSplit, nextDate, expenseId, householdId]
        );

        await client.query(`DELETE FROM expense_shares WHERE expense_id = $1`, [expenseId]);
        for (const s of shares) {
            const isPayer = s.userId === nextPayer;
            await client.query(
                `INSERT INTO expense_shares (expense_id, user_id, share_amount_paise, paid_amount_paise, payment_status)
                 VALUES ($1, $2, $3, $4, $5)`,
                [expenseId, s.userId, s.shareAmountPaise, isPayer ? s.shareAmountPaise : 0, isPayer ? 'PAID' : 'PENDING']
            );
        }

        await client.query(
            `INSERT INTO expense_audit_history (expense_id, actor_id, action, previous_data, new_data, reason)
             VALUES ($1, $2, 'UPDATED', $3, $4, $5)`,
            [
                expenseId,
                actorId,
                JSON.stringify({ title: existing.title, totalAmountPaise: existing.totalAmountPaise, category: existing.category }),
                JSON.stringify({ title: nextTitle, totalAmountPaise: nextAmount, category: nextCat, shares }),
                reason
            ]
        );

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    return getExpenseDetails(householdId, expenseId);
}

async function reverseExpense({ householdId, expenseId, actorId, actorRole, reason = 'Reversed expense' }) {
    const existing = await getExpenseDetails(householdId, expenseId);
    if (!existing) {
        const err = new Error('Expense not found');
        err.status = 404;
        throw err;
    }
    if (actorRole !== 'ADMIN' && existing.createdBy !== actorId) {
        const err = new Error('Only an admin or creator can reverse this expense');
        err.status = 403;
        throw err;
    }
    if (existing.status === 'REVERSED') {
        return existing;
    }

    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(
            `UPDATE shared_expenses SET status = 'REVERSED', updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND household_id = $2`,
            [expenseId, householdId]
        );
        await client.query(
            `UPDATE expense_shares SET payment_status = 'WAIVED', updated_at = CURRENT_TIMESTAMP WHERE expense_id = $1`,
            [expenseId]
        );
        await client.query(
            `INSERT INTO expense_audit_history (expense_id, actor_id, action, previous_data, reason)
             VALUES ($1, $2, 'REVERSED', $3, $4)`,
            [expenseId, actorId, JSON.stringify({ status: existing.status, totalAmountPaise: existing.totalAmountPaise }), reason]
        );
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    return getExpenseDetails(householdId, expenseId);
}

async function listExpenses(householdId, { month = null, category = null } = {}) {
    let queryText = `
        SELECT se.*, u.name AS paid_by_name
        FROM shared_expenses se
        JOIN users u ON u.id = se.paid_by_user_id
        WHERE se.household_id = $1
    `;
    const params = [householdId];

    if (month && /^\d{4}-\d{2}$/.test(month)) {
        params.push(month);
        queryText += ` AND TO_CHAR(se.expense_date, 'YYYY-MM') = $${params.length}`;
    }
    if (category && VALID_CATEGORIES.includes(category)) {
        params.push(category);
        queryText += ` AND se.category = $${params.length}`;
    }

    queryText += ` ORDER BY se.expense_date DESC, se.id DESC`;
    const expRes = await db.query(queryText, params);
    if (expRes.rowCount === 0) return [];

    const expIds = expRes.rows.map(r => r.id);
    const sharesRes = await db.query(
        `SELECT es.*, u.name AS user_name
         FROM expense_shares es
         JOIN users u ON u.id = es.user_id
         WHERE es.expense_id = ANY($1::int[])
         ORDER BY es.id ASC`,
        [expIds]
    );

    const sharesByExp = new Map();
    for (const s of sharesRes.rows) {
        if (!sharesByExp.has(s.expense_id)) sharesByExp.set(s.expense_id, []);
        sharesByExp.get(s.expense_id).push({
            id: s.id,
            expenseId: s.expense_id,
            userId: s.user_id,
            userName: s.user_name,
            shareAmountPaise: s.share_amount_paise,
            paidAmountPaise: s.paid_amount_paise,
            paymentStatus: s.payment_status,
            paymentReference: s.payment_reference,
            paymentSubmittedAt: s.payment_submitted_at,
            confirmedAt: s.confirmed_at,
            rejectionReason: s.rejection_reason
        });
    }

    return expRes.rows.map(r => ({
        id: r.id,
        householdId: r.household_id,
        title: r.title,
        description: r.description,
        category: r.category,
        totalAmountPaise: r.total_amount_paise,
        paidByUserId: r.paid_by_user_id,
        paidByName: r.paid_by_name,
        splitType: r.split_type,
        expenseDate: r.expense_date instanceof Date ? r.expense_date.toISOString().slice(0, 10) : String(r.expense_date).slice(0, 10),
        status: r.status,
        createdBy: r.created_by,
        createdAt: r.created_at,
        shares: sharesByExp.get(r.id) || []
    }));
}

async function getExpenseDetails(householdId, expenseId) {
    const expRes = await db.query(
        `SELECT se.*, u.name AS paid_by_name
         FROM shared_expenses se
         JOIN users u ON u.id = se.paid_by_user_id
         WHERE se.id = $1 AND se.household_id = $2`,
        [expenseId, householdId]
    );
    if (expRes.rowCount === 0) return null;
    const r = expRes.rows[0];

    const [sharesRes, auditRes] = await Promise.all([
        db.query(
            `SELECT es.*, u.name AS user_name
             FROM expense_shares es
             JOIN users u ON u.id = es.user_id
             WHERE es.expense_id = $1
             ORDER BY es.id ASC`,
            [expenseId]
        ),
        db.query(
            `SELECT eah.*, u.name AS actor_name
             FROM expense_audit_history eah
             LEFT JOIN users u ON u.id = eah.actor_id
             WHERE eah.expense_id = $1
             ORDER BY eah.created_at DESC, eah.id DESC`,
            [expenseId]
        )
    ]);

    return {
        id: r.id,
        householdId: r.household_id,
        title: r.title,
        description: r.description,
        category: r.category,
        totalAmountPaise: r.total_amount_paise,
        paidByUserId: r.paid_by_user_id,
        paidByName: r.paid_by_name,
        splitType: r.split_type,
        expenseDate: r.expense_date instanceof Date ? r.expense_date.toISOString().slice(0, 10) : String(r.expense_date).slice(0, 10),
        status: r.status,
        createdBy: r.created_by,
        createdAt: r.created_at,
        shares: sharesRes.rows.map(s => ({
            id: s.id,
            expenseId: s.expense_id,
            userId: s.user_id,
            userName: s.user_name,
            shareAmountPaise: s.share_amount_paise,
            paidAmountPaise: s.paid_amount_paise,
            paymentStatus: s.payment_status,
            paymentReference: s.payment_reference,
            paymentSubmittedAt: s.payment_submitted_at,
            confirmedAt: s.confirmed_at,
            rejectionReason: s.rejection_reason
        })),
        auditHistory: auditRes.rows
    };
}

async function getSettlementSummary(householdId) {
    const res = await db.query(
        `SELECT es.user_id AS debtor_id, u1.name AS debtor_name,
                se.paid_by_user_id AS creditor_id, u2.name AS creditor_name,
                SUM(es.share_amount_paise - es.paid_amount_paise)::int AS owed_paise
         FROM expense_shares es
         JOIN shared_expenses se ON se.id = es.expense_id
         JOIN users u1 ON u1.id = es.user_id
         JOIN users u2 ON u2.id = se.paid_by_user_id
         WHERE se.household_id = $1
           AND se.status = 'ACTIVE'
           AND es.user_id <> se.paid_by_user_id
           AND es.payment_status IN ('PENDING', 'PENDING_VERIFICATION', 'REJECTED')
           AND es.share_amount_paise > es.paid_amount_paise
         GROUP BY es.user_id, u1.name, se.paid_by_user_id, u2.name`,
        [householdId]
    );
    return res.rows.map(r => ({
        debtorId: r.debtor_id,
        debtorName: r.debtor_name,
        creditorId: r.creditor_id,
        creditorName: r.creditor_name,
        owedPaise: r.owed_paise
    }));
}

// --- UPI Accounts & Payment Verification ---
async function upsertUpiAccount({ householdId, userId, upiId, payeeName }) {
    const cleanUpi = String(upiId || '').trim();
    if (!UPI_REGEX.test(cleanUpi)) {
        const err = new Error('Invalid UPI ID format (expected e.g. name@bank)');
        err.status = 400;
        throw err;
    }
    const cleanName = String(payeeName || '').trim();
    if (!cleanName) {
        const err = new Error('Payee name is required');
        err.status = 400;
        throw err;
    }

    const res = await db.query(
        `INSERT INTO upi_accounts (household_id, user_id, upi_id, payee_name, is_default, is_active)
         VALUES ($1, $2, $3, $4, TRUE, TRUE)
         ON CONFLICT (household_id, user_id, upi_id) DO UPDATE SET
            payee_name = EXCLUDED.payee_name,
            is_active = TRUE,
            updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [householdId, userId, cleanUpi, cleanName]
    );
    return res.rows[0];
}

async function listUpiAccounts(householdId) {
    const res = await db.query(
        `SELECT ua.*, u.name AS user_name
         FROM upi_accounts ua
         JOIN users u ON u.id = ua.user_id
         WHERE ua.household_id = $1 AND ua.is_active = TRUE
         ORDER BY ua.is_default DESC, ua.id DESC`,
        [householdId]
    );
    return res.rows.map(r => ({
        id: r.id,
        userId: r.user_id,
        userName: r.user_name,
        upiId: r.upi_id,
        payeeName: r.payee_name,
        isDefault: Boolean(r.is_default)
    }));
}

async function submitExpenseSharePayment({ householdId, payerUserId, shareId, paymentReference }) {
    if (!paymentReference || String(paymentReference).trim().length < 4) {
        const err = new Error('A valid UPI payment reference / UTR (min 4 characters) is required');
        err.status = 400;
        throw err;
    }

    const shareRes = await db.query(
        `SELECT es.*, se.household_id, se.title, se.paid_by_user_id, se.status AS expense_status, u.name AS payer_name
         FROM expense_shares es
         JOIN shared_expenses se ON se.id = es.expense_id
         JOIN users u ON u.id = es.user_id
         WHERE es.id = $1 AND se.household_id = $2`,
        [shareId, householdId]
    );
    if (shareRes.rowCount === 0) {
        const err = new Error('Expense share not found');
        err.status = 404;
        throw err;
    }
    const share = shareRes.rows[0];
    if (share.user_id !== payerUserId) {
        const err = new Error('You can only submit payment references for your own share');
        err.status = 403;
        throw err;
    }
    if (share.expense_status !== 'ACTIVE' || share.payment_status === 'PAID') {
        const err = new Error('This share cannot be paid');
        err.status = 400;
        throw err;
    }

    const cleanRef = String(paymentReference).trim().slice(0, 255);
    await db.query(
        `UPDATE expense_shares
         SET payment_status = 'PENDING_VERIFICATION',
             payment_reference = $1,
             payment_submitted_at = CURRENT_TIMESTAMP,
             rejection_reason = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $2`,
        [cleanRef, shareId]
    );

    await db.query(
        `INSERT INTO expense_audit_history (expense_id, actor_id, action, new_data)
         VALUES ($1, $2, 'PAYMENT_SUBMITTED', $3)`,
        [share.expense_id, payerUserId, JSON.stringify({ shareId, paymentReference: cleanRef })]
    );

    // Notify receiver (paid_by_user_id)
    const rupees = (share.share_amount_paise / 100).toFixed(2);
    await notificationService.sendPersonalNotification({
        userId: share.paid_by_user_id,
        householdId,
        title: 'Payment Verification Needed',
        message: `${share.payer_name} submitted a ₹${rupees} payment reference (${cleanRef}) for "${share.title}".`,
        category: 'PAYMENT',
        linkUrl: '/billing',
        deduplicationKey: `expense_pay_claim:${shareId}:${cleanRef}`
    });

    return getExpenseDetails(householdId, share.expense_id);
}

async function verifyExpenseSharePayment({ householdId, actorId, actorRole, shareId, action, rejectionReason = '' }) {
    const shareRes = await db.query(
        `SELECT es.*, se.household_id, se.title, se.paid_by_user_id
         FROM expense_shares es
         JOIN shared_expenses se ON se.id = es.expense_id
         WHERE es.id = $1 AND se.household_id = $2`,
        [shareId, householdId]
    );
    if (shareRes.rowCount === 0) {
        const err = new Error('Expense share not found');
        err.status = 404;
        throw err;
    }
    const share = shareRes.rows[0];
    if (actorRole !== 'ADMIN' && share.paid_by_user_id !== actorId) {
        const err = new Error('Only the receiver or admin can verify this payment');
        err.status = 403;
        throw err;
    }

    const normalizedAction = String(action || '').toUpperCase();
    if (!['CONFIRM', 'REJECT'].includes(normalizedAction)) {
        const err = new Error('Action must be CONFIRM or REJECT');
        err.status = 400;
        throw err;
    }

    const rupees = (share.share_amount_paise / 100).toFixed(2);

    if (normalizedAction === 'CONFIRM') {
        await db.query(
            `UPDATE expense_shares
             SET payment_status = 'PAID',
                 paid_amount_paise = share_amount_paise,
                 confirmed_by = $1,
                 confirmed_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $2`,
            [actorId, shareId]
        );
        await db.query(
            `INSERT INTO expense_audit_history (expense_id, actor_id, action, new_data)
             VALUES ($1, $2, 'PAYMENT_CONFIRMED', $3)`,
            [share.expense_id, actorId, JSON.stringify({ shareId })]
        );
        await notificationService.sendPersonalNotification({
            userId: share.user_id,
            householdId,
            title: 'Payment Confirmed',
            message: `Your payment of ₹${rupees} for "${share.title}" has been confirmed.`,
            category: 'PAYMENT',
            linkUrl: '/billing',
            deduplicationKey: `expense_pay_confirmed:${shareId}:${Date.now()}`
        });
    } else {
        await db.query(
            `UPDATE expense_shares
             SET payment_status = 'REJECTED',
                 rejection_reason = $1,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $2`,
            [rejectionReason || 'Payment could not be verified', shareId]
        );
        await db.query(
            `INSERT INTO expense_audit_history (expense_id, actor_id, action, reason)
             VALUES ($1, $2, 'PAYMENT_REJECTED', $3)`,
            [share.expense_id, actorId, rejectionReason || 'Rejected']
        );
        await notificationService.sendPersonalNotification({
            userId: share.user_id,
            householdId,
            title: 'Payment Rejected',
            message: `Your payment claim of ₹${rupees} for "${share.title}" was rejected: ${rejectionReason || 'Verification failed'}.`,
            category: 'PAYMENT',
            linkUrl: '/billing',
            deduplicationKey: `expense_pay_rejected:${shareId}:${Date.now()}`
        });
    }

    return getExpenseDetails(householdId, share.expense_id);
}

module.exports = {
    VALID_CATEGORIES,
    computeShares,
    createExpense,
    updateExpense,
    reverseExpense,
    listExpenses,
    getExpenseDetails,
    getSettlementSummary,
    upsertUpiAccount,
    listUpiAccounts,
    submitExpenseSharePayment,
    verifyExpenseSharePayment
};
