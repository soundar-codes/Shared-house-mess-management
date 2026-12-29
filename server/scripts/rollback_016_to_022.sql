-- Rollback script for migrations 016 through 022 (reverse order: 022 -> 021 -> 020 -> 019 -> 018 -> 017 -> 016)
-- Safely reverts all upgrade schema changes without touching 001-015 tables or existing user/financial records.

BEGIN;

-- Revert 022_custom_billing_and_sms.sql
DROP INDEX IF EXISTS idx_sms_delivery_status;
DROP INDEX IF EXISTS idx_sms_delivery_dedup;
DROP TABLE IF EXISTS sms_delivery_queue CASCADE;

ALTER TABLE notification_automation_settings
DROP COLUMN IF EXISTS sms_auto_enabled;

ALTER TABLE users
DROP COLUMN IF EXISTS sms_phone_verified,
DROP COLUMN IF EXISTS sms_opted_out,
DROP COLUMN IF EXISTS sms_consent_at,
DROP COLUMN IF EXISTS sms_consent;

DROP INDEX IF EXISTS idx_custom_invoice_payments_invoice;
DROP TABLE IF EXISTS custom_invoice_payments CASCADE;

DROP INDEX IF EXISTS idx_custom_invoices_lookup;
DROP INDEX IF EXISTS idx_custom_invoices_active_period;
DROP INDEX IF EXISTS idx_custom_invoices_number;
DROP TABLE IF EXISTS custom_invoices CASCADE;

-- Revert 021_push_queue_cancelled_status.sql
UPDATE push_queue SET status = 'EXPIRED_DEVICE' WHERE status = 'CANCELLED_STALE';

ALTER TABLE push_queue
DROP CONSTRAINT IF EXISTS push_queue_status_check;

ALTER TABLE push_queue
ADD CONSTRAINT push_queue_status_check CHECK (
    status IN ('QUEUED', 'ACCEPTED', 'FAILED', 'EXPIRED_DEVICE')
);

-- Revert 020_whatsapp_automation.sql
DROP INDEX IF EXISTS idx_wa_delivery_status;
DROP INDEX IF EXISTS idx_wa_delivery_dedup;
DROP TABLE IF EXISTS whatsapp_delivery_queue CASCADE;
DROP TABLE IF EXISTS notification_automation_settings CASCADE;

ALTER TABLE users
DROP COLUMN IF EXISTS whatsapp_consent,
DROP COLUMN IF EXISTS whatsapp_consent_at,
DROP COLUMN IF EXISTS whatsapp_opted_out,
DROP COLUMN IF EXISTS whatsapp_phone_verified;

-- Revert 019_household_hub.sql
DROP TABLE IF EXISTS upi_payment_submissions CASCADE;
DROP TABLE IF EXISTS upi_accounts CASCADE;
DROP TABLE IF EXISTS pantry_transactions CASCADE;
DROP TABLE IF EXISTS pantry CASCADE;
DROP TABLE IF EXISTS house_menus CASCADE;
DROP TABLE IF EXISTS expense_audit_history CASCADE;
DROP TABLE IF EXISTS expense_shares CASCADE;
DROP TABLE IF EXISTS shared_expenses CASCADE;
DROP TABLE IF EXISTS push_queue CASCADE;
DROP TABLE IF EXISTS browser_devices CASCADE;
DROP TABLE IF EXISTS notification_preferences CASCADE;

ALTER TABLE households
DROP COLUMN IF EXISTS food_cancel_deadline_hour,
DROP COLUMN IF EXISTS food_cancel_deadline_minute;

DROP INDEX IF EXISTS idx_notifications_user_scope_read;

ALTER TABLE notifications
DROP COLUMN IF EXISTS household_id,
DROP COLUMN IF EXISTS scope,
DROP COLUMN IF EXISTS category,
DROP COLUMN IF EXISTS link_url,
DROP COLUMN IF EXISTS metadata,
DROP COLUMN IF EXISTS read_at,
DROP COLUMN IF EXISTS sender_id;

-- Revert 018_add_affected_meals_to_food_and_leaves.sql
ALTER TABLE mess_unavailability_declarations
DROP COLUMN IF EXISTS affected_meals;

ALTER TABLE member_leaves
DROP COLUMN IF EXISTS affected_meals;

-- Revert 017_add_whatsapp_notification_center.sql
DROP INDEX IF EXISTS idx_whatsapp_notif_lookup;
DROP INDEX IF EXISTS idx_whatsapp_notif_event_key;
DROP TABLE IF EXISTS whatsapp_notifications CASCADE;
DROP TABLE IF EXISTS whatsapp_templates CASCADE;

-- Revert 016_add_whatsapp_phone_and_group.sql
ALTER TABLE households
DROP COLUMN IF EXISTS whatsapp_group_name,
DROP COLUMN IF EXISTS whatsapp_group_link;

ALTER TABLE users
DROP COLUMN IF EXISTS whatsapp_phone;

DELETE FROM migrations
WHERE name IN (
  '016_add_whatsapp_phone_and_group.sql',
  '017_add_whatsapp_notification_center.sql',
  '018_add_affected_meals_to_food_and_leaves.sql',
  '019_household_hub.sql',
  '020_whatsapp_automation.sql',
  '021_push_queue_cancelled_status.sql',
  '022_custom_billing_and_sms.sql'
);

COMMIT;
