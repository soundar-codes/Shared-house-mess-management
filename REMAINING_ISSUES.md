# Remaining Issues & Blockers

1. **Staging `DATABASE_URL` & Production DB Inspection (`BLOCKED` — Sensitive Secret in Vercel):**
   - `DATABASE_URL` on Vercel project `shared-house-mess-management-f5qs` is configured only for `Production` and marked **Sensitive** (cannot be pulled via `vercel env pull`).
   - Because no remote PostgreSQL connection string is available locally, remote production DB backup (`pg_dump`), inspection of applied migrations (`016`–`019`), and database-backed staging API/Push verification are **BLOCKED** until you add a staging/branch `DATABASE_URL` to the **Preview** environment of `shared-house-mess-management-f5qs` in the Vercel Dashboard.
2. **Vercel Deployment Protection on Preview (`BLOCKED` for unauthenticated browser access):**
   - Both Preview URLs currently have Vercel Deployment Protection enabled (`302` redirect to `vercel.com/sso-api` without a Vercel session). Backend health (`/api/v1/health`) was verified via `vercel curl` (`200 OK`).
3. **Production Deployment & Merge (`AWAITING APPROVAL`):**
   - `main` branch, Production Vercel environment variables, and Production database remain untouched per your instructions.
