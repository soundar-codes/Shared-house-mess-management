const express = require('express');
const router = express.Router();
const whatsappController = require('../controllers/whatsappController');
const { requireAuth, requireRole } = require('../middleware/auth');

router.use(requireAuth);

// Member self-service WhatsApp consent & opt-out
router.get('/my-consent', whatsappController.getMyConsent);
router.put('/my-consent', whatsappController.updateMyConsent);

// All admin WhatsApp Automation & Notification Center routes require ADMIN role
router.use(requireRole('ADMIN'));

router.get('/automation', whatsappController.getAutomationDashboard);
router.put('/automation', whatsappController.updateAutomationSettings);
router.post('/automation/retry', whatsappController.retryAutomationDeliveries);

router.get('/dashboard', whatsappController.getDashboard);

// Member WhatsApp contact management
router.get('/members', whatsappController.getMembers);
router.patch('/members/:userId/phone', whatsappController.updateMemberPhone);

// Common WhatsApp group settings
router.get('/group', whatsappController.getGroupSettings);
router.put('/group', whatsappController.updateGroupSettings);

// Editable message templates
router.get('/templates', whatsappController.getTemplates);
router.put('/templates/:type', whatsappController.updateTemplate);
router.post('/templates/:type/reset', whatsappController.resetTemplate);

// Compose preview from DB + Notification CRUD & activity tracking
router.post('/compose', whatsappController.composeNotification);
router.get('/notifications', whatsappController.getNotifications);
router.post('/notifications', whatsappController.createNotification);
router.get('/notifications/:id', whatsappController.getNotificationById);
router.patch('/notifications/:id', whatsappController.updateNotification);
router.post('/notifications/:id/open', whatsappController.openWhatsApp);
router.post('/notifications/:id/confirm', whatsappController.confirmManualSend);
router.post('/notifications/:id/cancel', whatsappController.cancelNotification);

module.exports = router;
