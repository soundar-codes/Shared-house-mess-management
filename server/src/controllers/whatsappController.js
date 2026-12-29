const whatsappService = require('../services/whatsappService');
const whatsappCloud = require('../services/whatsappCloud');
const smsService = require('../services/smsService');

async function getDashboard(req, res, next) {
    try {
        const { householdId } = req.user;
        const dashboard = await whatsappService.getWhatsAppDashboardData(householdId);
        res.status(200).json(dashboard);
    } catch (err) {
        next(err);
    }
}

async function getMembers(req, res, next) {
    try {
        const { householdId } = req.user;
        const members = await whatsappService.getMemberWhatsAppContacts(householdId);
        res.status(200).json({ members });
    } catch (err) {
        next(err);
    }
}

async function updateMemberPhone(req, res, next) {
    try {
        const { householdId } = req.user;
        const { userId } = req.params;
        const { whatsappPhone } = req.body;
        const member = await whatsappService.updateMemberWhatsAppPhone(householdId, userId, whatsappPhone, req.user);
        res.status(200).json({ member });
    } catch (err) {
        next(err);
    }
}

async function getGroupSettings(req, res, next) {
    try {
        const { householdId } = req.user;
        const groupSettings = await whatsappService.getGroupSettings(householdId);
        res.status(200).json({ groupSettings });
    } catch (err) {
        next(err);
    }
}

async function updateGroupSettings(req, res, next) {
    try {
        const { householdId } = req.user;
        const { groupName, groupLink } = req.body;
        const groupSettings = await whatsappService.updateGroupSettings(householdId, { groupName, groupLink }, req.user);
        res.status(200).json({ groupSettings });
    } catch (err) {
        next(err);
    }
}

async function getTemplates(req, res, next) {
    try {
        const { householdId } = req.user;
        const templates = await whatsappService.getTemplates(householdId);
        res.status(200).json({ templates });
    } catch (err) {
        next(err);
    }
}

async function updateTemplate(req, res, next) {
    try {
        const { householdId } = req.user;
        const { type } = req.params;
        const { name, titleTemplate, bodyTemplate, defaultRecipientMode } = req.body;
        const template = await whatsappService.updateTemplate(
            householdId,
            type,
            { name, titleTemplate, bodyTemplate, defaultRecipientMode },
            req.user
        );
        res.status(200).json({ template });
    } catch (err) {
        next(err);
    }
}

async function resetTemplate(req, res, next) {
    try {
        const { householdId } = req.user;
        const { type } = req.params;
        const template = await whatsappService.resetTemplate(householdId, type, req.user);
        res.status(200).json({ template });
    } catch (err) {
        next(err);
    }
}

async function composeNotification(req, res, next) {
    try {
        const { householdId } = req.user;
        const { notificationType, relatedEntityId, customValues } = req.body;
        const draft = await whatsappService.composeFromDatabase(householdId, {
            notificationType,
            relatedEntityId,
            customValues
        });
        res.status(200).json({ draft });
    } catch (err) {
        next(err);
    }
}

async function getNotifications(req, res, next) {
    try {
        const { householdId } = req.user;
        const { search, type, status, dateFrom, dateTo, recipientUserId, limit, offset } = req.query;
        const notifications = await whatsappService.getNotificationHistory(householdId, {
            search,
            type,
            status,
            dateFrom,
            dateTo,
            recipientUserId,
            limit,
            offset
        });
        res.status(200).json({ notifications });
    } catch (err) {
        next(err);
    }
}

async function createNotification(req, res, next) {
    try {
        const { householdId } = req.user;
        const result = await whatsappService.createNotificationRecord(householdId, req.body, req.user);
        res.status(201).json({ notification: result.notification });
    } catch (err) {
        next(err);
    }
}

async function getNotificationById(req, res, next) {
    try {
        const { householdId } = req.user;
        const notificationId = parseInt(req.params.id, 10);
        if (isNaN(notificationId)) {
            return res.status(400).json({ error: { message: 'Invalid notification ID', status: 400 } });
        }
        const notification = await whatsappService.getNotificationById(householdId, notificationId);
        res.status(200).json({ notification });
    } catch (err) {
        next(err);
    }
}

async function updateNotification(req, res, next) {
    try {
        const { householdId } = req.user;
        const notificationId = parseInt(req.params.id, 10);
        if (isNaN(notificationId)) {
            return res.status(400).json({ error: { message: 'Invalid notification ID', status: 400 } });
        }
        const notification = await whatsappService.updateNotificationRecord(householdId, notificationId, req.body, req.user);
        res.status(200).json({ notification });
    } catch (err) {
        next(err);
    }
}

async function openWhatsApp(req, res, next) {
    try {
        const { householdId } = req.user;
        const notificationId = parseInt(req.params.id, 10);
        if (isNaN(notificationId)) {
            return res.status(400).json({ error: { message: 'Invalid notification ID', status: 400 } });
        }
        const { targetType, targetUserId } = req.body || {};
        const notification = await whatsappService.recordWhatsAppOpened(
            householdId,
            notificationId,
            { targetType, targetUserId },
            req.user
        );
        res.status(200).json({ notification });
    } catch (err) {
        next(err);
    }
}

async function confirmManualSend(req, res, next) {
    try {
        const { householdId } = req.user;
        const notificationId = parseInt(req.params.id, 10);
        if (isNaN(notificationId)) {
            return res.status(400).json({ error: { message: 'Invalid notification ID', status: 400 } });
        }
        const { note } = req.body || {};
        const notification = await whatsappService.confirmManualSend(householdId, notificationId, { note }, req.user);
        res.status(200).json({ notification });
    } catch (err) {
        next(err);
    }
}

async function cancelNotification(req, res, next) {
    try {
        const { householdId } = req.user;
        const notificationId = parseInt(req.params.id, 10);
        if (isNaN(notificationId)) {
            return res.status(400).json({ error: { message: 'Invalid notification ID', status: 400 } });
        }
        const { reason } = req.body || {};
        const notification = await whatsappService.cancelNotification(householdId, notificationId, { reason }, req.user);
        res.status(200).json({ notification });
    } catch (err) {
        next(err);
    }
}

async function getMyConsent(req, res, next) {
    try {
        const consent = await whatsappCloud.getMemberConsent(req.user.id);
        res.status(200).json({ consent });
    } catch (err) {
        next(err);
    }
}

async function updateMyConsent(req, res, next) {
    try {
        const { consent, optedOut } = req.body || {};
        const updated = await whatsappCloud.updateMemberConsent(req.user.id, { consent, optedOut });
        res.status(200).json({ consent: updated });
    } catch (err) {
        next(err);
    }
}

async function getAutomationDashboard(req, res, next) {
    try {
        const dashboard = await whatsappCloud.getAutomationDashboard(req.user.householdId);
        res.status(200).json(dashboard);
    } catch (err) {
        next(err);
    }
}

async function updateAutomationSettings(req, res, next) {
    try {
        const settings = await whatsappCloud.updateAutomationSettings(req.user.householdId, req.user.id, req.body || {});
        res.status(200).json({ settings });
    } catch (err) {
        next(err);
    }
}

async function retryAutomationDeliveries(req, res, next) {
    try {
        const outcomes = await whatsappCloud.retryFailedWhatsApp();
        res.status(200).json({ retried: outcomes.length, outcomes });
    } catch (err) {
        next(err);
    }
}

async function getSmsDrafts(req, res, next) {
    try {
        const message = req.query.message || '';
        const drafts = await smsService.listSmsDraftsForHousehold(req.user.householdId, message);
        res.status(200).json({
            smsGatewayConfigured: smsService.isSmsGatewayConfigured(),
            drafts
        });
    } catch (err) {
        next(err);
    }
}

async function updateMySmsConsent(req, res, next) {
    try {
        const { smsConsent, smsOptedOut } = req.body || {};
        const updated = await smsService.updateMemberSmsConsent(req.user.householdId, req.user.id, {
            smsConsent,
            smsOptedOut
        });
        res.status(200).json({ smsConsent: updated });
    } catch (err) {
        next(err);
    }
}

async function retrySmsDeliveries(req, res, next) {
    try {
        const outcomes = await smsService.retryFailedSmsDeliveries(req.user.householdId);
        res.status(200).json({ retried: outcomes.length, outcomes });
    } catch (err) {
        next(err);
    }
}

module.exports = {
    getMyConsent,
    updateMyConsent,
    getAutomationDashboard,
    updateAutomationSettings,
    retryAutomationDeliveries,
    getSmsDrafts,
    updateMySmsConsent,
    retrySmsDeliveries,
    getDashboard,
    getMembers,
    updateMemberPhone,
    getGroupSettings,
    updateGroupSettings,
    getTemplates,
    updateTemplate,
    resetTemplate,
    composeNotification,
    getNotifications,
    createNotification,
    getNotificationById,
    updateNotification,
    openWhatsApp,
    confirmManualSend,
    cancelNotification
};
