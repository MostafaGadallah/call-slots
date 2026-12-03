# 180 Daraga Calls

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

It listens on port 4000 and creates `backend/data.sqlite` automatically. First start creates the PM login **admin** with a **random 12-character password printed once in the console** (only its hash is stored, so save it). To choose your own instead:

```powershell
$env:ADMIN_USER="pm"; $env:ADMIN_PASSWORD="MyStrongPass"; $env:JWT_SECRET="some-long-random-text"; npm start
```
(Only used when the database is empty. Set `JWT_SECRET` for real use.)

Run the automated check any time: `npm test` (inside `backend`).

## 3. Run the dashboard (PM)

New PowerShell window:

```powershell
cd dashboard
npm run dev
```

Open http://localhost:5173 and sign in with the PM account (the password printed on first start).

1. **Members** tab: add one user per team member (role Member).
2. **Events** tab: add each event (several can run at the same time). Members only see active events. With one active event the app skips the event choice.
3. **Upload CSV** tab: pick the **event** and the **day**, then upload that day's CSV. A phone number that already exists in the same event is skipped. The file needs `name` and `phone` columns. Every other column (for example `Interview Time`) is kept.
4. **WhatsApp message** tab: write the message with column names in curly braces, like `Hi {name}, your interview is at {Interview Time}`. Click a column to insert it. A live preview shows the result.
5. **Report** tab: the team's sheet, generated. Slots grouped by member (one colour per member), coloured statuses (Confirmed / Declined / Not Answered / Not Sure / Waiting for reply), a totals table and a "who gets what" table. **By person** shows one line per person: reached by WhatsApp, call or both, and which member did each. Download as **Excel (.xlsx)** (coloured, status drop-downs, totals are live formulas that update when you edit a status), **CSV by slot** or **CSV by person**.
6. **Overview / Contacts** tabs: progress per event, day and member. In **Contacts** the PM can **Delete** a person added by mistake (or a whole upload in **Upload CSV**): only the PM, and only after typing the password and the word DELETE.
7. **Export** tab: the same downloads, plus **Open again for the day** (the only way the same person is handed out again for the same channel; old results are kept in history).

**Handoff between members.** A person can be taken once for WhatsApp by one member and once for a call by a different member. When free people run out, a member asking for *Calls only* (or *WhatsApp only*) also gets people another member took for the other channel and could not finish (status Not answered, Not sure or Waiting for reply). The same channel is never given twice, and never to the same member for both channels. *Both* only uses people nobody has taken.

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
- Pick the **event** (skipped when only one is active), then a **day**, choose **Calls only**, **WhatsApp only** or **Both**, choose any number of people (5, 10, 30, 50, or type your own) and tap **Get people**. The system hands out the next free people in one step, so nobody else gets the same person and the PM does nothing.
- Tap a person: **Call** and/or **WhatsApp** (depending on your choice), then tap a status button and optionally write a comment. When you come back from the phone or WhatsApp, the feedback buttons are right there. **Next person** jumps to the next one.
- If you cannot continue, tap **I can't continue, give back** (one person, or all your pending ones). They go to someone else, and you will not get the same people back.

## Notes

- Database is SQLite for now (`backend/data.sqlite`). All SQL is in `backend/src/db.js` and `backend/src/app.js`, so switching to another database later means changing those two files.
- Passwords are hashed (bcrypt). Change the default admin password and `JWT_SECRET` before real use.
- The dialer and WhatsApp buttons open the phone's own apps. The app can't read whether a call was answered, so the member records that with the feedback chips.
- Building a real installable APK later: `npx eas build -p android` (needs a free Expo account).
- Android phones: if WhatsApp doesn't open from Expo Go, make sure WhatsApp is installed on the phone.

## API summary (for reference)

`POST /api/login`, `GET /api/me`, `GET /api/days?event_id=`, `GET /api/events`, `POST /api/slots {count, day, mode, event_id}`, `GET /api/contacts/mine?day=`, `PATCH /api/contacts/:id {feedback, comment}`, `POST /api/contacts/:id/log {channel}`, `POST /api/contacts/:id/giveback`, `POST /api/days/:day/giveback`, PM only: `POST /api/events`, `PATCH /api/events/:id`, `POST /api/contacts/:id/delete {password, confirm}`, `POST /api/batches/:id/delete`, `GET /api/summary`, `GET /api/people`, `GET /api/slot-report(.csv|.xlsx)`, `POST /api/contacts/upload {filename, csv, day, event_id}`, `POST /api/contacts/reopen {day, feedback}`, `GET/POST/DELETE /api/users`, `GET/PUT /api/settings`, `GET /api/columns`, `GET /api/stats`, `GET /api/contacts`, `GET /api/report`, `GET /api/export.csv?day=`.


## Passwords, ranking, auto-sender (v4)
- **PM password**: random on first start, shown once, stored only as a bcrypt hash. Change it in the dashboard (Account tab). Old databases that still use `admin123` print a warning at start.
- **Member codes**: short random codes (5 characters), stored **encrypted** (AES-256-GCM) so the PM can see, copy and export them (Members tab, asks for the PM password each time). The key is `CODE_KEY` if set, else a random `backend/data.key` file created next to the database (keep it with your backups; it is not in git). If a member changes their own password the stored code is erased and the PM can only make a new one. Login is rate limited (10 wrong tries per username, then 15 minutes lock).
- **Ranking tab**: calls and WhatsApps per member (counted from the Call / WhatsApp button presses) and results, ranked by activity.
- **Auto-sender** (mobile, optional, in a day's list): opens the next person's WhatsApp chat with the message filled in every 10-60 s (default 20 s). The member must tap Send in WhatsApp each time. Hard stop at 50 chats a day, Pause and STOP buttons, ban warning before start.
- The dashboard works on phones and computers.


## Hosting the demo online (v5)
See [docs/DEPLOY_AR.md](docs/DEPLOY_AR.md) (step by step, Egyptian Arabic) and [docs/DEPLOY.md](docs/DEPLOY.md). Mobile text and lists adapt to phone and tablet screens. Build an installable APK with `eas build -p android --profile preview` after setting the server address in `mobile/eas.json`.
