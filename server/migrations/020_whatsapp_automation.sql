-- 020_whatsapp_automation.sql
-- Adds member WhatsApp consent/opt-out tracking, household automation switches,
-- and Official WhatsApp Cloud API delivery queue.

ALTER TABLE users
ADD COLUMN IF NOT EXISTS whatsapp_consent BOOLEAN NOT NULL DEFAULT FALSE,
ADD COLUMN IF NOT EXISTS whatsapp_consent_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS whatsapp_opted_out BOOLEAN NOT NULL DEFAULT FALSE,
ADD COLUMN IF NOT EXISTS whatsapp_phone_verified BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS notification_automation_settings (
    household_id INT PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
    auto_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    whatsapp_auto_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    cat_food BOOLEAN NOT NULL DEFAULT TRUE,
    cat_chores BOOLEAN NOT NULL DEFAULT TRUE,
    cat_payments BOOLEAN NOT NULL DEFAULT TRUE,
    cat_expenses BOOLEAN NOT NULL DEFAULT TRUE,
    cat_menus BOOLEAN NOT NULL DEFAULT TRUE,
    cat_announcements BOOLEAN NOT NULL DEFAULT TRUE,
    updated_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS whatsapp_delivery_queue (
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
        status IN ('QUEUED', 'SENT', 'FAILED', 'SKIPPED_NO_CONSENT', 'SKIPPED_NOT_CONFIGURED', 'SKIPPED_OPTED_OUT')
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

CREATE UNIQUE INDEX IF NOT EXISTS idx_wa_delivery_dedup
ON whatsapp_delivery_queue (user_id, deduplication_key)
WHERE deduplication_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_wa_delivery_status
ON whatsapp_delivery_queue (household_id, status, created_at DESC);
