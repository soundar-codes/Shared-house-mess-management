# Database Migration Report

**Migration Added:** `server/migrations/019_household_hub.sql`
**Rollback Script:** `server/scripts/rollback_019_household_hub.sql`

## Verification Summary (Isolated PostgreSQL 18)
- **Migrations `001`–`019` applied cleanly:** Yes (`npm run migrate --prefix server`).
- **Idempotency verified:** Running `npm run migrate --prefix server` a second time reported `No pending migrations.`
- **Rollback & recovery verified:** Executed `server/scripts/rollback_019_household_hub.sql` against `shared_house_test`, confirmed clean `COMMIT`, and re-applied `019_household_hub.sql` cleanly.
- **Production database:** **NOT TOUCHED** (awaiting user approval and production `DATABASE_URL`).

## New & Enhanced Structures
- `notifications` (enhanced with `household_id`, `scope`, `category`, `link_url`, `metadata`, `read_at`, `sender_id`)
- `notification_preferences`
- `browser_devices`
- `push_queue`
- `shared_expenses` (with partial unique index on `(household_id, idempotency_key)`)
- `expense_shares` (with `UNIQUE(expense_id, user_id)`)
- `expense_audit_history`
- `house_menus` (with `UNIQUE(household_id, menu_date)`)
- `pantry` & `pantry_transactions`
- `upi_accounts` & `upi_payment_submissions`
