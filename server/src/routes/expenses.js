const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const expenseService = require('../services/expenseService');

router.use(requireAuth);

router.get('/', async (req, res, next) => {
    try {
        const expenses = await expenseService.listExpenses(req.user.householdId, {
            month: req.query.month || null,
            category: req.query.category || null
        });
        res.status(200).json({ expenses });
    } catch (err) {
        next(err);
    }
});

router.get('/settlements', async (req, res, next) => {
    try {
        const settlements = await expenseService.getSettlementSummary(req.user.householdId);
        res.status(200).json({ settlements });
    } catch (err) {
        next(err);
    }
});

router.get('/upi-accounts', async (req, res, next) => {
    try {
        const accounts = await expenseService.listUpiAccounts(req.user.householdId);
        res.status(200).json({ accounts });
    } catch (err) {
        next(err);
    }
});

router.post('/upi-accounts', async (req, res, next) => {
    try {
        const account = await expenseService.upsertUpiAccount({
            householdId: req.user.householdId,
            userId: req.user.id,
            upiId: req.body?.upiId,
            payeeName: req.body?.payeeName || req.user.name
        });
        res.status(201).json({ account });
    } catch (err) {
        next(err);
    }
});

router.get('/:id', async (req, res, next) => {
    try {
        const expenseId = parseInt(req.params.id, 10);
        if (isNaN(expenseId)) return res.status(400).json({ error: { message: 'Invalid expense ID', status: 400 } });
        const expense = await expenseService.getExpenseDetails(req.user.householdId, expenseId);
        if (!expense) return res.status(404).json({ error: { message: 'Expense not found', status: 404 } });
        res.status(200).json({ expense });
    } catch (err) {
        next(err);
    }
});

router.post('/', async (req, res, next) => {
    try {
        const expense = await expenseService.createExpense({
            householdId: req.user.householdId,
            actorId: req.user.id,
            ...req.body
        });
        res.status(201).json({ expense });
    } catch (err) {
        next(err);
    }
});

router.put('/:id', async (req, res, next) => {
    try {
        const expenseId = parseInt(req.params.id, 10);
        if (isNaN(expenseId)) return res.status(400).json({ error: { message: 'Invalid expense ID', status: 400 } });
        const expense = await expenseService.updateExpense({
            householdId: req.user.householdId,
            expenseId,
            actorId: req.user.id,
            actorRole: req.user.role,
            ...req.body
        });
        res.status(200).json({ expense });
    } catch (err) {
        next(err);
    }
});

router.post('/:id/reverse', async (req, res, next) => {
    try {
        const expenseId = parseInt(req.params.id, 10);
        if (isNaN(expenseId)) return res.status(400).json({ error: { message: 'Invalid expense ID', status: 400 } });
        const expense = await expenseService.reverseExpense({
            householdId: req.user.householdId,
            expenseId,
            actorId: req.user.id,
            actorRole: req.user.role,
            reason: req.body?.reason
        });
        res.status(200).json({ expense });
    } catch (err) {
        next(err);
    }
});

router.post('/shares/:shareId/pay', async (req, res, next) => {
    try {
        const shareId = parseInt(req.params.shareId, 10);
        if (isNaN(shareId)) return res.status(400).json({ error: { message: 'Invalid share ID', status: 400 } });
        const expense = await expenseService.submitExpenseSharePayment({
            householdId: req.user.householdId,
            payerUserId: req.user.id,
            shareId,
            paymentReference: req.body?.paymentReference
        });
        res.status(200).json({ expense });
    } catch (err) {
        next(err);
    }
});

router.post('/shares/:shareId/verify', async (req, res, next) => {
    try {
        const shareId = parseInt(req.params.shareId, 10);
        if (isNaN(shareId)) return res.status(400).json({ error: { message: 'Invalid share ID', status: 400 } });
        const expense = await expenseService.verifyExpenseSharePayment({
            householdId: req.user.householdId,
            actorId: req.user.id,
            actorRole: req.user.role,
            shareId,
            action: req.body?.action,
            rejectionReason: req.body?.rejectionReason
        });
        res.status(200).json({ expense });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
