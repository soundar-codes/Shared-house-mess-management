-- Rollback script for 019_household_hub.sql
-- Safely drops only the new hub tables/columns added by 019 without touching existing tables/records.

BEGIN;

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

DELETE FROM migrations WHERE name = '019_household_hub.sql';

COMMIT;
