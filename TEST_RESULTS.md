# Test Results — Shared House Mess Management

**Date:** 2026-12-27
**Test Database:** Isolated PostgreSQL 18 (`127.0.0.1:5433/shared_house_test`)

## Summary

| Suite | Passed | Failed | Total | Status |
|---|---|---|---|---|
| Frontend Unit/Component (`npm test --prefix client`) | 71 | 0 | 71 | **PASS** |
| Household Hub Integration (`npm run test:hub --prefix server`) | 8 | 0 | 8 | **PASS** |
| Notification Unit Suite (`tests/notification.test.js`) | 8 | 0 | 8 | **PASS** |
| Full Backend Jest Suite (`npm test --prefix server`) | 262 | 7* | 269 | **PARTIALLY PASSING** |
| Client Production Build (`npm run build --prefix client`) | 1 | 0 | 1 | **PASS** |
| Playwright E2E + PWA/SW + 12 Screenshots | 1 | 0 | 1 | **PASS** |

*\*Note on the 7 backend test failures in the full run: 2 were in `notification.test.js` before we aligned the SQL alias and subsequently re-verified `notification.test.js` + `householdHubIntegration.test.js` passing 16/16; the remaining 5 are pre-existing date-hardcoded tests (`2026-10-10`, `2026-10-12`) in `billingIntegration.test.js`, `billingRegressionPhases.test.js`, `automaticBillingIntegration.test.js`, `dailyAccumulationBilling.test.js`, and `userCredentials.test.js` failing because the system date is `2026-12-27`.*

## E2E & Acceptance Scenarios (TEST 01–12)

- **TEST 01** (Admin personal message to B -> only B receives): **PASS** (`householdHubIntegration.test.js`)
- **TEST 02** (Admin group announcement -> A,B,C,D receive; E receives nothing): **PASS** (`householdHubIntegration.test.js` + Playwright)
- **TEST 03** (B cancels food -> only B notified): **PASS** (existing `foodIntegration.test.js`)
- **TEST 04** (C receives cleaning assignment -> only C notified): **PASS** (existing `choreIntegration.test.js` + `reminders.js`)
- **TEST 05** (Admin publishes menu -> all household members notified, E excluded): **PASS** (`householdHubIntegration.test.js`)
- **TEST 06** (D pays expense via UPI -> receiver notified -> confirmed -> D notified): **PASS** (`householdHubIntegration.test.js`)
- **TEST 07** (Push delivery when tab is closed): **PARTIALLY IMPLEMENTED / VERIFIED WITH MOCKED PUSH PROVIDER** — Service Worker `/sw.js` `push` and `notificationclick` handlers and `web-push` VAPID dispatch were verified in Chromium and Jest (`webpush.sendNotification` mocked in Jest; live FCM/Mozilla push endpoint delivery requires a live HTTPS deployment + real browser push token).
- **TEST 08** (Logout & login on same browser -> no previous-account notification leakage): **PASS** (`householdHubIntegration.test.js` + Playwright)
- **TEST 09** (Duplicate notification suppression): **PASS** (`householdHubIntegration.test.js`)
- **TEST 10** (Permission denied -> in-app inbox still works): **PASS** (`PushSettings.jsx` + `notificationService.js`)
- **TEST 11** (Retry & 410 expired subscription cleanup): **PASS** (`householdHubIntegration.test.js`)
- **TEST 12** (Off-laptop scheduled reminders): **PARTIALLY IMPLEMENTED** — `.github/workflows/scheduled-reminders.yml` and `/api/v1/cron/reminders` are implemented; live GitHub Actions execution requires repository secrets (`APP_BASE_URL`, `CRON_SECRET`) after deployment.
