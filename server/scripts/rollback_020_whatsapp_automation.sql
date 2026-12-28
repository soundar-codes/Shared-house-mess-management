-- Rollback script for 020_whatsapp_automation.sql
BEGIN;

DROP INDEX IF EXISTS idx_wa_delivery_status;
DROP INDEX IF EXISTS idx_wa_delivery_dedup;
DROP TABLE IF EXISTS whatsapp_delivery_queue CASCADE;
DROP TABLE IF EXISTS notification_automation_settings CASCADE;

ALTER TABLE users
DROP COLUMN IF EXISTS whatsapp_consent,
DROP COLUMN IF EXISTS whatsapp_consent_at,
DROP COLUMN IF EXISTS whatsapp_opted_out,
DROP COLUMN IF EXISTS whatsapp_phone_verified;

DELETE FROM migrations WHERE name = '020_whatsapp_automation.sql';

COMMIT;
