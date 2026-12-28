const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const pantryService = require('../services/pantryService');

router.use(requireAuth);

router.get('/', async (req, res, next) => {
    try {
        const items = await pantryService.listPantry(req.user.householdId);
        res.status(200).json({ items });
    } catch (err) {
        next(err);
    }
});

router.post('/', async (req, res, next) => {
    try {
        const item = await pantryService.addOrUpdateItem({
            householdId: req.user.householdId,
            actorId: req.user.id,
            ...req.body
        });
        res.status(201).json({ item });
    } catch (err) {
        next(err);
    }
});

router.post('/:id/transaction', async (req, res, next) => {
    try {
        const pantryId = parseInt(req.params.id, 10);
        if (isNaN(pantryId)) return res.status(400).json({ error: { message: 'Invalid pantry ID', status: 400 } });
        const result = await pantryService.recordTransaction({
            householdId: req.user.householdId,
            actorId: req.user.id,
            pantryId,
            ...req.body
        });
        res.status(201).json(result);
    } catch (err) {
        next(err);
    }
});

router.get('/history', async (req, res, next) => {
    try {
        const pantryId = req.query.pantryId ? parseInt(req.query.pantryId, 10) : null;
        const history = await pantryService.getPantryHistory(req.user.householdId, pantryId);
        res.status(200).json({ history });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
