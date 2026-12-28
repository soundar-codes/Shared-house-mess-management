const request = require('supertest');
const app = require('../src/app');
const db = require('../src/utils/db');
const authService = require('../src/services/authService');
const whatsappUtils = require('../src/utils/whatsappUtils');
const whatsappService = require('../src/services/whatsappService');

jest.mock('../src/utils/db', () => {
    const mPool = {
        connect: jest.fn()
    };
    return {
        query: jest.fn(),
        pool: mPool
    };
});

jest.mock('../src/services/authService');

describe('WhatsApp Utilities', () => {
    test('normalizes valid Indian phone numbers to +91XXXXXXXXXX', () => {
        expect(whatsappUtils.normalizeIndianPhoneNumber('9876543210')).toBe('+919876543210');
        expect(whatsappUtils.normalizeIndianPhoneNumber('+91 98765-43210')).toBe('+919876543210');
        expect(whatsappUtils.normalizeIndianPhoneNumber('919876543210')).toBe('+919876543210');
        expect(whatsappUtils.normalizeIndianPhoneNumber('09876543210')).toBe('+919876543210');
        expect(whatsappUtils.normalizeIndianPhoneNumber('')).toBeNull();
        expect(whatsappUtils.normalizeIndianPhoneNumber(null)).toBeNull();
    });

    test('rejects invalid phone numbers', () => {
        expect(() => whatsappUtils.normalizeIndianPhoneNumber('1234567890')).toThrow();
        expect(() => whatsappUtils.normalizeIndianPhoneNumber('98765')).toThrow();
        expect(() => whatsappUtils.normalizeIndianPhoneNumber('+14155552671')).toThrow();
        expect(() => whatsappUtils.normalizeIndianPhoneNumber('abcdefghij')).toThrow();
    });

    test('validates WhatsApp group invite URLs', () => {
        expect(whatsappUtils.validateWhatsAppGroupLink('https://chat.whatsapp.com/AbCdEf123456')).toBe('https://chat.whatsapp.com/AbCdEf123456');
        expect(whatsappUtils.validateWhatsAppGroupLink('')).toBeNull();
        expect(() => whatsappUtils.validateWhatsAppGroupLink('http://chat.whatsapp.com/AbCd')).toThrow();
        expect(() => whatsappUtils.validateWhatsAppGroupLink('https://evil.example.com/chat')).toThrow();
        expect(() => whatsappUtils.validateWhatsAppGroupLink('javascript:alert(1)')).toThrow();
    });

    test('builds valid Click-to-Chat URL without + prefix', () => {
        const url = whatsappUtils.buildWhatsAppClickToChatUrl('+919876543210', 'Hello Soundar, ₹1300 received!');
        expect(url).toBe('https://wa.me/919876543210?text=Hello%20Soundar%2C%20%E2%82%B91300%20received!');
    });

    test('renders templates and detects unresolved placeholders', () => {
        const rendered = whatsappUtils.renderTemplate('Hello {member_name}, amount ₹{amount} on {date}', {
            member_name: 'Sanjay K',
            amount: '1300.00'
        });
        expect(rendered.text).toBe('Hello Sanjay K, amount ₹1300.00 on {date}');
        expect(rendered.unresolvedPlaceholders).toEqual(['{date}']);
    });

    test('normalizes affected meals options', () => {
        expect(whatsappUtils.normalizeAffectedMeals('all')).toEqual({
            storageValue: 'all',
            displayLabel: 'All Meals (Breakfast, Lunch, Dinner)'
        });
        expect(whatsappUtils.normalizeAffectedMeals(['breakfast', 'dinner'])).toEqual({
            storageValue: 'breakfast,dinner',
            displayLabel: 'Breakfast, Dinner'
        });
        expect(() => whatsappUtils.normalizeAffectedMeals('brunch')).toThrow();
    });
});

describe('WhatsApp Notification Center API RBAC & Workflows', () => {
    let mockClient;
    const token = 'test-token-wa';
    const adminUser = { id: 'user_soundar', name: 'Soundar M', householdId: 1, role: 'ADMIN' };
    const memberUser = { id: 'user_sanjay', name: 'Sanjay K', householdId: 1, role: 'MEMBER' };

    beforeEach(() => {
        jest.clearAllMocks();
        mockClient = { query: jest.fn(), release: jest.fn() };
        db.pool.connect.mockResolvedValue(mockClient);
        authService.getSessionUser.mockResolvedValue(adminUser);
    });

    test('rejects unauthenticated requests with 401', async () => {
        const res = await request(app).get('/api/v1/whatsapp/dashboard');
        expect(res.status).toBe(401);
    });

    test('rejects non-admin members with 403 across WhatsApp endpoints', async () => {
        authService.getSessionUser.mockResolvedValue(memberUser);

        const endpoints = [
            ['get', '/api/v1/whatsapp/dashboard'],
            ['get', '/api/v1/whatsapp/members'],
            ['patch', '/api/v1/whatsapp/members/user_sanjay/phone'],
            ['put', '/api/v1/whatsapp/group'],
            ['get', '/api/v1/whatsapp/templates'],
            ['post', '/api/v1/whatsapp/notifications']
        ];

        for (const [method, path] of endpoints) {
            const res = await request(app)[method](path)
                .set('Cookie', `session_token=${token}`)
                .send({});
            expect(res.status).toBe(403);
        }
    });

    test('updates member WhatsApp number with +91 normalization and audit logging', async () => {
        mockClient.query.mockImplementation((sql) => {
            if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return Promise.resolve();
            if (sql.includes('FROM household_memberships')) {
                return Promise.resolve({ rows: [{ id: 'user_sanjay', name: 'Sanjay K', whatsapp_phone: null }] });
            }
            return Promise.resolve({ rows: [] });
        });

        const res = await request(app)
            .patch('/api/v1/whatsapp/members/user_sanjay/phone')
            .set('Cookie', `session_token=${token}`)
            .send({ whatsappPhone: '98765 43210' });

        expect(res.status).toBe(200);
        expect(res.body.member.whatsappPhone).toBe('+919876543210');
        expect(mockClient.query).toHaveBeenCalledWith(
            expect.stringContaining('UPDATE users SET whatsapp_phone'),
            ['+919876543210', 'user_sanjay']
        );
        expect(mockClient.query).toHaveBeenCalledWith(
            expect.stringContaining('INSERT INTO audit_logs'),
            expect.arrayContaining(['UPDATE_MEMBER_WHATSAPP_PHONE'])
        );
    });

    test('rejects invalid WhatsApp number on PATCH /members/:userId/phone', async () => {
        const res = await request(app)
            .patch('/api/v1/whatsapp/members/user_sanjay/phone')
            .set('Cookie', `session_token=${token}`)
            .send({ whatsappPhone: '12345' });

        expect(res.status).toBe(400);
        expect(res.body.error.message).toMatch(/Invalid Indian WhatsApp phone number/);
    });

    test('creates notification with customizable recipients and builds Click-to-Chat URLs', async () => {
        mockClient.query.mockImplementation((sql) => {
            if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return Promise.resolve();
            if (sql.includes('FROM household_memberships hm')) {
                return Promise.resolve({
                    rows: [
                        { id: 'user_soundar', name: 'Soundar M', whatsapp_phone: '+919876543210', role: 'ADMIN', is_active: true },
                        { id: 'user_sanjay', name: 'Sanjay K', whatsapp_phone: '+919876501234', role: 'MEMBER', is_active: true },
                        { id: 'user_mukesh', name: 'Mukesh S', whatsapp_phone: null, role: 'MEMBER', is_active: true }
                    ]
                });
            }
            if (sql.includes('INSERT INTO whatsapp_notifications')) {
                return Promise.resolve({
                    rows: [{
                        id: 42,
                        household_id: 1,
                        notification_type: 'CUSTOM_ANNOUNCEMENT',
                        title: 'Rent & Mess Reminder',
                        message_content: 'Please clear October dues.',
                        recipient_mode: 'GROUP_AND_INDIVIDUALS',
                        include_group: true,
                        selected_recipients: [
                            { userId: 'user_sanjay', name: 'Sanjay K', hasPhone: true },
                            { userId: 'user_mukesh', name: 'Mukesh S', hasPhone: false }
                        ],
                        metadata: { unresolvedPlaceholders: [] },
                        status: 'PREPARED',
                        whatsapp_open_count: 0,
                        opened_recipients: [],
                        created_by: 'user_soundar',
                        created_at: new Date().toISOString(),
                        updated_at: new Date().toISOString()
                    }]
                });
            }
            if (sql.includes('FROM households')) {
                return Promise.resolve({
                    rows: [{
                        id: 1,
                        name: 'Shared House',
                        whatsapp_group_name: 'Shared House Mess',
                        whatsapp_group_link: 'https://chat.whatsapp.com/TestInvite123'
                    }]
                });
            }
            return Promise.resolve({ rows: [] });
        });

        const res = await request(app)
            .post('/api/v1/whatsapp/notifications')
            .set('Cookie', `session_token=${token}`)
            .send({
                notificationType: 'CUSTOM_ANNOUNCEMENT',
                title: 'Rent & Mess Reminder',
                messageContent: 'Please clear October dues.',
                recipientMode: 'GROUP_AND_INDIVIDUALS',
                recipientUserIds: ['user_sanjay', 'user_mukesh'],
                includeGroup: true
            });

        expect(res.status).toBe(201);
        expect(res.body.notification.id).toBe(42);
        expect(res.body.notification.actions.groupAction).toMatchObject({
            enabled: true,
            configured: true,
            groupLink: 'https://chat.whatsapp.com/TestInvite123',
            copyText: 'Please clear October dues.'
        });
        expect(res.body.notification.actions.individualActions).toEqual([
            expect.objectContaining({
                userId: 'user_sanjay',
                hasPhone: true,
                waUrl: 'https://wa.me/919876501234?text=Please%20clear%20October%20dues.'
            }),
            expect.objectContaining({
                userId: 'user_mukesh',
                hasPhone: false,
                waUrl: null,
                warning: 'WhatsApp number not configured for Mukesh S.'
            })
        ]);
    });

    test('rejects notification with empty recipients or invalid member ID', async () => {
        mockClient.query.mockImplementation((sql) => {
            if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return Promise.resolve();
            if (sql.includes('FROM household_memberships hm')) {
                return Promise.resolve({
                    rows: [{ id: 'user_soundar', name: 'Soundar M', whatsapp_phone: null, role: 'ADMIN', is_active: true }]
                });
            }
            return Promise.resolve({ rows: [] });
        });

        const emptyRecRes = await request(app)
            .post('/api/v1/whatsapp/notifications')
            .set('Cookie', `session_token=${token}`)
            .send({
                notificationType: 'CUSTOM_ANNOUNCEMENT',
                messageContent: 'Hello',
                recipientMode: 'MULTIPLE',
                recipientUserIds: [],
                includeGroup: false
            });
        expect(emptyRecRes.status).toBe(400);

        const invalidRecRes = await request(app)
            .post('/api/v1/whatsapp/notifications')
            .set('Cookie', `session_token=${token}`)
            .send({
                notificationType: 'CUSTOM_ANNOUNCEMENT',
                messageContent: 'Hello',
                recipientMode: 'INDIVIDUAL',
                recipientUserIds: ['outsider_user'],
                includeGroup: false
            });
        expect(invalidRecRes.status).toBe(400);
        expect(invalidRecRes.body.error.message).toMatch(/not a valid member/);
    });

    test('prevents duplicate notification for same eventKey', async () => {
        mockClient.query.mockImplementation((sql) => {
            if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return Promise.resolve();
            if (sql.includes('FROM whatsapp_notifications wn')) {
                return Promise.resolve({ rows: [{ id: 10, event_key: 'payment_99', status: 'PREPARED' }] });
            }
            return Promise.resolve({ rows: [] });
        });

        const res = await request(app)
            .post('/api/v1/whatsapp/notifications')
            .set('Cookie', `session_token=${token}`)
            .send({
                notificationType: 'PAYMENT_RECEIVED',
                messageContent: 'Payment received',
                eventKey: 'payment_99',
                recipientMode: 'GROUP',
                includeGroup: true
            });

        expect(res.status).toBe(409);
    });

    test('records WhatsApp open activity and manual confirmation', async () => {
        const baseRow = {
            id: 55,
            household_id: 1,
            notification_type: 'PAYMENT_RECEIVED',
            title: 'Mess Payment Received',
            message_content: 'Hello Sanjay, ₹1300 received.',
            recipient_mode: 'INDIVIDUAL',
            include_group: false,
            selected_recipients: [{ userId: 'user_sanjay', name: 'Sanjay K', hasPhone: true }],
            metadata: {},
            status: 'PREPARED',
            whatsapp_open_count: 0,
            opened_recipients: [],
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };

        mockClient.query.mockImplementation((sql) => {
            if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return Promise.resolve();
            if (sql.includes('SELECT * FROM whatsapp_notifications')) {
                return Promise.resolve({ rows: [baseRow] });
            }
            if (sql.includes('UPDATE whatsapp_notifications') && sql.includes('whatsapp_open_count')) {
                return Promise.resolve({
                    rows: [{
                        ...baseRow,
                        status: 'WHATSAPP_OPENED',
                        whatsapp_open_count: 1,
                        opened_recipients: [{ targetType: 'INDIVIDUAL', targetUserId: 'user_sanjay' }]
                    }]
                });
            }
            if (sql.includes('UPDATE whatsapp_notifications') && sql.includes('MANUALLY_CONFIRMED')) {
                return Promise.resolve({
                    rows: [{
                        ...baseRow,
                        status: 'MANUALLY_CONFIRMED',
                        whatsapp_open_count: 1,
                        confirmation_note: 'Sent in chat'
                    }]
                });
            }
            if (sql.includes('FROM household_memberships hm')) {
                return Promise.resolve({
                    rows: [{ id: 'user_sanjay', name: 'Sanjay K', whatsapp_phone: '+919876501234', role: 'MEMBER', is_active: true }]
                });
            }
            if (sql.includes('FROM households')) {
                return Promise.resolve({ rows: [{ id: 1, name: 'Shared House', whatsapp_group_name: null, whatsapp_group_link: null }] });
            }
            return Promise.resolve({ rows: [] });
        });

        const openRes = await request(app)
            .post('/api/v1/whatsapp/notifications/55/open')
            .set('Cookie', `session_token=${token}`)
            .send({ targetType: 'INDIVIDUAL', targetUserId: 'user_sanjay' });

        expect(openRes.status).toBe(200);
        expect(openRes.body.notification.status).toBe('WHATSAPP_OPENED');
        expect(openRes.body.notification.whatsappOpenCount).toBe(1);

        const confirmRes = await request(app)
            .post('/api/v1/whatsapp/notifications/55/confirm')
            .set('Cookie', `session_token=${token}`)
            .send({ note: 'Sent in chat' });

        expect(confirmRes.status).toBe(200);
        expect(confirmRes.body.notification.status).toBe('MANUALLY_CONFIRMED');
    });

    test('composeFromDatabase composes Payment, Mess Unavailable, and Leave messages from DB rows', async () => {
        db.query.mockImplementation((sql) => {
            if (sql.includes('INSERT INTO whatsapp_templates')) return Promise.resolve({ rows: [] });
            if (sql.includes('FROM whatsapp_templates')) return Promise.resolve({ rows: [] });
            if (sql.includes('FROM payments p')) {
                return Promise.resolve({
                    rows: [{
                        id: 7,
                        amount_paise: 260000,
                        status: 'VALID',
                        created_at: '2026-10-15T10:00:00Z',
                        user_id: 'user_sanjay',
                        billing_month: '2026-10',
                        member_name: 'Sanjay K'
                    }]
                });
            }
            if (sql.includes('FROM mess_unavailability_declarations')) {
                return Promise.resolve({
                    rows: [{
                        id: 3,
                        declaration_date: '2026-10-20',
                        reason: 'Cook on leave',
                        status: 'ACTIVE',
                        affected_meals: 'lunch,dinner'
                    }]
                });
            }
            if (sql.includes('FROM member_leaves l')) {
                return Promise.resolve({
                    rows: [{
                        id: 9,
                        user_id: 'user_mukesh',
                        member_name: 'Mukesh S',
                        start_date: '2026-10-22',
                        end_date: '2026-10-25',
                        reason: 'Diwali trip',
                        affected_meals: 'all'
                    }]
                });
            }
            return Promise.resolve({ rows: [] });
        });

        const payDraft = await whatsappService.composeFromDatabase(1, {
            notificationType: 'PAYMENT_RECEIVED',
            relatedEntityId: 7
        });
        expect(payDraft.messageContent).toContain('Sanjay K');
        expect(payDraft.messageContent).toContain('₹2600.00');
        expect(payDraft.defaultRecipientUserIds).toEqual(['user_sanjay']);
        expect(payDraft.unresolvedPlaceholders).toEqual([]);

        const unavailDraft = await whatsappService.composeFromDatabase(1, {
            notificationType: 'MESS_UNAVAILABLE',
            relatedEntityId: 3
        });
        expect(unavailDraft.messageContent).toContain('Lunch, Dinner');
        expect(unavailDraft.messageContent).toContain('Cook on leave');
        expect(unavailDraft.defaultRecipientMode).toBe('GROUP');

        const leaveDraft = await whatsappService.composeFromDatabase(1, {
            notificationType: 'LEAVE_UPDATED',
            relatedEntityId: 9
        });
        expect(leaveDraft.messageContent).toContain('Mukesh S');
        expect(leaveDraft.messageContent).toContain('All Meals (Breakfast, Lunch, Dinner)');
        expect(leaveDraft.defaultRecipientUserIds).toEqual(['user_mukesh']);
    });

    test('PATCH /api/v1/food/leaves/:id validates dates and updates leave safely', async () => {
        authService.getSessionUser.mockResolvedValue(adminUser);
        db.query.mockImplementation((sql) => {
            if (sql.includes('FROM member_leaves l')) {
                return Promise.resolve({
                    rows: [{
                        id: 12,
                        user_id: 'user_sanjay',
                        member_name: 'Sanjay K',
                        start_date: '2026-10-15',
                        end_date: '2026-10-20',
                        reason: 'Extended trip',
                        affected_meals: 'lunch,dinner',
                        cancellation_reason: null
                    }]
                });
            }
            return Promise.resolve({ rows: [] });
        });
        mockClient.query.mockImplementation((sql) => {
            if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return Promise.resolve();
            if (sql.includes('FROM member_leaves') && sql.includes('FOR UPDATE')) {
                return Promise.resolve({
                    rows: [{
                        id: 12,
                        user_id: 'user_sanjay',
                        start_date: '2026-10-15',
                        end_date: '2026-10-18',
                        reason: 'Trip',
                        status: 'ACTIVE',
                        overwritten_records: [],
                        affected_meals: 'all'
                    }]
                });
            }
            if (sql.includes('FROM member_leaves') && sql.includes('id <>')) {
                return Promise.resolve({ rows: [] });
            }
            if (sql.includes('UPDATE member_leaves')) {
                return Promise.resolve({
                    rows: [{
                        id: 12,
                        household_id: 1,
                        user_id: 'user_sanjay',
                        start_date: '2026-10-15',
                        end_date: '2026-10-20',
                        reason: 'Extended trip',
                        status: 'ACTIVE',
                        affected_meals: 'lunch,dinner',
                        updated_at: new Date('2026-10-14T10:00:00Z')
                    }]
                });
            }
            if (sql.includes('FROM household_memberships hm')) {
                return Promise.resolve({
                    rows: [{ id: 'user_sanjay', name: 'Sanjay K', whatsapp_phone: '+919876501234', role: 'MEMBER', is_active: true }]
                });
            }
            if (sql.includes('INSERT INTO whatsapp_notifications')) {
                return Promise.resolve({
                    rows: [{
                        id: 77,
                        household_id: 1,
                        notification_type: 'LEAVE_UPDATED',
                        title: 'Mess Leave Updated',
                        message_content: 'Hello Sanjay K',
                        recipient_mode: 'INDIVIDUAL',
                        include_group: false,
                        selected_recipients: [{ userId: 'user_sanjay', name: 'Sanjay K', hasPhone: true }],
                        metadata: {},
                        status: 'PREPARED',
                        whatsapp_open_count: 0,
                        opened_recipients: []
                    }]
                });
            }
            if (sql.includes('FROM households')) {
                return Promise.resolve({ rows: [{ id: 1, name: 'Shared House', whatsapp_group_name: null, whatsapp_group_link: null }] });
            }
            return Promise.resolve({ rows: [] });
        });

        const res = await request(app)
            .patch('/api/v1/food/leaves/12')
            .set('Cookie', `session_token=${token}`)
            .send({
                startDate: '2026-10-15',
                endDate: '2026-10-20',
                reason: 'Extended trip',
                affectedMeals: 'lunch,dinner'
            });

        expect(res.status).toBe(200);
        expect(res.body.leave.end_date).toBe('2026-10-20');
        expect(res.body.leave.affected_meals).toBe('lunch,dinner');
        expect(res.body.whatsappNotification.notificationType).toBe('LEAVE_UPDATED');
    });

    test('rejects invalid non-numeric entity IDs in compose and leave endpoints with 400', async () => {
        authService.getSessionUser.mockResolvedValue(adminUser);
        db.query.mockResolvedValue({ rows: [] });

        const composeInvalid = await request(app)
            .post('/api/v1/whatsapp/compose')
            .set('Cookie', `session_token=${token}`)
            .send({ notificationType: 'PAYMENT_RECEIVED', relatedEntityId: 'abc' });
        expect(composeInvalid.status).toBe(400);
        expect(composeInvalid.body.error.message).toMatch(/positive integer/);

        const composePartial = await request(app)
            .post('/api/v1/whatsapp/compose')
            .set('Cookie', `session_token=${token}`)
            .send({ notificationType: 'LEAVE_CREATED', relatedEntityId: '12abc' });
        expect(composePartial.status).toBe(400);

        const updateLeaveInvalid = await request(app)
            .patch('/api/v1/food/leaves/abc')
            .set('Cookie', `session_token=${token}`)
            .send({ reason: 'Test' });
        expect(updateLeaveInvalid.status).toBe(400);
        expect(updateLeaveInvalid.body.error.message).toBe('Invalid leave ID');

        const cancelLeaveInvalid = await request(app)
            .patch('/api/v1/food/leaves/0/cancel')
            .set('Cookie', `session_token=${token}`)
            .send({ reason: 'Test' });
        expect(cancelLeaveInvalid.status).toBe(400);
        expect(cancelLeaveInvalid.body.error.message).toBe('Invalid leave ID');
    });

    test('prevents invalid status transitions (WHATSAPP_OPENED and MANUALLY_CONFIRMED reverting to DRAFT)', async () => {
        authService.getSessionUser.mockResolvedValue(adminUser);

        mockClient.query.mockImplementation((sql) => {
            if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return Promise.resolve();
            if (sql.includes('SELECT * FROM whatsapp_notifications')) {
                return Promise.resolve({
                    rows: [{
                        id: 60,
                        household_id: 1,
                        notification_type: 'CUSTOM_ANNOUNCEMENT',
                        title: 'Notice',
                        message_content: 'Message',
                        recipient_mode: 'GROUP',
                        include_group: true,
                        selected_recipients: [],
                        status: 'WHATSAPP_OPENED'
                    }]
                });
            }
            return Promise.resolve({ rows: [] });
        });

        const revertOpened = await request(app)
            .patch('/api/v1/whatsapp/notifications/60')
            .set('Cookie', `session_token=${token}`)
            .send({ status: 'DRAFT', messageContent: 'Updated' });
        expect(revertOpened.status).toBe(400);
        expect(revertOpened.body.error.message).toMatch(/Invalid status transition from WHATSAPP_OPENED to DRAFT/);

        mockClient.query.mockImplementation((sql) => {
            if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return Promise.resolve();
            if (sql.includes('SELECT * FROM whatsapp_notifications')) {
                return Promise.resolve({
                    rows: [{
                        id: 61,
                        household_id: 1,
                        notification_type: 'CUSTOM_ANNOUNCEMENT',
                        title: 'Notice',
                        message_content: 'Message',
                        recipient_mode: 'GROUP',
                        include_group: true,
                        selected_recipients: [],
                        status: 'MANUALLY_CONFIRMED'
                    }]
                });
            }
            return Promise.resolve({ rows: [] });
        });

        const revertConfirmed = await request(app)
            .patch('/api/v1/whatsapp/notifications/61')
            .set('Cookie', `session_token=${token}`)
            .send({ status: 'DRAFT', messageContent: 'Updated' });
        expect(revertConfirmed.status).toBe(400);
        expect(revertConfirmed.body.error.message).toMatch(/Invalid status transition from MANUALLY_CONFIRMED to DRAFT/);

        const revertToPrepared = await request(app)
            .patch('/api/v1/whatsapp/notifications/61')
            .set('Cookie', `session_token=${token}`)
            .send({ status: 'PREPARED', messageContent: 'Updated' });
        expect(revertToPrepared.status).toBe(400);
    });

    test('composes and prepares MESS_UNAVAILABLE_REVOKED, LEAVE_CREATED, and LEAVE_CANCELLED notifications', async () => {
        db.query.mockImplementation((sql) => {
            if (sql.includes('INSERT INTO whatsapp_templates')) return Promise.resolve({ rows: [] });
            if (sql.includes('FROM whatsapp_templates')) return Promise.resolve({ rows: [] });
            if (sql.includes('FROM mess_unavailability_declarations')) {
                return Promise.resolve({
                    rows: [{
                        id: 14,
                        declaration_date: '2026-10-21',
                        reason: 'Cook absent',
                        status: 'REVOKED',
                        affected_meals: 'breakfast',
                        revocation_reason: 'Cook returned'
                    }]
                });
            }
            if (sql.includes('FROM member_leaves l')) {
                return Promise.resolve({
                    rows: [{
                        id: 19,
                        user_id: 'user_sanjay',
                        member_name: 'Sanjay K',
                        start_date: '2026-10-25',
                        end_date: '2026-10-27',
                        reason: 'Family function',
                        affected_meals: 'all',
                        cancellation_reason: 'Trip postponed'
                    }]
                });
            }
            return Promise.resolve({ rows: [] });
        });

        mockClient.query.mockImplementation((sql) => {
            if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return Promise.resolve();
            if (sql.includes('FROM whatsapp_notifications wn')) return Promise.resolve({ rows: [] });
            if (sql.includes('FROM household_memberships hm')) {
                return Promise.resolve({
                    rows: [{ id: 'user_sanjay', name: 'Sanjay K', whatsapp_phone: '+919876501234', role: 'MEMBER', is_active: true }]
                });
            }
            if (sql.includes('INSERT INTO whatsapp_notifications')) {
                return Promise.resolve({
                    rows: [{
                        id: 88,
                        household_id: 1,
                        notification_type: 'MESS_UNAVAILABLE_REVOKED',
                        title: 'Mess Resumed Notice',
                        message_content: 'Mess resumed',
                        recipient_mode: 'GROUP',
                        include_group: true,
                        selected_recipients: [],
                        metadata: {},
                        status: 'PREPARED',
                        whatsapp_open_count: 0,
                        opened_recipients: []
                    }]
                });
            }
            if (sql.includes('FROM households')) {
                return Promise.resolve({
                    rows: [{ id: 1, name: 'Shared House', whatsapp_group_name: 'House Group', whatsapp_group_link: 'https://chat.whatsapp.com/Test123' }]
                });
            }
            return Promise.resolve({ rows: [] });
        });

        const revokedNotif = await whatsappService.prepareMessUnavailableNotification(1, 14, adminUser, { isRevoked: true });
        expect(revokedNotif.notificationType).toBe('MESS_UNAVAILABLE_REVOKED');
        expect(mockClient.query).toHaveBeenCalledWith(
            expect.stringContaining('INSERT INTO whatsapp_notifications'),
            expect.arrayContaining(['MESS_UNAVAILABLE_REVOKED', 'mess_unavail_revoked_14', 'GROUP', true])
        );

        const leaveCreated = await whatsappService.composeFromDatabase(1, {
            notificationType: 'LEAVE_CREATED',
            relatedEntityId: 19
        });
        expect(leaveCreated.messageContent).toContain('Sanjay K');
        expect(leaveCreated.messageContent).toContain('Family function');
        expect(leaveCreated.defaultRecipientUserIds).toEqual(['user_sanjay']);

        const leaveCancelled = await whatsappService.composeFromDatabase(1, {
            notificationType: 'LEAVE_CANCELLED',
            relatedEntityId: 19
        });
        expect(leaveCancelled.messageContent).toContain('Sanjay K');
        expect(leaveCancelled.messageContent).toContain('cancelled');
        expect(leaveCancelled.unresolvedPlaceholders).toEqual([]);
    });

    test('getNotificationHistory applies search, type, status, date, and recipient filters safely', async () => {
        db.query.mockResolvedValueOnce({ rows: [] });

        await whatsappService.getNotificationHistory(1, {
            search: 'October',
            type: 'PAYMENT_RECEIVED',
            status: 'MANUALLY_CONFIRMED',
            dateFrom: '2026-10-01',
            dateTo: '2026-10-31',
            recipientUserId: 'user_sanjay'
        });

        expect(db.query).toHaveBeenCalledWith(
            expect.stringContaining('wn.notification_type ='),
            expect.arrayContaining([1, 'PAYMENT_RECEIVED', 'MANUALLY_CONFIRMED', '2026-10-01', '2026-10-31', '[{"userId":"user_sanjay"}]', '%October%', 50, 0])
        );
    });
});
