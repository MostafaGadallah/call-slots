const crypto = require('crypto');
const fs = require('fs');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const path = require('path');

// 12 random characters, no look-alikes (no 0/O, 1/l/I)
function randomPassword(len = 12) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < len; i++) out += chars[crypto.randomInt(chars.length)];
  return out;
}
// Member codes are stored encrypted (AES-256-GCM) so the PM can view and export them. The key is CODE_KEY from the environment,
// or a random key file (data.key) created next to the database. Admin passwords are never stored this way, only as bcrypt hashes.
function loadAppKey(dbFile) {
  if (process.env.CODE_KEY) return crypto.createHash('sha256').update(process.env.CODE_KEY).digest();
  if (dbFile === ':memory:') return crypto.randomBytes(32);
  const f = path.join(path.dirname(path.resolve(dbFile)), 'data.key');
  try { const k = Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'hex'); if (k.length === 32) return k; } catch {}
  const k = crypto.randomBytes(32);
  fs.writeFileSync(f, k.toString('hex'), { mode: 0o600 });
  return k;
}
const encryptCode = (key, text) => {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
};
const decryptCode = (key, b64) => {
  try {
    const b = Buffer.from(b64, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch { return null; }
};
function openDb(file) {
  // DB_FILE wins; on Railway a mounted volume is used automatically so data survives restarts and deploys
  const vol = process.env.RAILWAY_VOLUME_MOUNT_PATH;
  const dbFile = file || process.env.DB_FILE || (vol ? path.join(vol, 'data.sqlite') : path.join(__dirname, '..', 'data.sqlite'));
  const db = new Database(dbFile);
  db.appKey = loadAppKey(dbFile);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  // repair databases hurt by the first v2 migration: renaming users to users_old made SQLite
  // rewrite the foreign keys of other tables to point at users_old, which no longer exists
  const broken = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND sql LIKE '%users_old%'").all();
  if (broken.length) {
    db.pragma('foreign_keys = OFF');
    db.pragma('legacy_alter_table = ON');
    try {
      db.exec('BEGIN');
      for (const t of broken) {
        const idx = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL").all(t.name);
        const fixed = t.sql.replace(/"users_old"/g, '"users"').replace(/users_old/g, 'users')
          .replace(/^CREATE TABLE\s+("?\w+"?)/, `CREATE TABLE "${t.name}__fix"`);
        db.exec(fixed);
        db.exec(`INSERT INTO "${t.name}__fix" SELECT * FROM "${t.name}"`);
        db.exec(`DROP TABLE "${t.name}"`);
        db.exec(`ALTER TABLE "${t.name}__fix" RENAME TO "${t.name}"`);
        for (const i of idx) db.exec(i.sql);
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    db.pragma('legacy_alter_table = OFF');
    db.pragma('foreign_keys = ON');
  }
  // migrate old databases (role 'agent' -> 'member'): build a new table, copy, drop the old one, then rename the new one.
  // (Renaming the old table first is what broke the foreign keys of slots, contacts, batches and contact_log.)
  const old = db.prepare("SELECT sql FROM sqlite_master WHERE name='users'").get();
  if (old && old.sql.includes("'agent'")) {
    db.pragma('foreign_keys = OFF');
    db.exec(`BEGIN;
      DROP TABLE IF EXISTS users_new;
      CREATE TABLE users_new (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin','member')), created_at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO users_new(id,name,username,password_hash,role,created_at) SELECT id,name,username,password_hash,CASE role WHEN 'agent' THEN 'member' ELSE role END,created_at FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
      COMMIT;`);
    db.pragma('foreign_keys = ON');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','member')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT, day INTEGER NOT NULL DEFAULT 1, uploaded_by INTEGER REFERENCES users(id),
      total INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS slots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      day INTEGER NOT NULL DEFAULT 1,
      requested INTEGER NOT NULL, granted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER REFERENCES batches(id),
      day INTEGER NOT NULL DEFAULT 1,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      wa_phone TEXT NOT NULL,
      extra TEXT,
      slot_id INTEGER REFERENCES slots(id),
      assigned_to INTEGER REFERENCES users(id),
      assigned_at TEXT,
      feedback TEXT,
      comment TEXT,
      contacted_via TEXT,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_contacts_unassigned ON contacts(assigned_to, id);
    CREATE INDEX IF NOT EXISTS idx_contacts_user ON contacts(assigned_to, slot_id);
    CREATE TABLE IF NOT EXISTS contact_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contact_id INTEGER NOT NULL REFERENCES contacts(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      channel TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  for (const t of ['batches', 'slots', 'contacts']) {
    if (!db.prepare(`PRAGMA table_info(${t})`).all().some(c => c.name === 'day')) db.exec(`ALTER TABLE ${t} ADD COLUMN day INTEGER NOT NULL DEFAULT 1`);
  }
  const addCol = (t, col, def) => { if (!db.prepare(`PRAGMA table_info(${t})`).all().some(c => c.name === col)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${col} ${def}`); };
  addCol('users', 'code_enc', 'TEXT');
  addCol('slots', 'mode', "TEXT NOT NULL DEFAULT 'both'");
  addCol('contacts', 'mode', "TEXT");
  addCol('contacts', 'round', 'INTEGER NOT NULL DEFAULT 1');
  addCol('contacts', 'released_by', 'INTEGER');
  // events: several events can run at the same time, each with its own days and people.
  // Old data goes into the first event. root_id marks a second work item for the same person (the other channel taken by another member).
  db.exec(`CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  if (!db.prepare('SELECT 1 FROM events').get()) db.prepare("INSERT INTO events(id,name) VALUES(1,'Main event')").run();
  addCol('batches', 'event_id', 'INTEGER NOT NULL DEFAULT 1');
  addCol('slots', 'event_id', 'INTEGER NOT NULL DEFAULT 1');
  addCol('contacts', 'event_id', 'INTEGER NOT NULL DEFAULT 1');
  addCol('contacts', 'root_id', 'INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS idx_contacts_event_day ON contacts(event_id, day, assigned_to, id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_contacts_root ON contacts(root_id)');
  db.prepare("UPDATE users SET name='PM Admin' WHERE name='BM Admin'").run();
  db.exec(`CREATE TABLE IF NOT EXISTS contact_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT, contact_id INTEGER NOT NULL REFERENCES contacts(id), round INTEGER NOT NULL,
    user_id INTEGER, mode TEXT, feedback TEXT, comment TEXT, reason TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_contacts_day ON contacts(day, assigned_to, id)');
  db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('whatsapp_template', ?)")
    .run('Hello {name}, this is a message from the team. Are you available to talk?');
  const n = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (n === 0) {
    const u = process.env.ADMIN_USER || 'admin';
    // no fixed default: a random password is made on first start, shown once here, and only its hash is stored
    const generated = !process.env.ADMIN_PASSWORD;
    const p = process.env.ADMIN_PASSWORD || randomPassword();
    db.prepare("INSERT INTO users(name,username,password_hash,role) VALUES(?,?,?, 'admin')")
      .run('PM Admin', u, bcrypt.hashSync(p, 10));
    if (generated) {
      console.log('==============================================================');
      console.log(` First start. PM login:  ${u}  /  ${p}`);
      console.log(' This password is shown ONLY NOW. Save it. Change it later in the dashboard (Account tab).');
      console.log('==============================================================');
    } else console.log(`Created first admin: ${u} (password from ADMIN_PASSWORD)`);
  } else {
    // databases made by older versions may still have the old weak password
    for (const a of db.prepare("SELECT username, password_hash FROM users WHERE role='admin'").all())
      if (bcrypt.compareSync('admin123', a.password_hash)) console.log(`WARNING: admin "${a.username}" still uses the old default password. Change it in the dashboard (Account tab).`);
  }
  return db;
}
module.exports = { openDb, randomPassword, encryptCode, decryptCode };
