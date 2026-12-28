const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const analyticsService = require('../services/analyticsService');

router.use(requireAuth);

router.get('/', async (req, res, next) => {
    try {
        const data = await analyticsService.getAnalyticsDashboard({
            householdId: req.user.householdId,
            userId: req.user.id,
            role: req.user.role,
            month: req.query.month || null
        });
        res.status(200).json(data);
    } catch (err) {
        next(err);
    }
});

router.get('/export/csv', async (req, res, next) => {
    try {
        const month = req.query.month || new Date().toISOString().slice(0, 7);
        const csv = await analyticsService.generateCsvReport({
            householdId: req.user.householdId,
            userId: req.user.id,
            role: req.user.role,
            month
        });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="shared-house-report-${month}.csv"`);
        res.status(200).send(csv);
    } catch (err) {
        next(err);
    }
});

router.get('/export/pdf', async (req, res, next) => {
    try {
        const month = req.query.month || new Date().toISOString().slice(0, 7);
        const pdfBuffer = await analyticsService.generatePdfReport({
            householdId: req.user.householdId,
            userId: req.user.id,
            role: req.user.role,
            month
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="shared-house-report-${month}.pdf"`);
        res.status(200).send(pdfBuffer);
    } catch (err) {
        next(err);
    }
});

module.exports = router;
