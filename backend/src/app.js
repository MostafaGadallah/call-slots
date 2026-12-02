const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { openDb } = require('./db');
const { contactsFromCsv } = require('./csv');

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
      .run(name, username.trim(), bcrypt.hashSync(String(password), 10), role === 'admin' ? 'admin' : 'agent');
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

  // CSV upload (admin)
  app.post('/api/contacts/upload', auth, admin, wrap((req, res) => {
    const { filename, csv } = req.body || {};
    const { contacts, skipped, error } = contactsFromCsv(csv);
    if (error) return res.status(400).json({ error });
    if (!contacts.length) return res.status(400).json({ error: 'No valid rows found' });
    const run = db.transaction(() => {
      const b = db.prepare('INSERT INTO batches(filename,uploaded_by,total,skipped) VALUES(?,?,?,?)')
        .run(filename || 'upload.csv', req.user.id, contacts.length, skipped);
      const ins = db.prepare('INSERT INTO contacts(batch_id,name,phone,wa_phone,extra) VALUES(?,?,?,?,?)');
      for (const c of contacts) ins.run(b.lastInsertRowid, c.name, c.phone, c.wa_phone, c.extra);
      return b.lastInsertRowid;
    });
    const batchId = run();
    res.status(201).json({ batch_id: batchId, imported: contacts.length, skipped });
  }));
  app.get('/api/batches', auth, admin, (req, res) => {
    res.json(db.prepare(`SELECT b.*, (SELECT COUNT(*) FROM contacts c WHERE c.batch_id=b.id AND c.assigned_to IS NULL) AS unassigned FROM batches b ORDER BY b.id DESC`).all());
  });

  // request a slot: give me N people
  app.post('/api/slots', auth, wrap((req, res) => {
    const count = Math.floor(Number((req.body || {}).count));
    if (!count || count < 1 || count > 200) return res.status(400).json({ error: 'count must be 1-200' });
    const run = db.transaction(() => {
      const rows = db.prepare('SELECT id FROM contacts WHERE assigned_to IS NULL ORDER BY id LIMIT ?').all(count);
      const s = db.prepare('INSERT INTO slots(user_id,requested,granted) VALUES(?,?,?)').run(req.user.id, count, rows.length);
      const up = db.prepare("UPDATE contacts SET assigned_to=?, slot_id=?, assigned_at=datetime('now') WHERE id=? AND assigned_to IS NULL");
      for (const r of rows) up.run(req.user.id, s.lastInsertRowid, r.id);
      return { slot_id: s.lastInsertRowid, requested: count, granted: rows.length };
    });
    const out = run();
    if (!out.granted) return res.status(409).json({ error: 'No contacts left to assign', ...out });
    res.status(201).json(out);
  }));
  app.get('/api/slots/mine', auth, (req, res) => {
    res.json(db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM contacts c WHERE c.slot_id=s.id AND c.feedback IS NOT NULL) AS done
      FROM slots s WHERE s.user_id=? ORDER BY s.id DESC`).all(req.user.id));
  });
  app.get('/api/contacts/available', auth, (req, res) => {
    res.json({ available: db.prepare('SELECT COUNT(*) c FROM contacts WHERE assigned_to IS NULL').get().c });
  });

  const withExtra = r => ({ ...r, extra: r.extra ? JSON.parse(r.extra) : null });

  app.get('/api/contacts/mine', auth, (req, res) => {
    const slot = req.query.slot_id ? Number(req.query.slot_id) : null;
    const rows = db.prepare(`SELECT * FROM contacts WHERE assigned_to=? ${slot ? 'AND slot_id=?' : ''} ORDER BY slot_id DESC, id`)
      .all(...(slot ? [req.user.id, slot] : [req.user.id]));
    res.json(rows.map(withExtra));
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
    res.json(withExtra(db.prepare('SELECT * FROM contacts WHERE id=?').get(c.id)));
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
    const byAgent = db.prepare(`SELECT u.id, u.name, u.username,
        COUNT(c.id) assigned, SUM(c.feedback IS NOT NULL) done,
        SUM(c.feedback='answered') answered, SUM(c.feedback='no_answer') no_answer,
        SUM(c.feedback='will_come') will_come, SUM(c.feedback='wont_come') wont_come,
        SUM(c.feedback='attended') attended, SUM(c.feedback='wrong_number') wrong_number
      FROM users u LEFT JOIN contacts c ON c.assigned_to=u.id WHERE u.role='agent' GROUP BY u.id ORDER BY u.name`).all();
    res.json({ totals: { total: totals.total || 0, unassigned: totals.unassigned || 0, assigned: totals.assigned || 0, with_feedback: totals.with_feedback || 0 }, byFeedback, byAgent });
  });

  app.get('/api/contacts', auth, admin, (req, res) => {
    const { agent, feedback, status, q } = req.query;
    const where = [], args = [];
    if (agent) { where.push('c.assigned_to=?'); args.push(Number(agent)); }
    if (feedback === 'none') where.push('c.feedback IS NULL AND c.assigned_to IS NOT NULL');
    else if (feedback) { where.push('c.feedback=?'); args.push(feedback); }
    if (status === 'unassigned') where.push('c.assigned_to IS NULL');
    if (q) { where.push('(c.name LIKE ? OR c.phone LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
    const rows = db.prepare(`SELECT c.*, u.name agent_name FROM contacts c LEFT JOIN users u ON u.id=c.assigned_to
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.id LIMIT 1000`).all(...args);
    res.json(rows.map(withExtra));
  });

  // generated report: who took which slot and what they did
  const reportRows = () => db.prepare(`SELECT s.id slot_id, s.created_at slot_time, u.name agent, c.name contact, c.phone,
      COALESCE(c.contacted_via,'') contacted_via, COALESCE(c.feedback,'') feedback, COALESCE(c.comment,'') comment, COALESCE(c.updated_at,'') updated_at
    FROM slots s JOIN users u ON u.id=s.user_id LEFT JOIN contacts c ON c.slot_id=s.id ORDER BY s.id, c.id`).all();
  app.get('/api/report', auth, admin, (req, res) => res.json(reportRows()));
  app.get('/api/report.csv', auth, admin, (req, res) => {
    const rows = reportRows();
    const cols = ['slot_id', 'slot_time', 'agent', 'contact', 'phone', 'contacted_via', 'feedback', 'comment', 'updated_at'];
    const esc = v => { v = String(v ?? ''); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    const out = [cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\r\n');
    res.set('Content-Type', 'text/csv; charset=utf-8').send('\uFEFF' + out);
  });

  return app;
}
module.exports = { createApp };
