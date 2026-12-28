const request = require('supertest');
const crypto = require('crypto');
require('dotenv').config();
const app = require('../src/app');
const db = require('../src/utils/db');
const { createSession } = require('../src/services/authService');
const notificationService = require('../src/services/notificationService');
const remindersService = require('../src/services/reminders');
const webPushService = require('../src/services/webPush');

function generateTestVapidKeys() {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    return {
        publicKey: ecdh.getPublicKey().toString('base64url'),
        privateKey: ecdh.getPrivateKey().toString('base64url')
    };
}

describe('Household Hub Integration & Acceptance Suite (Real PostgreSQL)', () => {
    let hh1Id;
    let hh2Id;
    let sessA, sessB, sessC, sessD, sessE;
    let mockWebPush;
    const users = {
        A: 'hub_user_a',
        B: 'hub_user_b',
        C: 'hub_user_c',
        D: 'hub_user_d',
        E: 'hub_user_e'
    };

    beforeAll(async () => {
        mockWebPush = {
            setVapidDetails: jest.fn(),
            sendNotification: jest.fn().mockResolvedValue({ statusCode: 201 })
        };
        webPushService.setWebPushClient(mockWebPush);
        const keys = generateTestVapidKeys();
        process.env.VAPID_PUBLIC_KEY = keys.publicKey;
        process.env.VAPID_PRIVATE_KEY = keys.privateKey;
        process.env.VAPID_SUBJECT = 'mailto:test@sharedhouse.local';

        // Ensure sequence is synced after seed data
        await db.query(`SELECT setval(pg_get_serial_sequence('households', 'id'), COALESCE((SELECT MAX(id) FROM households), 1))`);
        // Create two isolated synthetic households
        const h1 = await db.query(`INSERT INTO households (name) VALUES ('Hub Test House 1') RETURNING id`);
        const h2 = await db.query(`INSERT INTO households (name) VALUES ('Hub Test House 2') RETURNING id`);
        hh1Id = h1.rows[0].id;
        hh2Id = h2.rows[0].id;

        for (const [label, uid] of Object.entries(users)) {
            await db.query(
                `INSERT INTO users (id, name, username) VALUES ($1, $2, $3)
                 ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
                [uid, `Hub Member ${label}`, `hub_${label.toLowerCase()}`]
            );
        }

        await db.query(
            `INSERT INTO household_memberships (household_id, user_id, role) VALUES
             ($1, $3, 'ADMIN'), ($1, $4, 'MEMBER'), ($1, $5, 'MEMBER'), ($1, $6, 'MEMBER'),
             ($2, $7, 'ADMIN')`,
            [hh1Id, hh2Id, users.A, users.B, users.C, users.D, users.E]
        );

        sessA = (await createSession(users.A)).token;
        sessB = (await createSession(users.B)).token;
        sessC = (await createSession(users.C)).token;
        sessD = (await createSession(users.D)).token;
        sessE = (await createSession(users.E)).token;
    });

    afterAll(async () => {
        await db.query(`DELETE FROM households WHERE id IN ($1, $2)`, [hh1Id, hh2Id]);
        await db.query(`DELETE FROM users WHERE id = ANY($1::text[])`, [Object.values(users)]);
        await db.pool.end();
    });

    test('TEST 01: Admin sends personal message to B -> only B receives it', async () => {
        const res = await request(app)
            .post('/api/v1/notifications/admin/send')
            .set('Cookie', [`session_token=${sessA}`])
            .send({
                mode: 'INDIVIDUAL',
                recipientUserIds: [users.B],
                title: 'Personal Reminder for B',
                message: 'Please clear your mess balance.'
            });
        expect(res.status).toBe(201);
        expect(res.body.recipientCount).toBe(1);

        const bNotifs = await request(app).get('/api/v1/notifications').set('Cookie', [`session_token=${sessB}`]);
        const cNotifs = await request(app).get('/api/v1/notifications').set('Cookie', [`session_token=${sessC}`]);
        const eNotifs = await request(app).get('/api/v1/notifications').set('Cookie', [`session_token=${sessE}`]);

        expect(bNotifs.body.notifications.some(n => n.title === 'Personal Reminder for B')).toBe(true);
        expect(cNotifs.body.notifications.some(n => n.title === 'Personal Reminder for B')).toBe(false);
        expect(eNotifs.body.notifications.some(n => n.title === 'Personal Reminder for B')).toBe(false);
    });

    test('TEST 02: Admin sends group announcement -> A, B, C, D receive it; E receives nothing', async () => {
        const res = await request(app)
            .post('/api/v1/notifications/admin/send')
            .set('Cookie', [`session_token=${sessA}`])
            .send({
                mode: 'EVERYONE',
                title: 'Water Tank Maintenance',
                message: 'Water supply off from 2 PM to 4 PM.'
            });
        expect(res.status).toBe(201);
        expect(res.body.recipientCount).toBe(4);

        for (const token of [sessA, sessB, sessC, sessD]) {
            const list = await request(app).get('/api/v1/notifications').set('Cookie', [`session_token=${token}`]);
            expect(list.body.notifications.some(n => n.title === 'Water Tank Maintenance')).toBe(true);
        }
        const eList = await request(app).get('/api/v1/notifications').set('Cookie', [`session_token=${sessE}`]);
        expect(eList.body.notifications.some(n => n.title === 'Water Tank Maintenance')).toBe(false);
    });

    test('Cross-household isolation: Admin A cannot send selected notification to E in Household 2', async () => {
        const res = await request(app)
            .post('/api/v1/notifications/admin/send')
            .set('Cookie', [`session_token=${sessA}`])
            .send({
                mode: 'SELECTED',
                recipientUserIds: [users.E],
                title: 'Cross-house leak',
                message: 'Should be blocked'
            });
        expect(res.status).toBe(403);
    });

    test('TEST 05: Admin publishes tomorrow menu -> all household 1 members receive it; E receives nothing', async () => {
        const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
        const res = await request(app)
            .put(`/api/v1/menus/${tomorrow}`)
            .set('Cookie', [`session_token=${sessA}`])
            .send({
                breakfast: 'Idli & Sambar',
                lunch: 'Veg Meals',
                dinner: 'Chapati & Kurma',
                publish: true
            });
        expect(res.status).toBe(200);
        expect(res.body.menu.is_published).toBe(true);

        const bList = await request(app).get('/api/v1/notifications').set('Cookie', [`session_token=${sessB}`]);
        const eList = await request(app).get('/api/v1/notifications').set('Cookie', [`session_token=${sessE}`]);
        expect(bList.body.notifications.some(n => n.title.includes('Daily Menu Published'))).toBe(true);
        expect(eList.body.notifications.some(n => n.title.includes('Daily Menu Published'))).toBe(false);
    });

    test('TEST 06 & Expense Splits: ₹1,000 split across 4 -> ₹250 each + UPI claim & confirmation', async () => {
        // Save UPI for A
        const upiRes = await request(app)
            .post('/api/v1/expenses/upi-accounts')
            .set('Cookie', [`session_token=${sessA}`])
            .send({ upiId: 'admin@okicici', payeeName: 'Hub Admin A' });
        expect(upiRes.status).toBe(201);

        // Create ₹1,000 (100000 paise) grocery expense paid by A, split among A, B, C, D
        const expRes = await request(app)
            .post('/api/v1/expenses')
            .set('Cookie', [`session_token=${sessA}`])
            .send({
                title: 'Weekly Groceries',
                category: 'Groceries',
                totalAmountPaise: 100000,
                paidByUserId: users.A,
                splitType: 'EQUAL',
                participantUserIds: [users.A, users.B, users.C, users.D],
                idempotencyKey: 'hub_groceries_1000'
            });
        expect(expRes.status).toBe(201);
        expect(expRes.body.expense.shares).toHaveLength(4);
        for (const s of expRes.body.expense.shares) {
            expect(s.shareAmountPaise).toBe(25000);
        }

        // Duplicate idempotencyKey returns existing expense without duplicating
        const dupRes = await request(app)
            .post('/api/v1/expenses')
            .set('Cookie', [`session_token=${sessA}`])
            .send({
                title: 'Weekly Groceries',
                category: 'Groceries',
                totalAmountPaise: 100000,
                paidByUserId: users.A,
                splitType: 'EQUAL',
                participantUserIds: [users.A, users.B, users.C, users.D],
                idempotencyKey: 'hub_groceries_1000'
            });
        expect(dupRes.body.expense.id).toBe(expRes.body.expense.id);

        // D pays their ₹250 share via UPI reference
        const shareD = expRes.body.expense.shares.find(s => s.userId === users.D);
        const payRes = await request(app)
            .post(`/api/v1/expenses/shares/${shareD.id}/pay`)
            .set('Cookie', [`session_token=${sessD}`])
            .send({ paymentReference: 'UTR9988776655' });
        expect(payRes.status).toBe(200);
        expect(payRes.body.expense.shares.find(s => s.id === shareD.id).paymentStatus).toBe('PENDING_VERIFICATION');

        // Receiver A gets verification notification
        const aNotifs = await request(app).get('/api/v1/notifications').set('Cookie', [`session_token=${sessA}`]);
        expect(aNotifs.body.notifications.some(n => n.title === 'Payment Verification Needed')).toBe(true);

        // A confirms D's payment -> D gets confirmation notification
        const confirmRes = await request(app)
            .post(`/api/v1/expenses/shares/${shareD.id}/verify`)
            .set('Cookie', [`session_token=${sessA}`])
            .send({ action: 'CONFIRM' });
        expect(confirmRes.status).toBe(200);
        expect(confirmRes.body.expense.shares.find(s => s.id === shareD.id).paymentStatus).toBe('PAID');

        const dNotifs = await request(app).get('/api/v1/notifications').set('Cookie', [`session_token=${sessD}`]);
        expect(dNotifs.body.notifications.some(n => n.title === 'Payment Confirmed')).toBe(true);

        // E in Household 2 cannot access Household 1's expense
        const eExp = await request(app)
            .get(`/api/v1/expenses/${expRes.body.expense.id}`)
            .set('Cookie', [`session_token=${sessE}`]);
        expect(eExp.status).toBe(404);
    });

    test('TEST 08 & 09: Web Push device isolation on logout + duplicate notification suppression + retry/cleanup', async () => {
        const endpoint = 'https://fcm.googleapis.com/fcm/send/test-device-endpoint-1';
        const sub = {
            endpoint,
            keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM=', auth: 'tBHItJI5svbpez7KI4CCXg==' }
        };

        // B subscribes device
        const subRes = await request(app)
            .post('/api/v1/notifications/push/subscribe')
            .set('Cookie', [`session_token=${sessB}`])
            .send({ subscription: sub, deviceLabel: 'Chrome Test' });
        expect(subRes.status).toBe(201);

        // Mock webpush.sendNotification to succeed
        mockWebPush.sendNotification.mockClear();
        mockWebPush.sendNotification.mockResolvedValue({ statusCode: 201 });

        // Duplicate suppression (TEST 09)
        const n1 = await notificationService.sendPersonalNotification({
            userId: users.B,
            householdId: hh1Id,
            title: 'Dedup Test',
            message: 'First send',
            deduplicationKey: 'hub_dedup_key_1'
        });
        const n2 = await notificationService.sendPersonalNotification({
            userId: users.B,
            householdId: hh1Id,
            title: 'Dedup Test',
            message: 'Duplicate send',
            deduplicationKey: 'hub_dedup_key_1'
        });
        expect(n1).not.toBeNull();
        expect(n2).toBeNull();
        expect(mockWebPush.sendNotification).toHaveBeenCalledTimes(1);

        // Logout B with pushEndpoint -> device deactivated (TEST 08)
        await request(app)
            .post('/api/v1/auth/logout')
            .set('Cookie', [`session_token=${sessB}`])
            .send({ pushEndpoint: endpoint });

        // Re-create session for B to inspect devices
        sessB = (await createSession(users.B)).token;
        const devAfterLogout = await request(app)
            .get('/api/v1/notifications/push/devices')
            .set('Cookie', [`session_token=${sessB}`]);
        expect(devAfterLogout.body.devices).toHaveLength(0);

        // Lock-screen privacy: financial push payload must not expose rupee amounts
        await webPushService.registerDevice({ userId: users.B, householdId: hh1Id, subscription: sub, deviceLabel: 'B Chrome' });
        mockWebPush.sendNotification.mockClear();
        await notificationService.sendPersonalNotification({
            userId: users.B,
            householdId: hh1Id,
            title: 'Payment Reminder',
            message: 'Your outstanding balance is ₹1,250.00.',
            category: 'PAYMENT'
        });
        const sentPayload = JSON.parse(mockWebPush.sendNotification.mock.calls[0][1]);
        expect(sentPayload.body).not.toContain('₹');
        expect(sentPayload.body).not.toContain('1,250');

        // Stale push cancellation on device reassignment (account switch)
        mockWebPush.sendNotification.mockRejectedValueOnce({ statusCode: 500, message: 'Transient error' });
        await notificationService.sendPersonalNotification({
            userId: users.B,
            householdId: hh1Id,
            title: 'Stale Queue Test',
            message: 'Should cancel if device reassigned'
        });
        // Reassign same endpoint to user C -> B's FAILED push must become CANCELLED_STALE
        await webPushService.registerDevice({ userId: users.C, householdId: hh1Id, subscription: sub, deviceLabel: 'C Chrome Reassigned' });
        const staleCheck = await db.query(
            `SELECT status FROM push_queue WHERE user_id = $1 AND status = 'CANCELLED_STALE'`,
            [users.B]
        );
        expect(staleCheck.rowCount).toBeGreaterThanOrEqual(1);

        // 410 Gone automatic expired subscription cleanup
        await webPushService.registerDevice({ userId: users.C, householdId: hh1Id, subscription: sub, deviceLabel: 'C Chrome' });
        mockWebPush.sendNotification.mockRejectedValueOnce({ statusCode: 410, message: 'Gone' });
        await notificationService.sendPersonalNotification({
            userId: users.C,
            householdId: hh1Id,
            title: 'Expired Device Test',
            message: 'Testing 410 cleanup'
        });
        const cDevices = await webPushService.listUserDevices(users.C);
        expect(cDevices).toHaveLength(0);
    });

    test('Pantry & Analytics (JSON, CSV, PDF) work with real DB records', async () => {
        const itemRes = await request(app)
            .post('/api/v1/pantry')
            .set('Cookie', [`session_token=${sessA}`])
            .send({ itemName: 'Basmati Rice', unit: 'kg', quantity: 5, minThreshold: 2 });
        expect(itemRes.status).toBe(201);

        const consumeRes = await request(app)
            .post(`/api/v1/pantry/${itemRes.body.item.id}/transaction`)
            .set('Cookie', [`session_token=${sessA}`])
            .send({ transactionType: 'CONSUME', quantityDelta: 4 });
        expect(consumeRes.status).toBe(201);
        expect(consumeRes.body.newQuantity).toBe(1);

        const month = new Date().toISOString().slice(0, 7);
        const analyticsRes = await request(app)
            .get(`/api/v1/analytics?month=${month}`)
            .set('Cookie', [`session_token=${sessA}`]);
        expect(analyticsRes.status).toBe(200);
        expect(analyticsRes.body.householdSummary).not.toBeNull();

        const csvRes = await request(app)
            .get(`/api/v1/analytics/export/csv?month=${month}`)
            .set('Cookie', [`session_token=${sessA}`]);
        expect(csvRes.status).toBe(200);
        expect(csvRes.text).toContain('Shared Expense Share');

        const pdfRes = await request(app)
            .get(`/api/v1/analytics/export/pdf?month=${month}`)
            .set('Cookie', [`session_token=${sessA}`]);
        expect(pdfRes.status).toBe(200);
        expect(pdfRes.headers['content-type']).toContain('application/pdf');
    });

    test('Scheduled reminders (IST) run and deduplicate cleanly', async () => {
        const r1 = await remindersService.executeScheduledReminders({ slot: 'evening_payments' });
        expect(r1.executed).toBe(true);
        expect(r1.slot).toBe('evening_payments');

        // Second run same day produces 0 duplicate notifications
        const r2 = await remindersService.executeScheduledReminders({ slot: 'evening_payments' });
        const hh1Result = r2.results.find(r => r.householdId === hh1Id);
        expect(hh1Result.sent).toBe(0);

        const rFood = await remindersService.executeScheduledReminders({ slot: 'night_food' });
        expect(rFood.executed).toBe(true);
        expect(rFood.slot).toBe('night_food');
    });
});
