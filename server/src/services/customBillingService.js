const db = require('../utils/db');
const billingService = require('./billingService');
const { getKolkataDateParts } = require('../utils/dateUtils');

const VALID_PRESETS = ['MONTHLY', 'DAYS_7', 'DAYS_10', 'DAYS_15', 'DAYS_30', 'CUSTOM'];

function addDaysInclusiveEnd(startDate, days) {
  const d = new Date(`${startDate}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days - 1);
  return d.toISOString().split('T')[0];
}

function addOneDay(dateStr) {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().split('T')[0];
}

function validateDateRange(startDate, endDate) {
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateRegex.test(startDate || '') || !dateRegex.test(endDate || '')) {
    const err = new Error('startDate and endDate must be YYYY-MM-DD');
    err.status = 400;
    throw err;
  }
  if (endDate < startDate) {
    const err = new Error('endDate must be on or after startDate');
    err.status = 400;
    throw err;
  }
}

async function checkOverlapForMember(client, householdId, userId, startDate, endDate) {
  // 1. Check active custom_invoices overlap (inclusive start_date..end_date)
  const invOverlap = await client.query(
    `SELECT id, invoice_number, TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
            TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date, status
     FROM custom_invoices
     WHERE household_id = $1 AND user_id = $2
       AND status IN ('DRAFT', 'FINALIZED')
       AND start_date <= $4::date AND end_date >= $3::date
     LIMIT 1`,
    [householdId, userId, startDate, endDate]
  );
  if (invOverlap.rows.length > 0) {
    const row = invOverlap.rows[0];
    return {
      hasOverlap: true,
      overlapSource: 'CUSTOM_INVOICE',
      overlapReason: `Overlaps existing ${row.status} invoice ${row.invoice_number} (${row.start_date} to ${row.end_date})`
    };
  }

  // 2. Check monthly/cycle bills overlap (OPEN, REOPENED, FINALIZED), including legacy billing_month rows
  const billOverlap = await client.query(
    `SELECT id, billing_month, status, paid_amount_paise, total_amount_paise,
            TO_CHAR(COALESCE(period_start, TO_DATE(billing_month || '-01', 'YYYY-MM-DD')), 'YYYY-MM-DD') AS eff_start,
            TO_CHAR((COALESCE(period_end, (TO_DATE(billing_month || '-01', 'YYYY-MM-DD') + INTERVAL '1 month')::date) - INTERVAL '1 day')::date, 'YYYY-MM-DD') AS eff_end,
            TO_CHAR(COALESCE(period_end, (TO_DATE(billing_month || '-01', 'YYYY-MM-DD') + INTERVAL '1 month')::date), 'YYYY-MM-DD') AS eff_end_excl
     FROM bills
     WHERE household_id = $1 AND user_id = $2
       AND status IN ('OPEN', 'REOPENED', 'FINALIZED')
       AND COALESCE(period_start, TO_DATE(billing_month || '-01', 'YYYY-MM-DD')) <= $4::date
       AND (COALESCE(period_end, (TO_DATE(billing_month || '-01', 'YYYY-MM-DD') + INTERVAL '1 month')::date) - INTERVAL '1 day')::date >= $3::date
     FOR UPDATE`,
    [householdId, userId, startDate, endDate]
  );

  const reconcilableOpenBills = [];
  for (const row of billOverlap.rows) {
    if (row.status === 'FINALIZED' || Number(row.paid_amount_paise || 0) > 0) {
      return {
        hasOverlap: true,
        overlapSource: 'PROTECTED_BILL',
        overlapReason: `Overlaps ${row.status === 'FINALIZED' ? 'finalized' : 'partially paid'} bill #${row.id} (${row.eff_start} to ${row.eff_end})`,
        reconcilableOpenBills: []
      };
    }
    reconcilableOpenBills.push(row);
  }

  return {
    hasOverlap: false,
    overlapSource: reconcilableOpenBills.length > 0 ? 'UNPAID_OPEN_BILL_RECONCILE' : null,
    overlapReason: null,
    reconcilableOpenBills
  };
}

async function reconcileUnpaidOpenBills(client, householdId, userId, openBills) {
  for (const bill of openBills) {
    const bd = await billingService.calculateIntervalBreakdown(
      householdId,
      userId,
      bill.eff_start,
      bill.eff_end_excl,
      client,
      { excludeCustomInvoicedDays: true }
    );
    await client.query(
      `UPDATE bills
       SET total_amount_paise = $1,
           snapshot_data = COALESCE(snapshot_data, '{}'::jsonb) || jsonb_build_object(
             'reconciledAt', to_jsonb(NOW()::text),
             'customInvoicedDays', to_jsonb($2::int),
             'chargeableDays', to_jsonb($3::int),
             'dailyBreakdown', $4::jsonb
           ),
           updated_at = NOW()
       WHERE id = $5 AND status IN ('OPEN', 'REOPENED') AND paid_amount_paise = 0`,
      [bd.totalPaise, bd.customInvoicedDays || 0, bd.chargeableDays, JSON.stringify(bd.dailyBreakdown), bill.id]
    );
  }
}

/**
 * Computes itemized daily breakdown distinguishing ACTUAL (<= todayIST) vs PROJECTED (> todayIST).
 * Never charges future days as completed attendance.
 */
async function computeCustomInvoiceBreakdown(client, householdId, userId, startDate, endDate, now = new Date()) {
  const exclusiveEnd = addOneDay(endDate);
  const raw = await billingService.calculateIntervalBreakdown(householdId, userId, startDate, exclusiveEnd, client);
  const todayIST = getKolkataDateParts(now).dateStr;

  let actualAmountPaise = 0;
  let projectedAmountPaise = 0;
  let actualChargeableDays = 0;
  let projectedDays = 0;
  let cancelledDays = 0;
  let leaveDays = 0;
  let messUnavailableDays = 0;

  const itemizedDays = raw.dailyBreakdown.map(day => {
    const isFuture = day.date > todayIST;
    const isNonChargeable = ['CANCELLED', 'ON_LEAVE', 'MESS_UNAVAILABLE'].includes(day.status);

    if (day.status === 'CANCELLED') cancelledDays++;
    if (day.status === 'ON_LEAVE') leaveDays++;
    if (day.status === 'MESS_UNAVAILABLE') messUnavailableDays++;

    if (isFuture) {
      const proj = isNonChargeable ? 0 : (day.chargedPaise || 0);
      if (!isNonChargeable) projectedDays++;
      projectedAmountPaise += proj;
      return {
        ...day,
        dayPhase: 'PROJECTED',
        isFuture: true,
        status: isNonChargeable ? day.status : 'PROJECTED',
        actualPaise: 0,
        projectedPaise: proj,
        chargedPaise: 0
      };
    } else {
      const act = day.chargedPaise || 0;
      if (!isNonChargeable) actualChargeableDays++;
      actualAmountPaise += act;
      return {
        ...day,
        dayPhase: 'ACTUAL',
        isFuture: false,
        actualPaise: act,
        projectedPaise: 0,
        chargedPaise: act
      };
    }
  });

  return {
    todayIST,
    startDate,
    endDate,
    totalDays: itemizedDays.length,
    actualChargeableDays,
    projectedDays,
    cancelledDays,
    leaveDays,
    messUnavailableDays,
    actualAmountPaise,
    projectedAmountPaise,
    totalAmountPaise: actualAmountPaise, // Only actual completed attendance is charged
    dailyBreakdown: itemizedDays
  };
}

async function resolveTargetMembers(client, householdId, targetUserId) {
  if (targetUserId && targetUserId !== 'ALL') {
    const res = await client.query(
      `SELECT u.id, u.name, m.role
       FROM household_memberships m
       JOIN users u ON m.user_id = u.id
       WHERE m.household_id = $1 AND m.user_id = $2`,
      [householdId, targetUserId]
    );
    if (res.rows.length === 0) {
      const err = new Error('Target member not found in household');
      err.status = 404;
      throw err;
    }
    return res.rows;
  }

  const res = await client.query(
    `SELECT u.id, u.name, m.role
     FROM household_memberships m
     JOIN users u ON m.user_id = u.id
     WHERE m.household_id = $1
     ORDER BY u.name ASC`,
    [householdId]
  );
  return res.rows;
}

async function previewCustomInvoices(householdId, { userId = 'ALL', startDate, endDate, presetType = 'CUSTOM' }, now = new Date()) {
  validateDateRange(startDate, endDate);
  const preset = VALID_PRESETS.includes(presetType) ? presetType : 'CUSTOM';

  const client = await db.pool.connect();
  try {
    const members = await resolveTargetMembers(client, householdId, userId);
    const previews = [];

    for (const member of members) {
      const breakdown = await computeCustomInvoiceBreakdown(client, householdId, member.id, startDate, endDate, now);
      const overlap = await checkOverlapForMember(client, householdId, member.id, startDate, endDate);

      previews.push({
        userId: member.id,
        userName: member.name,
        presetType: preset,
        ...breakdown,
        ...overlap
      });
    }

    return previews;
  } finally {
    client.release();
  }
}

async function createCustomInvoices(householdId, { userId = 'ALL', startDate, endDate, presetType = 'CUSTOM', finalize = false }, actingUser, now = new Date()) {
  validateDateRange(startDate, endDate);
  const preset = VALID_PRESETS.includes(presetType) ? presetType : 'CUSTOM';

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const members = await resolveTargetMembers(client, householdId, userId);
    const created = [];

    for (const member of members) {
      // Serialize concurrent invoice/monthly billing per (household, member)
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('billing_member:' || $1::text || ':' || $2::text))`,
        [householdId, member.id]
      );

      const overlap = await checkOverlapForMember(client, householdId, member.id, startDate, endDate);
      if (overlap.hasOverlap) {
        const err = new Error(`${member.name}: ${overlap.overlapReason}`);
        err.status = 409;
        throw err;
      }

      const breakdown = await computeCustomInvoiceBreakdown(client, householdId, member.id, startDate, endDate, now);
      const seqRes = await client.query(`SELECT nextval(pg_get_serial_sequence('custom_invoices', 'id')) AS seq`);
      const seqNum = seqRes.rows[0]?.seq || Math.floor(Math.random() * 9999);
      const monthTag = startDate.slice(0, 7).replace('-', '');
      const invoiceNumber = `INV-${monthTag}-${String(seqNum).padStart(4, '0')}`;
      const status = finalize ? 'FINALIZED' : 'DRAFT';

      const insRes = await client.query(
        `INSERT INTO custom_invoices
         (household_id, user_id, invoice_number, preset_type, start_date, end_date,
          actual_amount_paise, projected_amount_paise, total_amount_paise, paid_amount_paise,
          status, snapshot_data, created_by, finalized_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10, $11, $12, $13)
         RETURNING id, household_id, user_id, invoice_number, preset_type,
                   TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                   TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
                   actual_amount_paise, projected_amount_paise, total_amount_paise, paid_amount_paise,
                   status, snapshot_data, created_at, finalized_at`,
        [
          householdId,
          member.id,
          invoiceNumber,
          preset,
          startDate,
          endDate,
          breakdown.actualAmountPaise,
          breakdown.projectedAmountPaise,
          breakdown.totalAmountPaise,
          status,
          JSON.stringify(breakdown),
          actingUser?.id || null,
          finalize ? new Date().toISOString() : null
        ]
      );

      created.push({
        ...insRes.rows[0],
        userName: member.name,
        reconciledOpenBillIds: (overlap.reconcilableOpenBills || []).map(b => b.id)
      });

      if (overlap.reconcilableOpenBills && overlap.reconcilableOpenBills.length > 0) {
        await reconcileUnpaidOpenBills(client, householdId, member.id, overlap.reconcilableOpenBills);
      }
    }

    await client.query('COMMIT');
    return created;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function listCustomInvoices(householdId, actingUser, { userId } = {}) {
  const isAdmin = actingUser?.role === 'ADMIN';
  const targetUser = isAdmin ? (userId || null) : actingUser?.id;

  const params = [householdId];
  let userFilter = '';
  if (targetUser) {
    params.push(targetUser);
    userFilter = `AND ci.user_id = $${params.length}`;
  }

  const res = await db.query(
    `SELECT ci.id, ci.household_id, ci.user_id, u.name AS user_name,
            ci.invoice_number, ci.preset_type,
            TO_CHAR(ci.start_date, 'YYYY-MM-DD') AS start_date,
            TO_CHAR(ci.end_date, 'YYYY-MM-DD') AS end_date,
            ci.actual_amount_paise, ci.projected_amount_paise,
            ci.total_amount_paise, ci.paid_amount_paise,
            ci.status, ci.snapshot_data, ci.created_at, ci.finalized_at
     FROM custom_invoices ci
     JOIN users u ON ci.user_id = u.id
     WHERE ci.household_id = $1 ${userFilter}
     ORDER BY ci.start_date DESC, ci.id DESC`,
    params
  );

  return res.rows.map(r => ({
    ...r,
    balancePaise: Math.max(0, r.total_amount_paise - r.paid_amount_paise),
    paymentStatus: r.paid_amount_paise >= r.total_amount_paise && r.total_amount_paise > 0
      ? 'PAID'
      : r.paid_amount_paise > 0
      ? 'PARTIAL'
      : r.total_amount_paise === 0
      ? 'PAID'
      : 'PENDING'
  }));
}

async function finalizeCustomInvoice(householdId, invoiceId, actingUser) {
  const res = await db.query(
    `UPDATE custom_invoices
     SET status = 'FINALIZED', finalized_at = COALESCE(finalized_at, NOW()), updated_at = NOW()
     WHERE id = $1 AND household_id = $2 AND status = 'DRAFT'
     RETURNING id, household_id, user_id, invoice_number, preset_type,
               TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
               TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
               actual_amount_paise, projected_amount_paise, total_amount_paise, paid_amount_paise,
               status, finalized_at`,
    [invoiceId, householdId]
  );
  if (res.rows.length === 0) {
    const err = new Error('Draft custom invoice not found or already finalized/voided');
    err.status = 404;
    throw err;
  }
  return res.rows[0];
}

async function recordCustomInvoicePayment(householdId, invoiceId, { amountPaise, paymentMethod = 'UPI', referenceNote = '', idempotencyKey }, actingUser) {
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    const err = new Error('amountPaise must be a positive integer');
    err.status = 400;
    throw err;
  }
  const key = idempotencyKey || `ci_${invoiceId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    const replay = await client.query(
      `SELECT id, invoice_id, amount_paise, payment_method, reference_note, idempotency_key, status, created_at
       FROM custom_invoice_payments
       WHERE idempotency_key = $1`,
      [key]
    );
    if (replay.rows.length > 0) {
      await client.query('COMMIT');
      return { ...replay.rows[0], isIdempotentReplay: true };
    }

    const invRes = await client.query(
      `SELECT id, total_amount_paise, paid_amount_paise, status
       FROM custom_invoices
       WHERE id = $1 AND household_id = $2
       FOR UPDATE`,
      [invoiceId, householdId]
    );
    if (invRes.rows.length === 0) {
      const err = new Error('Custom invoice not found');
      err.status = 404;
      throw err;
    }
    const inv = invRes.rows[0];
    if (inv.status === 'VOIDED') {
      const err = new Error('Cannot record payment on a voided invoice');
      err.status = 400;
      throw err;
    }
    const remaining = inv.total_amount_paise - inv.paid_amount_paise;
    if (amountPaise > remaining) {
      const err = new Error(`Payment ₹${(amountPaise / 100).toFixed(2)} exceeds remaining balance ₹${(remaining / 100).toFixed(2)}`);
      err.status = 400;
      throw err;
    }

    const payRes = await client.query(
      `INSERT INTO custom_invoice_payments
       (invoice_id, household_id, amount_paise, payment_method, reference_note, idempotency_key, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, invoice_id, amount_paise, payment_method, reference_note, idempotency_key, status, created_at`,
      [invoiceId, householdId, amountPaise, paymentMethod, referenceNote, key, actingUser?.id || null]
    );

    await client.query(
      `UPDATE custom_invoices
       SET paid_amount_paise = paid_amount_paise + $1, updated_at = NOW()
       WHERE id = $2`,
      [amountPaise, invoiceId]
    );

    await client.query('COMMIT');
    return { ...payRes.rows[0], isIdempotentReplay: false };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function getCustomInvoicePayments(householdId, invoiceId, actingUser) {
  const invRes = await db.query(
    `SELECT id, user_id FROM custom_invoices WHERE id = $1 AND household_id = $2`,
    [invoiceId, householdId]
  );
  if (invRes.rows.length === 0) {
    const err = new Error('Custom invoice not found');
    err.status = 404;
    throw err;
  }
  if (actingUser?.role !== 'ADMIN' && invRes.rows[0].user_id !== actingUser?.id) {
    const err = new Error('Forbidden');
    err.status = 403;
    throw err;
  }

  const res = await db.query(
    `SELECT id, invoice_id, amount_paise, payment_method, reference_note, status, created_at
     FROM custom_invoice_payments
     WHERE invoice_id = $1 AND household_id = $2
     ORDER BY created_at DESC`,
    [invoiceId, householdId]
  );
  return res.rows;
}

async function getCustomInvoiceReceiptData(householdId, invoiceId, actingUser) {
  const invRes = await db.query(
    `SELECT ci.id, ci.household_id, ci.user_id, u.name AS user_name,
            ci.invoice_number, ci.preset_type,
            TO_CHAR(ci.start_date, 'YYYY-MM-DD') AS start_date,
            TO_CHAR(ci.end_date, 'YYYY-MM-DD') AS end_date,
            ci.actual_amount_paise, ci.projected_amount_paise,
            ci.total_amount_paise, ci.paid_amount_paise,
            ci.status, ci.snapshot_data, ci.created_at, ci.finalized_at
     FROM custom_invoices ci
     JOIN users u ON ci.user_id = u.id
     WHERE ci.id = $1 AND ci.household_id = $2`,
    [invoiceId, householdId]
  );
  if (invRes.rows.length === 0) {
    const err = new Error('Custom invoice not found');
    err.status = 404;
    throw err;
  }
  const invoice = invRes.rows[0];
  if (actingUser?.role !== 'ADMIN' && invoice.user_id !== actingUser?.id) {
    const err = new Error('Forbidden');
    err.status = 403;
    throw err;
  }

  const payments = await getCustomInvoicePayments(householdId, invoiceId, actingUser);
  const balancePaise = Math.max(0, invoice.total_amount_paise - invoice.paid_amount_paise);

  return {
    invoice: {
      ...invoice,
      balancePaise
    },
    payments: payments.filter(p => p.status === 'VALID')
  };
}

module.exports = {
  addDaysInclusiveEnd,
  computeCustomInvoiceBreakdown,
  previewCustomInvoices,
  createCustomInvoices,
  listCustomInvoices,
  finalizeCustomInvoice,
  recordCustomInvoicePayment,
  getCustomInvoicePayments,
  getCustomInvoiceReceiptData
};
