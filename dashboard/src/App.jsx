import React, { useEffect, useState, useCallback } from 'react';

const API = (import.meta.env.VITE_API_URL || 'http://localhost:4000') + '/api';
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

function Login({ onDone }) {
  const [u, setU] = useState(''); const [p, setP] = useState(''); const [err, setErr] = useState('');
  const go = async e => {
    e.preventDefault();
    try {
      const r = await api('/login', { method: 'POST', body: { username: u, password: p } });
      if (r.user.role !== 'admin') return setErr('Dashboard is for admins (BM) only. Agents use the mobile app.');
      localStorage.setItem('token', r.token); onDone(r.user);
    } catch (e2) { setErr(e2.message); }
  };
  return <form className="login" onSubmit={go}><h2>Call Slots Dashboard</h2>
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
      <div className="card"><b>{t.total}</b><span>Total contacts</span></div>
      <div className="card"><b>{t.unassigned}</b><span>Unassigned</span></div>
      <div className="card"><b>{t.assigned}</b><span>Assigned</span></div>
      <div className="card"><b>{t.with_feedback}</b><span>With feedback</span></div>
      {s.byFeedback.map(f => <div className="card" key={f.feedback}><b>{f.n}</b><span>{FB[f.feedback] || f.feedback}</span></div>)}
    </div>
    <h3>Per agent</h3>
    <table><thead><tr><th>Agent</th><th>Assigned</th><th>Done</th><th>Answered</th><th>No answer</th><th>Will come</th><th>Won't come</th><th>Attended</th><th>Wrong #</th></tr></thead>
      <tbody>{s.byAgent.map(a => <tr key={a.id}><td>{a.name} <small>({a.username})</small></td><td>{a.assigned}</td><td>{a.done || 0}</td><td>{a.answered || 0}</td><td>{a.no_answer || 0}</td><td>{a.will_come || 0}</td><td>{a.wont_come || 0}</td><td>{a.attended || 0}</td><td>{a.wrong_number || 0}</td></tr>)}</tbody></table>
  </>;
}

function Contacts() {
  const [rows, setRows] = useState([]); const [users, setUsers] = useState([]);
  const [f, setF] = useState({ agent: '', feedback: '', status: '', q: '' });
  const load = useCallback(() => {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
    api('/contacts?' + qs).then(setRows).catch(() => {});
  }, [f]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api('/users').then(setUsers); }, []);
  const release = async id => { if (confirm('Release this contact back to the pool?')) { await api(`/contacts/${id}/release`, { method: 'POST' }); load(); } };
  return <>
    <div className="row">
      <input placeholder="Search name / phone" value={f.q} onChange={e => setF({ ...f, q: e.target.value })} />
      <select value={f.agent} onChange={e => setF({ ...f, agent: e.target.value })}><option value="">All agents</option>{users.filter(u => u.role === 'agent').map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
      <select value={f.feedback} onChange={e => setF({ ...f, feedback: e.target.value })}><option value="">Any feedback</option><option value="none">No feedback yet</option>{Object.entries(FB).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <select value={f.status} onChange={e => setF({ ...f, status: e.target.value })}><option value="">Any status</option><option value="unassigned">Unassigned</option></select>
    </div>
    <table><thead><tr><th>Name</th><th>Phone</th><th>Agent</th><th>Via</th><th>Feedback</th><th>Comment</th><th /></tr></thead>
      <tbody>{rows.map(c => <tr key={c.id}><td>{c.name}</td><td>{c.phone}</td><td>{c.agent_name || <span className="tag">unassigned</span>}</td><td>{c.contacted_via || ''}</td><td>{FB[c.feedback] || ''}</td><td>{c.comment || ''}</td>
        <td>{c.assigned_to && <button className="btn sec" onClick={() => release(c.id)}>Release</button>}</td></tr>)}</tbody></table>
    <small>Showing up to 1000 rows.</small>
  </>;
}

function Upload() {
  const [msg, setMsg] = useState(''); const [batches, setBatches] = useState([]);
  const load = () => api('/batches').then(setBatches);
  useEffect(() => { load(); }, []);
  const pick = async e => {
    const file = e.target.files[0]; if (!file) return;
    const csv = await file.text();
    try { const r = await api('/contacts/upload', { method: 'POST', body: { filename: file.name, csv } }); setMsg(`Imported ${r.imported} contacts, skipped ${r.skipped}.`); load(); }
    catch (er) { setMsg('Error: ' + er.message); }
    e.target.value = '';
  };
  return <>
    <p>CSV needs a header row with <b>name</b> and <b>phone</b> columns (Arabic headers اسم / رقم also work). Other columns are kept as extra info.</p>
    <div className="row"><input type="file" accept=".csv,text/csv" onChange={pick} /></div>
    <p className={msg.startsWith('Error') ? 'err' : 'ok'}>{msg}</p>
    <table><thead><tr><th>#</th><th>File</th><th>Total</th><th>Skipped</th><th>Still unassigned</th><th>Uploaded</th></tr></thead>
      <tbody>{batches.map(b => <tr key={b.id}><td>{b.id}</td><td>{b.filename}</td><td>{b.total}</td><td>{b.skipped}</td><td>{b.unassigned}</td><td>{b.uploaded_at}</td></tr>)}</tbody></table>
  </>;
}

function Agents() {
  const [users, setUsers] = useState([]); const [f, setF] = useState({ name: '', username: '', password: '', role: 'agent' }); const [err, setErr] = useState('');
  const load = () => api('/users').then(setUsers); useEffect(() => { load(); }, []);
  const add = async e => { e.preventDefault(); try { await api('/users', { method: 'POST', body: f }); setF({ name: '', username: '', password: '', role: 'agent' }); setErr(''); load(); } catch (x) { setErr(x.message); } };
  const del = async id => { if (!confirm('Delete user?')) return; try { await api('/users/' + id, { method: 'DELETE' }); load(); } catch (x) { setErr(x.message); } };
  return <>
    <form className="row" onSubmit={add}>
      <input placeholder="Full name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} />
      <input placeholder="Username" value={f.username} onChange={e => setF({ ...f, username: e.target.value })} />
      <input placeholder="Password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} />
      <select value={f.role} onChange={e => setF({ ...f, role: e.target.value })}><option value="agent">Agent</option><option value="admin">Admin</option></select>
      <button className="btn">Add user</button></form>
    <div className="err">{err}</div>
    <table><thead><tr><th>Name</th><th>Username</th><th>Role</th><th /></tr></thead>
      <tbody>{users.map(u => <tr key={u.id}><td>{u.name}</td><td>{u.username}</td><td>{u.role}</td><td><button className="btn red" onClick={() => del(u.id)}>Delete</button></td></tr>)}</tbody></table>
  </>;
}

function Settings() {
  const [t, setT] = useState(''); const [msg, setMsg] = useState('');
  useEffect(() => { api('/settings').then(r => setT(r.whatsapp_template)); }, []);
  const save = async () => { try { await api('/settings', { method: 'PUT', body: { whatsapp_template: t } }); setMsg('Saved'); } catch (e) { setMsg(e.message); } };
  return <>
    <h3>WhatsApp message</h3>
    <p>This text is sent when an agent taps the WhatsApp button. Use <code>{'{name}'}</code> for the contact's name.</p>
    <textarea value={t} onChange={e => setT(e.target.value)} />
    <div className="row"><button className="btn" onClick={save}>Save</button><span className="ok">{msg}</span></div>
  </>;
}

function Report() {
  const [rows, setRows] = useState([]);
  useEffect(() => { api('/report').then(setRows); }, []);
  const dl = async () => {
    const r = await api('/report.csv', { raw: true }); const b = await r.blob();
    const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'slots-report.csv'; a.click();
  };
  return <>
    <div className="row"><button className="btn" onClick={dl}>Download CSV</button></div>
    <table><thead><tr><th>Slot</th><th>Agent</th><th>Contact</th><th>Phone</th><th>Via</th><th>Feedback</th><th>Comment</th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}><td>#{r.slot_id}</td><td>{r.agent}</td><td>{r.contact}</td><td>{r.phone}</td><td>{r.contacted_via}</td><td>{FB[r.feedback] || ''}</td><td>{r.comment}</td></tr>)}</tbody></table>
  </>;
}

const TABS = { Overview, Contacts, 'Upload CSV': Upload, Agents, Settings, Report };

export default function App() {
  const [user, setUser] = useState(null); const [tab, setTab] = useState('Overview'); const [ready, setReady] = useState(false);
  useEffect(() => { if (!localStorage.getItem('token')) return setReady(true); api('/me').then(u => u.role === 'admin' && setUser(u)).catch(() => localStorage.removeItem('token')).finally(() => setReady(true)); }, []);
  if (!ready) return null;
  if (!user) return <Login onDone={setUser} />;
  const Tab = TABS[tab];
  return <>
    <header><h1>Call Slots Dashboard</h1><span>{user.name}</span><button className="btn sec" onClick={() => { localStorage.removeItem('token'); setUser(null); }}>Logout</button></header>
    <nav>{Object.keys(TABS).map(k => <button key={k} className={k === tab ? 'on' : ''} onClick={() => setTab(k)}>{k}</button>)}</nav>
    <main><Tab key={tab} /></main>
  </>;
}
