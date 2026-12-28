const billingScheduler = require('../services/billingScheduler');
const remindersService = require('../services/reminders');

function isAuthorizedCron(req) {
    const cronSecret = process.env.CRON_SECRET;
    const authHeader = req.headers.authorization;
    if (!cronSecret || typeof cronSecret !== 'string' || cronSecret.trim().length === 0) {
        return { ok: false, message: 'Unauthorized: Cron authentication is not configured' };
    }
    if (!authHeader || authHeader !== `Bearer ${cronSecret.trim()}`) {
        return { ok: false, message: 'Unauthorized: Invalid cron authorization token' };
    }
    return { ok: true };
}

/**
 * Handles Vercel Cron invocation for automatic billing check.
 * Protected by exact Authorization: Bearer <CRON_SECRET> header check.
 */
async function handleBillingCron(req, res, next) {
    try {
        const auth = isAuthorizedCron(req);
        if (!auth.ok) {
            return res.status(401).json({ error: { message: auth.message, status: 401 } });
        }

        const results = await billingScheduler.executeBillingAutomationCycle({ triggeredBy: 'vercel_cron' });

        return res.status(200).json({
            status: 'ok',
            message: 'Billing automation cycle completed successfully',
            results: results || []
        });
    } catch (err) {
        next(err);
    }
}

/**
 * Handles scheduled reminder notifications in Asia/Kolkata timezone.
 */
async function handleRemindersCron(req, res, next) {
    try {
        const auth = isAuthorizedCron(req);
        if (!auth.ok) {
            return res.status(401).json({ error: { message: auth.message, status: 401 } });
        }

        const slot = req.query.slot || req.body?.slot || null;
        const summary = await remindersService.executeScheduledReminders({ slot });

        return res.status(200).json({
            status: 'ok',
            ...summary
        });
    } catch (err) {
        next(err);
    }
}

module.exports = {
    handleBillingCron,
    handleRemindersCron
};
