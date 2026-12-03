process.env.ADMIN_PASSWORD = 'admin123';
const assert = require('assert');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
(async () => {
  const app = createApp(openDb(':memory:'), 'test');
  const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}/api`;
  const call = async (m, p, body, tok) => {
    const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { s: r.status, j };
  };
  let r = await call('POST', '/login', { username: 'admin', password: 'admin123' }); assert.equal(r.s, 200);
  const A = r.j.token;
  assert.equal((await call('POST', '/users', { name: 'Ali', username: 'ali', password: '1234' }, A)).s, 201);
  assert.equal((await call('POST', '/users', { name: 'Sara', username: 'sara', password: '1234' }, A)).s, 201);
  const ali = (await call('POST', '/login', { username: 'ali', password: '1234' })).j.token;
  const sara = (await call('POST', '/login', { username: 'sara', password: '1234' })).j.token;
  assert.equal((await call('POST', '/contacts/upload', { csv: 'x' }, ali)).s, 403);
  let csv = 'name,phone,city,Interview Time\n'; for (let i = 1; i <= 25; i++) csv += `Person ${i},0100000${String(i).padStart(4, '0')},Cairo,${10 + (i % 5)}:00 AM\n`;
  csv += '"Quote, Name",+44 7700 900123,,\nNoPhone,,,\n';
  assert.equal((await call('POST', '/contacts/upload', { csv }, A)).s, 400); // day required
  r = await call('POST', '/contacts/upload', { filename: 't.csv', csv, day: 1 }, A); assert.equal(r.j.imported, 26); assert.equal(r.j.skipped, 1);
  assert.equal((await call('POST', '/slots', { count: 10, day: 1 }, ali)).j.granted, 10);
  assert.equal((await call('POST', '/slots', { count: 5, day: 1 }, sara)).j.granted, 5);
  assert.equal((await call('POST', '/slots', { count: 15, day: 1 }, ali)).j.granted, 11); // only 11 left
  assert.equal((await call('POST', '/slots', { count: 5, day: 1 }, sara)).s, 409);
  // day 2: new sheet; phones already in day 1 are skipped as duplicates
  r = await call('POST', '/contacts/upload', { filename: 'd2.csv', day: 2, csv: 'name,phone,Interview Time\nPerson 1,01000000001,9 AM\nNew One,01155550000,11:30 AM\nNew Two,01155550001,12:00 PM' }, A);
  assert.equal(r.j.imported, 2); assert.equal(r.j.duplicates, 1);
  assert.equal((await call('POST', '/slots', { count: 5, day: 3 }, sara)).s, 409);
  const days = (await call('GET', '/days', null, sara)).j; assert.equal(days[0].available, 0); assert.equal(days[1].available, 2); assert.equal(days.length, 7);
  assert.equal((await call('POST', '/slots', { count: 5, day: 2 }, sara)).j.granted, 2);
  assert.equal((await call('GET', '/contacts/mine?day=2', null, sara)).j.length, 2);
  const mine = (await call('GET', '/contacts/mine', null, ali)).j; assert.equal(mine.length, 21);
  assert.ok(mine.find(c => c.name === 'Person 1').message.startsWith('Hello Person 1'));
  const saraC = (await call('GET', '/contacts/mine', null, sara)).j; assert.equal(saraC.length, 7);
  assert.ok(!mine.some(c => saraC.find(s => s.id === c.id)), 'no overlap');
  assert.equal(mine[0].wa_phone.startsWith('20'), true);
  assert.equal((await call('PATCH', `/contacts/${saraC[0].id}`, { feedback: 'answered' }, ali)).s, 404);
  assert.equal((await call('POST', `/contacts/${mine[0].id}/log`, { channel: 'whatsapp' }, ali)).s, 200);
  assert.equal((await call('PATCH', `/contacts/${mine[0].id}`, { feedback: 'will_come', comment: 'coming Sunday' }, ali)).j.feedback, 'will_come');
  assert.equal((await call('PATCH', `/contacts/${mine[1].id}`, { feedback: 'bogus' }, ali)).s, 400);
  await call('PATCH', `/contacts/${mine[1].id}`, { feedback: 'no_answer' }, ali);
  // modes, give back, re-open
  r = await call('POST', '/slots', { count: 1, day: 2, mode: 'whatsapp' }, ali); assert.equal(r.s, 409); // day 2 is empty for ali now? (sara took both)
  assert.equal((await call('POST', '/contacts/upload', { filename: 'd3.csv', day: 3, csv: 'name,phone\nA,01200000001\nB,01200000002\nC,01200000003\nD,01200000004' }, A)).j.imported, 4);
  r = await call('POST', '/slots', { count: 2, day: 3, mode: 'call' }, ali); assert.equal(r.j.granted, 2); assert.equal(r.j.mode, 'call');
  r = await call('POST', '/slots', { count: 3, day: 3, mode: 'whatsapp' }, sara); assert.equal(r.j.granted, 2); // only 2 left, no overlap
  let a3 = (await call('GET', '/contacts/mine?day=3', null, ali)).j; assert.equal(a3.length, 2); assert.equal(a3[0].mode, 'call');
  assert.equal((await call('PATCH', `/contacts/${a3[0].id}`, { feedback: 'answered' }, ali)).s, 200);
  assert.equal((await call('POST', `/contacts/${a3[0].id}/giveback`, null, ali)).s, 400); // already has feedback
  assert.equal((await call('POST', `/contacts/${a3[1].id}/giveback`, null, ali)).j.released, 1);
  assert.equal((await call('POST', '/slots', { count: 5, day: 3, mode: 'both' }, ali)).s, 409); // cannot get back the one he released
  r = await call('POST', '/slots', { count: 5, day: 3, mode: 'both' }, sara); assert.equal(r.j.granted, 1); assert.equal(r.j.mode, 'both');
  assert.equal((await call('POST', '/slots', { count: 600, day: 3 }, sara)).s, 400);
  assert.equal((await call('POST', '/contacts/reopen', { day: 3 }, A)).s, 400);
  assert.equal((await call('POST', '/contacts/reopen', { day: 3, feedback: 'answered' }, ali)).s, 403);
  assert.equal((await call('POST', '/contacts/reopen', { day: 3, feedback: ['answered'] }, A)).j.reopened, 1);
  r = await call('POST', '/slots', { count: 5, day: 3 }, sara); assert.equal(r.j.granted, 1);
  const st = (await call('GET', '/stats', null, A)).j; assert.equal(st.totals.total, 32); assert.equal(st.byDay.length, 3); assert.equal(st.totals.with_feedback, 2);
  const csvOut = (await call('GET', '/export.csv?day=1', null, A)).j; assert.ok(csvOut.includes('coming Sunday')); assert.ok(csvOut.includes('Interview Time'));
  assert.ok(!(await call('GET', '/export.csv?day=2', null, A)).j.includes('Person 1,'));
  assert.equal((await call('PUT', '/settings', { whatsapp_template: 'Hi {name}, your interview is at {interview time} ({City}) {nope}!' }, A)).s, 200);
  assert.equal((await call('GET', '/contacts/mine?day=2', null, sara)).j.find(c => c.name === 'New One').message, 'Hi New One, your interview is at 11:30 AM () !');
  assert.deepEqual((await call('GET', '/columns', null, A)).j, ['name', 'phone', 'city', 'Interview Time']);
  assert.equal((await call('PUT', '/settings', { whatsapp_template: 'x' }, ali)).s, 403);
  assert.ok((await call('GET', '/settings', null, ali)).j.whatsapp_template.includes('{interview time}'));
  console.log('ALL BACKEND TESTS PASSED'); srv.close();
})().catch(e => { console.error(e); process.exit(1); });
