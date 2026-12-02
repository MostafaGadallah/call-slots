# Call Slots App

Agents request a "slot" of N people to contact. Each person appears in the agent's phone app with a **Call** button (opens the dialer with the number) and a **WhatsApp** button (opens WhatsApp with a message only the BM/admin can change). Contacts come from a CSV uploaded by the BM. Agents then record feedback and comments. The dashboard shows who took which slot and what happened.

Three parts, all JavaScript:

| Folder | What | Tech |
|---|---|---|
| `backend/` | REST API | Node.js, Express, SQLite (better-sqlite3) |
| `dashboard/` | BM/admin web dashboard | React (Vite) |
| `mobile/` | Agent mobile app | React Native (Expo) |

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

## 3. Run the dashboard (BM)

New PowerShell window:

```powershell
cd dashboard
npm run dev
```

Open http://localhost:5173 and sign in with the admin account. If the backend is on another address, copy `.env.example` to `.env` and edit `VITE_API_URL`.

In the dashboard:
1. **Agents** tab: add one user per agent (role Agent).
2. **Upload CSV** tab: upload contacts. The file needs a header row with `name` and `phone` (see `sample-contacts.csv`). Egyptian numbers like `01001234567` are converted automatically for WhatsApp (`201001234567`).
3. **Settings** tab: set the WhatsApp message. `{name}` is replaced by the contact's name.
4. **Overview / Contacts / Report** tabs: progress per agent, filter by feedback, download the slots report as CSV.

## 4. Run the mobile app (agents)

Find your PC's IP: run `ipconfig` and read **IPv4 Address** (for example `192.168.1.20`).

Allow the backend through Windows Firewall (PowerShell as Administrator, once):

```powershell
New-NetFirewallRule -DisplayName "CallSlots Backend" -Direction Inbound -Protocol TCP -LocalPort 4000 -Action Allow
```

Then:

```powershell
cd mobile
npx expo start
```

Scan the QR code with Expo Go (phone and PC on the same Wi-Fi). On the login screen set **Server address** to `http://YOUR-PC-IP:4000` (for example `http://192.168.1.20:4000`), then sign in with an agent account.

In the app: type how many people you want, tap **Request slot**, then for each person tap **Call** or **WhatsApp**, pick a feedback chip (Answered, No answer, Will come, Won't come, Attended, Wrong number) and write a comment. Pull down to refresh. Every agent gets different people: assignment is done in one database transaction, so two agents can never get the same contact.

## Notes

- Database is SQLite for now (`backend/data.sqlite`). All SQL is in `backend/src/db.js` and `backend/src/app.js`, so switching to another database later means changing those two files.
- Passwords are hashed (bcrypt). Change the default admin password and `JWT_SECRET` before real use.
- The dialer and WhatsApp buttons open the phone's own apps. The app can't read whether a call was answered, so the agent records that with the feedback chips.
- Building a real installable APK later: `npx eas build -p android` (needs a free Expo account).
- Android phones: if WhatsApp doesn't open from Expo Go, make sure WhatsApp is installed on the phone.

## API summary (for reference)

`POST /api/login`, `GET /api/me`, `POST /api/slots {count}`, `GET /api/contacts/mine`, `PATCH /api/contacts/:id {feedback, comment}`, `POST /api/contacts/:id/log {channel}`, admin: `POST /api/contacts/upload {filename, csv}`, `GET/POST/DELETE /api/users`, `GET/PUT /api/settings`, `GET /api/stats`, `GET /api/contacts`, `GET /api/report(.csv)`.
"# call-slots" 
