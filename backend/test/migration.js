// Regression test: a v1 database (role 'agent') must migrate without leaving foreign keys that point at users_old,
// and a database already broken by the old migration must be repaired on open.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { openDb } = require('../src/db');

const V1 = `
  CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','agent')), created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE batches (id INTEGER PRIMARY KEY AUTOINCREMENT, filename TEXT, uploaded_by INTEGER REFERENCES users(id), total INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0, uploaded_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE slots (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id), requested INTEGER NOT NULL, granted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id INTEGER REFERENCES batches(id), name TEXT NOT NULL, phone TEXT NOT NULL, wa_phone TEXT NOT NULL, extra TEXT,
    slot_id INTEGER REFERENCES slots(id), assigned_to INTEGER REFERENCES users(id), assigned_at TEXT, feedback TEXT, comment TEXT, contacted_via TEXT, updated_at TEXT);
  CREATE INDEX idx_contacts_unassigned ON contacts(assigned_to, id);
  CREATE TABLE contact_log (id INTEGER PRIMARY KEY AUTOINCREMENT, contact_id INTEGER NOT NULL REFERENCES contacts(id), user_id INTEGER NOT NULL REFERENCES users(id), channel TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  INSERT INTO users(name,username,password_hash,role) VALUES ('BM Admin','admin','x','admin'), ('Ali','ali','x','agent');
  INSERT INTO slots(user_id,requested,granted) VALUES (2,1,1);
  INSERT INTO batches(filename,uploaded_by,total) VALUES ('a.csv',1,1);
  INSERT INTO contacts(batch_id,name,phone,wa_phone,slot_id,assigned_to) VALUES (1,'P','0100','20100',1,2);
  INSERT INTO contact_log(contact_id,user_id,channel) VALUES (1,2,'call');`;

function check(file, label) {
  const db = openDb(file);
  const bad = db.prepare("SELECT name FROM sqlite_master WHERE sql LIKE '%users_old%'").all();
  assert.deepStrictEqual(bad, [], `${label}: schema still mentions users_old`);
  assert.deepStrictEqual(db.pragma('foreign_key_check'), [], `${label}: foreign key violations`);
  assert.deepStrictEqual(db.prepare('SELECT username, role FROM users ORDER BY id').all(), [{ username: 'admin', role: 'admin' }, { username: 'ali', role: 'member' }]);
  assert.equal(db.prepare("SELECT name FROM users WHERE username='admin'").get().name, 'PM Admin', `${label}: BM Admin renamed to PM Admin`);
  assert.deepStrictEqual(db.prepare('SELECT id, name, active FROM events').all(), [{ id: 1, name: 'Main event', active: 1 }], `${label}: old data goes into one event`);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM contacts WHERE event_id=1 AND root_id IS NULL').get().c, 1, `${label}: contact is in the first event`);
  // the statements that used to crash: insert into every table that references users
  db.prepare("INSERT INTO users(name,username,password_hash,role) VALUES ('S','sara','x','member')").run();
  db.prepare('INSERT INTO batches(filename,day,uploaded_by,total,skipped) VALUES (?,?,?,?,?)').run('b.csv', 2, 1, 1, 0);
  db.prepare('INSERT INTO slots(user_id,day,requested,granted) VALUES (2,1,1,1)').run();
  db.prepare('INSERT INTO contact_log(contact_id,user_id,channel) VALUES (1,2,?)').run('whatsapp');
  db.prepare('UPDATE contacts SET assigned_to = 3 WHERE id = 1').run();
  assert.equal(db.prepare('SELECT COUNT(*) c FROM contacts').get().c, 1, `${label}: contacts lost`);
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name='idx_contacts_unassigned'").get(), `${label}: index missing`);
  db.close();
  openDb(file).close(); // opening twice is fine
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
// 1) fresh v1 database
const f1 = path.join(dir, 'v1.sqlite');
let raw = new Database(f1); raw.exec(V1); raw.close();
check(f1, 'v1 database');
// 2) database already broken by the old migration (rename first, so the foreign keys point at users_old)
const f2 = path.join(dir, 'broken.sqlite');
raw = new Database(f2); raw.exec(V1);
raw.pragma('foreign_keys = OFF');
raw.exec(`BEGIN; ALTER TABLE users RENAME TO users_old;
  CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('admin','member')), created_at TEXT NOT NULL DEFAULT (datetime('now')));
  INSERT INTO users(id,name,username,password_hash,role,created_at) SELECT id,name,username,password_hash,CASE role WHEN 'agent' THEN 'member' ELSE role END,created_at FROM users_old;
  DROP TABLE users_old; COMMIT;`);
assert.ok(raw.prepare("SELECT 1 FROM sqlite_master WHERE sql LIKE '%users_old%'").get(), 'test setup should reproduce the broken schema');
raw.close();
check(f2, 'broken database');
fs.rmSync(dir, { recursive: true, force: true });
console.log('migration tests passed');
