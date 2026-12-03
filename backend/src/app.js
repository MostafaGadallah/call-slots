const express = require('express');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { openDb, randomPassword, encryptCode, decryptCode } = require('./db');
const { contactsFromCsv } = require('./csv');
const { fillTemplate, placeholdersIn, norm } = require('./template');
const { STATUSES, statusOf, slotReport, tally, slotReportCsv, slotReportXlsx } = require('./report');

const MODES = ['call', 'whatsapp', 'both'];
const FEEDBACK = ['answered', 'no_answer', 'waiting', 'thinking', 'will_come', 'wont_come', 'wrong_number'];
const LEGACY_FEEDBACK = ['attended']; // old value, no longer offered; still readable and filterable
// a person whose first channel got no result yet can be handed to ANOTHER member for the other channel
const HANDOFF_FEEDBACK = ['no_answer', 'waiting', 'thinking'];
// best result per person, first match wins (used in the summary)
const OUTCOME_ORDER = ['will_come', 'attended', 'wont_come', 'answered', 'thinking', 'waiting', 'no_answer', 'wrong_number'];

function createApp(db = openDb(), secret = process.env.JWT_SECRET || (db.appKey ? db.appKey.toString('hex') : 'change-me-dev-secret')) {
  const app = express();
  // behind a host's proxy (Railway etc.) the real client address is needed for the login rate limit
  if (process.env.RAILWAY_ENVIRONMENT || process.env.TRUST_PROXY) app.set('trust proxy', 1);
  app.use(cors());
  app.use(express.json({ limit: '10mb' }));
  const wrap = fn => (req, res) => { try { fn(req, res); } catch (e) { console.error(e); res.status(500).json({ error: 'Server error' }); } };

  const auth = (req, res, next) => {
    const h = req.headers.authorization || '';
    try {
      const p = jwt.verify(h.replace(/^Bearer /, ''), secret);
      const u = db.prepare('SELECT id,name,username,role FROM users WHERE id=?').get(p.id);
      if (!u) return res.status(401).json({ error: 'Unauthorized' });
      req.user = u; next();
    } catch { res.status(401).json({ error: 'Unauthorized' }); }
  };
  const admin = (req, res, next) => req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Admin only' });

  const eventExists = id => id && db.prepare('SELECT 1 FROM events WHERE id=?').get(id);
  // which event a request is about: the one given, or the only active event
  const pickEvent = v => {
    const n = Math.floor(Number(v));
    if (n) return eventExists(n) ? n : null;
    const act = db.prepare('SELECT id FROM events WHERE active=1').all();
    return act.length === 1 ? act[0].id : null;
  };
  // PM only, and the PM must type their password and the word DELETE
  const confirmDanger = (req, res) => {
    const { password, confirm } = req.body || {};
    const row = db.prepare('SELECT password_hash FROM users WHERE id=?').get(req.user.id);
    if (String(confirm || '').trim().toLowerCase() !== 'delete') { res.status(400).json({ error: 'Type the word DELETE to confirm' }); return false; }
    if (!row || !bcrypt.compareSync(String(password || ''), row.password_hash)) { res.status(403).json({ error: 'Wrong password' }); return false; }
    return true;
  };
  const deleteContacts = ids => {
    const fam = new Set(ids);
    for (const id of ids) for (const k of db.prepare('SELECT id FROM contacts WHERE root_id=?').all(id)) fam.add(k.id);
    for (const id of fam) {
      db.prepare('DELETE FROM contact_log WHERE contact_id=?').run(id);
      db.prepare('DELETE FROM contact_history WHERE contact_id=?').run(id);
      db.prepare('DELETE FROM contacts WHERE id=?').run(id);
    }
    return fam.size;
  };
  const NOT_ORPHAN = '(c.root_id IS NULL OR c.assigned_to IS NOT NULL)';

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  // login rate limit: 10 wrong tries per username and 60 per address, then locked for 15 minutes (member passwords are short codes, so this matters)
  const fails = new Map(); const WINDOW = 15 * 60 * 1000;
  const failState = k => { const f = fails.get(k); if (f && Date.now() - f.first > WINDOW) { fails.delete(k); return null; } return f || null; };
  const locked = (k, max) => { const f = failState(k); return !!f && f.n >= max; };
  const addFail = k => { const f = failState(k); if (f) f.n++; else fails.set(k, { n: 1, first: Date.now() }); };
  app.post('/api/login', wrap((req, res) => {
    const { username, password } = req.body || {};
    const un = 'u:' + String(username || '').trim().toLowerCase(), ip = 'ip:' + (req.ip || '');
    if (locked(un, 10) || locked(ip, 60)) return res.status(429).json({ error: 'Too many wrong tries. Wait 15 minutes and try again.' });
    const u = db.prepare('SELECT * FROM users WHERE username=?').get(String(username || '').trim());
    if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) { addFail(un); addFail(ip); return res.status(401).json({ error: 'Wrong username or password' }); }
    fails.delete(un);
    const token = jwt.sign({ id: u.id }, secret, { expiresIn: '30d' });
    res.json({ token, user: { id: u.id, name: u.name, username: u.username, role: u.role } });
  }));

  app.get('/api/me', auth, (req, res) => res.json(req.user));

  // anyone can change their own password (current password required)
  app.post('/api/me/password', auth, wrap((req, res) => {
    const { current, next } = req.body || {};
    const row = db.prepare('SELECT password_hash FROM users WHERE id=?').get(req.user.id);
    if (!row || !bcrypt.compareSync(String(current || ''), row.password_hash)) return res.status(403).json({ error: 'Current password is wrong' });
    const minLen = req.user.role === 'admin' ? 8 : 5;
    if (String(next || '').length < minLen) return res.status(400).json({ error: `New password must be at least ${minLen} characters` });
    if (next === current) return res.status(400).json({ error: 'New password must be different' });
    db.prepare('UPDATE users SET password_hash=?, code_enc=NULL WHERE id=?').run(bcrypt.hashSync(String(next), 10), req.user.id);
    res.json({ ok: true });
  }));

  // settings
  app.get('/api/settings', auth, (req, res) => {
    res.json({ whatsapp_template: db.prepare("SELECT value FROM settings WHERE key='whatsapp_template'").get().value });
  });
  app.put('/api/settings', auth, admin, wrap((req, res) => {
    const t = String((req.body || {}).whatsapp_template || '').trim();
    if (!t) return res.status(400).json({ error: 'Template is empty' });
    db.prepare("UPDATE settings SET value=? WHERE key='whatsapp_template'").run(t);
    res.json({ whatsapp_template: t });
  }));

  // events: several can run at once. Members see the active ones; if only one is active the app skips the choice.
  app.get('/api/events', auth, (req, res) => {
    const rows = db.prepare(`SELECT e.*, (SELECT COUNT(*) FROM contacts c WHERE c.event_id=e.id AND c.root_id IS NULL) AS total,
      (SELECT COUNT(*) FROM contacts c WHERE c.event_id=e.id AND c.assigned_to=?  AND c.feedback IS NULL) AS mine_pending
      FROM events e ${req.user.role === 'admin' ? '' : 'WHERE e.active=1'} ORDER BY e.id`).all(req.user.id);
    res.json(rows);
  });
  app.post('/api/events', auth, admin, wrap((req, res) => {
    const name = String((req.body || {}).name || '').trim();
    if (!name) return res.status(400).json({ error: 'Event name is empty' });
    if (db.prepare('SELECT 1 FROM events WHERE name=?').get(name)) return res.status(409).json({ error: 'An event with this name already exists' });
    res.status(201).json({ id: db.prepare('INSERT INTO events(name) VALUES(?)').run(name).lastInsertRowid });
  }));
  app.patch('/api/events/:id', auth, admin, wrap((req, res) => {
    const e = db.prepare('SELECT * FROM events WHERE id=?').get(req.params.id);
    if (!e) return res.status(404).json({ error: 'Not found' });
    const name = (req.body || {}).name === undefined ? e.name : String(req.body.name).trim();
    const active = (req.body || {}).active === undefined ? e.active : (req.body.active ? 1 : 0);
    if (!name) return res.status(400).json({ error: 'Event name is empty' });
    try { db.prepare('UPDATE events SET name=?, active=? WHERE id=?').run(name, active, e.id); }
    catch { return res.status(409).json({ error: 'An event with this name already exists' }); }
    res.json({ ok: true });
  }));

  // users (admin)
  app.get('/api/users', auth, admin, (req, res) => {
    res.json(db.prepare('SELECT id,name,username,role,created_at FROM users ORDER BY id').all());
  });
  // PM re-types their own password before any reset
  const confirmPm = (req, res) => {
    const row = db.prepare('SELECT password_hash FROM users WHERE id=?').get(req.user.id);
    if (!row || !bcrypt.compareSync(String((req.body || {}).password || ''), row.password_hash)) { res.status(403).json({ error: 'Wrong PM password' }); return false; }
    return true;
  };
  // Members get a short random code (5 characters, proof of access only). It is stored ENCRYPTED so the PM can view and export it.
  // The PM gets a strong 12-character password that is only ever stored as a hash and shown once.
  // If a member changes their own password, the stored code is erased (the PM can no longer see it, only regenerate).
  const setCode = (id, role, code) => {
    const p = code || randomPassword(role === 'admin' ? 12 : 5);
    db.prepare('UPDATE users SET password_hash=?, code_enc=? WHERE id=?').run(bcrypt.hashSync(p, 10), role === 'admin' ? null : encryptCode(db.appKey, p), id);
    return p;
  };
  const csvQ = v => '"' + String(v).replace(/"/g, '""') + '"';
  // forgot password: a new random one for any user, shown now (members: viewable later too)
  app.post('/api/users/:id/reset-password', auth, admin, wrap((req, res) => {
    if (!confirmPm(req, res)) return;
    const u = db.prepare('SELECT id,name,username,role FROM users WHERE id=?').get(Number(req.params.id));
    if (!u) return res.status(404).json({ error: 'No such user' });
    if (u.id === req.user.id) return res.status(400).json({ error: 'Use "change my password" for your own account' });
    res.json({ name: u.name, username: u.username, password: setCode(u.id, u.role) });
  }));
  // PM re-types their password to see the members' codes
  app.post('/api/users/codes', auth, admin, wrap((req, res) => {
    if (!confirmPm(req, res)) return;
    res.json(db.prepare("SELECT id,name,username,code_enc FROM users WHERE role='member' ORDER BY name").all()
      .map(m => ({ id: m.id, name: m.name, username: m.username, code: m.code_enc ? decryptCode(db.appKey, m.code_enc) : null })));
  }));
  // hand-over sheet (CSV) for the chosen members or all. Existing codes are exported as they are; regenerate:true makes fresh ones first.
  // Members who set their own password have no viewable code: they are listed with a note unless you regenerate.
  app.post('/api/users/credentials-export', auth, admin, wrap((req, res) => {
    if (!confirmPm(req, res)) return;
    const { ids, all, regenerate } = req.body || {};
    let members = db.prepare("SELECT id,name,username,code_enc FROM users WHERE role='member' ORDER BY name").all();
    if (!all) { const set = new Set((Array.isArray(ids) ? ids : []).map(Number)); members = members.filter(m => set.has(m.id)); }
    if (!members.length) return res.status(400).json({ error: 'Choose at least one member' });
    const lines = ['Name,Username,Code,Note']; let missing = 0;
    db.transaction(() => {
      for (const m of members) {
        let code = regenerate ? setCode(m.id, 'member') : (m.code_enc ? decryptCode(db.appKey, m.code_enc) : null), note = '';
        if (!code) { missing++; note = 'Member chose their own password. Regenerate to get a new code.'; }
        lines.push([m.name, m.username, code || '', note].map(csvQ).join(','));
      }
    })();
    res.json({ count: members.length, missing, csv: '\uFEFF' + lines.join('\r\n') + '\r\n' });
  }));
  app.post('/api/users', auth, admin, wrap((req, res) => {
    const { name, username, password, role } = req.body || {};
    if (!name || !username || !password || String(password).length < 4) return res.status(400).json({ error: 'name, username and password (4+ chars) required' });
    if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) return res.status(409).json({ error: 'Username already exists' });
    const r = db.prepare('INSERT INTO users(name,username,password_hash,role) VALUES(?,?,?,?)')
      .run(name, username.trim(), bcrypt.hashSync(String(password), 10), role === 'admin' ? 'admin' : 'member');
    if (role !== 'admin') db.prepare('UPDATE users SET code_enc=? WHERE id=?').run(encryptCode(db.appKey, String(password)), r.lastInsertRowid);
    res.status(201).json({ id: r.lastInsertRowid });
  }));
  app.delete('/api/users/:id', auth, admin, wrap((req, res) => {
    const id = Number(req.params.id);
    if (id === req.user.id) return res.status(400).json({ error: "You can't delete yourself" });
    const has = db.prepare('SELECT 1 FROM contacts WHERE assigned_to=?').get(id);
    if (has) return res.status(400).json({ error: 'User has assigned contacts. Release them first.' });
    db.prepare('DELETE FROM slots WHERE user_id=?').run(id);
    db.prepare('DELETE FROM contact_log WHERE user_id=?').run(id);
    db.prepare('DELETE FROM users WHERE id=?').run(id);
    res.json({ ok: true });
  }));

  // CSV upload (admin): every upload goes into one day, and a phone number can exist only once across all days
  app.post('/api/contacts/upload', auth, admin, wrap((req, res) => {
    const { filename, csv } = req.body || {};
    const day = Math.floor(Number((req.body || {}).day));
    const event = pickEvent((req.body || {}).event_id);
    if (!event) return res.status(400).json({ error: 'Choose an event' });
    if (!day || day < 1 || day > 60) return res.status(400).json({ error: 'Choose a day (1-60)' });
    const { contacts, skipped, error } = contactsFromCsv(csv);
    if (error) return res.status(400).json({ error });
    if (!contacts.length) return res.status(400).json({ error: 'No valid rows found' });
    const run = db.transaction(() => {
      const have = new Set(db.prepare('SELECT wa_phone FROM contacts WHERE event_id=? AND root_id IS NULL').all(event).map(r => r.wa_phone));
      const fresh = []; let duplicates = 0;
      for (const c of contacts) { if (have.has(c.wa_phone)) duplicates++; else { have.add(c.wa_phone); fresh.push(c); } }
      const b = db.prepare('INSERT INTO batches(filename,day,event_id,uploaded_by,total,skipped) VALUES(?,?,?,?,?,?)')
        .run(filename || 'upload.csv', day, event, req.user.id, fresh.length, skipped + duplicates);
      const ins = db.prepare('INSERT INTO contacts(batch_id,day,event_id,name,phone,wa_phone,extra) VALUES(?,?,?,?,?,?,?)');
      for (const c of fresh) ins.run(b.lastInsertRowid, day, event, c.name, c.phone, c.wa_phone, c.extra);
      return { batch_id: b.lastInsertRowid, event_id: event, day, imported: fresh.length, skipped, duplicates };
    });
    res.status(201).json(run());
  }));
  app.get('/api/batches', auth, admin, (req, res) => {
    res.json(db.prepare(`SELECT b.*, (SELECT name FROM events WHERE id=b.event_id) AS event_name, (SELECT COUNT(*) FROM contacts c WHERE c.batch_id=b.id AND c.assigned_to IS NULL AND c.root_id IS NULL) AS unassigned FROM batches b ORDER BY b.id DESC`).all());
  });

  // Handoff: a person already taken for one channel by member A (and not finished: no answer / waiting / thinking)
  // can be taken for the OTHER channel by a different member B. Each channel can only be taken once per person.
  const otherChannel = m => (m === 'call' ? 'whatsapp' : 'call');
  const handoffFams = (userId, event, day, mode, limit) => {
    if (mode !== 'call' && mode !== 'whatsapp') return [];
    const ph = HANDOFF_FEEDBACK.map(() => '?').join(',');
    return db.prepare(`SELECT DISTINCT COALESCE(r.root_id, r.id) fam FROM contacts r
      WHERE r.assigned_to IS NOT NULL AND r.assigned_to<>? AND r.mode=? AND r.event_id=? AND r.day=? AND r.feedback IN (${ph})
        AND NOT EXISTS (SELECT 1 FROM contacts k WHERE COALESCE(k.root_id,k.id)=COALESCE(r.root_id,r.id) AND k.assigned_to IS NOT NULL
          AND (k.mode=? OR k.mode='both' OR k.assigned_to=?))
      ORDER BY fam LIMIT ?`).all(userId, otherChannel(mode), event, day, ...HANDOFF_FEEDBACK, mode, userId, limit).map(r => r.fam);
  };

  // days of an event: how many people each day has, and how many are free for me
  app.get('/api/days', auth, (req, res) => {
    const event = pickEvent(req.query.event_id);
    if (!event) return res.status(400).json({ error: 'Choose an event' });
    const rows = db.prepare(`SELECT day, SUM(root_id IS NULL) total,
      SUM(root_id IS NULL AND assigned_to IS NULL) free,
      SUM(assigned_to=?) mine, SUM(assigned_to=? AND feedback IS NULL) mine_pending,
      SUM(root_id IS NULL AND assigned_to IS NULL AND COALESCE(released_by,0)<>?
        AND NOT EXISTS (SELECT 1 FROM contacts k WHERE k.root_id=contacts.id AND k.assigned_to IS NOT NULL)) available_to_me
      FROM contacts WHERE event_id=? GROUP BY day`).all(req.user.id, req.user.id, req.user.id, event);
    const by = Object.fromEntries(rows.map(r => [r.day, r]));
    const max = Math.max(7, ...rows.map(r => r.day));
    const out = [];
    for (let d = 1; d <= max; d++) {
      const r = by[d] || {};
      out.push({ day: d, event_id: event, total: r.total || 0, available: r.available_to_me || 0, free: r.free || 0, mine: r.mine || 0, mine_pending: r.mine_pending || 0,
        // people another member took for the other channel and could not finish: you can take them for this channel
        handoff_call: r.total ? handoffFams(req.user.id, event, d, 'call', 100000).length : 0,
        handoff_whatsapp: r.total ? handoffFams(req.user.id, event, d, 'whatsapp', 100000).length : 0 });
    }
    res.json(out);
  });

  // every CSV column name that can be used as a {placeholder}
  app.get('/api/columns', auth, admin, (req, res) => {
    const cols = new Map([['name', 'name'], ['phone', 'phone']]);
    for (const r of db.prepare('SELECT extra FROM contacts WHERE extra IS NOT NULL LIMIT 5000').all())
      for (const k of Object.keys(JSON.parse(r.extra))) if (!cols.has(norm(k))) cols.set(norm(k), k);
    res.json([...cols.values()]);
  });

  // Request a slot: any size (1-500), choose calls only / WhatsApp only / both.
  // Assignment is one database transaction taking the next free people in order, so two members can never get the same person for the same channel.
  // People you gave back are not handed to you again. For calls-only or WhatsApp-only, once the free people are used up you also get
  // people a DIFFERENT member took for the other channel and has not finished (no answer / waiting / thinking).
  app.post('/api/slots', auth, wrap((req, res) => {
    const count = Math.floor(Number((req.body || {}).count));
    const day = Math.floor(Number((req.body || {}).day));
    const event = pickEvent((req.body || {}).event_id);
    const mode = MODES.includes((req.body || {}).mode) ? req.body.mode : 'both';
    if (!event) return res.status(400).json({ error: 'Choose an event' });
    if (!db.prepare('SELECT 1 FROM events WHERE id=? AND active=1').get(event)) return res.status(400).json({ error: 'This event is not active' });
    if (!count || count < 1 || count > 500) return res.status(400).json({ error: 'Slot size must be 1-500' });
    if (!day || day < 1) return res.status(400).json({ error: 'Choose a day' });
    const run = db.transaction(() => {
      const rows = db.prepare(`SELECT id FROM contacts WHERE root_id IS NULL AND assigned_to IS NULL AND event_id=? AND day=? AND COALESCE(released_by,0)<>?
        AND NOT EXISTS (SELECT 1 FROM contacts k WHERE k.root_id=contacts.id AND k.assigned_to IS NOT NULL) ORDER BY round, id LIMIT ?`).all(event, day, req.user.id, count);
      const hand = handoffFams(req.user.id, event, day, mode, count - rows.length);
      const s = db.prepare('INSERT INTO slots(user_id,event_id,day,mode,requested,granted) VALUES(?,?,?,?,?,?)').run(req.user.id, event, day, mode, count, rows.length + hand.length);
      const up = db.prepare("UPDATE contacts SET assigned_to=?, slot_id=?, mode=?, assigned_at=datetime('now'), released_by=NULL WHERE id=? AND assigned_to IS NULL");
      for (const r of rows) up.run(req.user.id, s.lastInsertRowid, mode, r.id);
      const clone = db.prepare(`INSERT INTO contacts(batch_id,day,event_id,name,phone,wa_phone,extra,round,root_id,assigned_to,slot_id,mode,assigned_at)
        SELECT batch_id,day,event_id,name,phone,wa_phone,extra,round,id,?,?,?,datetime('now') FROM contacts WHERE id=?`);
      for (const f of hand) clone.run(req.user.id, s.lastInsertRowid, mode, f);
      return { slot_id: s.lastInsertRowid, event_id: event, day, mode, requested: count, granted: rows.length + hand.length, from_handoff: hand.length };
    });
    const out = run();
    if (!out.granted) return res.status(409).json({ error: 'No people left in this day for you', ...out });
    res.status(201).json(out);
  }));

  // Give back: a member who cannot continue returns people they have not finished. They go back to the pool for someone else.
  const giveBack = (ids, userId, reason) => {
    const row = db.prepare('SELECT * FROM contacts WHERE id=?');
    const hist = db.prepare('INSERT INTO contact_history(contact_id,round,user_id,mode,feedback,comment,reason) VALUES(?,?,?,?,?,?,?)');
    const up = db.prepare("UPDATE contacts SET assigned_to=NULL, slot_id=NULL, mode=NULL, assigned_at=NULL, feedback=NULL, comment=NULL, contacted_via=NULL, released_by=? WHERE id=?");
    let n = 0;
    for (const id of ids) {
      const c = row.get(id);
      if (!c || c.assigned_to !== userId || c.feedback) continue;
      const keep = !!(c.comment || c.contacted_via);
      if (keep) hist.run(c.id, c.round, userId, c.mode, c.feedback, c.comment, reason);
      up.run(userId, c.id); n++;
      // a second work item (other channel) just disappears when given back; the channel becomes free again
      if (c.root_id && !keep) { db.prepare('DELETE FROM contact_log WHERE contact_id=?').run(c.id); db.prepare('DELETE FROM contact_history WHERE contact_id=?').run(c.id); db.prepare('DELETE FROM contacts WHERE id=?').run(c.id); }
    }
    return n;
  };
  app.post('/api/contacts/:id/giveback', auth, wrap((req, res) => {
    const n = db.transaction(() => giveBack([Number(req.params.id)], req.user.id, 'given back'))();
    if (!n) return res.status(400).json({ error: 'You can only give back people you have not given feedback on yet' });
    res.json({ released: n });
  }));
  app.post('/api/slots/:id/giveback', auth, wrap((req, res) => {
    const slot = db.prepare('SELECT * FROM slots WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
    if (!slot) return res.status(404).json({ error: 'Not found' });
    const ids = db.prepare('SELECT id FROM contacts WHERE slot_id=? AND assigned_to=? AND feedback IS NULL').all(slot.id, req.user.id).map(r => r.id);
    res.json({ released: db.transaction(() => giveBack(ids, req.user.id, 'given back'))() });
  }));
  // my pending people in one day, all slots
  app.post('/api/days/:day/giveback', auth, wrap((req, res) => {
    const event = pickEvent((req.body || {}).event_id || req.query.event_id);
    const ids = db.prepare(`SELECT id FROM contacts WHERE day=? AND assigned_to=? AND feedback IS NULL ${event ? 'AND event_id=' + event : ''}`).all(Number(req.params.day), req.user.id).map(r => r.id);
    res.json({ released: db.transaction(() => giveBack(ids, req.user.id, 'given back'))() });
  }));

  // PM only: open people again for another round (the only way the same person is given out twice). Old results are kept in history.
  app.post('/api/contacts/reopen', auth, admin, wrap((req, res) => {
    const { day, feedback, event_id } = req.body || {};
    const where = ['assigned_to IS NOT NULL']; const args = [];
    if (day) { where.push('day=?'); args.push(Number(day)); }
    if (event_id) { where.push('event_id=?'); args.push(Number(event_id)); }
    if (feedback && feedback !== 'all') {
      const list = (Array.isArray(feedback) ? feedback : [feedback]).filter(f => f === 'none' || FEEDBACK.includes(f) || LEGACY_FEEDBACK.includes(f));
      if (!list.length) return res.status(400).json({ error: 'Invalid feedback filter' });
      where.push('(' + list.map(f => f === 'none' ? 'feedback IS NULL' : 'feedback=?').join(' OR ') + ')');
      args.push(...list.filter(f => f !== 'none'));
    } else if (!feedback) return res.status(400).json({ error: 'Choose which results to re-open (or all)' });
    const rows = db.prepare(`SELECT * FROM contacts WHERE ${where.join(' AND ')}`).all(...args);
    db.transaction(() => {
      const hist = db.prepare('INSERT INTO contact_history(contact_id,round,user_id,mode,feedback,comment,reason) VALUES(?,?,?,?,?,?,?)');
      const up = db.prepare("UPDATE contacts SET assigned_to=NULL, slot_id=NULL, mode=NULL, assigned_at=NULL, feedback=NULL, comment=NULL, contacted_via=NULL, released_by=NULL, round=round+1, updated_at=NULL WHERE id=?");
      for (const c of rows) { hist.run(c.id, c.round, c.assigned_to, c.mode, c.feedback, c.comment, 'reopened by PM'); up.run(c.id); }
    })();
    res.json({ reopened: rows.length });
  }));

  app.get('/api/slots/mine', auth, (req, res) => {
    res.json(db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM contacts c WHERE c.slot_id=s.id AND c.feedback IS NOT NULL) AS done
      FROM slots s WHERE s.user_id=? ORDER BY s.id DESC`).all(req.user.id));
  });
  const template = () => db.prepare("SELECT value FROM settings WHERE key='whatsapp_template'").get().value;
  const withExtra = r => ({ ...r, extra: r.extra ? JSON.parse(r.extra) : null });
  const withMsg = tpl => r => { const c = withExtra(r); return { ...c, message: fillTemplate(tpl, c) }; };

  app.get('/api/contacts/mine', auth, (req, res) => {
    const day = req.query.day ? Number(req.query.day) : null;
    const event = req.query.event_id ? Number(req.query.event_id) : null;
    const rows = db.prepare(`SELECT * FROM contacts WHERE assigned_to=? ${day ? 'AND day=?' : ''} ${event ? 'AND event_id=?' : ''} ORDER BY event_id, day, slot_id DESC, id`)
      .all(req.user.id, ...(day ? [day] : []), ...(event ? [event] : []));
    res.json(rows.map(withMsg(template())));
  });

  app.post('/api/contacts/:id/log', auth, wrap((req, res) => {
    const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(req.params.id);
    if (!c || (c.assigned_to !== req.user.id && req.user.role !== 'admin')) return res.status(404).json({ error: 'Not found' });
    const ch = (req.body || {}).channel;
    if (!['call', 'whatsapp'].includes(ch)) return res.status(400).json({ error: 'channel must be call or whatsapp' });
    db.prepare('INSERT INTO contact_log(contact_id,user_id,channel) VALUES(?,?,?)').run(c.id, req.user.id, ch);
    db.prepare("UPDATE contacts SET contacted_via=?, updated_at=datetime('now') WHERE id=?").run(ch, c.id);
    res.json({ ok: true });
  }));

  app.patch('/api/contacts/:id', auth, wrap((req, res) => {
    const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(req.params.id);
    if (!c || (c.assigned_to !== req.user.id && req.user.role !== 'admin')) return res.status(404).json({ error: 'Not found' });
    const { feedback, comment } = req.body || {};
    if (feedback !== undefined && feedback !== null && !FEEDBACK.includes(feedback) && feedback !== c.feedback) return res.status(400).json({ error: 'Invalid feedback' });
    db.prepare("UPDATE contacts SET feedback=?, comment=?, updated_at=datetime('now') WHERE id=?")
      .run(feedback === undefined ? c.feedback : feedback, comment === undefined ? c.comment : comment, c.id);
    res.json(withMsg(template())(db.prepare('SELECT * FROM contacts WHERE id=?').get(c.id)));
  }));

  // admin: release an assigned person back to the pool (a second work item is simply removed)
  app.post('/api/contacts/:id/release', auth, admin, wrap((req, res) => {
    const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(req.params.id);
    if (!c) return res.status(404).json({ error: 'Not found' });
    if (c.root_id) deleteContacts([c.id]);
    else db.prepare('UPDATE contacts SET assigned_to=NULL, slot_id=NULL, mode=NULL, assigned_at=NULL, feedback=NULL, comment=NULL, contacted_via=NULL WHERE id=?').run(c.id);
    res.json({ ok: true });
  }));

  // PM only, with password + the word DELETE: remove a person added by mistake (all their work items and logs go too), or a whole upload
  app.post('/api/contacts/:id/delete', auth, admin, wrap((req, res) => {
    if (!confirmDanger(req, res)) return;
    const c = db.prepare('SELECT id, root_id FROM contacts WHERE id=?').get(req.params.id);
    if (!c) return res.status(404).json({ error: 'Not found' });
    res.json({ deleted: db.transaction(() => deleteContacts([c.root_id || c.id]))() });
  }));
  app.post('/api/batches/:id/delete', auth, admin, wrap((req, res) => {
    if (!confirmDanger(req, res)) return;
    const b = db.prepare('SELECT id FROM batches WHERE id=?').get(req.params.id);
    if (!b) return res.status(404).json({ error: 'Not found' });
    const n = db.transaction(() => {
      const ids = db.prepare('SELECT id FROM contacts WHERE batch_id=? AND root_id IS NULL').all(b.id).map(r => r.id);
      const deleted = deleteContacts(ids);
      db.prepare('DELETE FROM batches WHERE id=?').run(b.id);
      return deleted;
    })();
    res.json({ deleted: n });
  }));

  // admin dashboard
  app.get('/api/stats', auth, admin, (req, res) => {
    const one = q => db.prepare(q).get();
    const ev = req.query.event_id ? ` WHERE event_id=${Number(req.query.event_id) || 0}` : '';
    const totals = one(`SELECT SUM(root_id IS NULL) total,
      SUM(root_id IS NULL AND assigned_to IS NULL) unassigned,
      SUM(assigned_to IS NOT NULL) assigned,
      SUM(feedback IS NOT NULL) with_feedback FROM contacts${ev}`);
    const byFeedback = db.prepare(`SELECT feedback, COUNT(*) n FROM contacts WHERE feedback IS NOT NULL ${ev ? 'AND' + ev.slice(6) : ''} GROUP BY feedback`).all();
    const byMember = db.prepare(`SELECT u.id, u.name, u.username,
        COUNT(c.id) assigned, SUM(c.feedback IS NOT NULL) done,
        SUM(c.feedback='answered') answered, SUM(c.feedback='no_answer') no_answer,
        SUM(c.feedback='waiting') waiting, SUM(c.feedback='thinking') thinking,
        SUM(c.feedback='will_come') will_come, SUM(c.feedback='wont_come') wont_come,
        SUM(c.feedback='wrong_number') wrong_number
      FROM users u LEFT JOIN contacts c ON c.assigned_to=u.id ${ev ? 'AND c.' + ev.slice(7) : ''} WHERE u.role='member' GROUP BY u.id ORDER BY u.name`).all();
    const byDay = db.prepare(`SELECT event_id, (SELECT name FROM events WHERE id=event_id) event_name, day, SUM(root_id IS NULL) total, SUM(assigned_to IS NOT NULL) assigned, SUM(feedback IS NOT NULL) done FROM contacts${ev} GROUP BY event_id, day ORDER BY event_id, day`).all();
    res.json({ totals: { total: totals.total || 0, unassigned: totals.unassigned || 0, assigned: totals.assigned || 0, with_feedback: totals.with_feedback || 0 }, byFeedback, byMember, byDay });
  });

  // who works most: calls and WhatsApps are counted from the real Call / WhatsApp button presses, results from feedback
  app.get('/api/ranking', auth, admin, (req, res) => {
    const evId = Number(req.query.event_id) || 0, since = String(req.query.since || '');
    const ev = evId ? ' AND c.event_id=?' : '';
    const sn = /^\d{4}-\d{2}-\d{2}$/.test(since) ? ' AND l.created_at>=?' : '';
    const a1 = [...(evId ? [evId] : []), ...(sn ? [since] : [])];
    const logs = db.prepare(`SELECT l.user_id, SUM(l.channel='call') calls, SUM(l.channel='whatsapp') whatsapps, COUNT(DISTINCT l.contact_id) people
      FROM contact_log l JOIN contacts c ON c.id=l.contact_id WHERE 1=1${ev}${sn} GROUP BY l.user_id`).all(...a1);
    const lb = new Map(logs.map(r => [r.user_id, r]));
    const res2 = db.prepare(`SELECT c.assigned_to uid, COUNT(*) taken, SUM(c.feedback IS NOT NULL) done, SUM(c.feedback='will_come') confirmed,
      SUM(c.feedback='wont_come') declined, SUM(c.feedback IN ('no_answer','wrong_number')) unreachable, SUM(c.feedback IN ('thinking','answered')) not_sure, SUM(c.feedback='waiting') waiting
      FROM contacts c WHERE c.assigned_to IS NOT NULL${ev} GROUP BY c.assigned_to`).all(...(evId ? [evId] : []));
    const rb = new Map(res2.map(r => [r.uid, r]));
    const rows = db.prepare("SELECT id, name, username FROM users WHERE role='member'").all().map(u => {
      const l = lb.get(u.id) || {}, r = rb.get(u.id) || {};
      const calls = l.calls || 0, whatsapps = l.whatsapps || 0, taken = r.taken || 0, done = r.done || 0, confirmed = r.confirmed || 0;
      return { id: u.id, name: u.name, username: u.username, calls, whatsapps, actions: calls + whatsapps, people: l.people || 0,
        taken, done, confirmed, declined: r.declined || 0, not_sure: r.not_sure || 0, waiting: r.waiting || 0, unreachable: r.unreachable || 0,
        confirm_rate: done ? Math.round((confirmed * 1000) / done) / 10 : 0 };
    }).sort((a, b) => b.actions - a.actions || b.done - a.done || a.name.localeCompare(b.name));
    let rank = 0, prev = null;
    rows.forEach((r, i) => { const key = r.actions + ':' + r.done; if (key !== prev) { rank = i + 1; prev = key; } r.rank = rank; });
    res.json({ members: rows, totals: rows.reduce((t, r) => ({ calls: t.calls + r.calls, whatsapps: t.whatsapps + r.whatsapps, done: t.done + r.done, confirmed: t.confirmed + r.confirmed }), { calls: 0, whatsapps: 0, done: 0, confirmed: 0 }) });
  });

  app.get('/api/contacts', auth, admin, (req, res) => {
    const { member, feedback, status, q, day, event_id } = req.query;
    const where = [NOT_ORPHAN], args = [];
    if (member) { where.push('c.assigned_to=?'); args.push(Number(member)); }
    if (day) { where.push('c.day=?'); args.push(Number(day)); }
    if (event_id) { where.push('c.event_id=?'); args.push(Number(event_id)); }
    if (feedback === 'none') where.push('c.feedback IS NULL AND c.assigned_to IS NOT NULL');
    else if (feedback) { where.push('c.feedback=?'); args.push(feedback); }
    if (status === 'unassigned') where.push('c.assigned_to IS NULL');
    if (q) { where.push('(c.name LIKE ? OR c.phone LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
    const rows = db.prepare(`SELECT c.*, u.name member_name, e.name event_name FROM contacts c LEFT JOIN users u ON u.id=c.assigned_to LEFT JOIN events e ON e.id=c.event_id
      WHERE ${where.join(' AND ')} ORDER BY c.id LIMIT 1000`).all(...args);
    res.json(rows.map(withExtra));
  });

  // ---- one record per PERSON: was he reached by WhatsApp, by call, or both, and by which members (they can be different members)
  const best = list => OUTCOME_ORDER.find(f => list.includes(f)) || null;
  const buildPeople = ({ event, day }) => {
    const where = [NOT_ORPHAN], args = [];
    if (event) { where.push('c.event_id=?'); args.push(Number(event)); }
    if (day) { where.push('c.day=?'); args.push(Number(day)); }
    const rows = db.prepare(`SELECT c.*, u.name member_name, e.name event_name FROM contacts c LEFT JOIN users u ON u.id=c.assigned_to LEFT JOIN events e ON e.id=c.event_id
      WHERE ${where.join(' AND ')} ORDER BY c.event_id, c.day, c.id`).all(...args);
    const logs = db.prepare(`SELECT l.contact_id, l.channel, u.name FROM contact_log l JOIN users u ON u.id=l.user_id JOIN contacts c ON c.id=l.contact_id
      WHERE ${where.join(' AND ')}`).all(...args);
    const logBy = new Map();
    for (const l of logs) { if (!logBy.has(l.contact_id)) logBy.set(l.contact_id, []); logBy.get(l.contact_id).push(l); }
    const fams = new Map();
    for (const r of rows) { const f = r.root_id || r.id; if (!fams.has(f)) fams.set(f, []); fams.get(f).push(r); }
    const people = [];
    for (const [fam, list] of fams) {
      const base = list.find(r => !r.root_id) || list[0];
      const ch = () => ({ members: new Set(), by: new Set(), contacted: false, feedback: null, comment: null });
      const wa = ch(), call = ch();
      const fbs = [], comments = []; let updated = '';
      for (const r of list) {
        if (r.feedback) fbs.push(r.feedback);
        if (r.comment) comments.push(r.comment);
        if ((r.updated_at || '') > updated) updated = r.updated_at;
        if (r.assigned_to) for (const [c, on] of [[wa, r.mode === 'whatsapp' || r.mode === 'both'], [call, r.mode === 'call' || r.mode === 'both']]) if (on) {
          c.members.add(r.member_name); c.feedback = c.feedback || r.feedback; c.comment = c.comment || r.comment;
        }
        for (const l of logBy.get(r.id) || []) { const c = l.channel === 'whatsapp' ? wa : call; c.contacted = true; c.by.add(l.name); }
      }
      const taken = list.some(r => r.assigned_to);
      const contacted = wa.contacted && call.contacted ? 'both' : wa.contacted ? 'whatsapp' : call.contacted ? 'call' : 'none';
      const outcome = best(fbs);
      // one channel taken, no final result yet, the other channel not taken: waiting for a second member
      const needsOther = taken && (wa.members.size === 0) !== (call.members.size === 0) && !!outcome && HANDOFF_FEEDBACK.includes(outcome);
      people.push({ id: fam, event_id: base.event_id, event: base.event_name, day: base.day, name: base.name, phone: base.phone, extra: base.extra ? JSON.parse(base.extra) : null,
        taken, contacted, outcome, needs_other_channel: needsOther,
        whatsapp_member: [...wa.members].join(' + '), whatsapp_by: [...wa.by].join(' + '), whatsapp_feedback: wa.feedback || '',
        call_member: [...call.members].join(' + '), call_by: [...call.by].join(' + '), call_feedback: call.feedback || '',
        comment: comments.join(' | '), updated_at: updated || '' });
    }
    return people;
  };
  const metrics = list => {
    const m = { total: list.length, not_taken: 0, taken_not_contacted: 0, whatsapp_only: 0, call_only: 0, both: 0, needs_other_channel: 0, outcomes: {} };
    for (const p of list) {
      if (!p.taken) m.not_taken++;
      else if (p.contacted === 'none') m.taken_not_contacted++;
      else if (p.contacted === 'both') m.both++;
      else if (p.contacted === 'whatsapp') m.whatsapp_only++;
      else m.call_only++;
      if (p.needs_other_channel) m.needs_other_channel++;
      if (p.outcome) m.outcomes[p.outcome] = (m.outcomes[p.outcome] || 0) + 1;
    }
    return m;
  };
  // at-a-glance report for the PM: totals, per day, and a filterable list of people
  app.get('/api/summary', auth, admin, (req, res) => {
    const people = buildPeople({ event: req.query.event_id, day: req.query.day });
    const groups = new Map();
    for (const p of people) { const k = p.event_id + ':' + p.day; if (!groups.has(k)) groups.set(k, { event_id: p.event_id, event: p.event, day: p.day, list: [] }); groups.get(k).list.push(p); }
    const status_counts = Object.fromEntries(STATUSES.map(x => [x.label, 0])); for (const p of people) status_counts[statusOf(p.outcome)]++;
    res.json({ ...metrics(people), status_counts, statuses: STATUSES, byDay: [...groups.values()].map(g => ({ event_id: g.event_id, event: g.event, day: g.day, ...metrics(g.list) })) });
  });
  app.get('/api/people', auth, admin, (req, res) => {
    const { event_id, day, contacted, outcome, q, needs } = req.query;
    let list = buildPeople({ event: event_id, day });
    if (contacted) list = list.filter(p => (contacted === 'not_taken' ? !p.taken : contacted === 'taken_not_contacted' ? p.taken && p.contacted === 'none' : p.contacted === contacted));
    if (outcome) list = list.filter(p => (outcome === 'none' ? !p.outcome : p.outcome === outcome));
    if (needs) list = list.filter(p => p.needs_other_channel);
    if (q) list = list.filter(p => p.name.toLowerCase().includes(String(q).toLowerCase()) || p.phone.includes(q));
    res.json({ count: list.length, people: list.slice(0, 2000) });
  });

  // The team's sheet, generated: grouped by slot, one colour per member, coloured statuses, a summary table. JSON for the dashboard, CSV and a coloured .xlsx with live formulas.
  const reportScope = req => ({ event: req.query.event_id ? Number(req.query.event_id) : null, day: req.query.day ? Number(req.query.day) : null });
  app.get('/api/slot-report', auth, admin, wrap((req, res) => {
    const groups = slotReport(db, reportScope(req)); const t = tally(groups);
    res.json({ statuses: STATUSES, groups, total: t.total, members: t.members });
  }));
  app.get('/api/slot-report.csv', auth, admin, wrap((req, res) => {
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="slot-report.csv"').send(slotReportCsv(slotReport(db, reportScope(req))));
  }));
  app.get('/api/slot-report.xlsx', auth, admin, (req, res) => {
    slotReportXlsx(slotReport(db, reportScope(req))).then(buf => res
      .set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').set('Content-Disposition', 'attachment; filename="slot-report.xlsx"').send(buf))
      .catch(e => { console.error(e); res.status(500).json({ error: 'Server error' }); });
  });

  // report + export. The export is one row per PERSON (not per work item): reached by WhatsApp / call / both, which member did which channel,
  // the result of each channel and every original CSV column, so the PM can scan or load it into the phone-calls dashboard.
  const esc = v => { v = String(v ?? ''); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const REACH = { both: 'Both', whatsapp: 'WhatsApp only', call: 'Call only', none: 'Not reached' };
  app.get('/api/report', auth, admin, (req, res) => {
    const rows = db.prepare(`SELECT c.*, u.name member, e.name event FROM contacts c LEFT JOIN users u ON u.id=c.assigned_to LEFT JOIN events e ON e.id=c.event_id
      WHERE c.assigned_to IS NOT NULL ${req.query.day ? 'AND c.day=?' : ''} ${req.query.event_id ? 'AND c.event_id=?' : ''} ORDER BY c.event_id, c.day, c.id`)
      .all(...(req.query.day ? [Number(req.query.day)] : []), ...(req.query.event_id ? [Number(req.query.event_id)] : []));
    res.json(rows.map(r => ({ event: r.event, day: r.day, slot_id: r.slot_id, member: r.member, contact: r.name, phone: r.phone,
      mode: r.mode || '', contacted_via: r.contacted_via || '', feedback: r.feedback || '', comment: r.comment || '', updated_at: r.updated_at || '' })));
  });
  app.get('/api/export.csv', auth, admin, (req, res) => {
    const day = req.query.day ? Number(req.query.day) : null;
    const event = req.query.event_id ? Number(req.query.event_id) : null;
    const people = buildPeople({ event, day });
    const fixed = ['event', 'day', 'name', 'phone'];
    const tail = ['reached', 'whatsapp_member', 'whatsapp_result', 'call_member', 'call_result', 'final_result', 'needs_other_channel', 'comments', 'updated_at'];
    const extraCols = []; for (const p of people) for (const k of Object.keys(p.extra || {})) if (!extraCols.includes(k)) extraCols.push(k);
    const head = [...fixed, ...extraCols.map(k => (fixed.includes(k) || tail.includes(k) ? k + ' (csv)' : k)), ...tail];
    const line = p => [p.event, p.day, p.name, p.phone, ...extraCols.map(k => (p.extra || {})[k]),
      REACH[p.contacted], p.whatsapp_member, p.whatsapp_feedback, p.call_member, p.call_feedback, p.outcome || '', p.needs_other_channel ? 'yes' : '', p.comment, p.updated_at].map(esc).join(',');
    const out = [head.map(esc).join(','), ...people.map(line)].join('\r\n');
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="${day ? 'day-' + day : 'all-days'}.csv"`).send('\uFEFF' + out);
  });

  // hosted mode: the same server also serves the PM dashboard (built into dashboard/dist), so one deploy is enough
  const dist = path.join(__dirname, '..', '..', 'dashboard', 'dist');
  if (fs.existsSync(path.join(dist, 'index.html')) && !process.env.NO_DASHBOARD) {
    app.use(express.static(dist));
    app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  return app;
}
module.exports = { createApp };
