// ZEN L3: the old Workbench fetch over the tailnet is gone; Lina's tool, her snapshot and the session watch read the
// Workbench link, and no reader calls the network. Run: node --experimental-sqlite --test server/test/zen-l3.test.js
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-zen-l3-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-zen-l3-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
// set as on the server today: nothing may read them any more
process.env.WORKBENCH_URL = 'http://127.0.0.1:9';
process.env.WORKBENCH_TOKEN = 'wbk_test';

const fetched = [];
globalThis.fetch = async url => { fetched.push(String(url && url.url ? url.url : url)); throw new Error('no network in tests'); };

let app, tools, snapshot, watch, db, phone;
before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  ({ app } = await import('../src/app.js'));
  tools = (await import('../src/agent/tools.js')).TOOLS;
  snapshot = await import('../src/lina/snapshot.js');
  watch = await import('../src/lina/watch.js');
  phone = (await api('POST', '/api/devices/pair', { name: 'Phone', platform: 'android' })).body.token;
});

async function api(method, path, body, token = 'test-master-token') {
  const res = await app.fetch(new Request('http://test.local' + path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  }));
  return { status: res.status, body: await res.json().catch(() => null) };
}
const pair = async name => {
  const r = await api('POST', '/api/workbench/links', { name }, phone);
  assert.equal(r.status, 201);
  return { id: r.body.id, token: JSON.parse(Buffer.from(r.body.code.slice('aos1.'.length), 'base64url')).t };
};
const entries = added => added.map(a => db.get('SELECT title, level, source, kind FROM lina_feed WHERE id = ?', a.id));
const session = (id, status, over = {}) => ({ id, title: 'fix ' + id, project: 'nextup', agent: 'claude', status, branch: 'fix/' + id, lastActivityAt: Date.now(), ...over });
const snap = (sessions, over = {}) => ({ v: 1, machine: { id: 'kev-pc', platform: 'windows', version: '1.0' }, orch: { configured: true, paused: false },
  hosts: [{ id: 'kev-pc', short: 'pc', total: 5, working: 2, now: 40, hour: 50, day: 60, lanes: [], lost: [], trend: [] }],
  plans: [{ id: 'PLR', project: 'nextup', title: 'Planner', state: 'active', done: 2, total: 5 }, { id: 'OLD', title: 'Old', state: 'done', done: 3, total: 3 }],
  items: [], sessions, events: [], cards: [], ...over });

test('ZEN L3 B1: without a Workbench link the tool says so and nothing calls the network', async () => {
  const out = await tools.workbench_status.run({});
  assert.match(out.error, /not linked/);
  assert.doesNotMatch(out.error, /WORKBENCH_URL|WORKBENCH_TOKEN/);
  const s = await snapshot.linaSnapshot();
  assert.equal(s.workbench.configured, false);
  assert.equal(s.workbench.link, null);
  assert.deepEqual(s.workbench.sessions, []);
  assert.deepEqual(await watch.watchWorkbench(), []);
  for (const p of ['/api/workbench/sessions', '/api/workbench/plans']) assert.equal((await api('GET', p, undefined, phone)).status, 404, p);
  assert.deepEqual(fetched, []);
});

test('ZEN L3 B2: a linked Workbench fills the snapshot with the fields the apps read, and the watch reports session changes', async () => {
  watch.resetWatch();
  const pc = await pair('PC');
  assert.equal((await api('PUT', '/api/workbench-link/snapshot', snap([session('s1', 'running'), session('s2', 'waiting'), session('s3', 'done')]), pc.token)).status, 200);

  const w = (await snapshot.linaSnapshot()).workbench;
  assert.equal(w.configured, true);
  assert.equal(w.reachable, true);
  assert.equal(w.active, 2);
  assert.equal(w.error, null);
  assert.deepEqual(w.sessions.map(s => s.id).sort(), ['s1', 's2', 's3']);
  assert.equal(w.sessions[0].machine, 'PC');
  assert.deepEqual(w.plans, [{ id: 'PLR', title: 'Planner', state: 'active', done: 2, total: 5 }]);
  assert.deepEqual(w.attention, []);
  assert.equal(w.link.machines[0].working, 2);

  const brief = await tools.workbench_status.run({});
  assert.equal(brief.computers[0].lanes, '2 of 5 busy');

  // the first look at a computer only remembers
  assert.deepEqual(await watch.watchWorkbench(), []);
  assert.equal((await api('PUT', '/api/workbench-link/snapshot', snap([session('s1', 'done'), session('s2', 'waiting'), session('s3', 'done'), session('s4', 'running')]), pc.token)).status, 200);
  const added = entries(await watch.watchWorkbench());
  assert.deepEqual(added.map(e => e.title).sort(), ['Workbench · fix s1: done', 'Workbench · started: fix s4']);
  assert.ok(added.every(e => e.source === 'workbench' && e.kind === 'session'));
  assert.deepEqual(await watch.watchWorkbench(), [], 'nothing twice');
  assert.deepEqual(fetched, []);
});

test('ZEN L3 B3: a computer paired later is remembered first, not reported session by session', async () => {
  const mac = await pair('MacBook');
  assert.equal((await api('PUT', '/api/workbench-link/snapshot', snap([session('m1', 'running')], { machine: { id: 'kev-mac', platform: 'macos', version: '1.0' } }), mac.token)).status, 200);
  assert.deepEqual(await watch.watchWorkbench(), []);
  assert.equal((await api('PUT', '/api/workbench-link/snapshot', snap([session('m1', 'failed')], { machine: { id: 'kev-mac', platform: 'macos', version: '1.0' } }), mac.token)).status, 200);
  const added = entries(await watch.watchWorkbench());
  assert.deepEqual(added.map(e => [e.title, e.level]), [['Workbench · fix m1: failed', 'alert']]);
  assert.deepEqual(fetched, []);
});
