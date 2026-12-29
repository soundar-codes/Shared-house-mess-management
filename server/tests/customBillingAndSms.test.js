const request = require('supertest');
const app = require('../src/app');
const db = require('../src/utils/db');
const { createSession } = require('../src/services/authService');
const smsService = require('../src/services/smsService');
const { getKolkataDateParts } = require('../src/utils/dateUtils');

describe('Custom Automatic Billing & SMS Integration', () => {
  let adminCookie;
  let memberCookie;

  function shiftDate(dateStr, deltaDays) {
    const d = new Date(`${dateStr}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + deltaDays);
    return d.toISOString().split('T')[0];
  }

  beforeAll(async () => {
    // Ensure migration 022 tables/columns exist in test DB
    const fs = require('fs');
    const path = require('path');
    const sql022 = fs.readFileSync(
      path.join(__dirname, '../migrations/022_custom_billing_and_sms.sql'),
      'utf8'
    );
    await db.query(sql022);

    const adminSess = await createSession('user_soundar');
    adminCookie = `session_token=${adminSess.token}`;

    const memberSess = await createSession('user_sanjay');
    memberCookie = `session_token=${memberSess.token}`;
  });

  afterAll(async () => {
    await db.query(`DELETE FROM custom_invoices WHERE invoice_number LIKE 'INV-%'`);
    await db.query(`DELETE FROM sms_delivery_queue WHERE deduplication_key LIKE 'test_sms_%'`);
    await db.pool.end();
  });

  test('Preview distinguishes actual past/today days vs projected future days without charging future days', async () => {
    const todayIst = getKolkataDateParts(new Date()).dateStr;
    const startDate = shiftDate(todayIst, -3);
    const endDate = shiftDate(todayIst, 3); // 4 actual days + 3 future days

    const res = await request(app)
      .post('/api/v1/billing/custom-invoices/preview')
      .set('Cookie', adminCookie)
      .send({ userId: 'user_soundar', startDate, endDate, presetType: 'DAYS_7' });

    expect(res.status).toBe(200);
    expect(res.body.previews).toHaveLength(1);
    const p = res.body.previews[0];
    expect(p.totalDays).toBe(7);
    expect(p.projectedDays).toBe(3);
    expect(p.projectedAmountPaise).toBeGreaterThan(0);
    expect(p.totalAmountPaise).toBe(p.actualAmountPaise);
    expect(p.dailyBreakdown.filter(d => d.dayPhase === 'PROJECTED')).toHaveLength(3);
    expect(p.dailyBreakdown.filter(d => d.dayPhase === 'PROJECTED').every(d => d.actualPaise === 0)).toBe(true);
  });

  test('Create, prevent overlap, finalize, record payment, isolate member access, and download receipt', async () => {
    const todayIst = getKolkataDateParts(new Date()).dateStr;
    const startDate = shiftDate(todayIst, -6);
    const endDate = todayIst;

    // 1. Create draft invoice for user_soundar
    const createRes = await request(app)
      .post('/api/v1/billing/custom-invoices')
      .set('Cookie', adminCookie)
      .send({ userId: 'user_soundar', startDate, endDate, presetType: 'DAYS_7', finalize: false });

    expect(createRes.status).toBe(201);
    expect(createRes.body.invoices).toHaveLength(1);
    const inv = createRes.body.invoices[0];
    expect(inv.status).toBe('DRAFT');
    expect(inv.actual_amount_paise).toBeGreaterThan(0);

    // 2. Overlap check rejects duplicate/overlapping range with 409
    const overlapRes = await request(app)
      .post('/api/v1/billing/custom-invoices')
      .set('Cookie', adminCookie)
      .send({ userId: 'user_soundar', startDate: shiftDate(startDate, 1), endDate, presetType: 'CUSTOM' });
    expect(overlapRes.status).toBe(409);

    // 3. Member isolation: user_sanjay cannot access user_soundar's receipt
    const forbiddenReceipt = await request(app)
      .get(`/api/v1/billing/custom-invoices/${inv.id}/receipt`)
      .set('Cookie', memberCookie);
    expect(forbiddenReceipt.status).toBe(403);

    // 4. Finalize & record partial payment
    const finRes = await request(app)
      .post(`/api/v1/billing/custom-invoices/${inv.id}/finalize`)
      .set('Cookie', adminCookie);
    expect(finRes.status).toBe(200);
    expect(finRes.body.invoice.status).toBe('FINALIZED');

    const payRes = await request(app)
      .post(`/api/v1/billing/custom-invoices/${inv.id}/pay`)
      .set('Cookie', adminCookie)
      .send({ amountPaise: 10000, paymentMethod: 'UPI', referenceNote: 'UTR123', idempotencyKey: `test_pay_${inv.id}` });
    expect(payRes.status).toBe(201);

    // 5. Downloadable HTML receipt
    const htmlReceipt = await request(app)
      .get(`/api/v1/billing/custom-invoices/${inv.id}/receipt?format=html`)
      .set('Cookie', adminCookie);
    expect(htmlReceipt.status).toBe(200);
    expect(htmlReceipt.headers['content-type']).toContain('text/html');
    expect(htmlReceipt.text).toContain(inv.invoice_number);
  });

  test('Custom 10-day billing prevents monthly billing from charging those same dates again', async () => {
    // Use an isolated past month 2025-05 so it never collides with 2026-10 fixtures
    const startDate = '2025-05-01';
    const endDate = '2025-05-10'; // 10 days

    const createRes = await request(app)
      .post('/api/v1/billing/custom-invoices')
      .set('Cookie', adminCookie)
      .send({ userId: 'user_soundar', startDate, endDate, presetType: 'DAYS_10', finalize: true });

    expect(createRes.status).toBe(201);
    const inv10 = createRes.body.invoices[0];
    expect(inv10.preset_type).toBe('DAYS_10');
    expect(inv10.actual_amount_paise).toBeGreaterThan(0);

    // Run monthly/interval breakdown with excludeCustomInvoicedDays: true for 2025-05-01..2025-06-01
    const billingService = require('../src/services/billingService');
    const breakdown = await billingService.calculateIntervalBreakdown(
      1,
      'user_soundar',
      '2025-05-01',
      '2025-06-01',
      db,
      { excludeCustomInvoicedDays: true }
    );

    expect(breakdown.customInvoicedDays).toBe(10);
    expect(breakdown.chargeableDays).toBe(21); // 31 - 10 = 21 remaining days
    const excludedDays = breakdown.dailyBreakdown.filter(d => d.status === 'ALREADY_INVOICED_CUSTOM');
    expect(excludedDays).toHaveLength(10);
    expect(excludedDays.every(d => d.chargedPaise === 0)).toBe(true);
  });

  test('SMS draft URI encodes Tamil, English, emojis, amounts, and multiline text', () => {
    const msg = 'வணக்கம் Soundar!\nMess Bill: ₹1,250.00 💰\nPlease pay by Friday.';
    const uri = smsService.buildSmsDraftUri('9876543210', msg);
    expect(uri).toMatch(/^sms:\+919876543210\?body=/);
    const decoded = decodeURIComponent(uri.split('?body=')[1]);
    expect(decoded).toBe(msg);
  });

  test('SMS gateway remains disabled by default and suppresses duplicates', async () => {
    expect(smsService.isSmsGatewayConfigured()).toBe(false);
    const key = `test_sms_${Date.now()}`;
    const first = await smsService.enqueueAndDeliverSms({
      householdId: 1,
      userId: 'user_soundar',
      messageBody: 'Test SMS',
      deduplicationKey: key
    });
    expect(['SKIPPED_NO_CONSENT', 'SKIPPED_NOT_CONFIGURED', 'SKIPPED_UNVERIFIED']).toContain(first.status);

    const dup = await smsService.enqueueAndDeliverSms({
      householdId: 1,
      userId: 'user_soundar',
      messageBody: 'Test SMS',
      deduplicationKey: key
    });
    expect(dup.duplicateSuppressed).toBe(true);
  });

  test('Simultaneous overlapping custom invoice creation is serialized so only one succeeds (201) and the other fails (409)', async () => {
    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/v1/billing/custom-invoices')
        .set('Cookie', adminCookie)
        .send({ userId: 'user_soundar', startDate: '2025-06-01', endDate: '2025-06-10', presetType: 'DAYS_10', finalize: true }),
      request(app)
        .post('/api/v1/billing/custom-invoices')
        .set('Cookie', adminCookie)
        .send({ userId: 'user_soundar', startDate: '2025-06-05', endDate: '2025-06-15', presetType: 'CUSTOM', finalize: true })
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);
  });

  test('Finalized monthly bill blocks creating an overlapping custom invoice (409) and receipt/list privacy is enforced', async () => {
    // Insert a finalized monthly bill for 2025-07 for user_soundar
    const billRes = await db.query(
      `INSERT INTO bills (household_id, user_id, billing_month, period_start, period_end, total_amount_paise, status)
       VALUES (1, 'user_soundar', '2025-07', '2025-07-01', '2025-08-01', 130000, 'FINALIZED')
       RETURNING id`
    );
    const billId = billRes.rows[0].id;
    try {
      const blockedCustom = await request(app)
        .post('/api/v1/billing/custom-invoices')
        .set('Cookie', adminCookie)
        .send({ userId: 'user_soundar', startDate: '2025-07-05', endDate: '2025-07-14', presetType: 'DAYS_10', finalize: false });
      expect(blockedCustom.status).toBe(409);

      // Member list isolation: member only sees their own invoices
      const memberList = await request(app)
        .get('/api/v1/billing/custom-invoices')
        .set('Cookie', memberCookie);
      expect(memberList.status).toBe(200);
      expect(memberList.body.invoices.every(i => i.user_id === 'user_sanjay')).toBe(true);

      // Unauthenticated receipt access returns 401
      const unauthReceipt = await request(app).get('/api/v1/billing/custom-invoices/1/receipt');
      expect(unauthReceipt.status).toBe(401);
    } finally {
      await db.query('DELETE FROM bills WHERE id = $1', [billId]);
    }
  });

  test('Concurrent SMS enqueueing with the same deduplicationKey suppresses duplicates', async () => {
    const key = `test_sms_concurrent_${Date.now()}`;
    const [s1, s2] = await Promise.all([
      smsService.enqueueAndDeliverSms({ householdId: 1, userId: 'user_soundar', messageBody: 'Concurrent SMS', deduplicationKey: key }),
      smsService.enqueueAndDeliverSms({ householdId: 1, userId: 'user_soundar', messageBody: 'Concurrent SMS', deduplicationKey: key })
    ]);
    const suppressedCount = [s1, s2].filter(x => x.duplicateSuppressed).length;
    expect(suppressedCount).toBe(1);
  });

  test('Legacy unpaid OPEN bill is safely reconciled on custom 10-day invoice, while partially paid OPEN bill is protected (409)', async () => {
    // 1. Insert legacy OPEN unpaid bill for 2025-08 (period_start IS NULL)
    const openBillRes = await db.query(
      `INSERT INTO bills (household_id, user_id, billing_month, total_amount_paise, paid_amount_paise, status)
       VALUES (1, 'user_soundar', '2025-08', 403000, 0, 'OPEN')
       RETURNING id, total_amount_paise`
    );
    const openBillId = openBillRes.rows[0].id;

    // 2. Insert partially paid OPEN bill for 2025-09 for user_sanjay
    const paidBillRes = await db.query(
      `INSERT INTO bills (household_id, user_id, billing_month, period_start, period_end, total_amount_paise, paid_amount_paise, status)
       VALUES (1, 'user_sanjay', '2025-09', '2025-09-01', '2025-10-01', 390000, 50000, 'OPEN')
       RETURNING id`
    );
    const paidBillId = paidBillRes.rows[0].id;

    try {
      // Creating 10-day custom invoice on 2025-08-01..2025-08-10 succeeds & reconciles legacy open bill
      const invRes = await request(app)
        .post('/api/v1/billing/custom-invoices')
        .set('Cookie', adminCookie)
        .send({ userId: 'user_soundar', startDate: '2025-08-01', endDate: '2025-08-10', presetType: 'DAYS_10', finalize: true });
      expect(invRes.status).toBe(201);
      expect(invRes.body.invoices[0].reconciledOpenBillIds).toContain(openBillId);

      const updatedOpen = await db.query('SELECT total_amount_paise, snapshot_data FROM bills WHERE id = $1', [openBillId]);
      expect(updatedOpen.rows[0].total_amount_paise).toBeLessThan(403000);
      expect(updatedOpen.rows[0].snapshot_data.customInvoicedDays).toBe(10);

      // Creating overlapping custom invoice against partially paid OPEN bill is blocked (409)
      const blockedPaid = await request(app)
        .post('/api/v1/billing/custom-invoices')
        .set('Cookie', adminCookie)
        .send({ userId: 'user_sanjay', startDate: '2025-09-01', endDate: '2025-09-10', presetType: 'DAYS_10', finalize: false });
      expect(blockedPaid.status).toBe(409);
    } finally {
      await db.query('DELETE FROM bills WHERE id = ANY($1::int[])', [[openBillId, paidBillId]]);
    }
  });

  test('Simultaneous custom 10-day invoice and monthly bill generation never double-charges the same dates', async () => {
    const billingService = require('../src/services/billingService');
    const [customRes, monthlyRes] = await Promise.all([
      request(app)
        .post('/api/v1/billing/custom-invoices')
        .set('Cookie', adminCookie)
        .send({ userId: 'user_mukesh', startDate: '2025-10-01', endDate: '2025-10-10', presetType: 'DAYS_10', finalize: true }),
      billingService.generateMonthlyBills(1, '2025-10', { id: 'user_soundar', role: 'ADMIN' })
    ]);

    expect(customRes.status).toBe(201);
    const mukeshMonthly = await db.query(
      `SELECT id, total_amount_paise, snapshot_data FROM bills WHERE household_id = 1 AND user_id = 'user_mukesh' AND billing_month = '2025-10'`
    );
    try {
      expect(mukeshMonthly.rows.length).toBe(1);
      expect(mukeshMonthly.rows[0].snapshot_data.customInvoicedDays).toBe(10);
    } finally {
      await db.query(`DELETE FROM bills WHERE household_id = 1 AND billing_month = '2025-10'`);
    }
  });

  test('whatsappService.resolveRecipients enforces INDIVIDUAL, MULTIPLE, ignore conflicting includeGroup, and payment owner privacy', async () => {
    const whatsappService = require('../src/services/whatsappService');

    // 1. INDIVIDUAL ignores conflicting includeGroup: true and requires 1 active member
    const ind = await whatsappService.resolveRecipients(1, {
      recipientMode: 'INDIVIDUAL',
      recipientUserIds: ['user_sanjay'],
      includeGroup: true,
      notificationType: 'CUSTOM_ANNOUNCEMENT'
    });
    expect(ind.includeGroup).toBe(false);
    expect(ind.selectedRecipients).toHaveLength(1);

    await expect(
      whatsappService.resolveRecipients(1, {
        recipientMode: 'INDIVIDUAL',
        recipientUserIds: ['user_sanjay', 'user_mukesh'],
        notificationType: 'CUSTOM_ANNOUNCEMENT'
      })
    ).rejects.toThrow(/exactly one active/i);

    // 2. MULTIPLE ignores conflicting includeGroup: true
    const mult = await whatsappService.resolveRecipients(1, {
      recipientMode: 'MULTIPLE',
      recipientUserIds: ['user_sanjay', 'user_mukesh'],
      includeGroup: true,
      notificationType: 'CUSTOM_ANNOUNCEMENT'
    });
    expect(mult.includeGroup).toBe(false);
    expect(mult.selectedRecipients.map(r => r.userId).sort()).toEqual(['user_mukesh', 'user_sanjay']);

    // 3. PAYMENT_RECEIVED restricts to actual payment owner
    const bRes = await db.query(
      `INSERT INTO bills (household_id, user_id, billing_month, total_amount_paise, paid_amount_paise, status)
       VALUES (1, 'user_sanjay', '2025-11', 130000, 50000, 'OPEN') RETURNING id`
    );
    const pRes = await db.query(
      `INSERT INTO payments (bill_id, amount_paise, idempotency_key, status)
       VALUES ($1, 50000, $2, 'VALID') RETURNING id`,
      [bRes.rows[0].id, `test_owner_${Date.now()}`]
    );
    try {
      await expect(
        whatsappService.resolveRecipients(1, {
          recipientMode: 'INDIVIDUAL',
          recipientUserIds: ['user_mukesh'],
          notificationType: 'PAYMENT_RECEIVED',
          relatedEntityType: 'PAYMENT',
          relatedEntityId: String(pRes.rows[0].id)
        })
      ).rejects.toThrow(/actual payment owner/i);
    } finally {
      await db.query('DELETE FROM payments WHERE id = $1', [pRes.rows[0].id]);
      await db.query('DELETE FROM bills WHERE id = $1', [bRes.rows[0].id]);
    }
  });
});
