-- rollback_022_custom_billing_and_sms.sql
BEGIN;

DROP INDEX IF EXISTS idx_sms_delivery_status;
DROP INDEX IF EXISTS idx_sms_delivery_dedup;
DROP TABLE IF EXISTS sms_delivery_queue;

ALTER TABLE notification_automation_settings
DROP COLUMN IF EXISTS sms_auto_enabled;

ALTER TABLE users
DROP COLUMN IF EXISTS sms_phone_verified,
DROP COLUMN IF EXISTS sms_opted_out,
DROP COLUMN IF EXISTS sms_consent_at,
DROP COLUMN IF EXISTS sms_consent;

DROP INDEX IF EXISTS idx_custom_invoice_payments_invoice;
DROP TABLE IF EXISTS custom_invoice_payments;

DROP INDEX IF EXISTS idx_custom_invoices_lookup;
DROP INDEX IF EXISTS idx_custom_invoices_active_period;
DROP INDEX IF EXISTS idx_custom_invoices_number;
DROP TABLE IF EXISTS custom_invoices;

DELETE FROM migrations WHERE name = '022_custom_billing_and_sms.sql';

COMMIT;
