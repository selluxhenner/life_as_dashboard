// VEN P1: the venture page (GET /api/zentrale/venture/:id), built only from the registry and the Lage.
// Run: node --experimental-sqlite --test server/test/ven-p1.test.js
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-ven-p1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-ven-p1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';

// No network: only the invented health address answers, every other foreign address throws.
globalThis.fetch = async url => {
  if (String(url) === 'https://mill-app.invalid/health') return new Response(JSON.stringify({ ok: true }), { status: 200 });
  throw new Error('no network in tests: ' + url);
};

const { venRegistry, pairLink, pairDevice, reportComputer } = await import('./fixtures/ven-registry.js');
let app, db, zr, wb, hub, T0, tabletToken, bareToken;

const MASTER = 'test-master-token';
async function api(method, path, body, tok = MASTER) {
  const res = await app.fetch(new Request('http://test.local' + path, {
    method, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  }));
  const text = await res.text();
  return { status: res.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}
const page = (id = 'gamma', q = '', tok = MASTER) => api('GET', `/api/zentrale/venture/${id}${q}`, undefined, tok);
const put = (token, apps, source) => api('PUT', '/api/link/snapshot', { v: 1, at: Date.now(), source: { device: null, ...source }, apps }, token);
const bench = (r, id) => r.body.benches.find(b => b.app === id);

const events = (prefix, n, base) => Array.from({ length: n }, (_, i) => ({ key: `${prefix}-${i}`, title: `${prefix} event ${i}`, at: base - i * 1000, level: 'info' }));

before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  ({ app } = await import('../src/app.js'));
  zr = await import('../src/zentrale/registry.js');
  wb = await import('../src/workbench/link.js');
  hub = await import('../src/hub/registry.js');
  T0 = Date.now();

  // dock-app reads a file on box-one; its node sends what the file says
  const dockFile = join(process.env.DATA_DIR, 'dock-app.json');
  const dockLage = { state: 'warn', line: 'Dock is slow', cards: [{ id: 'queue', title: 'Queue', rows: [{ label: 'Waiting', value: '4', percent: 40 }] }], events: events('dock', 6, T0 - 500) };
  writeFileSync(dockFile, JSON.stringify(dockLage));
  const reg = venRegistry();
  reg.apps.find(a => a.id === 'dock-app').lage.path = dockFile;
  zr.setRegistry(reg);

  const note = await pairLink(app, { name: 'Note App', kind: 'app', id: 'note-app' });
  const node = await pairLink(app, { name: 'Box One', kind: 'node', id: 'box-one' });
  const noteLage = {
    state: 'ok', line: 'Notes synced', events: events('note', 8, T0),
    cards: [{ id: 'notes', title: 'Notes', rows: [{ label: 'Open', value: '12' }] }],
    items: [{ key: 'draft-1', rev: 'r1', title: 'Publish the draft', level: 'ask', options: [{ id: 'y', label: 'Yes' }] }]
  };
  const a = await put(note.token, [{ id: 'note-app', rev: 'a', lage: noteLage }], { kind: 'app', id: 'note-app' });
  assert.equal(a.status, 200, a.text);
  const dock = JSON.parse((await import('node:fs')).readFileSync(dockFile, 'utf8'));
  const b = await put(node.token, [{ id: 'dock-app', rev: 'a', lage: dock }], { kind: 'node', id: 'box-one' });
  assert.equal(b.status, 200, b.text);

  // a health check for mill-app
  writeFileSync(join(process.env.DATA_DIR, 'hub-registry.json'), JSON.stringify({ projects: [], devices: [], pulledAt: T0, error: null,
    services: [{ id: 'mill-app', status: 'up', code: 200, ms: 80, checkedAt: T0 }] }));
  hub.resetRegistry();

  tabletToken = (await pairDevice(app, 'Tablet')).token;
  bareToken = (await pairDevice(app, 'Bare')).token;
});

test('VEN P1 B1: the venture page shows one workbench per app, drawn only from contracts and lage', async () => {
  const r = await page('gamma');
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.venture.id, r.body.venture.name], ['gamma', 'Gamma']);
  assert.deepEqual(Object.keys(r.body).sort(), ['at', 'benches', 'here', 'layouts', 'product', 'rev', 'venture']);
  assert.equal(r.body.rev, 'ventest00001');
  assert.deepEqual(r.body.benches.map(x => x.app), ['note-app', 'dock-app', 'mill-app']);
  for (const x of r.body.benches) for (const k of ['state', 'line', 'cards', 'events', 'items', 'actions', 'views']) assert.ok(k in x, k);

  const note = bench(r, 'note-app');
  assert.deepEqual([note.state, note.line, note.cards.length, note.events.length, note.items.length], ['ok', 'Notes synced', 1, 8, 1]);
  assert.equal(note.items[0].title, 'Publish the draft');
  assert.deepEqual(note.actions, [
    { id: 'refresh', label: 'Refresh', risk: 'internal', args: {}, confirm: null },
    { id: 'publish', label: 'Publish', risk: 'outward', args: { note: 'string' }, confirm: 'Publish this note?' }
  ]);
  assert.deepEqual(note.views, [{ id: 'board', label: 'Board', on: ['box-one', 'box-two'], here: false }]);
  const dock = bench(r, 'dock-app');
  assert.deepEqual([dock.state, dock.line, dock.cards.length], ['warn', 'Dock is slow', 1]);
  assert.deepEqual(dock.actions, [{ id: 'sync', label: 'Sync', risk: 'internal', args: { mode: { enum: ['fast', 'full'] } }, confirm: null }]);
  assert.deepEqual(dock.views.map(v => [v.id, v.on]), [['deck', ['box-one', 'box-two']]]);
  const mill = bench(r, 'mill-app');
  assert.deepEqual([mill.source, mill.state], ['health', 'ok']);
  assert.deepEqual(mill.actions.map(x => [x.id, x.risk]), [['purge', 'critical']]);
  assert.deepEqual(mill.views.map(v => [v.id, v.on]), [['panel', ['box-one']]]);

  // data lokal: no actions, no lage, views stay
  const local = venRegistry();
  local.apps.find(a => a.id === 'dock-app').data = 'lokal';
  zr.setRegistry(local);
  const l = bench(await page('gamma'), 'dock-app');
  assert.deepEqual([l.actions, l.state, l.items, l.cards, l.events], [[], 'none', [], [], []]);
  assert.equal(l.views.length, 1);

  // a venture's views and actions are only those the caller may use: an action missing from the contract is not shown
  const noPublish = venRegistry();
  noPublish.apps.find(a => a.id === 'note-app').actions = noPublish.apps.find(a => a.id === 'note-app').actions.filter(x => x.id !== 'publish');
  zr.setRegistry(noPublish);
  assert.deepEqual(bench(await page('gamma'), 'note-app').actions.map(x => x.id), ['refresh']);

  // a fourth app, registry only
  const four = venRegistry();
  four.apps.push({ id: 'fern-app', name: 'Fern App', repo: null, role: 'Fern', ventures: ['gamma'], venture: 'gamma', data: 'privat', health: null, runs_on: [], on: [],
    excluded_from_remote: false, lage: null, actions: [], views: [], provides: [], consumes: [], rev: 'fernapp01234' });
  four.ventures.find(v => v.id === 'gamma').projects.push('fern-app');
  zr.setRegistry(four);
  const f = await page('gamma');
  assert.deepEqual(f.body.benches.map(x => x.app), ['note-app', 'dock-app', 'mill-app', 'fern-app']);

  zr.setRegistry(venRegistry());
  const reg = venRegistry();
  reg.apps.find(a => a.id === 'dock-app').lage.path = join(process.env.DATA_DIR, 'dock-app.json');
  zr.setRegistry(reg);
  const again = await page('gamma');
  for (const bad of ['note-cli', 'dock-cli', 'mill-cli', 'https://note-app.invalid', '127.0.0.1:40', '"run"', '"open":"http', 'aos1.', 'token']) assert.ok(!again.text.includes(bad), bad);

  const d = await page('delta');
  assert.equal(d.status, 200);
  assert.deepEqual(d.body.benches, []);
  assert.deepEqual(d.body.product, { plans: [], hauptplaene: [], health: [], events: [] });
  assert.deepEqual(d.body.layouts, []);
});

test('VEN P1 B2: the product part shows the venture\'s plans and Hauptpläne, health and the latest events', async () => {
  const before = await page('gamma');
  assert.deepEqual([before.body.product.plans, before.body.product.hauptplaene], [[], []]);

  const c = wb.pairWorkbench('Box Two');
  await wb.putSnapshot(c.id, {
    v: 1, machine: { id: 'box-two', platform: 'windows' }, orch: { configured: true, paused: false },
    hosts: [{ id: 'box-two', short: 'b2', total: 7, working: 3, lanes: [] }],
    plans: [
      { id: 'P1', project: 'note-app', title: 'Notes\u0007' + 'x'.repeat(300), state: 'active', done: 1, total: 4, step: 2, haupt: 'H1' },
      { id: 'P2', project: 'mill-app', title: 'Mill', state: 'active', done: 2, total: 3 },
      { id: 'P3', project: 'other-app', title: 'Elsewhere', state: 'active', done: 0, total: 1 }
    ],
    hauptplaene: [
      { id: 'H1', project: 'dock-app', title: 'Dock main', state: 'active', done: 2, total: 5, phases: [{ id: 'ph1', title: 'First', step: 1, status: 'done', done: 2, total: 2 }] },
      { id: 'H2', project: 'other-app', title: 'Other main', state: 'active', done: 0, total: 1, phases: [] }
    ]
  });
  const r = await page('gamma');
  assert.equal(r.status, 200, r.text);
  const p = r.body.product;
  assert.deepEqual(p.plans.map(x => x.id), ['P1', 'P2']);
  assert.deepEqual(Object.keys(p.plans[0]).sort(), ['done', 'haupt', 'id', 'state', 'step', 'title', 'total']);
  assert.deepEqual([p.plans[0].done, p.plans[0].total, p.plans[0].step, p.plans[0].haupt], [1, 4, 2, 'H1']);
  assert.ok(p.plans[0].title.length <= 200 && p.plans[0].title.startsWith('Notes'));
  assert.ok(!/[\u0000-\u001f]/.test(p.plans[0].title));
  assert.deepEqual(p.hauptplaene.map(x => x.id), ['H1']);
  assert.deepEqual(p.hauptplaene[0].phases, [{ id: 'ph1', title: 'First', status: 'done', done: 2, total: 2 }]);
  assert.equal(p.hauptplaene[0].total, 5);

  assert.deepEqual(p.health.map(h => h.app), ['mill-app']);
  assert.deepEqual(Object.keys(p.health[0]).sort(), ['app', 'at', 'line', 'name', 'state']);
  assert.deepEqual([p.health[0].state, p.health[0].line], ['ok', 'Up, 80 ms']);

  assert.equal(p.events.length, 10);
  assert.ok(p.events.every(e => e.app && e.name && e.key && e.title));
  const ats = p.events.map(e => e.at);
  assert.deepEqual(ats, [...ats].sort((a, b) => b - a));
  assert.equal(p.events[0].app, 'note-app');
  assert.equal(p.events.filter(e => e.app === 'dock-app').length > 0, true);

  // the Workbench throws: empty lists, still 200
  db.run('ALTER TABLE workbench_links RENAME TO workbench_links_off');
  try {
    const down = await page('gamma');
    assert.equal(down.status, 200);
    assert.deepEqual([down.body.product.plans, down.body.product.hauptplaene], [[], []]);
    assert.equal(down.body.benches.length, 3);
  } finally { db.run('ALTER TABLE workbench_links_off RENAME TO workbench_links'); }

  // no coupling
  db.run('UPDATE workbench_links SET snapshot = NULL');
  const none = await page('gamma');
  assert.equal(none.status, 200);
  assert.deepEqual([none.body.product.plans, none.body.product.hauptplaene], [[], []]);
});

test('VEN P1 B3: here, the layouts on the asking computer, usage, and the errors', async () => {
  assert.equal((await reportComputer(app, tabletToken, 'TOWER-01', 'windows')).status, 200);
  const r = await page('gamma', '', tabletToken);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.here, 'box-two');
  const byId = Object.fromEntries(r.body.layouts.map(l => [l.id, l]));
  assert.deepEqual(r.body.layouts.map(l => l.id), ['work', 'review']);
  assert.deepEqual(byId.work.open.map(o => `${o.app}/${o.view}`), ['note-app/board', 'dock-app/deck']);
  assert.deepEqual(byId.work.open[0], { app: 'note-app', view: 'board', label: 'Board', appLabel: 'Note App' });
  assert.deepEqual(byId.work.skipped, [{ app: 'mill-app', view: 'panel', label: 'Mill Panel', reason: 'not on box-two' }]);
  assert.deepEqual(byId.review.open.map(o => `${o.app}/${o.view}`), ['note-app/board']);
  assert.deepEqual(byId.review.skipped, [
    { app: 'shop-app', view: 'board', label: 'board', reason: 'unknown view' },
    { app: 'ghost-app', view: 'none', label: 'none', reason: 'unknown view' },
    { app: null, view: null, label: 'Bad Entry', reason: 'malformed view' }
  ]);
  assert.equal(bench(r, 'mill-app').views[0].here, false);
  assert.equal(bench(r, 'note-app').views[0].here, true);

  const one = await page('gamma', '?computer=box-one');
  assert.equal(one.body.here, 'box-one');
  assert.deepEqual(one.body.layouts.find(l => l.id === 'work').open.map(o => o.app), ['note-app', 'dock-app', 'mill-app']);

  for (const [q, tok] of [['?computer=box-old', MASTER], ['', bareToken], ['', MASTER]]) {
    const n = await page('gamma', q, tok);
    assert.equal(n.status, 200);
    assert.equal(n.body.here, null);
    assert.deepEqual(n.body.layouts.find(l => l.id === 'work').skipped, []);
  }

  const count = async () => (await api('GET', '/api/zentrale/usage?days=1')).body.days[0].lage;
  const c0 = await count();
  await page('gamma');
  assert.equal(await count(), c0);
  await page('gamma', '?seen=1');
  assert.equal(await count(), c0 + 1);

  assert.deepEqual([(await page('nope')).status, (await page('nope')).body], [404, { error: 'unknown venture' }]);
  assert.equal((await page('NOPE!')).status, 404);
  assert.equal((await page('gamma', '', null)).status, 401);
  zr.setRegistry({ ...venRegistry(), rev: null });
  const unloaded = await page('gamma');
  assert.deepEqual([unloaded.status, unloaded.body], [503, { error: 'registry not loaded' }]);
  zr.setRegistry(venRegistry());
});
