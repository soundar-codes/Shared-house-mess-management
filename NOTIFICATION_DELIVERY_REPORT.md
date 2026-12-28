# Notification Delivery Report

## Architecture
- **In-App Inbox:** Stored in PostgreSQL `notifications` table with `user_id`, `household_id`, `scope` (`PERSONAL`, `GROUP`, `EMERGENCY`), `category`, `link_url`, `deduplication_key`, `is_read`, `read_at`.
- **Web Push:** `server/src/services/webPush.js` uses `web-push` with VAPID authentication (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`).
- **Device Registry:** `browser_devices` stores `endpoint`, `p256dh_key`, `auth_key`, bound to `(user_id, household_id)`. On logout, `AuthContext.jsx` sends `pushEndpoint` to `/api/v1/auth/logout`, deactivating the device binding for that user.
- **Delivery Queue (`push_queue`):** Tracks `QUEUED`, `ACCEPTED` (HTTP 2xx from push service), `FAILED` (with `next_retry_at` and `attempts` up to `max_attempts = 3`), and `EXPIRED_DEVICE` (automatic `is_active = FALSE` cleanup on HTTP 404/410).

## Privacy & Routing Isolation
- Every query in `notificationService.js` filters strictly by `user_id = $1`.
- Group broadcasts resolve recipients exclusively from `household_memberships WHERE household_id = $1`.
- `sendSelectedNotification` rejects any recipient ID not belonging to `householdId` with HTTP `403`.
- Shared expense notifications send each participant only their own share amount (`₹X.XX`).
- Lock-screen push payloads contain concise non-sensitive summaries and deep-link URLs (`/billing`, `/chores`, `/food`, `/notifications`).
