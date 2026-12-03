import React, { useEffect, useState, useCallback, useRef } from 'react';

const API = (import.meta.env.VITE_API_URL || 'http://localhost:4000') + '/api';
const MODE = { call: 'Calls', whatsapp: 'WhatsApp', both: 'Both' };
// same wording as the team's sheet: Confirmed / Declined / Not Answered / Not Sure, plus Waiting for reply
const FB = { will_come: 'Confirmed', wont_come: 'Declined', no_answer: 'Not Answered', thinking: 'Not Sure', waiting: 'Waiting for reply', wrong_number: 'Wrong number', answered: 'Answered (old)', attended: 'Attended (old)' };
const FB_OFFERED = ['will_come', 'wont_come', 'no_answer', 'thinking', 'waiting', 'wrong_number'];
const STATUS_COLORS = { 'Confirmed': ['#2E7D32', '#fff'], 'Declined': ['#C62828', '#fff'], 'Not Answered': ['#F9A825', '#000'], 'Not Sure': ['#1E88E5', '#fff'], 'Waiting for reply': ['#8E24AA', '#fff'], 'Wrong number': ['#757575', '#fff'], 'Pending': ['#EEEEEE', '#555'] };
const Pill = ({ label }) => { const [bg, fg] = STATUS_COLORS[label] || ['#eee', '#333']; return <span className="pill" style={{ background: bg, color: fg }}>{label}</span>; };
const statusLabel = k => ({ will_come: 'Confirmed', attended: 'Confirmed', wont_come: 'Declined', no_answer: 'Not Answered', thinking: 'Not Sure', answered: 'Not Sure', waiting: 'Waiting for reply', wrong_number: 'Wrong number' }[k] || 'Not Sure');
const CH = { whatsapp: 'WhatsApp', call: 'Call', both: 'Both', none: 'Not reached' };

function useEvents() {
  const [events, setEvents] = useState([]);
  const load = useCallback(() => api('/events').then(setEvents).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);
  return [events, load];
}
const EventSelect = ({ events, value, onChange, all = 'All events' }) =>
  <select value={value} onChange={e => onChange(e.target.value)}>{all !== null && <option value="">{all}</option>}{events.map(e => <option key={e.id} value={e.id}>{e.name}{e.active ? '' : ' (off)'}</option>)}</select>;

// PM only: type the password and the word DELETE
function DangerDialog({ what, onCancel, onDone, path }) {
  const [password, setP] = useState(''); const [confirmWord, setC] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const go = async e => {
    e.preventDefault(); setBusy(true);
    try { const r = await api(path, { method: 'POST', body: { password, confirm: confirmWord } }); onDone(r); } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  return <div className="modal"><form className="dialog" onSubmit={go}>
    <h3>Delete</h3><p>{what}</p><p><small>This cannot be undone. Only the PM can do it.</small></p>
    <input type="password" placeholder="Your password" value={password} onChange={e => setP(e.target.value)} autoFocus />
    <input placeholder="Type DELETE" value={confirmWord} onChange={e => setC(e.target.value)} />
    <div className="err">{err}</div>
    <div className="row"><button className="btn red" disabled={busy || !password || confirmWord.trim().toLowerCase() !== 'delete'}>Delete</button><button type="button" className="btn sec" onClick={onCancel}>Cancel</button></div>
  </form></div>;
}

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
  return <form className="login" onSubmit={go}><Logo h={80} /><h2>180 Daraga Calls</h2>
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
    <h3>Per event and day</h3>
    <table><thead><tr><th>Event</th><th>Day</th><th>People</th><th>Taken</th><th>Done</th></tr></thead>
      <tbody>{s.byDay.map(d => <tr key={d.event_id + '-' + d.day}><td>{d.event_name}</td><td>Day {d.day}</td><td>{d.total}</td><td>{d.assigned}</td><td>{d.done}</td></tr>)}</tbody></table>
    <h3>Per member</h3>
    <table><thead><tr><th>Member</th><th>Taken</th><th>Done</th><th>Confirmed</th><th>Declined</th><th>Not Answered</th><th>Not Sure</th><th>Waiting</th><th>Wrong #</th></tr></thead>
      <tbody>{s.byMember.map(a => <tr key={a.id}><td>{a.name} <small>({a.username})</small></td><td>{a.assigned}</td><td>{a.done || 0}</td><td>{a.will_come || 0}</td><td>{a.wont_come || 0}</td><td>{a.no_answer || 0}</td><td>{a.thinking || 0}</td><td>{a.waiting || 0}</td><td>{a.wrong_number || 0}</td></tr>)}</tbody></table>
  </>;
}

function Contacts() {
  const [rows, setRows] = useState([]); const [users, setUsers] = useState([]); const [events] = useEvents(); const [del, setDel] = useState(null);
  const [f, setF] = useState({ member: '', feedback: '', status: '', q: '', day: '', event_id: '' });
  const load = useCallback(() => {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
    api('/contacts?' + qs).then(setRows).catch(() => {});
  }, [f]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api('/users').then(setUsers); }, []);
  const release = async id => { if (confirm('Put this person back in the pool?')) { await api(`/contacts/${id}/release`, { method: 'POST' }); load(); } };
  return <>
    {del && <DangerDialog what={`Delete ${del.name} (${del.phone}) and everything recorded for this person, including a second channel taken by another member.`} path={`/contacts/${del.id}/delete`} onCancel={() => setDel(null)} onDone={() => { setDel(null); load(); }} />}
    <div className="row">
      <input placeholder="Search name / phone" value={f.q} onChange={e => setF({ ...f, q: e.target.value })} />
      <EventSelect events={events} value={f.event_id} onChange={v => setF({ ...f, event_id: v })} />
      <select value={f.day} onChange={e => setF({ ...f, day: e.target.value })}><option value="">All days</option>{[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(d => <option key={d} value={d}>Day {d}</option>)}</select>
      <select value={f.member} onChange={e => setF({ ...f, member: e.target.value })}><option value="">All members</option>{users.filter(u => u.role === 'member').map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
      <select value={f.feedback} onChange={e => setF({ ...f, feedback: e.target.value })}><option value="">Any status</option><option value="none">No status yet</option>{Object.entries(FB).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <select value={f.status} onChange={e => setF({ ...f, status: e.target.value })}><option value="">Any</option><option value="unassigned">Not taken</option></select>
    </div>
    <table><thead><tr><th>Event</th><th>Day</th><th>Name</th><th>Phone</th><th>Member</th><th>Channel</th><th>Via</th><th>Status</th><th>Note</th><th /></tr></thead>
      <tbody>{rows.map(c => <tr key={c.id}><td>{c.event_name}</td><td>{c.day}</td><td>{c.name}</td><td>{c.phone}</td><td>{c.member_name || <span className="tag">not taken</span>}</td><td>{MODE[c.mode] || ''}</td><td>{c.contacted_via || ''}</td><td>{c.feedback ? <Pill label={statusLabel(c.feedback)} /> : ''}</td><td>{c.comment || ''}</td>
        <td className="nowrap">{c.assigned_to && <button className="btn sec" onClick={() => release(c.id)}>Release</button>} <button className="btn red" onClick={() => setDel(c)}>Delete</button></td></tr>)}</tbody></table>
    <small>Showing up to 1000 rows. A person taken for both channels by two members shows as two rows here; the Report tab shows one line per person.</small>
  </>;
}

function Upload() {
  const [msg, setMsg] = useState(''); const [batches, setBatches] = useState([]); const [events, loadEv] = useEvents(); const [del, setDel] = useState(null);
  const [day, setDay] = useState(1); const [eventId, setEventId] = useState('');
  const load = () => api('/batches').then(setBatches);
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!eventId && events.length) setEventId(String((events.find(e => e.active) || events[0]).id)); }, [events]);
  const pick = async e => {
    const file = e.target.files[0]; if (!file) return;
    const csv = await file.text();
    try {
      const r = await api('/contacts/upload', { method: 'POST', body: { filename: file.name, csv, day: Number(day), event_id: Number(eventId) } });
      setMsg(`Day ${r.day}: imported ${r.imported} people. Skipped ${r.skipped} bad rows and ${r.duplicates} phone numbers that already exist in this event.`); load(); loadEv();
    } catch (er) { setMsg('Error: ' + er.message); }
    e.target.value = '';
  };
  return <>
    {del && <DangerDialog what={`Delete the whole upload "${del.filename}" (Day ${del.day}, ${del.total} people) with everything recorded for them.`} path={`/batches/${del.id}/delete`} onCancel={() => setDel(null)} onDone={r => { setDel(null); setMsg(`Deleted ${r.deleted} people.`); load(); }} />}
    <p>Each CSV goes into one <b>event</b> and one <b>day</b>. A phone number that already exists in the same event is skipped. Needs <b>name</b> and <b>phone</b> columns (Arabic headers also work). Every other column (like interview time) is kept and can be used in the WhatsApp message.</p>
    <div className="row"><label>Event <EventSelect events={events} value={eventId} onChange={setEventId} all={null} /></label>
      <label>Day <select value={day} onChange={e => setDay(e.target.value)}>{Array.from({ length: 30 }, (_, i) => i + 1).map(d => <option key={d} value={d}>Day {d}</option>)}</select></label>
      <input type="file" accept=".csv,text/csv" onChange={pick} /></div>
    <p className={msg.startsWith('Error') ? 'err' : 'ok'}>{msg}</p>
    <table><thead><tr><th>#</th><th>Event</th><th>Day</th><th>File</th><th>Imported</th><th>Skipped</th><th>Not taken yet</th><th>Uploaded</th><th /></tr></thead>
      <tbody>{batches.map(b => <tr key={b.id}><td>{b.id}</td><td>{b.event_name}</td><td>Day {b.day}</td><td>{b.filename}</td><td>{b.total}</td><td>{b.skipped}</td><td>{b.unassigned}</td><td>{b.uploaded_at}</td><td><button className="btn red" onClick={() => setDel(b)}>Delete</button></td></tr>)}</tbody></table>
  </>;
}

function Events() {
  const [events, load] = useEvents(); const [name, setName] = useState(''); const [err, setErr] = useState('');
  const add = async e => { e.preventDefault(); try { await api('/events', { method: 'POST', body: { name } }); setName(''); setErr(''); load(); } catch (x) { setErr(x.message); } };
  const patch = async (id, body) => { try { await api('/events/' + id, { method: 'PATCH', body }); setErr(''); load(); } catch (x) { setErr(x.message); } };
  return <>
    <p>Events can run at the same time. Each event has its own days and people. Members see only the <b>active</b> events. If only one event is active, the app goes straight to the days.</p>
    <form className="row" onSubmit={add}><input placeholder="New event name" value={name} onChange={e => setName(e.target.value)} /><button className="btn" disabled={!name.trim()}>Add event</button></form>
    <div className="err">{err}</div>
    <table><thead><tr><th>Event</th><th>People</th><th>Status</th><th /></tr></thead>
      <tbody>{events.map(e => <tr key={e.id}><td><input defaultValue={e.name} onBlur={ev => ev.target.value.trim() && ev.target.value !== e.name && patch(e.id, { name: ev.target.value })} /></td><td>{e.total}</td>
        <td>{e.active ? <span className="ok">Active</span> : <span className="tag">Off</span>}</td>
        <td><button className="btn sec" onClick={() => patch(e.id, { active: !e.active })}>{e.active ? 'Turn off' : 'Turn on'}</button></td></tr>)}</tbody></table>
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

// The team's sheet, generated: slots grouped by member colour, coloured statuses, a summary table. Also one line per person.
function Report() {
  const [events] = useEvents(); const [f, setF] = useState({ event_id: '', day: '' }); const [view, setView] = useState('slots');
  const [rep, setRep] = useState(null); const [sum, setSum] = useState(null);
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  useEffect(() => { api('/slot-report?' + qs).then(setRep).catch(() => {}); api('/summary?' + qs).then(setSum).catch(() => {}); }, [qs]);
  const total = rep ? Object.values(rep.total).reduce((a, b) => a + b, 0) : 0;
  return <>
    <div className="row">
      <EventSelect events={events} value={f.event_id} onChange={v => setF({ ...f, event_id: v })} />
      <select value={f.day} onChange={e => setF({ ...f, day: e.target.value })}><option value="">All days</option>{Array.from({ length: 30 }, (_, i) => i + 1).map(d => <option key={d} value={d}>Day {d}</option>)}</select>
      <button className={'btn ' + (view === 'slots' ? '' : 'sec')} onClick={() => setView('slots')}>By slot (colours)</button>
      <button className={'btn ' + (view === 'people' ? '' : 'sec')} onClick={() => setView('people')}>By person</button>
      <span style={{ flex: 1 }} />
      <button className="btn" onClick={() => download('/slot-report.xlsx?' + qs, 'slot-report.xlsx')}>Download Excel (.xlsx)</button>
      <button className="btn sec" onClick={() => download('/slot-report.csv?' + qs, 'slot-report.csv')}>CSV by slot</button>
      <button className="btn sec" onClick={() => download('/export.csv?' + qs, 'people.csv')}>CSV by person</button>
    </div>
    {sum && <div className="cards">
      <div className="card"><b>{sum.total}</b><span>People</span></div>
      <div className="card"><b>{sum.not_taken}</b><span>Not taken yet</span></div>
      <div className="card"><b>{sum.both}</b><span>Reached by WhatsApp and call</span></div>
      <div className="card"><b>{sum.whatsapp_only}</b><span>WhatsApp only</span></div>
      <div className="card"><b>{sum.call_only}</b><span>Call only</span></div>
      <div className="card"><b>{sum.taken_not_contacted}</b><span>Taken, no contact yet</span></div>
      <div className="card"><b>{sum.needs_other_channel}</b><span>Waiting for the other channel</span></div>
    </div>}
    {view === 'slots' ? (rep && <div className="sheet">
      <div>
        <table className="slots"><thead><tr><th>Name</th><th>Phone</th><th>Slot</th><th>Channel</th><th>Status</th><th>Note</th></tr></thead>
          <tbody>{rep.groups.length === 0 && <tr><td colSpan="6">Nobody has taken people yet.</td></tr>}
            {rep.groups.flatMap(g => g.rows.map((r, i) => <tr key={g.slot_id + '-' + i} className={i === 0 ? 'first' : ''}>
              <td>{r.name}</td><td>{r.phone}</td>
              {i === 0 && <td rowSpan={g.rows.length} className="slotcell" style={{ background: '#' + g.color }}>{g.member}<small>Day {g.day}{events.length > 1 ? ' · ' + g.event : ''}</small></td>}
              <td>{r.channel}</td><td><Pill label={r.status} /></td><td>{r.note}</td></tr>))}</tbody></table>
      </div>
      <div>
        <table className="summary"><thead><tr><th>(Status) الحالة</th><th>(Count) العدد</th></tr></thead>
          <tbody>{rep.statuses.map(st => <tr key={st.label}><td><Pill label={st.label} /></td><td>{rep.total[st.label]}</td></tr>)}
            <tr><td><b>(Total) الإجمالي</b></td><td><b>{total}</b></td></tr></tbody></table>
        <small>Counts are slot rows. A person taken once for WhatsApp and once for a call is two rows.</small>
        <h3>Who gets what</h3>
        <table className="summary"><thead><tr><th>Member</th>{rep.statuses.map(st => <th key={st.label} title={st.label}><Pill label={st.label} /></th>)}</tr></thead>
          <tbody>{rep.members.map(m => <tr key={m.member}><td style={{ background: '#' + m.color }}><b>{m.member}</b></td>
            {rep.statuses.map(st => { const n = m.counts[st.label]; const max = Math.max(1, ...rep.members.map(x => x.counts[st.label]));
              return <td key={st.label} style={st.label === 'Declined' && n ? { background: `rgba(198,40,40,${0.15 + 0.7 * n / max})`, color: n / max > 0.6 ? '#fff' : '#000' } : {}}>{n}</td>; })}</tr>)}</tbody></table>
      </div>
    </div>) : <People f={f} />}
  </>;
}

function People({ f }) {
  const [x, setX] = useState({ contacted: '', outcome: '', q: '', needs: '' }); const [data, setData] = useState({ count: 0, people: [] });
  const qs = new URLSearchParams(Object.entries({ ...f, ...x }).filter(([, v]) => v)).toString();
  useEffect(() => { api('/people?' + qs).then(setData).catch(() => {}); }, [qs]);
  return <>
    <div className="row">
      <input placeholder="Search name / phone" value={x.q} onChange={e => setX({ ...x, q: e.target.value })} />
      <select value={x.contacted} onChange={e => setX({ ...x, contacted: e.target.value })}><option value="">Any contact</option><option value="both">WhatsApp and call</option><option value="whatsapp">WhatsApp only</option><option value="call">Call only</option><option value="taken_not_contacted">Taken, not contacted</option><option value="not_taken">Not taken</option></select>
      <select value={x.outcome} onChange={e => setX({ ...x, outcome: e.target.value })}><option value="">Any status</option><option value="none">No status yet</option>{FB_OFFERED.map(k => <option key={k} value={k}>{FB[k]}</option>)}</select>
      <label><input type="checkbox" checked={!!x.needs} onChange={e => setX({ ...x, needs: e.target.checked ? '1' : '' })} /> Waiting for the other channel</label>
      <span>{data.count} people</span>
    </div>
    <table><thead><tr><th>Event</th><th>Day</th><th>Name</th><th>Phone</th><th>Reached by</th><th>WhatsApp (member / status)</th><th>Call (member / status)</th><th>Result</th><th>Note</th></tr></thead>
      <tbody>{data.people.map(p => <tr key={p.id}><td>{p.event}</td><td>{p.day}</td><td>{p.name}</td><td>{p.phone}</td>
        <td><span className={'tag ch-' + p.contacted}>{CH[p.contacted]}</span></td>
        <td>{p.whatsapp_member}{p.whatsapp_feedback ? ' / ' + statusLabel(p.whatsapp_feedback) : ''}</td>
        <td>{p.call_member}{p.call_feedback ? ' / ' + statusLabel(p.call_feedback) : ''}</td>
        <td><Pill label={p.outcome ? statusLabel(p.outcome) : 'Pending'} />{p.needs_other_channel ? <span className="tag"> needs 2nd channel</span> : null}</td><td>{p.comment}</td></tr>)}</tbody></table>
    {data.count > data.people.length && <small>Showing the first {data.people.length}. Use the filters or download the CSV.</small>}
  </>;
}

function Export() {
  const [events] = useEvents(); const [d, setD] = useState(''); const [ev, setEv] = useState(''); const [fb, setFb] = useState('no_answer'); const [msg, setMsg] = useState(''); const [days, setDays] = useState([]);
  useEffect(() => { api('/stats').then(s => setDays(s.byDay)); }, []);
  const q = new URLSearchParams(Object.entries({ event_id: ev, day: d }).filter(([, v]) => v)).toString();
  const reopen = async () => {
    if (!d) return setMsg('Choose a day first.');
    if (!confirm(`Open ${fb === 'all' ? 'everyone' : FB[fb] || 'people without a status'} in Day ${d} for another round? Old results stay in history.`)) return;
    try { const r = await api('/contacts/reopen', { method: 'POST', body: { day: Number(d), feedback: fb, ...(ev ? { event_id: Number(ev) } : {}) } }); setMsg(`${r.reopened} people are available again.`); } catch (e) { setMsg(e.message); }
  };
  return <>
    <div className="row">
      <EventSelect events={events} value={ev} onChange={setEv} />
      <select value={d} onChange={e => setD(e.target.value)}><option value="">All days</option>{[...new Set(days.map(x => x.day))].map(x => <option key={x} value={x}>Day {x}</option>)}</select>
      <button className="btn" onClick={() => download('/slot-report.xlsx' + (q ? '?' + q : ''), 'slot-report.xlsx')}>Excel report (.xlsx)</button>
      <button className="btn sec" onClick={() => download('/slot-report.csv' + (q ? '?' + q : ''), 'slot-report.csv')}>CSV by slot</button>
      <button className="btn sec" onClick={() => download('/export.csv' + (q ? '?' + q : ''), 'people.csv')}>CSV by person</button>
    </div>
    <p><small>The Excel report has the team's sheet layout: slots grouped by member colour, coloured status drop-downs, and live totals that update when you edit a status. "CSV by person" is one line per person with WhatsApp and call results side by side and every original CSV column.</small></p>
    <div className="row"><b>Another round:</b>
      <select value={fb} onChange={e => setFb(e.target.value)}><option value="none">Not finished</option>{FB_OFFERED.map(k => <option key={k} value={k}>{FB[k]}</option>)}<option value="all">Everyone</option></select>
      <button className="btn sec" onClick={reopen}>Open again for the day</button><span className="ok">{msg}</span></div>
    <p><small>People are never handed out twice on their own for the same channel. Only this button (or a member giving someone back) puts them in the pool again.</small></p>
  </>;
}

const TABS = { Overview, Report, Events, Contacts, 'Upload CSV': Upload, Members, 'WhatsApp message': Messages, Export };

export default function App() {
  const [user, setUser] = useState(null); const [tab, setTab] = useState(decodeURIComponent(location.hash.slice(1)) in TABS ? decodeURIComponent(location.hash.slice(1)) : 'Overview'); const [ready, setReady] = useState(false);
  useEffect(() => { if (!localStorage.getItem('token')) return setReady(true); api('/me').then(u => u.role === 'admin' && setUser(u)).catch(() => localStorage.removeItem('token')).finally(() => setReady(true)); }, []);
  if (!ready) return null;
  if (!user) return <Login onDone={setUser} />;
  const Tab = TABS[tab];
  return <>
    <header><Logo /><h1>180 Daraga Calls</h1><span>{user.name}</span><button className="btn sec" onClick={() => { localStorage.removeItem('token'); setUser(null); }}>Logout</button></header>
    <nav>{Object.keys(TABS).map(k => <button key={k} className={k === tab ? 'on' : ''} onClick={() => setTab(k)}>{k}</button>)}</nav>
    <main><Tab key={tab} /></main>
  </>;
}
