const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { openDb } = require('./db');
const { contactsFromCsv } = require('./csv');
const { fillTemplate, placeholdersIn, norm } = require('./template');

const MODES = ['call', 'whatsapp', 'both'];
const FEEDBACK = ['answered', 'no_answer', 'will_come', 'wont_come', 'attended', 'wrong_number'];

function createApp(db = openDb(), secret = process.env.JWT_SECRET || 'change-me-dev-secret') {
  const app = express();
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

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  app.post('/api/login', wrap((req, res) => {
    const { username, password } = req.body || {};
    const u = db.prepare('SELECT * FROM users WHERE username=?').get(String(username || '').trim());
    if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) return res.status(401).json({ error: 'Wrong username or password' });
    const token = jwt.sign({ id: u.id }, secret, { expiresIn: '30d' });
    res.json({ token, user: { id: u.id, name: u.name, username: u.username, role: u.role } });
  }));

  app.get('/api/me', auth, (req, res) => res.json(req.user));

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

  // users (admin)
  app.get('/api/users', auth, admin, (req, res) => {
    res.json(db.prepare('SELECT id,name,username,role,created_at FROM users ORDER BY id').all());
  });
  app.post('/api/users', auth, admin, wrap((req, res) => {
    const { name, username, password, role } = req.body || {};
    if (!name || !username || !password || String(password).length < 4) return res.status(400).json({ error: 'name, username and password (4+ chars) required' });
    if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) return res.status(409).json({ error: 'Username already exists' });
    const r = db.prepare('INSERT INTO users(name,username,password_hash,role) VALUES(?,?,?,?)')
      .run(name, username.trim(), bcrypt.hashSync(String(password), 10), role === 'admin' ? 'admin' : 'member');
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
    if (!day || day < 1 || day > 60) return res.status(400).json({ error: 'Choose a day (1-60)' });
    const { contacts, skipped, error } = contactsFromCsv(csv);
    if (error) return res.status(400).json({ error });
    if (!contacts.length) return res.status(400).json({ error: 'No valid rows found' });
    const run = db.transaction(() => {
      const have = new Set(db.prepare('SELECT wa_phone FROM contacts').all().map(r => r.wa_phone));
      const fresh = []; let duplicates = 0;
      for (const c of contacts) { if (have.has(c.wa_phone)) duplicates++; else { have.add(c.wa_phone); fresh.push(c); } }
      const b = db.prepare('INSERT INTO batches(filename,day,uploaded_by,total,skipped) VALUES(?,?,?,?,?)')
        .run(filename || 'upload.csv', day, req.user.id, fresh.length, skipped + duplicates);
      const ins = db.prepare('INSERT INTO contacts(batch_id,day,name,phone,wa_phone,extra) VALUES(?,?,?,?,?,?)');
      for (const c of fresh) ins.run(b.lastInsertRowid, day, c.name, c.phone, c.wa_phone, c.extra);
      return { batch_id: b.lastInsertRowid, day, imported: fresh.length, skipped, duplicates };
    });
    res.status(201).json(run());
  }));
  app.get('/api/batches', auth, admin, (req, res) => {
    res.json(db.prepare(`SELECT b.*, (SELECT COUNT(*) FROM contacts c WHERE c.batch_id=b.id AND c.assigned_to IS NULL) AS unassigned FROM batches b ORDER BY b.id DESC`).all());
  });

  // days: how many contacts each day has, and how many are still free
  app.get('/api/days', auth, (req, res) => {
    const rows = db.prepare(`SELECT day, COUNT(*) total, SUM(assigned_to IS NULL) available,
      SUM(assigned_to=?) mine, SUM(assigned_to=? AND feedback IS NULL) mine_pending, SUM(assigned_to IS NULL AND COALESCE(released_by,0)<>?) available_to_me FROM contacts GROUP BY day`).all(req.user.id, req.user.id, req.user.id);
    const by = Object.fromEntries(rows.map(r => [r.day, r]));
    const max = Math.max(7, ...rows.map(r => r.day));
    const out = [];
    for (let d = 1; d <= max; d++) { const r = by[d] || {}; out.push({ day: d, total: r.total || 0, available: r.available_to_me || 0, free: r.available || 0, mine: r.mine || 0, mine_pending: r.mine_pending || 0 }); }
    res.json(out);
  });

  // every CSV column name that can be used as a {placeholder}
  app.get('/api/columns', auth, admin, (req, res) => {
    const cols = new Map([['name', 'name'], ['phone', 'phone']]);
    for (const r of db.prepare('SELECT extra FROM contacts WHERE extra IS NOT NULL LIMIT 5000').all())
      for (const k of Object.keys(JSON.parse(r.extra))) if (!cols.has(norm(k))) cols.set(norm(k), k);
    res.json([...cols.values()]);
  });

  // request a slot: give me N people
  // Request a slot: any size (1-500), choose calls only / WhatsApp only / both.
  // Assignment is one database transaction taking the next free people in order, so two members can never get the same person.
  // People you gave back are not handed to you again; people who were already worked are not reused unless the PM re-opens them.
  app.post('/api/slots', auth, wrap((req, res) => {
    const count = Math.floor(Number((req.body || {}).count));
    const day = Math.floor(Number((req.body || {}).day));
    const mode = MODES.includes((req.body || {}).mode) ? req.body.mode : 'both';
    if (!count || count < 1 || count > 500) return res.status(400).json({ error: 'Slot size must be 1-500' });
    if (!day || day < 1) return res.status(400).json({ error: 'Choose a day' });
    const run = db.transaction(() => {
      const rows = db.prepare('SELECT id FROM contacts WHERE assigned_to IS NULL AND day=? AND COALESCE(released_by,0)<>? ORDER BY round, id LIMIT ?').all(day, req.user.id, count);
      const s = db.prepare('INSERT INTO slots(user_id,day,mode,requested,granted) VALUES(?,?,?,?,?)').run(req.user.id, day, mode, count, rows.length);
      const up = db.prepare("UPDATE contacts SET assigned_to=?, slot_id=?, mode=?, assigned_at=datetime('now'), released_by=NULL WHERE id=? AND assigned_to IS NULL");
      for (const r of rows) up.run(req.user.id, s.lastInsertRowid, mode, r.id);
      return { slot_id: s.lastInsertRowid, day, mode, requested: count, granted: rows.length };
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
      if (c.comment || c.contacted_via) hist.run(c.id, c.round, userId, c.mode, c.feedback, c.comment, reason);
      up.run(userId, c.id); n++;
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
    const ids = db.prepare('SELECT id FROM contacts WHERE day=? AND assigned_to=? AND feedback IS NULL').all(Number(req.params.day), req.user.id).map(r => r.id);
    res.json({ released: db.transaction(() => giveBack(ids, req.user.id, 'given back'))() });
  }));

  // PM only: open people again for another round (the only way the same person is given out twice). Old results are kept in history.
  app.post('/api/contacts/reopen', auth, admin, wrap((req, res) => {
    const { day, feedback } = req.body || {};
    const where = ['assigned_to IS NOT NULL']; const args = [];
    if (day) { where.push('day=?'); args.push(Number(day)); }
    if (feedback && feedback !== 'all') {
      const list = (Array.isArray(feedback) ? feedback : [feedback]).filter(f => f === 'none' || FEEDBACK.includes(f));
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
    const rows = db.prepare(`SELECT * FROM contacts WHERE assigned_to=? ${day ? 'AND day=?' : ''} ORDER BY day, slot_id DESC, id`)
      .all(...(day ? [req.user.id, day] : [req.user.id]));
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
    if (feedback !== undefined && feedback !== null && !FEEDBACK.includes(feedback)) return res.status(400).json({ error: 'Invalid feedback' });
    db.prepare("UPDATE contacts SET feedback=?, comment=?, updated_at=datetime('now') WHERE id=?")
      .run(feedback === undefined ? c.feedback : feedback, comment === undefined ? c.comment : comment, c.id);
    res.json(withMsg(template())(db.prepare('SELECT * FROM contacts WHERE id=?').get(c.id)));
  }));

  // admin: release assigned (not yet answered) contacts back to the pool
  app.post('/api/contacts/:id/release', auth, admin, wrap((req, res) => {
    db.prepare('UPDATE contacts SET assigned_to=NULL, slot_id=NULL, assigned_at=NULL, feedback=NULL, comment=NULL, contacted_via=NULL WHERE id=?').run(req.params.id);
    res.json({ ok: true });
  }));

  // admin dashboard
  app.get('/api/stats', auth, admin, (req, res) => {
    const one = q => db.prepare(q).get();
    const totals = one(`SELECT COUNT(*) total,
      SUM(assigned_to IS NULL) unassigned,
      SUM(assigned_to IS NOT NULL) assigned,
      SUM(feedback IS NOT NULL) with_feedback FROM contacts`);
    const byFeedback = db.prepare("SELECT feedback, COUNT(*) n FROM contacts WHERE feedback IS NOT NULL GROUP BY feedback").all();
    const byMember = db.prepare(`SELECT u.id, u.name, u.username,
        COUNT(c.id) assigned, SUM(c.feedback IS NOT NULL) done,
        SUM(c.feedback='answered') answered, SUM(c.feedback='no_answer') no_answer,
        SUM(c.feedback='will_come') will_come, SUM(c.feedback='wont_come') wont_come,
        SUM(c.feedback='attended') attended, SUM(c.feedback='wrong_number') wrong_number
      FROM users u LEFT JOIN contacts c ON c.assigned_to=u.id WHERE u.role='member' GROUP BY u.id ORDER BY u.name`).all();
    const byDay = db.prepare(`SELECT day, COUNT(*) total, SUM(assigned_to IS NOT NULL) assigned, SUM(feedback IS NOT NULL) done FROM contacts GROUP BY day ORDER BY day`).all();
    res.json({ totals: { total: totals.total || 0, unassigned: totals.unassigned || 0, assigned: totals.assigned || 0, with_feedback: totals.with_feedback || 0 }, byFeedback, byMember, byDay });
  });

  app.get('/api/contacts', auth, admin, (req, res) => {
    const { member, feedback, status, q, day } = req.query;
    const where = [], args = [];
    if (member) { where.push('c.assigned_to=?'); args.push(Number(member)); }
    if (day) { where.push('c.day=?'); args.push(Number(day)); }
    if (feedback === 'none') where.push('c.feedback IS NULL AND c.assigned_to IS NOT NULL');
    else if (feedback) { where.push('c.feedback=?'); args.push(feedback); }
    if (status === 'unassigned') where.push('c.assigned_to IS NULL');
    if (q) { where.push('(c.name LIKE ? OR c.phone LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
    const rows = db.prepare(`SELECT c.*, u.name member_name FROM contacts c LEFT JOIN users u ON u.id=c.assigned_to
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.id LIMIT 1000`).all(...args);
    res.json(rows.map(withExtra));
  });

  // report + export. The export is one flat sheet per day (or all days) with every original CSV column kept,
  // so the PM can download it and load it into the phone-calls dashboard.
  const esc = v => { v = String(v ?? ''); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const exportRows = day => db.prepare(`SELECT c.*, u.name member, COALESCE(s.created_at,'') slot_time FROM contacts c
      LEFT JOIN users u ON u.id=c.assigned_to LEFT JOIN slots s ON s.id=c.slot_id ${day ? 'WHERE c.day=?' : ''} ORDER BY c.day, c.id`).all(...(day ? [day] : []));
  app.get('/api/report', auth, admin, (req, res) => {
    const day = req.query.day ? Number(req.query.day) : null;
    res.json(exportRows(day).filter(r => r.assigned_to).map(r => ({ day: r.day, slot_id: r.slot_id, member: r.member, contact: r.name, phone: r.phone,
      mode: r.mode || '', contacted_via: r.contacted_via || '', feedback: r.feedback || '', comment: r.comment || '', updated_at: r.updated_at || '' })));
  });
  app.get('/api/export.csv', auth, admin, (req, res) => {
    const day = req.query.day ? Number(req.query.day) : null;
    const rows = exportRows(day).map(withExtra);
    const extraCols = []; for (const r of rows) for (const k of Object.keys(r.extra || {})) if (!extraCols.includes(k)) extraCols.push(k);
    const cols = ['day', 'name', 'phone', ...extraCols, 'member', 'slot_time', 'mode', 'round', 'contacted_via', 'feedback', 'comment', 'updated_at'];
    const get = (r, c) => ['day', 'name', 'phone'].includes(c) ? r[c] : extraCols.includes(c) && !['member', 'slot_time', 'mode', 'round', 'contacted_via', 'feedback', 'comment', 'updated_at'].includes(c) ? (r.extra || {})[c] : r[c];
    const out = [cols.join(','), ...rows.map(r => cols.map(c => esc(get(r, c))).join(','))].join('\r\n');
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="${day ? 'day-' + day : 'all-days'}.csv"`).send('\uFEFF' + out);
  });

  return app;
}
module.exports = { createApp };
