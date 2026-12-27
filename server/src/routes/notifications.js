const express = require('express');
const router = express.Router();
const notificationController = require('../controllers/notificationController');
const { requireAuth, requireRole } = require('../middleware/auth');

router.use(requireAuth);

router.get('/', notificationController.getNotifications);
router.get('/unread-count', notificationController.getUnreadCount);
router.patch('/read-all', notificationController.markAllAsRead);
router.patch('/:id/read', notificationController.markAsRead);

router.get('/push/vapid-key', notificationController.getVapidKey);
router.get('/push/devices', notificationController.listDevices);
router.post('/push/subscribe', notificationController.subscribePush);
router.post('/push/unsubscribe', notificationController.unsubscribePush);
router.get('/push/status', notificationController.getPushStatus);

router.get('/preferences', notificationController.getPreferences);
router.put('/preferences', notificationController.updatePreferences);

router.post('/admin/send', requireRole('ADMIN'), notificationController.sendAdminNotification);

module.exports = router;
