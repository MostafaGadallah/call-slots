import React, { useEffect, useState, useCallback, useRef } from 'react';

const API = (import.meta.env.VITE_API_URL || 'http://localhost:4000') + '/api';
const MODE = { call: 'Calls', whatsapp: 'WhatsApp', both: 'Both' };
const FB = { answered: 'Answered', no_answer: 'No answer', will_come: 'Will come', wont_come: "Won't come", attended: 'Attended', wrong_number: 'Wrong number' };

async function api(path, { method = 'GET', body, raw } = {}) {
  const token = localStorage.getItem('token');
  const r = await fetch(API + path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  if (raw && r.ok) return r;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j;
}

async function download(path, name) {
  const r = await api(path, { raw: true }); const b = await r.blob();
  const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; a.click();
}
const Logo = ({ h = 44 }) => <img src="/logo.png" alt="" style={{ height: h }} />;

function Login({ onDone }) {
  const [u, setU] = useState(''); const [p, setP] = useState(''); const [err, setErr] = useState('');
  const go = async e => {
    e.preventDefault();
    try {
      const r = await api('/login', { method: 'POST', body: { username: u, password: p } });
      if (r.user.role !== 'admin') return setErr('This dashboard is for the PM only. Members use the mobile app.');
      localStorage.setItem('token', r.token); onDone(r.user);
    } catch (e2) { setErr(e2.message); }
  };
  return <form className="login" onSubmit={go}><Logo h={80} /><h2>Recruitment'26 Calls</h2>
    <input placeholder="Username" value={u} onChange={e => setU(e.target.value)} />
    <input placeholder="Password" type="password" value={p} onChange={e => setP(e.target.value)} />
    <button className="btn">Sign in</button><div className="err">{err}</div></form>;
}

function Overview() {
  const [s, setS] = useState(null); const [err, setErr] = useState('');
  useEffect(() => { api('/stats').then(setS).catch(e => setErr(e.message)); }, []);
  if (err) return <div className="err">{err}</div>; if (!s) return 'Loading...';
  const t = s.totals;
  return <>
    <div className="cards">
      <div className="card"><b>{t.total}</b><span>Total people</span></div>
      <div className="card"><b>{t.unassigned}</b><span>Not taken yet</span></div>
      <div className="card"><b>{t.assigned}</b><span>Taken</span></div>
      <div className="card"><b>{t.with_feedback}</b><span>With feedback</span></div>
      {s.byFeedback.map(f => <div className="card" key={f.feedback}><b>{f.n}</b><span>{FB[f.feedback] || f.feedback}</span></div>)}
    </div>
    <h3>Per day</h3>
    <table><thead><tr><th>Day</th><th>People</th><th>Taken</th><th>Done</th></tr></thead>
      <tbody>{s.byDay.map(d => <tr key={d.day}><td>Day {d.day}</td><td>{d.total}</td><td>{d.assigned}</td><td>{d.done}</td></tr>)}</tbody></table>
    <h3>Per member</h3>
    <table><thead><tr><th>Member</th><th>Taken</th><th>Done</th><th>Answered</th><th>No answer</th><th>Will come</th><th>Won't come</th><th>Attended</th><th>Wrong #</th></tr></thead>
      <tbody>{s.byMember.map(a => <tr key={a.id}><td>{a.name} <small>({a.username})</small></td><td>{a.assigned}</td><td>{a.done || 0}</td><td>{a.answered || 0}</td><td>{a.no_answer || 0}</td><td>{a.will_come || 0}</td><td>{a.wont_come || 0}</td><td>{a.attended || 0}</td><td>{a.wrong_number || 0}</td></tr>)}</tbody></table>
  </>;
}

function Contacts() {
  const [rows, setRows] = useState([]); const [users, setUsers] = useState([]);
  const [f, setF] = useState({ member: '', feedback: '', status: '', q: '', day: '' });
  const load = useCallback(() => {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
    api('/contacts?' + qs).then(setRows).catch(() => {});
  }, [f]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api('/users').then(setUsers); }, []);
  const release = async id => { if (confirm('Put this person back in the pool?')) { await api(`/contacts/${id}/release`, { method: 'POST' }); load(); } };
  return <>
    <div className="row">
      <input placeholder="Search name / phone" value={f.q} onChange={e => setF({ ...f, q: e.target.value })} />
      <select value={f.day} onChange={e => setF({ ...f, day: e.target.value })}><option value="">All days</option>{[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(d => <option key={d} value={d}>Day {d}</option>)}</select>
      <select value={f.member} onChange={e => setF({ ...f, member: e.target.value })}><option value="">All members</option>{users.filter(u => u.role === 'member').map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
      <select value={f.feedback} onChange={e => setF({ ...f, feedback: e.target.value })}><option value="">Any feedback</option><option value="none">No feedback yet</option>{Object.entries(FB).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <select value={f.status} onChange={e => setF({ ...f, status: e.target.value })}><option value="">Any status</option><option value="unassigned">Not taken</option></select>
    </div>
    <table><thead><tr><th>Day</th><th>Name</th><th>Phone</th><th>Member</th><th>Mode</th><th>Via</th><th>Feedback</th><th>Comment</th><th /></tr></thead>
      <tbody>{rows.map(c => <tr key={c.id}><td>{c.day}</td><td>{c.name}</td><td>{c.phone}</td><td>{c.member_name || <span className="tag">not taken</span>}</td><td>{MODE[c.mode] || ''}</td><td>{c.contacted_via || ''}</td><td>{FB[c.feedback] || ''}</td><td>{c.comment || ''}</td>
        <td>{c.assigned_to && <button className="btn sec" onClick={() => release(c.id)}>Release</button>}</td></tr>)}</tbody></table>
    <small>Showing up to 1000 rows.</small>
  </>;
}

function Upload() {
  const [msg, setMsg] = useState(''); const [batches, setBatches] = useState([]);
  const [day, setDay] = useState(1);
  const load = () => api('/batches').then(b => { setBatches(b); if (b.length && !window.__dayTouched) setDay(Math.max(...b.map(x => x.day)) + 1 > 60 ? 60 : Math.max(...b.map(x => x.day)) + 1); });
  useEffect(() => { load(); }, []);
  const pick = async e => {
    const file = e.target.files[0]; if (!file) return;
    const csv = await file.text();
    try {
      const r = await api('/contacts/upload', { method: 'POST', body: { filename: file.name, csv, day: Number(day) } });
      setMsg(`Day ${r.day}: imported ${r.imported} people. Skipped ${r.skipped} bad rows and ${r.duplicates} phone numbers that already exist in another sheet.`); load();
    } catch (er) { setMsg('Error: ' + er.message); }
    e.target.value = '';
  };
  return <>
    <p>Each CSV goes into one <b>day</b>, so days never mix. A phone number that already exists in any day is skipped. Needs <b>name</b> and <b>phone</b> columns (Arabic headers also work). Every other column (like interview time) is kept and can be used in the WhatsApp message.</p>
    <div className="row"><label>Day <select value={day} onChange={e => { window.__dayTouched = true; setDay(e.target.value); }}>{Array.from({ length: 30 }, (_, i) => i + 1).map(d => <option key={d} value={d}>Day {d}</option>)}</select></label>
      <input type="file" accept=".csv,text/csv" onChange={pick} /></div>
    <p className={msg.startsWith('Error') ? 'err' : 'ok'}>{msg}</p>
    <table><thead><tr><th>#</th><th>Day</th><th>File</th><th>Imported</th><th>Skipped</th><th>Not taken yet</th><th>Uploaded</th></tr></thead>
      <tbody>{batches.map(b => <tr key={b.id}><td>{b.id}</td><td>Day {b.day}</td><td>{b.filename}</td><td>{b.total}</td><td>{b.skipped}</td><td>{b.unassigned}</td><td>{b.uploaded_at}</td></tr>)}</tbody></table>
  </>;
}

function Members() {
  const [users, setUsers] = useState([]); const [f, setF] = useState({ name: '', username: '', password: '', role: 'member' }); const [err, setErr] = useState('');
  const load = () => api('/users').then(setUsers); useEffect(() => { load(); }, []);
  const add = async e => { e.preventDefault(); try { await api('/users', { method: 'POST', body: f }); setF({ name: '', username: '', password: '', role: 'member' }); setErr(''); load(); } catch (x) { setErr(x.message); } };
  const del = async id => { if (!confirm('Delete user?')) return; try { await api('/users/' + id, { method: 'DELETE' }); load(); } catch (x) { setErr(x.message); } };
  return <>
    <form className="row" onSubmit={add}>
      <input placeholder="Full name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} />
      <input placeholder="Username" value={f.username} onChange={e => setF({ ...f, username: e.target.value })} />
      <input placeholder="Password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} />
      <select value={f.role} onChange={e => setF({ ...f, role: e.target.value })}><option value="member">Member</option><option value="admin">Admin</option></select>
      <button className="btn">Add user</button></form>
    <div className="err">{err}</div>
    <table><thead><tr><th>Name</th><th>Username</th><th>Role</th><th /></tr></thead>
      <tbody>{users.map(u => <tr key={u.id}><td>{u.name}</td><td>{u.username}</td><td>{u.role}</td><td><button className="btn red" onClick={() => del(u.id)}>Delete</button></td></tr>)}</tbody></table>
  </>;
}

function Messages() {
  const [t, setT] = useState(''); const [msg, setMsg] = useState(''); const [cols, setCols] = useState([]); const [sample, setSample] = useState(null);
  const ref = useRef(null);
  useEffect(() => { api('/settings').then(r => setT(r.whatsapp_template)); api('/columns').then(setCols); api('/contacts?status=unassigned').then(r => setSample(r[0] || null)); }, []);
  const norm = k => String(k).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const vars = {}; if (sample) { for (const [k, v] of Object.entries(sample.extra || {})) vars[norm(k)] = v; vars.name = sample.name; vars.phone = sample.phone; vars.day = sample.day; }
  const preview = t.replace(/\{\s*([^{}]+?)\s*\}/g, (_, k) => vars[norm(k)] ?? '');
  const known = new Set([...cols.map(norm), 'day']);
  const unknown = [...t.matchAll(/\{\s*([^{}]+?)\s*\}/g)].map(m => m[1]).filter(k => !known.has(norm(k)));
  const insert = c => { const el = ref.current; const a = el.selectionStart, b = el.selectionEnd; const x = t.slice(0, a) + '{' + c + '}' + t.slice(b); setT(x); setTimeout(() => { el.focus(); el.selectionStart = el.selectionEnd = a + c.length + 2; }, 0); };
  const save = async () => { try { await api('/settings', { method: 'PUT', body: { whatsapp_template: t } }); setMsg('Saved'); } catch (e) { setMsg(e.message); } };
  return <>
    <h3>WhatsApp message</h3>
    <p>This text opens in WhatsApp when a member taps the WhatsApp button. Put a column name in curly braces and the system fills it from that person's row in the CSV, for example <code>{'{name}'}</code> or <code>{'{interview time}'}</code>. Click a column to insert it.</p>
    <div className="row">{cols.map(c => <button key={c} className="btn sec" onClick={() => insert(c)}>{'{' + c + '}'}</button>)}</div>
    <textarea ref={ref} value={t} onChange={e => setT(e.target.value)} />
    {unknown.length > 0 && <p className="err">No CSV column named: {unknown.map(u => '{' + u + '}').join(', ')}. It will be left empty.</p>}
    <h3>Preview{sample ? ` (${sample.name})` : ''}</h3>
    <div className="preview">{preview}</div>
    <div className="row"><button className="btn" onClick={save}>Save</button><span className="ok">{msg}</span></div>
  </>;
}

function Export() {
  const [rows, setRows] = useState([]); const [days, setDays] = useState([]); const [d, setD] = useState(''); const [fb, setFb] = useState('no_answer'); const [msg, setMsg] = useState('');
  const load = () => { api('/report' + (d ? '?day=' + d : '')).then(setRows); api('/stats').then(s => setDays(s.byDay)); };
  useEffect(() => { load(); }, [d]);
  const reopen = async () => {
    if (!d) return setMsg('Choose a day first.');
    if (!confirm(`Open ${fb === 'all' ? 'everyone' : FB[fb] || 'people without feedback'} in Day ${d} for another round? Old results stay in history.`)) return;
    try { const r = await api('/contacts/reopen', { method: 'POST', body: { day: Number(d), feedback: fb } }); setMsg(`${r.reopened} people are available again.`); load(); } catch (e) { setMsg(e.message); }
  };
  return <>
    <div className="row">
      <select value={d} onChange={e => setD(e.target.value)}><option value="">All days</option>{days.map(x => <option key={x.day} value={x.day}>Day {x.day} ({x.total})</option>)}</select>
      <button className="btn" onClick={() => download('/export.csv' + (d ? '?day=' + d : ''), d ? `day-${d}.csv` : 'all-days.csv')}>Export CSV</button>
      <span>One sheet per day. Load it into the phone-calls dashboard.</span>
    </div>
    <div className="row"><b>Another round:</b>
      <select value={fb} onChange={e => setFb(e.target.value)}><option value="none">Not finished</option>{Object.entries(FB).map(([k, v]) => <option key={k} value={k}>{v}</option>)}<option value="all">Everyone</option></select>
      <button className="btn sec" onClick={reopen}>Open again for the day</button><span className="ok">{msg}</span></div>
    <p><small>People are never handed out twice on their own. Only this button (or a member giving someone back) puts them in the pool again.</small></p>
    <table><thead><tr><th>Day</th><th>Slot</th><th>Member</th><th>Contact</th><th>Phone</th><th>Mode</th><th>Via</th><th>Feedback</th><th>Comment</th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}><td>{r.day}</td><td>#{r.slot_id}</td><td>{r.member}</td><td>{r.contact}</td><td>{r.phone}</td><td>{MODE[r.mode] || ''}</td><td>{r.contacted_via}</td><td>{FB[r.feedback] || ''}</td><td>{r.comment}</td></tr>)}</tbody></table>
  </>;
}

const TABS = { Overview, Contacts, 'Upload CSV': Upload, Members, 'WhatsApp message': Messages, Export };

export default function App() {
  const [user, setUser] = useState(null); const [tab, setTab] = useState('Overview'); const [ready, setReady] = useState(false);
  useEffect(() => { if (!localStorage.getItem('token')) return setReady(true); api('/me').then(u => u.role === 'admin' && setUser(u)).catch(() => localStorage.removeItem('token')).finally(() => setReady(true)); }, []);
  if (!ready) return null;
  if (!user) return <Login onDone={setUser} />;
  const Tab = TABS[tab];
  return <>
    <header><Logo /><h1>Recruitment'26 Calls</h1><span>{user.name}</span><button className="btn sec" onClick={() => { localStorage.removeItem('token'); setUser(null); }}>Logout</button></header>
    <nav>{Object.keys(TABS).map(k => <button key={k} className={k === tab ? 'on' : ''} onClick={() => setTab(k)}>{k}</button>)}</nav>
    <main><Tab key={tab} /></main>
  </>;
}
