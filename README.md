# Call Slots App

Team members request a "slot" of people to contact for a day. Each person appears in the member's phone app with a **Call** button (opens the dialer) and/or a **WhatsApp** button (opens WhatsApp with a message only the PM can change, filled from the CSV). Contacts come from one CSV per day uploaded by the PM. Members record feedback and comments. The dashboard shows who took what and what happened.

Three parts, all JavaScript:

| Folder | What | Tech |
|---|---|---|
| `backend/` | REST API | Node.js, Express, SQLite (better-sqlite3) |
| `dashboard/` | PM web dashboard | React (Vite) |
| `mobile/` | Member mobile app | React Native (Expo) |

## 1. Install (once)

Install **Node.js 20 or 22 LTS** from https://nodejs.org (64-bit). Then open **PowerShell** in the project folder:

```powershell
cd backend;   npm install; cd ..
cd dashboard; npm install; cd ..
cd mobile;    npm install; cd ..
```

For the phone app, install **Expo Go** from the Play Store / App Store.

## 2. Run the backend

```powershell
cd backend
npm start
```

It listens on port 4000 and creates `backend/data.sqlite` automatically. First start creates an admin: **admin / admin123**. To choose your own:

```powershell
$env:ADMIN_USER="bm"; $env:ADMIN_PASSWORD="MyStrongPass"; $env:JWT_SECRET="some-long-random-text"; npm start
```
(Only used when the database is empty. Set `JWT_SECRET` for real use.)

Run the automated check any time: `npm test` (inside `backend`).

## 3. Run the dashboard (PM)

New PowerShell window:

```powershell
cd dashboard
npm run dev
```

Open http://localhost:5173 and sign in with the admin account (admin / admin123).

1. **Members** tab: add one user per team member (role Member).
2. **Upload CSV** tab: pick the **day**, then upload that day's CSV. Each day is its own sheet, so days never mix, and a phone number that already exists in another day is skipped. The file needs `name` and `phone` columns. Every other column (for example `Interview Time`) is kept.
3. **WhatsApp message** tab: write the message with column names in curly braces, like `Hi {name}, your interview is at {Interview Time}`. The system fills each person's own value from the CSV. Click a column to insert it. A live preview shows the result.
4. **Overview / Contacts** tabs: progress per day and per member.
5. **Export** tab: download one CSV per day (or all days) with every original column plus member, mode, feedback and comment. **Open again for the day** is the only way the same people are given out a second time (old results are kept in history).

## 4. Run the mobile app (members)

Find your PC's IP: run `ipconfig` and read **IPv4 Address**. Allow the backend through Windows Firewall (PowerShell as Administrator, once):

```powershell
New-NetFirewallRule -DisplayName "CallSlots Backend" -Direction Inbound -Protocol TCP -LocalPort 4000 -Action Allow
```

Then:

```powershell
cd mobile
npm install
npx expo start
```

Scan the QR code with Expo Go (same Wi-Fi). On the sign-in screen set **Server address** to `http://YOUR-PC-IP:4000`.

In the app:
- After the first sign-in the app offers **fingerprint sign-in**. Next time, one touch signs you in. (Needs a fingerprint enrolled on the phone.)
- Pick a **day**, choose **Calls only**, **WhatsApp only** or **Both**, choose any number of people (5, 10, 30, 50, or type your own) and tap **Get people**. The system hands out the next free people in one step, so nobody else gets the same person and the PM does nothing.
- Tap a person: **Call** and/or **WhatsApp** (depending on your choice), then tap a feedback button and optionally write a comment. When you come back from the phone or WhatsApp, the feedback buttons are right there. **Next person** jumps to the next one.
- If you cannot continue, tap **I can't continue, give back** (one person, or all your pending ones). They go to someone else, and you will not get the same people back.

## Notes

- Database is SQLite for now (`backend/data.sqlite`). All SQL is in `backend/src/db.js` and `backend/src/app.js`, so switching to another database later means changing those two files.
- Passwords are hashed (bcrypt). Change the default admin password and `JWT_SECRET` before real use.
- The dialer and WhatsApp buttons open the phone's own apps. The app can't read whether a call was answered, so the member records that with the feedback chips.
- Building a real installable APK later: `npx eas build -p android` (needs a free Expo account).
- Android phones: if WhatsApp doesn't open from Expo Go, make sure WhatsApp is installed on the phone.

## API summary (for reference)

`POST /api/login`, `GET /api/me`, `GET /api/days`, `POST /api/slots {count, day, mode}`, `GET /api/contacts/mine?day=`, `PATCH /api/contacts/:id {feedback, comment}`, `POST /api/contacts/:id/log {channel}`, `POST /api/contacts/:id/giveback`, `POST /api/days/:day/giveback`, PM only: `POST /api/contacts/upload {filename, csv, day}`, `POST /api/contacts/reopen {day, feedback}`, `GET/POST/DELETE /api/users`, `GET/PUT /api/settings`, `GET /api/columns`, `GET /api/stats`, `GET /api/contacts`, `GET /api/report`, `GET /api/export.csv?day=`.
