const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const path = require('path');

function openDb(file) {
  const db = new Database(file || process.env.DB_FILE || path.join(__dirname, '..', 'data.sqlite'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','agent')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT, uploaded_by INTEGER REFERENCES users(id),
      total INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS slots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      requested INTEGER NOT NULL, granted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER REFERENCES batches(id),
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
  db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('whatsapp_template', ?)")
    .run('Hello {name}, this is a message from the team. Are you available to talk?');
  const n = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (n === 0) {
    const u = process.env.ADMIN_USER || 'admin';
    const p = process.env.ADMIN_PASSWORD || 'admin123';
    db.prepare("INSERT INTO users(name,username,password_hash,role) VALUES(?,?,?, 'admin')")
      .run('BM Admin', u, bcrypt.hashSync(p, 10));
    console.log(`Created first admin: ${u} / ${p}  (change it!)`);
  }
  return db;
}
module.exports = { openDb };
