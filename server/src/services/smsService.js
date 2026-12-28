const db = require('../utils/db');

function isSmsGatewayConfigured() {
  return Boolean(process.env.SMS_GATEWAY_URL && process.env.SMS_GATEWAY_API_KEY);
}

function normalizePhoneE164(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return null;
  const normalized = digits.length === 10 ? `91${digits}` : digits;
  return `+${normalized}`;
}

function buildSmsDraftUri(phone, message) {
  const e164 = normalizePhoneE164(phone);
  if (!e164) return null;
  return `sms:${e164}?body=${encodeURIComponent(message || '')}`;
}

async function listSmsDraftsForHousehold(householdId, message) {
  const res = await db.query(
    `SELECT u.id AS user_id, u.name, u.whatsapp_phone, u.sms_consent, u.sms_opted_out, u.sms_phone_verified
     FROM household_memberships m
     JOIN users u ON m.user_id = u.id
     WHERE m.household_id = $1 AND m.is_active = TRUE
     ORDER BY u.name ASC`,
    [householdId]
  );

  return res.rows.map(r => {
    const e164 = normalizePhoneE164(r.whatsapp_phone);
    return {
      userId: r.user_id,
      name: r.name,
      phoneE164: e164,
      hasPhone: Boolean(e164),
      smsConsent: Boolean(r.sms_consent),
      smsOptedOut: Boolean(r.sms_opted_out),
      smsPhoneVerified: Boolean(r.sms_phone_verified),
      smsUrl: e164 ? buildSmsDraftUri(e164, message) : null
    };
  });
}

async function updateMemberSmsConsent(householdId, userId, { smsConsent, smsOptedOut, smsPhoneVerified }) {
  const memberCheck = await db.query(
    `SELECT 1 FROM household_memberships WHERE household_id = $1 AND user_id = $2`,
    [householdId, userId]
  );
  if (memberCheck.rows.length === 0) {
    const err = new Error('Member not found in household');
    err.status = 404;
    throw err;
  }

  const res = await db.query(
    `UPDATE users
     SET sms_consent = COALESCE($1, sms_consent),
         sms_consent_at = CASE WHEN $1 = TRUE THEN NOW() ELSE sms_consent_at END,
         sms_opted_out = COALESCE($2, sms_opted_out),
         sms_phone_verified = COALESCE($3, sms_phone_verified)
     WHERE id = $4
     RETURNING id, name, sms_consent, sms_opted_out, sms_phone_verified`,
    [
      typeof smsConsent === 'boolean' ? smsConsent : null,
      typeof smsOptedOut === 'boolean' ? smsOptedOut : null,
      typeof smsPhoneVerified === 'boolean' ? smsPhoneVerified : null,
      userId
    ]
  );
  return res.rows[0];
}

async function checkRecipientSmsEligibility(householdId, userId) {
  const res = await db.query(
    `SELECT u.id, u.whatsapp_phone, u.sms_consent, u.sms_opted_out, u.sms_phone_verified,
            m.is_active
     FROM users u
     JOIN household_memberships m ON m.user_id = u.id AND m.household_id = $1
     WHERE u.id = $2`,
    [householdId, userId]
  );
  if (res.rows.length === 0 || !res.rows[0].is_active) {
    return { eligible: false, status: 'SKIPPED_NO_CONSENT', reason: 'Inactive or non-member' };
  }
  const u = res.rows[0];
  if (u.sms_opted_out) {
    return { eligible: false, status: 'SKIPPED_OPTED_OUT', reason: 'Member opted out of SMS' };
  }
  if (!u.sms_consent) {
    return { eligible: false, status: 'SKIPPED_NO_CONSENT', reason: 'Missing explicit SMS consent' };
  }
  if (!u.sms_phone_verified) {
    return { eligible: false, status: 'SKIPPED_UNVERIFIED', reason: 'SMS phone number not verified' };
  }
  const phoneE164 = normalizePhoneE164(u.whatsapp_phone);
  if (!phoneE164) {
    return { eligible: false, status: 'SKIPPED_UNVERIFIED', reason: 'No phone number configured' };
  }
  return { eligible: true, phoneE164 };
}

async function sendViaSmsGateway(phoneE164, messageBody) {
  if (!isSmsGatewayConfigured()) {
    return { ok: false, notConfigured: true, error: 'SMS gateway not configured' };
  }
  const resp = await fetch(process.env.SMS_GATEWAY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.SMS_GATEWAY_API_KEY}`
    },
    body: JSON.stringify({ to: phoneE164, message: messageBody })
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    return { ok: false, error: data.error?.message || `SMS gateway HTTP ${resp.status}` };
  }
  return { ok: true, providerMessageId: data.messageId || data.id || `sms_${Date.now()}` };
}

async function enqueueAndDeliverSms({
  householdId,
  userId,
  notificationId = null,
  category = 'GENERAL',
  title = '',
  messageBody,
  deduplicationKey = null
}) {
  const elig = await checkRecipientSmsEligibility(householdId, userId);
  let initialStatus = 'QUEUED';
  let lastError = null;
  if (!elig.eligible) {
    initialStatus = elig.status;
    lastError = elig.reason;
  } else if (!isSmsGatewayConfigured()) {
    initialStatus = 'SKIPPED_NOT_CONFIGURED';
    lastError = 'Optional SMS gateway is disabled/unconfigured';
  }

  const ins = await db.query(
    `INSERT INTO sms_delivery_queue
     (household_id, user_id, notification_id, phone_e164, category, title, message_body, deduplication_key, status, last_error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (user_id, deduplication_key) WHERE deduplication_key IS NOT NULL DO NOTHING
     RETURNING *`,
    [householdId, userId, notificationId, elig.phoneE164 || null, category, title, messageBody, deduplicationKey, initialStatus, lastError]
  );

  if (ins.rows.length === 0) {
    return { duplicateSuppressed: true };
  }
  const row = ins.rows[0];
  if (initialStatus !== 'QUEUED') {
    return row;
  }

  const result = await sendViaSmsGateway(elig.phoneE164, messageBody);
  if (result.ok) {
    const upd = await db.query(
      `UPDATE sms_delivery_queue
       SET status = 'SENT', attempts = attempts + 1, provider_message_id = $1, sent_at = NOW(), updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [result.providerMessageId, row.id]
    );
    return upd.rows[0];
  }

  const upd = await db.query(
    `UPDATE sms_delivery_queue
     SET status = 'FAILED', attempts = attempts + 1, last_error = $1,
         next_retry_at = NOW() + INTERVAL '5 minutes', updated_at = NOW()
     WHERE id = $2
     RETURNING *`,
    [result.error, row.id]
  );
  return upd.rows[0];
}

async function retryFailedSmsDeliveries(householdId) {
  const pending = await db.query(
    `SELECT * FROM sms_delivery_queue
     WHERE household_id = $1 AND status = 'FAILED' AND attempts < max_attempts
       AND (next_retry_at IS NULL OR next_retry_at <= NOW())
     ORDER BY created_at ASC
     LIMIT 25`,
    [householdId]
  );

  const results = [];
  for (const row of pending.rows) {
    const elig = await checkRecipientSmsEligibility(householdId, row.user_id);
    if (!elig.eligible) {
      await db.query(
        `UPDATE sms_delivery_queue SET status = $1, last_error = $2, updated_at = NOW() WHERE id = $3`,
        [elig.status, elig.reason, row.id]
      );
      results.push({ id: row.id, status: elig.status });
      continue;
    }
    if (!isSmsGatewayConfigured()) {
      await db.query(
        `UPDATE sms_delivery_queue SET status = 'SKIPPED_NOT_CONFIGURED', updated_at = NOW() WHERE id = $1`,
        [row.id]
      );
      results.push({ id: row.id, status: 'SKIPPED_NOT_CONFIGURED' });
      continue;
    }
    const res = await sendViaSmsGateway(elig.phoneE164, row.message_body);
    if (res.ok) {
      await db.query(
        `UPDATE sms_delivery_queue
         SET status = 'SENT', attempts = attempts + 1, provider_message_id = $1, sent_at = NOW(), updated_at = NOW()
         WHERE id = $2`,
        [res.providerMessageId, row.id]
      );
      results.push({ id: row.id, status: 'SENT' });
    } else {
      await db.query(
        `UPDATE sms_delivery_queue
         SET attempts = attempts + 1, last_error = $1, next_retry_at = NOW() + INTERVAL '5 minutes', updated_at = NOW()
         WHERE id = $2`,
        [res.error, row.id]
      );
      results.push({ id: row.id, status: 'FAILED' });
    }
  }
  return results;
}

module.exports = {
  isSmsGatewayConfigured,
  normalizePhoneE164,
  buildSmsDraftUri,
  listSmsDraftsForHousehold,
  updateMemberSmsConsent,
  checkRecipientSmsEligibility,
  enqueueAndDeliverSms,
  retryFailedSmsDeliveries
};
