// LAG G1: the Zentrale's scaffold: tables, registry reader, spec. Run: node --experimental-sqlite --test server/test/lag-g1.test.js
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-lag-g1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-lag-g1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';
process.env.GITHUB_TOKEN = 'gh-read';
process.env.GITHUB_API_URL = 'http://gh.test';

const { testRegistry, OWN_DEVICE } = await import('./fixtures/lag-registry.js');
const root = new URL('../../', import.meta.url);

let hubRegistry = () => testRegistry();
globalThis.fetch = async (url) => {
  url = String(url);
  if (!url.startsWith('http://gh.test')) throw new Error('no network in tests: ' + url);
  if (url.includes('projects.yaml')) return new Response('projects:\n  - id: life-os\n    name: LIFE OS\n    health: null\n');
  if (url.includes('devices.yaml')) return new Response('devices:\n  - name: srv-main\n    os: ubuntu\n');
  if (url.includes('registry.json')) { const r = hubRegistry(); return r instanceof Response ? r : new Response(JSON.stringify(r)); }
  return new Response('nope', { status: 404 });
};

let app, db, zr, config;
before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.sqlite;
  ({ app } = await import('../src/app.js'));
  zr = await import('../src/zentrale/registry.js');
  ({ config } = await import('../src/config.js'));
});

const call = async (method, path, token = 'test-master-token') => {
  const res = await app.fetch(new Request('http://test.local' + path, { method, headers: token ? { Authorization: 'Bearer ' + token } : {} }));
  return { status: res.status, body: await res.json().catch(() => null) };
};
const cols = t => db.prepare(`PRAGMA table_info(${t})`).all();

test('LAG G1 B1: migration 0019 creates the tables links, app_lage and zentrale_usage with user_id and the agreed columns', () => {
  const want = {
    links: ['id', 'user_id', 'name', 'kind', 'source_id', 'seen_at', 'snapshot_at', 'created_at'],
    app_lage: ['app_id', 'device', 'user_id', 'source', 'link_id', 'rev', 'lage', 'at'],
    zentrale_usage: ['user_id', 'date', 'lage', 'act', 'open']
  };
  for (const [t, names] of Object.entries(want)) {
    const c = cols(t);
    assert.deepEqual(c.map(x => x.name).sort(), [...names].sort(), t);
    const u = c.find(x => x.name === 'user_id');
    assert.equal(u.notnull, 1, t + '.user_id not null');
    assert.equal(String(u.dflt_value), '1', t + '.user_id default');
  }
  const ins = db.prepare("INSERT INTO app_lage (app_id, device, source, lage, at) VALUES (?, ?, 'link', '{}', 1)");
  ins.run('shop-app', 'box-one');
  ins.run('shop-app', 'box-two');
  assert.throws(() => ins.run('shop-app', 'box-one'), /UNIQUE|constraint/i);
  assert.ok(cols('workbench_links').length > 0);
});

test('LAG G1 B2: registry.json is pulled with the hub lists, kept on disk, and a broken or missing file keeps the last good one', async () => {
  const r = await call('POST', '/api/hub/refresh');
  assert.equal(r.status, 200);
  assert.equal(r.body.pulled, true);
  assert.equal(r.body.zentrale.rev, 'lagtest00001');
  assert.equal(zr.zentraleRegistry().apps.length, 9);
  assert.equal(zr.zentraleRegistry().rev, 'lagtest00001');
  assert.ok(existsSync(join(config.dataDir, 'zentrale-registry.json')));

  hubRegistry = () => ({ v: 2 });
  let b = (await call('POST', '/api/hub/refresh')).body;
  assert.equal(b.pulled, true);
  assert.equal(b.projects, 1, 'the lists are untouched');
  assert.equal(zr.zentraleRegistry().rev, 'lagtest00001');
  assert.ok(zr.zentraleRegistry().error);

  hubRegistry = () => new Response('nope', { status: 404 });
  b = (await call('POST', '/api/hub/refresh')).body;
  assert.equal(b.pulled, true);
  assert.equal(zr.zentraleRegistry().rev, 'lagtest00001');
  assert.match(zr.zentraleRegistry().error, /404/);

  zr.resetZentraleRegistry();
  assert.equal(zr.zentraleRegistry().apps.length, 9);
  assert.equal(zr.zentraleRegistry().rev, 'lagtest00001');

  assert.equal(zr.labelOf(zr.appOf('shop-site')), 'Shop Site');
  assert.equal(zr.appOf('vault-app').data, 'lokal');
  assert.equal(zr.appOf('nope'), null);
  assert.equal(zr.ownDevice(), OWN_DEVICE);
  delete process.env.ZENTRALE_DEVICE;
  assert.equal(zr.ownDevice(), 'hetzner-main');
  process.env.ZENTRALE_DEVICE = 'srv-main';

  assert.deepEqual(zr.setRegistry({ v: 1, apps: [] }), { ok: true, rev: null });
  assert.deepEqual(zr.zentraleRegistry().ventures, []);
  assert.equal(zr.setRegistry({ v: 1, apps: 'x' }).ok, false);
  zr.setRegistry(testRegistry());
});

test('LAG G1 B3: hub.yaml provides app-link and zentrale from 1.0.0 on, and docs/zentrale.md names every route, field and limit', () => {
  const hub = parse(readFileSync(new URL('hub.yaml', root), 'utf8'));
  for (const name of ['app-link', 'zentrale']) {
    const p = hub.provides.find(x => x.name === name);
    assert.ok(p, name);
    assert.equal(p.spec, 'docs/zentrale.md');
    assert.match(String(p.version), /^1\.\d+\.\d+$/);
  }
  assert.deepEqual(hub.provides.slice(0, 5).map(p => [p.name, p.version]),
    [['hub-state', '1.0.0'], ['ops-reports', '1.0.0'], ['approvals', '1.0.0'], ['agent-tasks', '1.1.0'], ['workbench-link', '1.0.0']]);
  assert.equal(hub.consumes.find(c => c.contract === 'registry').version, '^1.1.0');

  const doc = readFileSync(new URL('docs/zentrale.md', root), 'utf8');
  assert.match(doc, /^# Zentrale 1\.\d+\.\d+/);
  for (const s of ['POST /api/links', 'GET /api/links', 'DELETE /api/links/:id', 'PUT /api/link/snapshot', 'GET /api/zentrale/lage',
    'GET /api/zentrale/usage?days=7', 'GET /api/zentrale/projects', 'GET /api/link/commands', 'requireLink', 'aos1.', '512 KB', '100 apps',
    '10 minutes', '40 minutes', '26 hours', 'seen=1', 'own-tasks', 'waiting', 'machines', 'links', 'app_lage', 'zentrale_usage', 'lokal',
    'workbench-link', 'ops-reports', 'loopback', '`ok`', '`warn`', '`bad`', '`off`', '`none`']) assert.ok(doc.includes(s), s);
  assert.equal(/aos1\.[^\s`]{4,}/.test(doc.replace(/aos1\.`/g, '')), false, 'no token-like code');
  assert.match(readFileSync(new URL('docs/hub-api.md', root), 'utf8'), /`link`/);
});

test('LAG G1: the server still answers with the empty routers', async () => {
  assert.equal((await call('GET', '/api/health', null)).status, 200);
  assert.notEqual((await call('GET', '/api/links')).status, 500);
});
