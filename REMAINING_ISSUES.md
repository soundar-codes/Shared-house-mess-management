# Remaining Issues & Blockers

1. **Missing Upgrade Archive (`BLOCKED` / Not Provided):**
   - `~/Downloads/Shared-House-Upgrade.zip` and `~/Downloads/Shared-House-Upgrade.patch` were not present on disk. All required features were independently implemented and verified on top of the existing repository.
2. **Pre-existing Date-Hardcoded Billing Tests (`FAIL` on 2026-12-27):**
   - 5 pre-existing tests in `billingIntegration.test.js`, `billingRegressionPhases.test.js`, `automaticBillingIntegration.test.js`, `dailyAccumulationBilling.test.js`, and `userCredentials.test.js` assert `2026-10-*` dates when run on `2026-12-27`. Left untouched to avoid altering existing billing cycle logic.
3. **Production Deployment & Live Push Delivery (`BLOCKED`):**
   - Vercel CLI is not installed/authenticated and production `DATABASE_URL`, `VAPID_*`, and `CRON_SECRET` are not configured locally.
   - Staging/production deployment, production DB migration (`019_household_hub.sql`), and live HTTPS Web Push delivery to a real phone/desktop browser await user approval and environment variable setup.
