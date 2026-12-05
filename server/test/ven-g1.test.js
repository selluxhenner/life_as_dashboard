// VEN G1: the scaffold of the venture page: layout.js, the VEN test registry and the docs.
// Run: node --experimental-sqlite --test server/test/ven-g1.test.js
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-ven-g1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-ven-g1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';

globalThis.fetch = async url => { throw new Error('no network in tests: ' + url); };

const { venRegistry, pairLink, fakeLink, pairDevice, reportComputer } = await import('./fixtures/ven-registry.js');
const { stiRegistry } = await import('./fixtures/sti-registry.js');
const root = new URL('../../', import.meta.url);

let zr, lay;
before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate();
  zr = await import('../src/zentrale/registry.js');
  lay = await import('../src/zentrale/layout.js');
  zr.setRegistry(venRegistry());
});

const pairs = r => r.open.map(o => o.app + '/' + o.view);

test('VEN G1 B1: resolveLayout turns a layout into views and names what it skips', () => {
  const { resolveLayout, candidatesOf, LAYOUT_MAX } = lay;
  assert.equal(LAYOUT_MAX, 12);
  zr.setRegistry(venRegistry());

  const all = resolveLayout({ caller: 'kevin', venture: 'gamma' });
  assert.equal(all.ok, true);
  assert.deepEqual(all.venture, { id: 'gamma', name: 'Gamma' });
  assert.deepEqual(all.layout, { id: 'work', label: 'Work' });
  assert.equal(all.device, null);
  assert.deepEqual(pairs(all), ['note-app/board', 'dock-app/deck', 'mill-app/panel']);
  assert.deepEqual(all.open.map(o => o.label), ['Board', 'Deck', 'Mill Panel']);
  assert.deepEqual(all.open.map(o => o.appLabel), ['Note App', 'Dock App', 'Mill App']);
  assert.ok(all.open.every(o => o.device === null));
  assert.deepEqual(all.skipped, []);

  const two = resolveLayout({ caller: 'kevin', venture: 'gamma', device: 'box-two' });
  assert.deepEqual(pairs(two), ['note-app/board', 'dock-app/deck']);
  assert.ok(two.open.every(o => o.device === 'box-two'));
  assert.deepEqual(two.skipped, [{ app: 'mill-app', view: 'panel', label: 'Mill Panel', reason: 'not on box-two' }]);
  const one = resolveLayout({ caller: 'kevin', venture: 'gamma', device: 'box-one' });
  assert.equal(one.open.length, 3);
  assert.deepEqual(one.skipped, []);

  const rev = resolveLayout({ caller: 'kevin', venture: 'gamma', layout: 'review' });
  assert.deepEqual(pairs(rev), ['note-app/board']);
  assert.deepEqual(rev.skipped, [
    { app: 'shop-app', view: 'board', label: 'board', reason: 'unknown view' },
    { app: 'ghost-app', view: 'none', label: 'none', reason: 'unknown view' },
    { app: null, view: null, label: 'Bad Entry', reason: 'malformed view' }
  ]);

  // 14 valid pairs: 12 open, 2 over the limit
  const big = venRegistry();
  const note = big.apps.find(a => a.id === 'note-app');
  note.views = Array.from({ length: 14 }, (_, i) => ({ id: 'v' + i, label: 'View ' + i, open: 'https://note-app.invalid/v' + i, on: [] }));
  big.ventures.find(v => v.id === 'gamma').layouts.push({ id: 'big', label: 'Big', views: note.views.map(v => 'note-app/' + v.id) });
  zr.setRegistry(big);
  const b = resolveLayout({ caller: 'kevin', venture: 'gamma', layout: 'big' }, big);
  assert.equal(b.open.length, 12);
  assert.deepEqual(b.skipped.map(s => s.reason), ['more than 12 views', 'more than 12 views']);
  zr.setRegistry(venRegistry());

  const err = (args, status, reason) => assert.deepEqual(resolveLayout(args), { ok: false, status, reason });
  err({ caller: 'kevin', venture: 'nope' }, 404, 'unknown venture');
  err({ caller: 'kevin', venture: 'gamma', layout: 'nope' }, 404, 'unknown layout');
  err({ caller: 'kevin', venture: 'delta' }, 404, 'no layout');
  err({ caller: 'kevin', venture: 'gamma', device: 'box-old' }, 422, 'unknown device box-old');
  err({ caller: 'kevin', venture: 'gamma', device: 'nope' }, 422, 'unknown device nope');
  const unloaded = { ...venRegistry(), rev: null };
  assert.deepEqual(resolveLayout({ caller: 'kevin', venture: 'gamma' }, unloaded), { ok: false, status: 503, reason: 'registry not loaded' });

  // a caller without a grant: every view is skipped with the reason of mayOpen
  const ada = resolveLayout({ caller: 'ada', venture: 'gamma' });
  assert.equal(ada.ok, true);
  assert.deepEqual(ada.open, []);
  assert.equal(ada.skipped.length, 3);
  assert.ok(ada.skipped.every(s => s.reason === 'no grant'));

  for (const bad of [undefined, null, { venture: 7 }, { venture: 'gamma', layout: {} }]) {
    const r = bad === undefined ? resolveLayout() : resolveLayout(bad);
    assert.equal(r.ok, false);
  }

  const reg = zr.zentraleRegistry();
  const mill = reg.apps.find(a => a.id === 'mill-app');
  assert.deepEqual(candidatesOf(mill, mill.views[0], reg), ['box-one']);
  assert.deepEqual(candidatesOf({ on: [] }, { on: undefined }, reg), ['box-one', 'box-two', 'srv-main']);
});

test('VEN G1 B2: the VEN registry has three apps in gamma and the docs describe the two routes as zentrale 1.2.0', () => {
  const reg = venRegistry();
  assert.equal(reg.rev, 'ventest00001');
  const get = id => reg.apps.find(a => a.id === id);
  const note = get('note-app'), dock = get('dock-app'), mill = get('mill-app');
  assert.equal(note.name, 'Note App');
  assert.equal(note.data, 'privat');
  assert.deepEqual(note.lage, { from: 'push' });
  assert.deepEqual(note.actions.map(a => [a.id, a.risk]), [['refresh', 'internal'], ['publish', 'outward']]);
  assert.equal(note.actions[1].confirm, 'Publish this note?');
  assert.deepEqual(note.views[0].on, ['box-one', 'box-two']);
  assert.equal(dock.data, 'offen');
  assert.deepEqual(dock.on, ['box-one']);
  assert.equal(dock.actions[0].id, 'sync');
  assert.equal(mill.health, 'https://mill-app.invalid/health');
  assert.equal(mill.actions[0].risk, 'critical');
  assert.equal(mill.views[0].label, 'Mill Panel');
  for (const a of [note, dock, mill]) assert.equal(a.rev, (a.id + '0123456789ab').slice(0, 12));

  const gamma = reg.ventures.find(v => v.id === 'gamma');
  assert.deepEqual(gamma.projects, ['note-app', 'dock-app', 'mill-app']);
  assert.deepEqual(gamma.layouts.map(l => [l.id, l.label]), [['work', 'Work'], ['review', 'Review']]);
  assert.deepEqual(gamma.layouts[0].views, ['note-app/board', 'dock-app/deck', 'mill-app/panel']);
  assert.deepEqual(gamma.layouts[1].views, ['note-app/board', 'note-app/board', 'shop-app/board', 'ghost-app/none', 'Bad Entry']);
  const delta = reg.ventures.find(v => v.id === 'delta');
  assert.deepEqual([delta.projects, delta.layouts], [[], []]);

  const sti = stiRegistry();
  for (const d of sti.devices) assert.ok(reg.devices.some(x => x.name === d.name), d.name);
  for (const a of sti.apps) assert.ok(get(a.id), a.id);
  assert.notEqual(venRegistry(), venRegistry());
  for (const f of [pairLink, fakeLink, pairDevice, reportComputer]) assert.equal(typeof f, 'function');

  const src = readFileSync(new URL('server/test/fixtures/ven-registry.js', root), 'utf8') + JSON.stringify(reg);
  for (const m of src.matchAll(/https?:\/\/([^/"'\s:]+)/g)) assert.match(m[1], /(\.invalid|^127\.0\.0\.1)$/, m[0]);

  const doc = readFileSync(new URL('docs/zentrale.md', root), 'utf8');
  assert.ok(doc.startsWith('# Zentrale 1.1.0'));
  const a = doc.indexOf("## Speaker's computer"), b = doc.indexOf('## Venture page and work layouts');
  assert.ok(a !== -1 && b > a);
  const body = doc.slice(b).split('\n## ')[0];
  for (const w of ['GET /api/zentrale/venture/:id', 'POST /api/zentrale/layout', 'opened', 'skipped', 'not on', 'zentrale 1.2.0', 'never placed'])
    assert.ok(body.includes(w), w);
});
