// LAG-A1: the token scope 'link': requireLink lets only it through, and it opens none of the existing routes.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-lag-a1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-lag-a1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';

let app, db, auth, probe, appTok, opsTok, wbTok, link1, link2;

const api = async (method, path, body, token = 'test-master-token') => {
  const res = await app.fetch(new Request('http://test.local' + path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  }));
  return { status: res.status, body: await res.json().catch(() => null) };
};
const hit = async (path, token) => {
  const res = await probe.fetch(new Request('http://test.local' + path, { headers: token ? { Authorization: 'Bearer ' + token } : {} }));
  return { status: res.status, body: await res.json().catch(() => null) };
};

before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  ({ app } = await import('../src/app.js'));
  auth = await import('../src/auth.js');
  probe = new Hono();
  probe.onError((e, c) => c.json({ error: e.message }, e.status || 500));
  probe.get('/link-only', auth.requireLink, c => c.json(c.get('user')));
  probe.get('/device', auth.requireDevice, c => c.json(c.get('user')));
  appTok = (await api('POST', '/api/devices/pair', { name: 'Phone', platform: 'android' })).body.token;
  opsTok = (await api('POST', '/api/devices/pair', { name: 'agent-box', platform: 'linux', scope: 'ops' })).body.token;
  const wb = await api('POST', '/api/workbench/links', { name: 'PC' }, appTok);
  wbTok = JSON.parse(Buffer.from(wb.body.code.slice('aos1.'.length), 'base64url')).t;
  link1 = auth.pairDevice({ name: 'Shop App', platform: 'link', scope: 'link' });
  link2 = auth.pairDevice({ name: 'Box One', platform: 'link', scope: 'link' });
});

test('LAG A1 B1: requireLink lets only a link token through, and one revoked link dies alone', async () => {
  assert.deepEqual(await hit('/link-only'), { status: 401, body: { error: 'Unauthorized' } });
  assert.equal((await hit('/link-only', 'made-up-token')).status, 401);
  for (const [name, t] of [['app', appTok], ['ops', opsTok], ['workbench', wbTok], ['master', 'test-master-token']]) {
    assert.deepEqual(await hit('/link-only', t), { status: 403, body: { error: 'Use a link token' } }, name);
  }
  assert.deepEqual(await hit('/link-only', link1.token), { status: 200, body: { userId: 1, deviceId: link1.id, scope: 'link' } });
  assert.ok(auth.SCOPES.includes('link'));
  const row = db.get('SELECT scope, platform, revoked, token_hash FROM devices WHERE id = ?', link1.id);
  assert.equal(row.scope, 'link'); assert.equal(row.platform, 'link'); assert.equal(row.revoked, 0);
  assert.match(row.token_hash, /^[0-9a-f]{64}$/);
  assert.notEqual(row.token_hash, link1.token);
  db.run('UPDATE devices SET revoked = 1 WHERE id = ?', link1.id);
  assert.equal((await hit('/link-only', link1.token)).status, 401);
  assert.equal((await hit('/link-only', link2.token)).status, 200);
  assert.equal((await api('POST', '/api/devices/pair', { name: 'x', scope: 'admin' })).status, 400);
});

test('LAG A1 B2: a link token opens none of the existing routes, and the other scopes open what they did', async () => {
  const count = t => db.get(`SELECT COUNT(*) AS n FROM ${t}`).n;
  const before = [count('lina_feed'), count('agent_tasks')];
  const routes = [
    ['GET', '/api/todos'], ['GET', '/api/settings'], ['GET', '/api/devices'], ['POST', '/api/devices/pair'], ['GET', '/api/ops/latest'],
    ['POST', '/api/hub/refresh'], ['GET', '/api/workbench/control'], ['POST', '/api/workbench/links'],
    ['POST', '/api/workbench/items/wbk_1/decide'], ['GET', '/api/links'], ['GET', '/api/zentrale/lage'],
    ['GET', '/api/approvals'], ['GET', '/api/hub/state'], ['GET', '/api/lina/feed'], ['POST', '/api/lina/events'],
    ['GET', '/api/tasks/queue'], ['POST', '/api/tasks'], ['GET', '/api/hermes/asks'],
    ['POST', '/api/ops/report'], ['PUT', '/api/workbench-link/snapshot'], ['GET', '/api/workbench-link/decisions']
  ];
  for (const [m, p] of routes) {
    const r = await api(m, p, m === 'GET' ? undefined : {}, link2.token);
    assert.equal(r.status, 403, `${m} ${p} answered ${r.status}`);
  }
  assert.deepEqual(await hit('/device', link2.token), { status: 403, body: { error: 'This token may only use the app link' } });
  assert.deepEqual(await hit('/device', wbTok), { status: 403, body: { error: 'This token may only use the Workbench link' } });
  assert.equal((await hit('/device', appTok)).status, 200);
  assert.equal((await hit('/device', opsTok)).status, 200);
  assert.deepEqual([count('lina_feed'), count('agent_tasks')], before);

  assert.equal((await api('GET', '/api/todos', undefined, appTok)).status, 200);
  assert.equal((await api('GET', '/api/approvals', undefined, appTok)).status, 200);
  assert.equal((await api('GET', '/api/hub/state', undefined, opsTok)).status, 200);
  assert.equal((await api('GET', '/api/todos', undefined, opsTok)).status, 403);
  assert.equal((await api('GET', '/api/approvals', undefined, wbTok)).status, 403);
  const snap = { v: 1, machine: { id: 'box-x', platform: 'linux', version: '1.0' }, orch: { configured: true, paused: false }, hosts: [], plans: [], items: [], sessions: [], events: [], cards: [] };
  assert.equal((await api('PUT', '/api/workbench-link/snapshot', snap, wbTok)).status, 200);
});
