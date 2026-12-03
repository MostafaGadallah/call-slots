process.env.ADMIN_PASSWORD = 'admin123';
// v3 features: PM naming, events, channel handoff between different members, waiting/thinking results, PM-only delete, per-person export and summary
const assert = require('assert');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
let fs_out;
(async () => {
  const app = createApp(openDb(':memory:'), 'test');
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}/api`;
  const call = async (m, p, body, tok) => {
    const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { s: r.status, j };
  };
  const login = async (u, p) => (await call('POST', '/login', { username: u, password: p })).j;
  const A = (await login('admin', 'admin123')).token;
  assert.equal((await call('GET', '/me', null, A)).j.name, 'PM Admin');
  for (const n of ['m1', 'm2', 'm3']) assert.equal((await call('POST', '/users', { name: n.toUpperCase(), username: n, password: '1234' }, A)).s, 201);
  const [m1, m2, m3] = await Promise.all(['m1', 'm2', 'm3'].map(async n => (await login(n, '1234')).token));

  // ---- events: one active event is picked automatically; with two, the event must be chosen
  let ev = (await call('GET', '/events', null, m1)).j; assert.equal(ev.length, 1);
  const csv = 'name,phone,Interview Time\nP1,01000000001,10:00\nP2,01000000002,10:05\nP3,01000000003,10:10\nP4,01000000004,10:15';
  let r = await call('POST', '/contacts/upload', { filename: 'a.csv', day: 1, csv }, A); assert.equal(r.j.imported, 4); // no event_id needed with one event
  const E1 = r.j.event_id;
  assert.equal((await call('POST', '/events', { name: 'Open day' }, m1)).s, 403);
  r = await call('POST', '/events', { name: 'Open day' }, A); assert.equal(r.s, 201); const E2 = r.j.id;
  assert.equal((await call('POST', '/events', { name: 'Open day' }, A)).s, 409);
  assert.equal((await call('POST', '/contacts/upload', { day: 1, csv }, A)).s, 400); // two active events: must choose
  assert.equal((await call('GET', '/days', null, m1)).s, 400);
  // same phone numbers in another event are fine (duplicates are blocked inside one event)
  assert.equal((await call('POST', '/contacts/upload', { day: 1, event_id: E2, csv }, A)).j.imported, 4);
  assert.equal((await call('POST', '/contacts/upload', { day: 1, event_id: E1, csv }, A)).j.duplicates, 4);
  assert.equal((await call('GET', '/events', null, m1)).j.length, 2);
  assert.equal((await call('PATCH', `/events/${E2}`, { active: false }, A)).s, 200);
  assert.equal((await call('GET', '/events', null, m1)).j.length, 1); // members only see active events
  assert.equal((await call('POST', '/slots', { count: 1, day: 1, event_id: E2 }, m1)).s, 400);
  assert.equal((await call('PATCH', `/events/${E2}`, { active: true }, A)).s, 200);
  assert.equal((await call('PATCH', `/events/${E2}`, { active: false }, A)).s, 200);

  // ---- handoff: m1 takes 4 people for WhatsApp
  assert.equal((await call('POST', '/slots', { count: 4, day: 1, mode: 'whatsapp' }, m1)).j.granted, 4);
  const mine1 = (await call('GET', '/contacts/mine?day=1', null, m1)).j; assert.equal(mine1.length, 4);
  const by = n => mine1.find(c => c.name === n);
  for (const n of ['P1', 'P2']) await call('POST', `/contacts/${by(n).id}/log`, { channel: 'whatsapp' }, m1);
  assert.equal((await call('PATCH', `/contacts/${by('P1').id}`, { feedback: 'waiting' }, m1)).j.feedback, 'waiting');
  assert.equal((await call('PATCH', `/contacts/${by('P2').id}`, { feedback: 'no_answer' }, m1)).s, 200);
  assert.equal((await call('PATCH', `/contacts/${by('P3').id}`, { feedback: 'will_come' }, m1)).s, 200);
  assert.equal((await call('PATCH', `/contacts/${by('P4').id}`, { feedback: 'thinking' }, m1)).s, 200);
  assert.equal((await call('PATCH', `/contacts/${by('P4').id}`, { feedback: 'attended' }, m1)).s, 400); // "attended" is gone
  assert.equal((await call('PATCH', `/contacts/${by('P4').id}`, { feedback: 'will_come' }, m1)).s, 200); // P4 is settled, not for handoff
  // days endpoint shows how many are waiting for a call
  let d1 = (await call('GET', '/days', null, m2)).j[0]; assert.equal(d1.handoff_call, 2); assert.equal(d1.handoff_whatsapp, 0); assert.equal(d1.available, 0);
  // the same member cannot take the other channel of his own people
  assert.equal((await call('POST', '/slots', { count: 5, day: 1, mode: 'call' }, m1)).s, 409);
  // "both" only uses people nobody has taken
  assert.equal((await call('POST', '/slots', { count: 5, day: 1, mode: 'both' }, m2)).s, 409);
  // another member takes them for a call: only the 2 unfinished ones, P3 and P4 are settled
  r = await call('POST', '/slots', { count: 10, day: 1, mode: 'call' }, m2); assert.equal(r.s, 201); assert.equal(r.j.granted, 2); assert.equal(r.j.from_handoff, 2);
  const mine2 = (await call('GET', '/contacts/mine?day=1', null, m2)).j;
  assert.deepEqual(mine2.map(c => c.name).sort(), ['P1', 'P2']); assert.ok(mine2.every(c => c.mode === 'call'));
  // same channel can never be doubled: nobody else can take them for a call, or for WhatsApp
  assert.equal((await call('POST', '/slots', { count: 5, day: 1, mode: 'call' }, m3)).s, 409);
  await call('PATCH', `/contacts/${mine2[0].id}`, { feedback: 'no_answer' }, m2);
  assert.equal((await call('POST', '/slots', { count: 5, day: 1, mode: 'whatsapp' }, m3)).s, 409);
  assert.equal((await call('GET', '/contacts/mine?day=1', null, m1)).j.length, 4); // m1 still has his own work
  // giving a call back frees that channel again
  const p2call = mine2.find(c => c.name === 'P2');
  await call('POST', `/contacts/${p2call.id}/log`, { channel: 'call' }, m2);
  assert.equal((await call('POST', `/contacts/${p2call.id}/giveback`, null, m2)).j.released, 1); // had a log, kept as history, but the row is hidden
  r = await call('POST', '/slots', { count: 5, day: 1, mode: 'call' }, m3); assert.equal(r.j.granted, 1); assert.equal(r.j.from_handoff, 1);
  const p1call = mine2.find(c => c.name === 'P1');
  await call('POST', `/contacts/${p1call.id}/log`, { channel: 'call' }, m2);

  // ---- per-person export + summary: P1 reached by WhatsApp (M1) and call (M2), P2 by WhatsApp then call attempt by M2 gave back
  const st = (await call('GET', `/stats?event_id=${E1}`, null, A)).j; assert.equal(st.totals.total, 4); // second work items are not extra people
  const people = (await call('GET', `/people?event_id=${E1}`, null, A)).j; assert.equal(people.count, 4);
  const p1 = people.people.find(p => p.name === 'P1');
  assert.equal(p1.contacted, 'both'); assert.equal(p1.whatsapp_member, 'M1'); assert.equal(p1.call_member, 'M2'); assert.equal(p1.whatsapp_by, 'M1'); assert.equal(p1.call_by, 'M2');
  assert.equal(people.people.find(p => p.name === 'P3').contacted, 'none'); // taken but never tapped Call/WhatsApp
  const sum = (await call('GET', `/summary?event_id=${E1}`, null, A)).j;
  assert.equal(sum.total, 4); assert.equal(sum.both, 1); assert.equal(sum.whatsapp_only, 1); assert.equal(sum.taken_not_contacted, 2); assert.equal(sum.not_taken, 0);
  assert.equal(sum.outcomes.will_come, 2); assert.equal(sum.byDay.length, 1);
  assert.equal((await call('GET', `/people?event_id=${E1}&contacted=both`, null, A)).j.count, 1);
  assert.equal((await call('GET', `/people?event_id=${E1}&outcome=will_come`, null, A)).j.count, 2);
  assert.equal((await call('GET', '/summary', null, m1)).s, 403);
  const exp = (await call('GET', `/export.csv?event_id=${E1}`, null, A)).j;
  const lines = exp.replace('\uFEFF', '').split('\r\n'); assert.equal(lines.length, 5); // header + 4 people, not 6 work items
  assert.ok(lines[0].includes('reached') && lines[0].includes('whatsapp_member') && lines[0].includes('call_member') && lines[0].includes('Interview Time'));
  assert.ok(lines.find(l => l.startsWith('Main event') && l.includes('P1,')).includes('Both,M1,waiting,M2'));

  // ---- slot report (the team's sheet, generated): grouped by slot, one colour per member, status wording of the old sheet
  const sr = (await call('GET', `/slot-report?event_id=${E1}`, null, A)).j;
  assert.equal((await call('GET', '/slot-report', null, m1)).s, 403);
  assert.deepEqual(sr.groups.map(g => g.member), ['M1', 'M2', 'M3']); // m1's whatsapp slot, then the two call slots
  assert.equal(sr.groups[0].rows.length, 4);
  assert.ok(new Set(sr.groups.map(g => g.color)).size === 3, 'one colour per member');
  const g1 = sr.groups[0].rows.map(r => r.status); assert.deepEqual(g1.slice().sort(), ['Confirmed', 'Confirmed', 'Not Answered', 'Waiting for reply']);
  assert.equal(sr.total.Confirmed, 2); assert.equal(sr.total['Waiting for reply'], 1);
  assert.ok(sr.groups[0].rows.every(r => r.channel === 'WhatsApp'));
  const csvR = (await call('GET', `/slot-report.csv?event_id=${E1}`, null, A)).j; assert.ok(csvR.includes('(Status),(Count)') && csvR.includes('Not Answered,'));
  const xr = await fetch(base + `/slot-report.xlsx?event_id=${E1}`, { headers: { Authorization: 'Bearer ' + A } });
  assert.equal(xr.status, 200);
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await xr.arrayBuffer()));
  const ws = wb.getWorksheet('Report');
  assert.equal(ws.getCell('A1').value, 'Name'); assert.equal(ws.getCell('C2').value, 'M1'); assert.ok(ws.getCell('C2').isMerged, 'slot block is merged');
  assert.ok(/COUNTIF\(/.test(ws.getCell('L2').value.formula), 'totals are live formulas');
  assert.ok(/COUNTIFS\(/.test(ws.getCell('L13').value.formula), 'member table is live formulas');
  assert.ok(ws.getCell('E2').dataValidation && ws.getCell('E2').dataValidation.type === 'list', 'status drop-down');
  fs_out = process.env.REPORT_XLSX_OUT; if (fs_out) require('fs').writeFileSync(fs_out, Buffer.from(await (await fetch(base + `/slot-report.xlsx?event_id=${E1}`, { headers: { Authorization: 'Bearer ' + A } })).arrayBuffer()));
  assert.equal((await call('GET', `/summary?event_id=${E1}`, null, A)).j.status_counts.Confirmed, 2);

  // ---- delete: PM only, password + the word DELETE
  const p3 = by('P3').id;
  assert.equal((await call('POST', `/contacts/${p3}/delete`, { password: 'admin123', confirm: 'delete' }, m1)).s, 403);
  assert.equal((await call('POST', `/contacts/${p3}/delete`, { password: 'wrong', confirm: 'DELETE' }, A)).s, 403);
  assert.equal((await call('POST', `/contacts/${p3}/delete`, { password: 'admin123', confirm: 'yes' }, A)).s, 400);
  assert.equal((await call('POST', `/contacts/${p3}/delete`, { password: 'admin123' }, A)).s, 400);
  assert.equal((await call('GET', `/people?event_id=${E1}`, null, A)).j.count, 4);
  assert.equal((await call('POST', `/contacts/${p3}/delete`, { password: 'admin123', confirm: 'DELETE' }, A)).j.deleted, 1);
  assert.equal((await call('GET', `/people?event_id=${E1}`, null, A)).j.count, 3);
  // deleting a person who has a second work item removes both
  assert.equal((await call('POST', `/contacts/${by('P1').id}/delete`, { password: 'admin123', confirm: 'Delete' }, A)).j.deleted, 2);
  assert.equal((await call('GET', '/contacts/mine?day=1', null, m2)).j.length, 0);
  // whole upload
  const b = (await call('GET', '/batches', null, A)).j.find(x => x.event_id === E2);
  assert.equal((await call('POST', `/batches/${b.id}/delete`, { password: 'nope', confirm: 'DELETE' }, A)).s, 403);
  assert.equal((await call('POST', `/batches/${b.id}/delete`, { password: 'admin123', confirm: 'DELETE' }, A)).j.deleted, 4);
  assert.equal((await call('GET', `/summary?event_id=${E2}`, null, A)).j.total, 0);
  console.log('v3 TESTS PASSED'); srv.close();
})().catch(e => { console.error(e); process.exit(1); });
