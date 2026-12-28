# Deployment Guide (Vercel + PostgreSQL + GitHub Actions)

## 1. Required Environment Variables (Vercel Server Project)
Configure these in Vercel Project Settings -> Environment Variables (do NOT commit them):
- `DATABASE_URL`: Production PostgreSQL connection string
- `CLIENT_ORIGIN`: Production frontend URL (e.g. `https://your-app.vercel.app`)
- `SESSION_SECRET`: Strong random 32+ char secret
- `CRON_SECRET`: Strong random 32+ char secret
- `VAPID_PUBLIC_KEY`: Generate once via `npx --prefix server web-push generate-vapid-keys`
- `VAPID_PRIVATE_KEY`: Private VAPID key from the same command (never expose to client)
- `VAPID_SUBJECT`: `mailto:your-admin-email@example.com`

## 2. Database Migration (Run Once After Backup)
1. Back up production PostgreSQL (`pg_dump "$DATABASE_URL" > backup.sql`).
2. Run `DATABASE_URL="$PRODUCTION_DATABASE_URL" npm run migrate --prefix server`.

## 3. Scheduled Reminders (Free / No-Cost Setup)
Vercel Hobby plans restrict cron frequency to once daily (already used by `/api/v1/cron/billing` in `vercel.json`).
To run the 5 daily IST reminders (`07:00`, `08:00`, `18:00`, `20:00`, `21:30` IST) while your laptop is off:
1. In GitHub Repository Settings -> Secrets and variables -> Actions, add:
   - `APP_BASE_URL`: Your deployed Vercel URL
   - `CRON_SECRET`: Same `CRON_SECRET` configured in Vercel
2. `.github/workflows/scheduled-reminders.yml` will automatically trigger `/api/v1/cron/reminders`.
