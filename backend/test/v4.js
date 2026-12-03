// v4: random first admin password, change/reset/export of passwords, member ranking
const assert = require('assert');
const { openDb, randomPassword } = require('../src/db');
const { createApp } = require('../src/app');
(async () => {
  // random first password, only a hash is stored
  delete process.env.ADMIN_PASSWORD;
  const logs = []; const orig = console.log; console.log = (...a) => logs.push(a.join(' '));
  const db = openDb(':memory:'); console.log = orig;
  const shown = (logs.join('\n').match(/PM login:\s+admin\s+\/\s+(\S+)/) || [])[1];
  assert.ok(shown && shown.length === 12 && shown !== 'admin123', 'password shown once on console');
  const hash = db.prepare("SELECT password_hash FROM users WHERE username='admin'").get().password_hash;
  assert.ok(hash.startsWith('$2') && !hash.includes(shown));
  assert.notEqual(randomPassword(), randomPassword());
  const app = createApp(db, 'test'); const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}/api`;
  const call = async (m, p, body, tok) => {
    const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { s: r.status, j };
  };
  const login = (u, p) => call('POST', '/login', { username: u, password: p });
  assert.equal((await login('admin', 'admin123')).s, 401);
  const A = (await login('admin', shown)).j.token;
  // change own password
  assert.equal((await call('POST', '/me/password', { current: 'x', next: 'LongEnough1' }, A)).s, 403);
  assert.equal((await call('POST', '/me/password', { current: shown, next: 'short' }, A)).s, 400);
  assert.equal((await call('POST', '/me/password', { current: shown, next: 'NewPmPass99' }, A)).s, 200);
  assert.equal((await login('admin', shown)).s, 401);
  assert.equal((await login('admin', 'NewPmPass99')).s, 200);
  // members
  for (const n of ['m1', 'm2']) await call('POST', '/users', { name: n.toUpperCase(), username: n, password: '1234' }, A);
  const users = (await call('GET', '/users', null, A)).j; const id1 = users.find(u => u.username === 'm1').id, id2 = users.find(u => u.username === 'm2').id;
  const M1 = (await login('m1', '1234')).j.token; assert.ok(M1);
  // reset: needs PM password, gives a 5-character code, the PM can view it again later
  assert.equal((await call('POST', `/users/${id1}/reset-password`, { password: 'wrong' }, A)).s, 403);
  assert.equal((await call('POST', `/users/${id1}/reset-password`, { password: 'NewPmPass99' }, M1)).s, 403);
  let r = await call('POST', `/users/${id1}/reset-password`, { password: 'NewPmPass99' }, A); assert.equal(r.s, 200);
  const np = r.j.password; assert.equal(np.length, 5);
  assert.equal((await login('m1', '1234')).s, 401);
  assert.equal((await login('m1', np)).s, 200);
  const codes = async () => (await call('POST', '/users/codes', { password: 'NewPmPass99' }, A)).j;
  assert.equal((await call('POST', '/users/codes', { password: 'bad' }, A)).s, 403);
  assert.equal((await call('POST', '/users/codes', { password: 'NewPmPass99' }, M1)).s, 403);
  assert.equal((await codes()).find(c => c.username === 'm1').code, np);
  assert.equal((await codes()).find(c => c.username === 'm2').code, '1234');   // admin-chosen code is viewable too
  // encrypted at rest: the stored value is not the code, and the PM password is hash-only
  const enc = db.prepare("SELECT code_enc FROM users WHERE username='m1'").get().code_enc;
  assert.ok(enc && !enc.includes(np) && !Buffer.from(enc, 'base64').toString('latin1').includes(np));
  assert.equal(db.prepare("SELECT code_enc FROM users WHERE username='admin'").get().code_enc, null);
  // a member who sets their own password: code erased, PM can only regenerate
  const M1b = (await login('m1', np)).j.token;
  assert.equal((await call('POST', '/me/password', { current: np, next: '123' }, M1b)).s, 400);
  assert.equal((await call('POST', '/me/password', { current: np, next: 'mine5' }, M1b)).s, 200);
  assert.equal((await codes()).find(c => c.username === 'm1').code, null);
  // export: existing codes as they are; members with their own password are flagged; regenerate makes new ones
  assert.equal((await call('POST', '/users/credentials-export', { password: 'bad', all: true }, A)).s, 403);
  assert.equal((await call('POST', '/users/credentials-export', { password: 'NewPmPass99', ids: [] }, A)).s, 400);
  r = await call('POST', '/users/credentials-export', { password: 'NewPmPass99', all: true }, A);
  assert.equal(r.j.count, 2); assert.equal(r.j.missing, 1);
  assert.ok(r.j.csv.includes('"M2","m2","1234"'));
  assert.ok(r.j.csv.split('\r\n')[0].replace('\uFEFF', '') === 'Name,Username,Code,Note');
  r = await call('POST', '/users/credentials-export', { password: 'NewPmPass99', ids: [id1], regenerate: true }, A);
  assert.equal(r.j.missing, 0); const fresh = r.j.csv.split('\r\n')[1].split('","')[2]; assert.equal(fresh.length, 5);
  assert.equal((await login('m1', 'mine5')).s, 401); assert.equal((await login('m1', fresh)).s, 200);
  assert.equal((await login('m2', '1234')).s, 200);                    // not regenerated
  // reset sets the code back for ranking part below
  // rate limit
  await call('POST', '/users', { name: 'LK', username: 'lk', password: '12345' }, A);
  for (let i = 0; i < 10; i++) assert.equal((await login('lk', 'nope' + i)).s, 401);
  assert.equal((await login('lk', '12345')).s, 429);
  assert.equal((await login('admin', 'NewPmPass99')).s, 200);  // other users unaffected
  // admin resets keep the strong length
  assert.equal((await call('POST', '/users', { name: 'P2', username: 'pm2', password: '1234', role: 'admin' }, A)).s, 201);
  const pid = (await call('GET', '/users', null, A)).j.find(u => u.username === 'pm2').id;
  assert.equal((await call('POST', `/users/${pid}/reset-password`, { password: 'NewPmPass99' }, A)).j.password.length, 12);
  // ---- ranking
  const T1 = (await login('m1', fresh)).j.token, T2b = (await login('m2', '1234')).j.token;
  const csv = 'name,phone\nP1,01000000001\nP2,01000000002\nP3,01000000003\nP4,01000000004';
  assert.equal((await call('POST', '/contacts/upload', { day: 1, csv }, A)).j.imported, 4);
  assert.equal((await call('POST', '/slots', { count: 3, day: 1, mode: 'both' }, T1)).j.granted, 3);
  assert.equal((await call('POST', '/slots', { count: 1, day: 1, mode: 'both' }, T2b)).j.granted, 1);
  const mine = (await call('GET', '/contacts/mine?day=1', null, T1)).j;
  for (const c of mine) { await call('POST', `/contacts/${c.id}/log`, { channel: 'call' }, T1); await call('POST', `/contacts/${c.id}/log`, { channel: 'whatsapp' }, T1); }
  await call('PATCH', `/contacts/${mine[0].id}`, { feedback: 'will_come' }, T1);
  await call('PATCH', `/contacts/${mine[1].id}`, { feedback: 'wont_come' }, T1);
  const o = (await call('GET', '/contacts/mine?day=1', null, T2b)).j[0];
  await call('POST', `/contacts/${o.id}/log`, { channel: 'call' }, T2b);
  assert.equal((await call('GET', '/ranking', null, T1)).s, 403);
  const rk = (await call('GET', '/ranking', null, A)).j;
  assert.equal(rk.members[0].username, 'm1'); assert.equal(rk.members[0].rank, 1);
  assert.deepEqual([rk.members[0].calls, rk.members[0].whatsapps, rk.members[0].confirmed, rk.members[0].declined, rk.members[0].done], [3, 3, 1, 1, 2]);
  assert.equal(rk.members[0].confirm_rate, 50);
  assert.equal(rk.members[1].calls, 1); assert.equal(rk.members[1].rank, 2);
  assert.equal(rk.totals.calls, 4);
  console.log('v4 TESTS PASSED'); srv.close();
})().catch(e => { console.error(e); process.exit(1); });
