const db = require('../utils/db');
const notificationService = require('./notificationService');
const expenseService = require('./expenseService');

async function listPantry(householdId) {
    const res = await db.query(
        `SELECT * FROM pantry WHERE household_id = $1 ORDER BY item_name ASC`,
        [householdId]
    );
    return res.rows.map(r => ({
        id: r.id,
        householdId: r.household_id,
        itemName: r.item_name,
        category: r.category,
        unit: r.unit,
        quantity: Number(r.quantity),
        minThreshold: Number(r.min_threshold),
        isLowStock: Number(r.quantity) <= Number(r.min_threshold),
        lastUnitCostPaise: r.last_unit_cost_paise,
        updatedAt: r.updated_at
    }));
}

async function addOrUpdateItem({ householdId, actorId, itemName, category = 'Groceries', unit = 'kg', quantity = 0, minThreshold = 1, lastUnitCostPaise = 0 }) {
    const cleanName = String(itemName || '').trim();
    if (!cleanName) {
        const err = new Error('Item name is required');
        err.status = 400;
        throw err;
    }
    const qty = Number(quantity);
    const minT = Number(minThreshold);
    const cost = parseInt(lastUnitCostPaise || 0, 10);
    if (isNaN(qty) || qty < 0 || isNaN(minT) || minT < 0 || isNaN(cost) || cost < 0) {
        const err = new Error('Quantity, threshold, and cost must be non-negative');
        err.status = 400;
        throw err;
    }

    const res = await db.query(
        `INSERT INTO pantry (household_id, item_name, category, unit, quantity, min_threshold, last_unit_cost_paise, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (household_id, item_name) DO UPDATE SET
            category = EXCLUDED.category,
            unit = EXCLUDED.unit,
            quantity = EXCLUDED.quantity,
            min_threshold = EXCLUDED.min_threshold,
            last_unit_cost_paise = EXCLUDED.last_unit_cost_paise,
            updated_by = EXCLUDED.updated_by,
            updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [householdId, cleanName, category, unit, qty, minT, cost, actorId]
    );

    const item = res.rows[0];
    if (Number(item.quantity) <= Number(item.min_threshold)) {
        const today = new Date().toISOString().slice(0, 10);
        await notificationService.sendGroupNotification({
            householdId,
            title: `Low Grocery Stock: ${item.item_name}`,
            message: `${item.item_name} is running low (${item.quantity} ${item.unit} left, threshold: ${item.min_threshold} ${item.unit}).`,
            category: 'GROCERY',
            linkUrl: '/food',
            deduplicationKeyPrefix: `low_stock:${item.id}:${today}`,
            scope: 'GROUP',
            senderId: actorId
        });
    }

    return {
        id: item.id,
        householdId: item.household_id,
        itemName: item.item_name,
        category: item.category,
        unit: item.unit,
        quantity: Number(item.quantity),
        minThreshold: Number(item.min_threshold),
        isLowStock: Number(item.quantity) <= Number(item.min_threshold),
        lastUnitCostPaise: item.last_unit_cost_paise,
        updatedAt: item.updated_at
    };
}

async function recordTransaction({
    householdId,
    actorId,
    pantryId,
    transactionType,
    quantityDelta,
    costPaise = 0,
    notes = '',
    createSharedExpense = false,
    participantUserIds = []
}) {
    const type = String(transactionType || '').toUpperCase();
    if (!['PURCHASE', 'CONSUME', 'ADJUST'].includes(type)) {
        const err = new Error('transactionType must be PURCHASE, CONSUME, or ADJUST');
        err.status = 400;
        throw err;
    }

    const delta = Number(quantityDelta);
    if (isNaN(delta) || delta === 0) {
        const err = new Error('Non-zero quantityDelta is required');
        err.status = 400;
        throw err;
    }

    const itemRes = await db.query(
        `SELECT * FROM pantry WHERE id = $1 AND household_id = $2`,
        [pantryId, householdId]
    );
    if (itemRes.rowCount === 0) {
        const err = new Error('Grocery item not found');
        err.status = 404;
        throw err;
    }
    const item = itemRes.rows[0];
    const signedDelta = type === 'CONSUME' ? -Math.abs(delta) : (type === 'PURCHASE' ? Math.abs(delta) : delta);
    const nextQty = Math.max(0, Number(item.quantity) + signedDelta);

    let linkedExpenseId = null;
    if (createSharedExpense && type === 'PURCHASE' && parseInt(costPaise, 10) > 0) {
        let participants = participantUserIds;
        if (!participants || participants.length === 0) {
            const memRes = await db.query(`SELECT user_id FROM household_memberships WHERE household_id = $1`, [householdId]);
            participants = memRes.rows.map(r => r.user_id);
        }
        const exp = await expenseService.createExpense({
            householdId,
            actorId,
            title: `Grocery Restock: ${item.item_name}`,
            description: notes || `Purchased ${Math.abs(delta)} ${item.unit}`,
            category: 'Groceries',
            totalAmountPaise: parseInt(costPaise, 10),
            paidByUserId: actorId,
            splitType: 'EQUAL',
            participantUserIds: participants
        });
        linkedExpenseId = exp.id;
    }

    await db.query(
        `UPDATE pantry SET quantity = $1, updated_by = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3`,
        [nextQty, actorId, pantryId]
    );

    const txRes = await db.query(
        `INSERT INTO pantry_transactions (pantry_id, household_id, transaction_type, quantity_delta, cost_paise, expense_id, notes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [pantryId, householdId, type, signedDelta, parseInt(costPaise || 0, 10), linkedExpenseId, notes || '', actorId]
    );

    if (nextQty <= Number(item.min_threshold)) {
        const today = new Date().toISOString().slice(0, 10);
        await notificationService.sendGroupNotification({
            householdId,
            title: `Low Grocery Stock: ${item.item_name}`,
            message: `${item.item_name} is at ${nextQty} ${item.unit} (threshold: ${item.min_threshold} ${item.unit}).`,
            category: 'GROCERY',
            linkUrl: '/food',
            deduplicationKeyPrefix: `low_stock:${item.id}:${today}`,
            scope: 'GROUP',
            senderId: actorId
        });
    }

    return {
        transaction: txRes.rows[0],
        newQuantity: nextQty,
        linkedExpenseId
    };
}

async function getPantryHistory(householdId, pantryId = null) {
    let queryText = `
        SELECT pt.*, p.item_name, p.unit, u.name AS actor_name
        FROM pantry_transactions pt
        JOIN pantry p ON p.id = pt.pantry_id
        LEFT JOIN users u ON u.id = pt.created_by
        WHERE pt.household_id = $1
    `;
    const params = [householdId];
    if (pantryId) {
        params.push(pantryId);
        queryText += ` AND pt.pantry_id = $2`;
    }
    queryText += ` ORDER BY pt.created_at DESC, pt.id DESC LIMIT 100`;
    const res = await db.query(queryText, params);
    return res.rows;
}

module.exports = {
    listPantry,
    addOrUpdateItem,
    recordTransaction,
    getPantryHistory
};
