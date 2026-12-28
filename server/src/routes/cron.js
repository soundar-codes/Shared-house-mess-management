const express = require('express');
const router = express.Router();
const cronController = require('../controllers/cronController');

// GET /api/v1/cron/billing - Invoked daily by Vercel Cron
router.get('/billing', cronController.handleBillingCron);

// GET/POST /api/v1/cron/reminders - Invoked by scheduled reminder runner (Asia/Kolkata)
router.get('/reminders', cronController.handleRemindersCron);
router.post('/reminders', cronController.handleRemindersCron);

module.exports = router;
