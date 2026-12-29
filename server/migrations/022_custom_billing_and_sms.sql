-- 022_custom_billing_and_sms.sql
-- Adds custom invoice generation tables (with actual vs projected distinction,
-- itemized breakdown, overlap prevention, and payment tracking) and
-- SMS consent + optional SMS gateway delivery queue.

CREATE TABLE IF NOT EXISTS custom_invoices (
    id SERIAL PRIMARY KEY,
    household_id INT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    user_id VARCHAR(255) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    invoice_number VARCHAR(64) NOT NULL,
    preset_type VARCHAR(30) NOT NULL DEFAULT 'CUSTOM' CHECK (
        preset_type IN ('MONTHLY', 'DAYS_7', 'DAYS_10', 'DAYS_15', 'DAYS_30', 'CUSTOM')
    ),
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    actual_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (actual_amount_paise >= 0),
    projected_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (projected_amount_paise >= 0),
    total_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (total_amount_paise >= 0),
    paid_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount_paise >= 0),
    status VARCHAR(30) NOT NULL DEFAULT 'DRAFT' CHECK (
        status IN ('DRAFT', 'FINALIZED', 'VOIDED')
    ),
    snapshot_data JSONB,
    created_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    finalized_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    CHECK (end_date >= start_date)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_invoices_number
ON custom_invoices (household_id, invoice_number);

CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_invoices_active_period
ON custom_invoices (household_id, user_id, start_date, end_date)
WHERE status IN ('DRAFT', 'FINALIZED');

CREATE INDEX IF NOT EXISTS idx_custom_invoices_lookup
ON custom_invoices (household_id, user_id, start_date DESC, end_date DESC);

CREATE TABLE IF NOT EXISTS custom_invoice_payments (
    id SERIAL PRIMARY KEY,
    invoice_id INT NOT NULL REFERENCES custom_invoices(id) ON DELETE CASCADE,
    household_id INT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
    payment_method VARCHAR(50) NOT NULL DEFAULT 'UPI',
    reference_note TEXT,
    idempotency_key VARCHAR(255) UNIQUE NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'VALID' CHECK (status IN ('VALID', 'VOIDED')),
    recorded_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_custom_invoice_payments_invoice
ON custom_invoice_payments (invoice_id, created_at DESC);

ALTER TABLE users
ADD COLUMN IF NOT EXISTS sms_consent BOOLEAN NOT NULL DEFAULT FALSE,
ADD COLUMN IF NOT EXISTS sms_consent_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS sms_opted_out BOOLEAN NOT NULL DEFAULT FALSE,
ADD COLUMN IF NOT EXISTS sms_phone_verified BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE notification_automation_settings
ADD COLUMN IF NOT EXISTS sms_auto_enabled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS sms_delivery_queue (
    id SERIAL PRIMARY KEY,
    household_id INT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    user_id VARCHAR(255) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    notification_id INT REFERENCES notifications(id) ON DELETE SET NULL,
    phone_e164 VARCHAR(20),
    category VARCHAR(50) NOT NULL DEFAULT 'GENERAL',
    title VARCHAR(255),
    message_body TEXT NOT NULL,
    deduplication_key VARCHAR(255),
    status VARCHAR(40) NOT NULL DEFAULT 'QUEUED' CHECK (
        status IN (
            'QUEUED',
            'SENT',
            'FAILED',
            'SKIPPED_NO_CONSENT',
            'SKIPPED_NOT_CONFIGURED',
            'SKIPPED_OPTED_OUT',
            'SKIPPED_UNVERIFIED'
        )
    ),
    attempts INT NOT NULL DEFAULT 0,
    max_attempts INT NOT NULL DEFAULT 3,
    provider_message_id VARCHAR(255),
    last_error TEXT,
    next_retry_at TIMESTAMPTZ,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sms_delivery_dedup
ON sms_delivery_queue (user_id, deduplication_key)
WHERE deduplication_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sms_delivery_status
ON sms_delivery_queue (household_id, status, created_at DESC);
