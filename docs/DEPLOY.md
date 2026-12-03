# Hosting (English summary)

Recommended free option for a demo: **Railway Free plan** (no card, $5 usage a month, one 0.5 GB volume, sleeps when idle). Full step-by-step in Egyptian Arabic: [DEPLOY_AR.md](DEPLOY_AR.md).

How the repo is set up for it:
- Root `package.json`: `npm install` also installs backend and dashboard, `npm run build` builds the dashboard, `npm start` runs the backend, which also serves the dashboard.
- Database: if Railway gives a volume (`RAILWAY_VOLUME_MOUNT_PATH`) the database and `data.key` are stored there. Mount the volume at `/data`. Otherwise set `DB_FILE`.
- Optional variables: `ADMIN_USER`, `ADMIN_PASSWORD` (first start only; otherwise a random PM password is printed once in the logs), `CODE_KEY`, `JWT_SECRET`, `TRUST_PROXY=1` (set automatically on Railway), `NO_DASHBOARD=1`.
- Mobile: `mobile/eas.json` builds an APK (`eas build -p android --profile preview`). Set `EXPO_PUBLIC_API_URL` there to your server address.

Other free options checked and why not: Render free has no persistent disk (SQLite would be wiped), Koyeb free instances cannot attach volumes, Fly.io needs a card after a 7-day $1 credit.
