const request = require('supertest');
require('dotenv').config();
const app = require('../src/app');
const db = require('../src/utils/db');
const { createSession } = require('../src/services/authService');
const notificationService = require('../src/services/notificationService');
const whatsappCloud = require('../src/services/whatsappCloud');

describe('WhatsApp Automation & Multi-Channel Notification Engine', () => {
    let hhId;
    let adminSess, memberSess;
    const adminId = 'wa_auto_admin';
    const memberId = 'wa_auto_member';

    beforeAll(async () => {
        await db.query(`SELECT setval(pg_get_serial_sequence('households', 'id'), COALESCE((SELECT MAX(id) FROM households), 1))`);
        const h = await db.query(`INSERT INTO households (name) VALUES ('WA Auto Test House') RETURNING id`);
        hhId = h.rows[0].id;

        await db.query(
            `INSERT INTO users (id, name, username, whatsapp_phone, whatsapp_phone_verified) VALUES
             ($1, 'WA Auto Admin', 'wa_auto_admin', '+919876543210', TRUE),
             ($2, 'WA Auto Member', 'wa_auto_member', '+919876543211', TRUE)`,
            [adminId, memberId]
        );
        await db.query(
            `INSERT INTO household_memberships (household_id, user_id, role) VALUES
             ($1, $2, 'ADMIN'), ($1, $3, 'MEMBER')`,
            [hhId, adminId, memberId]
        );

        adminSess = (await createSession(adminId)).token;
        memberSess = (await createSession(memberId)).token;
    });

    afterAll(async () => {
        delete process.env.WHATSAPP_CLOUD_API_TOKEN;
        delete process.env.WHATSAPP_PHONE_NUMBER_ID;
        await db.query(`DELETE FROM households WHERE id = $1`, [hhId]);
        await db.query(`DELETE FROM users WHERE id = ANY($1::text[])`, [[adminId, memberId]]);
        await db.pool.end();
    });

    test('Member cannot access admin automation endpoints (403) but can manage own consent', async () => {
        const forbidden = await request(app)
            .get('/api/v1/whatsapp/automation')
            .set('Cookie', [`session_token=${memberSess}`]);
        expect(forbidden.status).toBe(403);

        const grant = await request(app)
            .put('/api/v1/whatsapp/my-consent')
            .set('Cookie', [`session_token=${memberSess}`])
            .send({ consent: true, optedOut: false });
        expect(grant.status).toBe(200);
        expect(grant.body.consent.consent).toBe(true);
        expect(grant.body.consent.optedOut).toBe(false);

        const optOut = await request(app)
            .put('/api/v1/whatsapp/my-consent')
            .set('Cookie', [`session_token=${memberSess}`])
            .send({ consent: false, optedOut: true });
        expect(optOut.status).toBe(200);
        expect(optOut.body.consent.optedOut).toBe(true);
    });

    test('Admin can toggle automation settings and inspect schedule/delivery status', async () => {
        // Without Cloud API credentials, whatsappAutoEnabled stays false
        const unconfigured = await request(app)
            .put('/api/v1/whatsapp/automation')
            .set('Cookie', [`session_token=${adminSess}`])
            .send({ autoEnabled: true, whatsappAutoEnabled: true, categories: { payments: true } });
        expect(unconfigured.status).toBe(200);
        expect(unconfigured.body.settings.whatsappAutoEnabled).toBe(false);

        // With Cloud API credentials, whatsappAutoEnabled can be enabled
        process.env.WHATSAPP_CLOUD_API_TOKEN = 'test_wa_token';
        process.env.WHATSAPP_PHONE_NUMBER_ID = '1234567890';
        const update = await request(app)
            .put('/api/v1/whatsapp/automation')
            .set('Cookie', [`session_token=${adminSess}`])
            .send({ autoEnabled: true, whatsappAutoEnabled: true, categories: { payments: true } });
        expect(update.status).toBe(200);
        expect(update.body.settings.whatsappAutoEnabled).toBe(true);

        const dash = await request(app)
            .get('/api/v1/whatsapp/automation')
            .set('Cookie', [`session_token=${adminSess}`]);
        expect(dash.status).toBe(200);
        expect(dash.body.cloudApi.existingGroupApiSupported).toBe(false);
        expect(dash.body.scheduleInfo.schedule).toHaveLength(5);
    });

    test('Consent, opt-out, Cloud API dispatch, retry, and deduplication work accurately', async () => {
        // Admin has no consent yet -> SKIPPED_NO_CONSENT
        const noConsentRes = await whatsappCloud.dispatchWhatsAppForUser({
            householdId: hhId,
            userId: adminId,
            title: 'Test No Consent',
            message: 'Should be skipped',
            deduplicationKey: 'wa_test_noconsent'
        });
        expect(noConsentRes.status).toBe('SKIPPED_NO_CONSENT');

        // Member is opted out -> SKIPPED_OPTED_OUT
        const optOutRes = await whatsappCloud.dispatchWhatsAppForUser({
            householdId: hhId,
            userId: memberId,
            title: 'Test Opt Out',
            message: 'Should be skipped',
            deduplicationKey: 'wa_test_optout'
        });
        expect(optOutRes.status).toBe('SKIPPED_OPTED_OUT');

        // Grant consent to member, configure Cloud API, mock fetch -> SENT
        await whatsappCloud.updateMemberConsent(memberId, { consent: true, optedOut: false });
        process.env.WHATSAPP_CLOUD_API_TOKEN = 'test_wa_token';
        process.env.WHATSAPP_PHONE_NUMBER_ID = '1234567890';

        const origFetch = global.fetch;
        global.fetch = jest.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ messages: [{ id: 'wamid.test123' }] })
        });

        try {
            const notif = await notificationService.sendPersonalNotification({
                userId: memberId,
                householdId: hhId,
                title: 'Auto Payment Alert',
                message: 'Your bill is ready.',
                category: 'PAYMENT',
                deduplicationKey: 'wa_auto_send_1'
            });
            expect(notif).not.toBeNull();
            expect(global.fetch).toHaveBeenCalledTimes(1);

            // Duplicate suppression
            const dup = await notificationService.sendPersonalNotification({
                userId: memberId,
                householdId: hhId,
                title: 'Auto Payment Alert',
                message: 'Your bill is ready.',
                category: 'PAYMENT',
                deduplicationKey: 'wa_auto_send_1'
            });
            expect(dup).toBeNull();
            expect(global.fetch).toHaveBeenCalledTimes(1);

            // Failed delivery + retry
            global.fetch.mockResolvedValueOnce({
                ok: false,
                status: 500,
                json: async () => ({ error: { message: 'Temporary Meta error' } })
            });
            const failed = await whatsappCloud.dispatchWhatsAppForUser({
                householdId: hhId,
                userId: memberId,
                title: 'Retry Test',
                message: 'Testing retry',
                deduplicationKey: 'wa_auto_retry_1'
            });
            expect(failed.status).toBe('FAILED');

            await db.query(`UPDATE whatsapp_delivery_queue SET next_retry_at = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE id = $1`, [failed.id]);
            global.fetch.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ messages: [{ id: 'wamid.retry_ok' }] })
            });
            const retried = await whatsappCloud.retryFailedWhatsApp();
            expect(retried.some(r => r.id === failed.id && r.status === 'SENT')).toBe(true);

            // Retry rechecks opt-out: if member opts out after FAILED, retry marks SKIPPED_OPTED_OUT
            global.fetch.mockResolvedValueOnce({
                ok: false,
                status: 500,
                json: async () => ({ error: { message: 'Temporary Meta error 2' } })
            });
            const failed2 = await whatsappCloud.dispatchWhatsAppForUser({
                householdId: hhId,
                userId: memberId,
                title: 'Retry OptOut Recheck',
                message: 'Testing opt-out recheck on retry',
                deduplicationKey: 'wa_auto_retry_optout'
            });
            expect(failed2.status).toBe('FAILED');
            await db.query(`UPDATE whatsapp_delivery_queue SET next_retry_at = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE id = $1`, [failed2.id]);
            await whatsappCloud.updateMemberConsent(memberId, { consent: false, optedOut: true });

            const retriedAfterOptOut = await whatsappCloud.retryFailedWhatsApp();
            expect(retriedAfterOptOut.some(r => r.id === failed2.id && r.status === 'SKIPPED_OPTED_OUT')).toBe(true);

            // Verify 7-state deliveryMetrics
            const dashAfter = await whatsappCloud.getAutomationDashboard(hhId);
            expect(dashAfter.deliveryMetrics).toBeDefined();
            expect(dashAfter.deliveryMetrics.whatsapp.delivered).toBe(0);
            expect(dashAfter.deliveryMetrics.whatsapp.providerAccepted).toBeGreaterThanOrEqual(2);
            expect(dashAfter.deliveryMetrics.whatsapp.skipped).toBeGreaterThanOrEqual(3);
        } finally {
            global.fetch = origFetch;
        }
    });
});
