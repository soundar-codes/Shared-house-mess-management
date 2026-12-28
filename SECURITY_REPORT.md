# Security Report

## Verified Controls
- **Authentication & Sessions:** Argon2id password hashing, HTTP-only session cookies (`COOKIE_SAME_SITE`, `COOKIE_SECURE`, `partitioned`), session revocation on logout and credential updates.
- **Rate Limiting:** Added `express-rate-limit` on `/api/v1/auth/login` (60 requests per 15 min window in non-test environments).
- **Authorization & Isolation:** `requireAuth` and `requireRole('ADMIN')` enforced on all protected routes; household-level isolation enforced in `expenses`, `pantry`, `menus`, `analytics`, and `notifications`.
- **SQL Injection & Input Validation:** All queries use parameterized `$1, $2...` bindings; UPI IDs, categories, dates, and push subscription URLs (`https://` or localhost) are validated.
- **Service Worker Privacy:** `client/public/sw.js` explicitly bypasses caching for `/api/` routes so personal financial records are never cached by the service worker.
- **Secrets Management:** `VAPID_PRIVATE_KEY`, `SESSION_SECRET`, `CRON_SECRET`, and `DATABASE_URL` are read exclusively from environment variables and never exposed to the client or committed to Git.
- **Dependency Audit (`npm audit`):** Ran `npm audit fix --prefix server`, resolving all high/critical server runtime vulnerabilities (`body-parser` fixed; remaining 19 moderate vulnerabilities are in devDependencies `jest`/`nodemon` requiring major breaking bumps). Client `npm audit` reported 5 dev/router advisories (`vite`, `undici`, `react-router`, `parse5`) — `vite` is dev-only.
