// TAG G1: the TAG test registry (render, post, a room app, a day layout).
// Run: node --experimental-sqlite --test server/test/tag-g1.test.js
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-tag-g1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-tag-g1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';

globalThis.fetch = async url => { throw new Error('no network in tests: ' + url); };

const { tagRegistry, roomLage } = await import('./fixtures/tag-registry.js');
const { venRegistry } = await import('./fixtures/ven-registry.js');
const fixturePath = new URL('./fixtures/tag-registry.js', import.meta.url);

let zr, grants, clean;
before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate();
  zr = await import('../src/zentrale/registry.js');
  grants = await import('../src/zentrale/grants.js');
  clean = await import('../src/zentrale/clean.js');
});

test('TAG G1 B1: the TAG registry adds render, post, a room app and a day layout, and is accepted', () => {
  const reg = tagRegistry();
  assert.equal(reg.rev, 'tagtest00001');
  assert.notEqual(tagRegistry(), tagRegistry());

  const ven = venRegistry();
  for (const k of ['apps', 'ventures', 'devices']) {
    const have = reg[k].map(x => x.id || x.name);
    for (const x of ven[k]) assert.ok(have.includes(x.id || x.name), k + ' ' + (x.id || x.name));
  }
  assert.equal(reg.grants.length, ven.grants.length + 1);

  const cut = reg.apps.find(a => a.id === 'cut-app');
  const render = cut.actions.find(a => a.id === 'render'), post = cut.actions.find(a => a.id === 'post');
  assert.equal(render.risk, 'internal');
  assert.deepEqual(render.args, { stueck: 'string' });
  assert.deepEqual(render.on, ['box-one']);
  assert.equal(post.risk, 'outward');
  assert.deepEqual(post.args, { projekt: 'string', video: 'string' });
  assert.equal(post.confirm, 'Schedule this video?');
  assert.deepEqual(cut.views.map(v => v.id), ['liste', 'stueck']);

  const room = reg.apps.find(a => a.id === 'room-app');
  assert.equal(room.data, 'privat');
  assert.deepEqual(room.on, ['srv-main']);
  assert.equal(room.lage.from, 'http');
  assert.equal(room.lage.url, 'http://127.0.0.1:4370/lage/room-app');
  const nest = reg.ventures.find(v => v.id === 'nest');
  assert.deepEqual(nest.projects, ['room-app']);
  assert.deepEqual(nest.layouts[0].views, ['cut-app/liste', 'room-app/board', 'cut-app/stueck']);

  const set = zr.setRegistry(tagRegistry(), Date.now());
  assert.equal(set.ok, true);
  const r = grants.mayCall('lina', 'cut-app', 'render'), p = grants.mayCall('lina', 'cut-app', 'post');
  assert.equal(r.allowed, true);
  assert.equal(r.risk, 'internal');
  assert.equal(p.allowed, true);
  assert.equal(p.risk, 'outward');
  assert.notEqual(grants.mayCall('lina', 'room-app', 'anything').allowed, true);
  assert.equal(grants.mayOpen('lina', 'room-app', 'board').allowed, true);
  assert.equal(grants.mayOpen('kevin', 'cut-app', 'stueck').allowed, true);

  const now = Date.now();
  const c = clean.cleanLage(roomLage(now), now);
  assert.equal(c.ok, true);
  assert.equal(c.lage.line, '2 new today, 1 liked');
  assert.equal(c.lage.cards.length, 1);
  assert.equal(c.lage.items.length, 2);
  assert.ok(c.lage.items.every(i => i.level === 'info' && i.push === false));
  assert.notEqual(roomLage(now), roomLage(now));

  const urls = readFileSync(fixturePath, 'utf8').match(/https?:\/\/[^'"\s]+/g) || [];
  assert.ok(urls.length > 0);
  for (const u of urls) {
    const host = new URL(u).hostname;
    assert.ok(host === '127.0.0.1' || host.endsWith('.invalid'), u);
  }
});
