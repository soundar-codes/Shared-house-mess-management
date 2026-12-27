const notificationService = require('../services/notificationService');
const webPushService = require('../services/webPush');

async function getNotifications(req, res, next) {
    try {
        const userId = req.user.id;
        const unreadOnly = req.query.unreadOnly === 'true';
        const scope = req.query.scope || null;
        const category = req.query.category || null;
        const limit = req.query.limit;
        const offset = req.query.offset;

        const notifications = await notificationService.getUserNotifications(userId, {
            unreadOnly,
            scope,
            category,
            limit,
            offset
        });

        res.status(200).json({ notifications });
    } catch (err) {
        next(err);
    }
}

async function getUnreadCount(req, res, next) {
    try {
        const userId = req.user.id;
        const count = await notificationService.getUnreadCount(userId);
        res.status(200).json({ unreadCount: count });
    } catch (err) {
        next(err);
    }
}

async function markAsRead(req, res, next) {
    try {
        const userId = req.user.id;
        const notificationId = parseInt(req.params.id, 10);

        if (isNaN(notificationId)) {
            return res.status(400).json({
                error: { message: 'Invalid notification ID', status: 400 }
            });
        }

        const updated = await notificationService.markAsRead(userId, notificationId);
        if (!updated) {
            return res.status(404).json({
                error: { message: 'Notification not found', status: 404 }
            });
        }

        res.status(200).json({ notification: updated });
    } catch (err) {
        next(err);
    }
}

async function markAllAsRead(req, res, next) {
    try {
        const userId = req.user.id;
        const updatedCount = await notificationService.markAllAsRead(userId);
        res.status(200).json({ updatedCount });
    } catch (err) {
        next(err);
    }
}

async function getVapidKey(req, res, next) {
    try {
        res.status(200).json(webPushService.getPublicVapidKey());
    } catch (err) {
        next(err);
    }
}

async function listDevices(req, res, next) {
    try {
        const devices = await webPushService.listUserDevices(req.user.id);
        res.status(200).json({ devices });
    } catch (err) {
        next(err);
    }
}

async function subscribePush(req, res, next) {
    try {
        const { subscription, deviceLabel } = req.body || {};
        const device = await webPushService.registerDevice({
            userId: req.user.id,
            householdId: req.user.householdId,
            subscription,
            deviceLabel,
            userAgent: req.headers['user-agent'] || null
        });
        res.status(201).json({
            device: {
                id: device.id,
                deviceLabel: device.device_label || 'Browser Device',
                isActive: Boolean(device.is_active),
                lastSeenAt: device.last_seen_at
            }
        });
    } catch (err) {
        next(err);
    }
}

async function unsubscribePush(req, res, next) {
    try {
        const { endpoint } = req.body || {};
        const deactivated = await webPushService.unregisterDevice(req.user.id, endpoint || null);
        res.status(200).json({ deactivated });
    } catch (err) {
        next(err);
    }
}

async function getPushStatus(req, res, next) {
    try {
        const stats = await webPushService.getPushDeliveryStats(req.user.id);
        res.status(200).json(stats);
    } catch (err) {
        next(err);
    }
}

async function getPreferences(req, res, next) {
    try {
        const preferences = await notificationService.getPreferences(req.user.id);
        res.status(200).json({ preferences });
    } catch (err) {
        next(err);
    }
}

async function updatePreferences(req, res, next) {
    try {
        const preferences = await notificationService.updatePreferences(req.user.id, req.body || {});
        res.status(200).json({ preferences });
    } catch (err) {
        next(err);
    }
}

async function sendAdminNotification(req, res, next) {
    try {
        const {
            mode,
            recipientUserIds,
            title,
            message,
            category,
            linkUrl,
            deduplicationKey
        } = req.body || {};

        if (!title || !String(title).trim() || !message || !String(message).trim()) {
            return res.status(400).json({
                error: { message: 'Title and message are required', status: 400 }
            });
        }

        const normalizedMode = String(mode || '').toUpperCase();
        if (!['INDIVIDUAL', 'SELECTED', 'EVERYONE', 'EMERGENCY'].includes(normalizedMode)) {
            return res.status(400).json({
                error: { message: 'Explicit recipient mode is required (INDIVIDUAL, SELECTED, EVERYONE, EMERGENCY)', status: 400 }
            });
        }

        const householdId = req.user.householdId;
        const senderId = req.user.id;
        const cleanTitle = String(title).trim().slice(0, 200);
        const cleanMessage = String(message).trim().slice(0, 2000);

        let result;
        if (normalizedMode === 'EVERYONE' || normalizedMode === 'EMERGENCY') {
            result = await notificationService.sendGroupNotification({
                householdId,
                title: cleanTitle,
                message: cleanMessage,
                category: category || (normalizedMode === 'EMERGENCY' ? 'EMERGENCY' : 'ANNOUNCEMENT'),
                linkUrl: linkUrl || '/notifications',
                deduplicationKeyPrefix: deduplicationKey || null,
                scope: normalizedMode === 'EMERGENCY' ? 'EMERGENCY' : 'GROUP',
                senderId
            });
        } else {
            const ids = Array.isArray(recipientUserIds) ? recipientUserIds : [];
            if (normalizedMode === 'INDIVIDUAL' && ids.length !== 1) {
                return res.status(400).json({
                    error: { message: 'INDIVIDUAL mode requires exactly 1 recipient', status: 400 }
                });
            }
            if (normalizedMode === 'SELECTED' && ids.length === 0) {
                return res.status(400).json({
                    error: { message: 'SELECTED mode requires at least 1 recipient', status: 400 }
                });
            }
            result = await notificationService.sendSelectedNotification({
                householdId,
                recipientUserIds: ids,
                title: cleanTitle,
                message: cleanMessage,
                category: category || 'ADMIN_MESSAGE',
                linkUrl: linkUrl || '/notifications',
                deduplicationKeyPrefix: deduplicationKey || null,
                scope: 'PERSONAL',
                senderId
            });
        }

        res.status(201).json({
            mode: normalizedMode,
            recipientCount: result.recipientCount,
            deliveredCount: result.deliveredCount
        });
    } catch (err) {
        next(err);
    }
}

module.exports = {
    getNotifications,
    getUnreadCount,
    markAsRead,
    markAllAsRead,
    getVapidKey,
    listDevices,
    subscribePush,
    unsubscribePush,
    getPushStatus,
    getPreferences,
    updatePreferences,
    sendAdminNotification
};
