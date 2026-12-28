const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const { requireAuth, requireRole } = require('../middleware/auth');
const db = require('../utils/db');

router.use(requireAuth);

// List members of the current user's household
router.get('/', async (req, res, next) => {
    try {
        const result = await db.query(
            `SELECT u.id, u.name, u.username, hm.role
             FROM household_memberships hm
             JOIN users u ON u.id = hm.user_id
             WHERE hm.household_id = $1
             ORDER BY u.name ASC`,
            [req.user.householdId]
        );
        res.status(200).json({ members: result.rows });
    } catch (err) {
        next(err);
    }
});

// All members can view household information
router.get('/info', adminController.getHouseholdInfo);

// Only administrators can edit/create household information
router.put('/info', requireRole('ADMIN'), adminController.updateHouseholdInfo);
router.patch('/info', requireRole('ADMIN'), adminController.updateHouseholdInfo);

module.exports = router;
