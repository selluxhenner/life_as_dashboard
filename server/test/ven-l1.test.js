// VEN L1: open a work layout, POST /api/zentrale/layout.
// Run: node --experimental-sqlite --test server/test/ven-l1.test.js
import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-ven-l1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-ven-l1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';

const { venRegistry, pairLink, fakeLink, pairDevice, reportComputer } = await import('./fixtures/ven-registry.js');
const MASTER = process.env.API_TOKEN;

const fetched = [];
globalThis.fetch = async url => { fetched.push(String(url)); throw new Error('no network in this test: ' + url); };

let app, db, reg, nodes = {}, tokens = {}, dev, ops;
before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  ({ app } = await import('../src/app.js'));
  reg = await import('../src/zentrale/registry.js');
  reg.setRegistry(venRegistry());
  for (const id of ['box-one', 'box-two']) {
    const b = await pairLink(app, { name: id, kind: 'node', id });
    tokens[id] = b.token;
    nodes[id] = fakeLink(app, b.token);
    await nodes[id].poll();
  }
  dev = await pairDevice(app, 'Desk');
  const o = await app.request('/api/devices/pair', { method: 'POST', headers: { Authorization: 'Bearer ' + MASTER, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Ops Box', platform: 'linux', scope: 'ops' }) });
  ops = (await o.json()).token;
});
beforeEach(async () => {
  fetched.length = 0;
  reg.setRegistry(venRegistry());
  db.run('UPDATE links SET seen_at = ?', Date.now());
  for (const n of Object.values(nodes)) await n.poll();
});
afterEach(() => { assert.deepEqual(fetched, []); });

async function post(path, token, body) {
  const res = await app.request('/api/zentrale' + path, {
    method: 'POST',
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const layout = (token, body) => post('/layout', token, body);
const polled = async id => (await nodes[id].poll()).body.commands;
const opens = () => db.all("SELECT * FROM audit WHERE kind = 'open' ORDER BY rowid");
const usageOpen = async () => {
  const res = await app.request('/api/zentrale/usage?days=1', { headers: { Authorization: 'Bearer ' + MASTER } });
  const b = await res.json();
  return b.days[b.days.length - 1].open;
};
const pairs = r => r.body.opened.map(o => `${o.app}/${o.view}`);

test('VEN L1 B1: a tap on a work layout opens its views on the tapping device\'s computer and skips the rest', async () => {
  let r = await reportComputer(app, dev.token, 'desk-one.local', 'macos');
  assert.equal(r.body.hub_device, 'box-one');
  r = await layout(dev.token, { venture: 'gamma' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.layout, { id: 'work', label: 'Work' });
  assert.equal(r.body.device, 'box-one');
  assert.deepEqual(pairs(r), ['note-app/board', 'dock-app/deck', 'mill-app/panel']);
  for (const o of r.body.opened) { assert.ok(o.command); assert.equal(o.device, 'box-one'); assert.equal(o.online, true); }
  assert.deepEqual(r.body.skipped, []);
  const got = await polled('box-one');
  assert.deepEqual(got.map(c => c.id), r.body.opened.map(o => o.command));
  assert.ok(got.every(c => c.kind === 'open' || c.type === 'open' || c.name));
  assert.deepEqual(await polled('box-two'), []);

  await reportComputer(app, dev.token, 'TOWER-01', 'windows');
  r = await layout(dev.token, { venture: 'gamma' });
  assert.equal(r.status, 200);
  assert.equal(r.body.device, 'box-two');
  assert.deepEqual(pairs(r), ['note-app/board', 'dock-app/deck']);
  assert.deepEqual(r.body.skipped.map(s => [s.app, s.view, s.reason]), [['mill-app', 'panel', 'not on box-two']]);
  assert.equal((await polled('box-two')).length, 2);
  assert.deepEqual(await polled('box-one'), []);

  db.run('UPDATE devices SET hub_device = NULL WHERE id = ?', dev.id);
  r = await layout(dev.token, { venture: 'gamma' });
  assert.equal(r.status, 200);
  assert.equal(r.body.device, null);
  assert.equal(r.body.opened.length, 3);
  assert.ok(r.body.opened.every(o => ['box-one', 'box-two'].includes(o.device)));
  for (const n of Object.values(nodes)) await n.poll();
});

test('VEN L1 B2: device wins, skipped carries every reason, each view is logged and counted, and errors are clear', async () => {
  await reportComputer(app, dev.token, 'desk-one.local', 'macos');
  let r = await layout(dev.token, { venture: 'gamma', device: 'box-two' });
  assert.equal(r.status, 200);
  assert.equal(r.body.device, 'box-two');
  assert.ok(r.body.opened.every(o => o.device === 'box-two'));
  assert.equal((await polled('box-two')).length, 2);
  r = await post('/layout?computer=box-two', MASTER, { venture: 'gamma' });
  assert.equal(r.body.device, 'box-two');
  assert.equal((await polled('box-two')).length, 2);

  r = await layout(MASTER, { venture: 'gamma', layout: 'review' });
  assert.equal(r.status, 200);
  assert.deepEqual(pairs(r), ['note-app/board']);
  assert.deepEqual(r.body.skipped.map(s => s.reason).sort(), ['malformed view', 'unknown view', 'unknown view']);
  await polled('box-one'); await polled('box-two');

  // an openView that refuses after the layout was resolved lands in skipped with its reason: dock-app/deck can go to
  // box-three, which is active but has no link
  const three = venRegistry();
  const d2 = three.devices.find(d => d.name === 'box-two');
  three.devices.push({ ...d2, name: 'box-three', hostnames: [], tailnet_name: 'box-three' });
  three.apps.find(a => a.id === 'dock-app').views[0].on.push('box-three');
  reg.setRegistry(three);
  r = await layout(MASTER, { venture: 'gamma', device: 'box-three' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.opened, []);
  assert.ok(r.body.skipped.some(s => s.app === 'dock-app' && s.view === 'deck' && s.reason === 'box-three has no link'));
  assert.ok(r.body.skipped.some(s => s.app === 'mill-app' && s.reason === 'not on box-three'));
  reg.setRegistry(venRegistry());

  const before = { n: opens().length, u: await usageOpen() };
  r = await layout(MASTER, { venture: 'gamma', layout: 'work', device: 'box-one' });
  assert.equal(r.body.opened.length, 3);
  const lines = opens().slice(before.n);
  assert.equal(lines.length, 3);
  assert.deepEqual(lines.map(l => l.app + '/' + l.name), ['note-app/board', 'dock-app/deck', 'mill-app/panel']);
  assert.equal(await usageOpen(), before.u + 3);
  assert.ok(!lines.some(l => l.app === 'gamma' || l.name === 'work'));
  await polled('box-one');

  db.run("UPDATE links SET seen_at = ? WHERE source_id = 'box-two'", Date.now() - 10 * 60000);
  r = await layout(MASTER, { venture: 'gamma', device: 'box-two' });
  assert.ok(r.body.opened.length > 0 && r.body.opened.every(o => o.online === false));

  const bad = { error: 'malformed request' };
  const cases = ['not json', {}, { venture: 'Gamma!' }, { venture: 'gamma', layout: 7 }, { venture: 'gamma', device: 'BOX ONE' }];
  for (const b of cases) {
    r = await layout(MASTER, b);
    assert.equal(r.status, 400);
    assert.deepEqual(r.body, bad);
  }
  const miss = async (b, status, error) => { r = await layout(MASTER, b); assert.equal(r.status, status); assert.deepEqual(r.body, { error }); };
  await miss({ venture: 'nope' }, 404, 'unknown venture');
  await miss({ venture: 'gamma', layout: 'nope' }, 404, 'unknown layout');
  await miss({ venture: 'delta' }, 404, 'no layout');
  await miss({ venture: 'gamma', device: 'box-old' }, 422, 'unknown device box-old');
  r = await layout(MASTER, JSON.stringify({ venture: 'gamma', pad: 'x'.repeat(17 * 1024) }));
  assert.equal(r.status, 413);
});

test('VEN L1 B3: the layout route checks the caller like act and open', async () => {
  const seen = [];
  const keep = r => { seen.push(JSON.stringify(r.body)); return r; };
  let r = keep(await layout(ops, { venture: 'gamma' }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.opened, []);
  assert.deepEqual(r.body.skipped.map(s => `${s.app}/${s.view}`), ['note-app/board', 'dock-app/deck', 'mill-app/panel']);
  assert.ok(r.body.skipped.every(s => s.reason === 'no grant'));
  assert.equal(opens().filter(l => l.caller === 'hermes' && l.outcome === 'sent').length, 0);

  const granted = venRegistry();
  granted.grants.push({ to: 'hermes', app: 'note-app', actions: ['board'], max_risk: 'read' });
  reg.setRegistry(granted);
  r = keep(await layout(ops, { venture: 'gamma' }));
  assert.equal(r.status, 200);
  assert.deepEqual(pairs(r), ['note-app/board']);
  assert.equal(r.body.skipped.length, 2);
  for (const n of Object.values(nodes)) await n.poll();
  reg.setRegistry(venRegistry());

  const open = await post('/open', tokens['box-one'], { app: 'note-app', view: 'board' });
  r = keep(await layout(tokens['box-one'], { venture: 'gamma' }));
  assert.equal(r.status, open.status);
  assert.deepEqual(r.body, open.body);
  const none = await post('/open', null, { app: 'note-app', view: 'board' });
  r = keep(await layout(null, { venture: 'gamma' }));
  assert.equal(r.status, none.status);
  assert.deepEqual(r.body, none.body);
  assert.deepEqual(await polled('box-one'), []);
  assert.deepEqual(await polled('box-two'), []);

  for (const s of seen) {
    assert.ok(!s.includes('https://note-app.invalid') && !s.includes('127.0.0.1:40'));
    for (const t of [MASTER, ops, dev.token, ...Object.values(tokens)]) assert.ok(!s.includes(t));
  }
});
