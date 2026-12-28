const express = require('express');
const router = express.Router();
const { requireAuth, requireRole } = require('../middleware/auth');
const db = require('../utils/db');
const notificationService = require('../services/notificationService');

router.use(requireAuth);

router.get('/', async (req, res, next) => {
    try {
        const resDb = await db.query(
            `SELECT * FROM house_menus
             WHERE household_id = $1
             ORDER BY menu_date DESC
             LIMIT 30`,
            [req.user.householdId]
        );
        res.status(200).json({ menus: resDb.rows });
    } catch (err) {
        next(err);
    }
});

router.put('/:date', requireRole('ADMIN'), async (req, res, next) => {
    try {
        const menuDate = req.params.date;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(menuDate)) {
            return res.status(400).json({ error: { message: 'Invalid date format (YYYY-MM-DD)', status: 400 } });
        }
        const { breakfast = '', lunch = '', dinner = '', notes = '', publish = false } = req.body || {};
        const isPublished = Boolean(publish);

        const upRes = await db.query(
            `INSERT INTO house_menus (
                household_id, menu_date, breakfast, lunch, dinner, notes, is_published, published_at, published_by, created_by
             )
             VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (household_id, menu_date) DO UPDATE SET
                breakfast = EXCLUDED.breakfast,
                lunch = EXCLUDED.lunch,
                dinner = EXCLUDED.dinner,
                notes = EXCLUDED.notes,
                is_published = EXCLUDED.is_published,
                published_at = CASE WHEN EXCLUDED.is_published THEN COALESCE(house_menus.published_at, CURRENT_TIMESTAMP) ELSE house_menus.published_at END,
                published_by = CASE WHEN EXCLUDED.is_published THEN EXCLUDED.published_by ELSE house_menus.published_by END,
                updated_at = CURRENT_TIMESTAMP
             RETURNING *`,
            [
                req.user.householdId,
                menuDate,
                String(breakfast).trim(),
                String(lunch).trim(),
                String(dinner).trim(),
                String(notes).trim(),
                isPublished,
                isPublished ? new Date() : null,
                isPublished ? req.user.id : null,
                req.user.id
            ]
        );

        const menu = upRes.rows[0];
        if (isPublished) {
            const parts = [];
            if (menu.breakfast) parts.push(`Breakfast: ${menu.breakfast}`);
            if (menu.lunch) parts.push(`Lunch: ${menu.lunch}`);
            if (menu.dinner) parts.push(`Dinner: ${menu.dinner}`);

            await notificationService.sendGroupNotification({
                householdId: req.user.householdId,
                title: `Daily Menu Published (${menuDate})`,
                message: parts.join(' | ') || 'The household menu has been published.',
                category: 'MENU',
                linkUrl: '/food',
                deduplicationKeyPrefix: `menu_published:${menuDate}`,
                scope: 'GROUP',
                senderId: req.user.id
            });
        }

        res.status(200).json({ menu });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
