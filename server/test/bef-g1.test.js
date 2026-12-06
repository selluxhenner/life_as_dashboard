// BEF G1: the scaffold of commands and approvals: tables, router, spec 1.1.0, test registry.
// Run: node --experimental-sqlite --test server/test/bef-g1.test.js
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-bef-g1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-bef-g1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';

const fetched = [];
globalThis.fetch = async url => { fetched.push(String(url)); throw new Error('no network in tests: ' + url); };

const { befRegistry, pairLink, fakeLink } = await import('./fixtures/bef-registry.js');
const { testRegistry } = await import('./fixtures/lag-registry.js');
const root = new URL('../../', import.meta.url);

let app, db, zr, zentraleAct;
before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.sqlite;
  ({ app } = await import('../src/app.js'));
  ({ zentraleAct } = await import('../src/routes/zentrale-act.js'));
  zr = await import('../src/zentrale/registry.js');
});

const cols = t => db.prepare(`PRAGMA table_info(${t})`).all();
const indexes = t => db.prepare(`PRAGMA index_list(${t})`).all()
  .map(i => db.prepare(`PRAGMA index_info(${i.name})`).all().sort((a, b) => a.seqno - b.seqno).map(c => c.name).join(','));
const master = (method, path, body) => app.request(path, {
  method, headers: { Authorization: 'Bearer test-master-token', 'Content-Type': 'application/json' }, body: body && JSON.stringify(body)
});

test('BEF G1 B1: migration 0020 creates the tables commands and audit with user_id and exactly the agreed columns', () => {
  const want = {
    commands: ['id', 'user_id', 'app', 'kind', 'name', 'args', 'rev', 'by', 'risk', 'target', 'device', 'status', 'decided_by', 'decided_how',
      'decided_at', 'ready_at', 'sent_at', 'sent_to', 'finished_at', 'ok', 'message', 'task_id', 'approval_id', 'created_at'],
    audit: ['id', 'user_id', 'at', 'kind', 'caller', 'how', 'app', 'name', 'risk', 'device', 'outcome', 'reason', 'args', 'ref', 'message']
  };
  const notNull = {
    commands: ['user_id', 'app', 'kind', 'name', 'args', 'rev', 'by', 'risk', 'target', 'device', 'status', 'created_at'],
    audit: ['user_id', 'at', 'kind', 'caller', 'outcome']
  };
  for (const [t, names] of Object.entries(want)) {
    const c = cols(t);
    assert.deepEqual(c.map(x => x.name), names, t);
    const u = c.find(x => x.name === 'user_id');
    assert.equal(u.notnull, 1);
    assert.equal(String(u.dflt_value), '1');
    assert.deepEqual(c.filter(x => x.notnull && !x.pk).map(x => x.name).sort(), [...notNull[t]].sort(), t + ' not null');
  }
  assert.ok(indexes('commands').includes('target,device,status'));
  assert.ok(indexes('commands').includes('status,created_at'));
  assert.ok(indexes('audit').includes('at'));

  db.prepare("INSERT INTO commands (id, app, kind, name, rev, by, risk, target, status, created_at) VALUES ('cmd_a', 'desk-tool', 'action', 'ping', 'r', 'kevin', 'read', 'node', 'ready', 1)").run();
  const row = db.prepare("SELECT * FROM commands WHERE id = 'cmd_a'").get();
  assert.equal(row.args, '{}');
  assert.equal(row.device, '');
  assert.equal(row.user_id, 1);
  assert.throws(() => db.prepare("INSERT INTO commands (id, app, kind, name, rev, by, risk, target, status, created_at) VALUES ('cmd_a', 'x', 'action', 'y', 'r', 'kevin', 'read', 'node', 'ready', 1)").run(), /UNIQUE|constraint/i);
  const ins = db.prepare("INSERT INTO audit (at, kind, caller, outcome) VALUES (1, 'act', 'kevin', 'sent')");
  const a = ins.run().lastInsertRowid, b = ins.run().lastInsertRowid;
  assert.ok(Number(b) > Number(a));
  db.prepare('DELETE FROM commands').run();
  db.prepare('DELETE FROM audit').run();

  const sql = readFileSync(new URL('server/migrations/0020_befehle.sql', root), 'utf8')
    .split('\n').map(l => l.replace(/--.*$/, '')).join('\n').split(';').map(s => s.trim()).filter(Boolean);
  assert.ok(sql.length > 0);
  for (const s of sql) assert.match(s, /^CREATE (TABLE|INDEX) /);
  assert.deepEqual(cols('links').map(x => x.name), ['id', 'user_id', 'name', 'kind', 'source_id', 'seen_at', 'snapshot_at', 'created_at']);
});

test('BEF G1 B2: hub.yaml provides app-link 1.1.0 and zentrale 1.2.0, and docs/zentrale.md names every new route, state and limit', () => {
  const hub = parse(readFileSync(new URL('hub.yaml', root), 'utf8'));
  assert.equal(hub.provides.length, 7);
  for (const [name, version] of [['app-link', '1.1.0'], ['zentrale', '1.2.0']]) {
    const p = hub.provides.find(x => x.name === name);
    assert.equal(String(p.version), version);
    assert.equal(p.spec, 'docs/zentrale.md');
  }
  const others = hub.provides.filter(p => !['app-link', 'zentrale'].includes(p.name));
  assert.deepEqual(others.map(p => [p.name, String(p.version)]).sort(),
    [['agent-tasks', '1.1.0'], ['approvals', '1.0.0'], ['hub-state', '1.0.0'], ['ops-reports', '1.0.0'], ['workbench-link', '1.0.0']]);
  assert.equal(hub.consumes.find(c => c.contract === 'registry').version, '^1.1.0');

  const doc = readFileSync(new URL('docs/zentrale.md', root), 'utf8');
  assert.match(doc, /^# Zentrale 1\.2\.0/);
  const words = ['GET /api/link/commands?wait=25', 'POST /api/link/commands/:id', 'POST /api/zentrale/act', 'POST /api/zentrale/open',
    'GET /api/zentrale/waiting', 'POST /api/zentrale/waiting/:id/decide', 'GET /api/zentrale/audit',
    ...['waiting', 'ready', 'sent', 'done', 'failed', 'rejected', 'expired', 'unknown', 'read', 'internal', 'outward', 'critical'].map(w => '`' + w + '`'),
    '10 minutes', '3 minutes', '60 minutes', '120 seconds', 'wait=25', '[redacted]', 'scripts/rules.mjs', 'commands', 'audit',
    'PUT /api/link/snapshot', 'POST /api/links', 'GET /api/zentrale/lage', 'requireLink'];
  const texts = [
    'malformed request', 'registry not loaded', 'unknown app', 'unknown action', 'unknown view', 'lokal apps only open views', 'no grant',
    'critical is never granted', 'undeclared argument', 'missing argument', 'is not a', 'is not one of its values', 'looks like a secret',
    'critical actions do not run over a link yet', 'too many open commands', 'not available on', 'no device to run on', 'has no link',
    'no way to run this on the server', 'is not safe for the server', 'no way to open this on the server',
    'Not a paired source', 'No such command', 'Command is', 'result: ', 'Unauthorized', 'This token cannot call actions',
    'A critical action needs a typed yes', 'Too late for a spoken yes', 'to approve', 'Decide this in the app itself',
    'Nothing waiting with this id', 'No such option'];
  for (const s of [...words, ...texts]) assert.ok(doc.includes(s), s);
  assert.equal(/aos1\.[A-Za-z0-9_-]{4,}/.test(doc), false, 'no token-like code');
  const api = readFileSync(new URL('docs/hub-api.md', root), 'utf8');
  assert.ok(api.includes('POST /api/zentrale/act') && api.includes('GET /api/zentrale/audit'));
  assert.ok(readFileSync(new URL('README.md', root), 'utf8').includes('**Commands and approvals.**'));
});

test('BEF G1 B3: the BEF test registry adds actions of all four risks, views and grants to the LAG one, and act answers 404 until it is built', async () => {
  const reg = befRegistry(), lag = testRegistry();
  assert.equal(reg.rev, 'beftest00001');
  assert.deepEqual(reg.ventures, lag.ventures);
  assert.deepEqual(reg.devices, lag.devices);
  assert.notEqual(befRegistry(), reg);
  const strip = a => { const { actions, views, ...rest } = a; return rest; };
  assert.deepEqual(reg.apps.map(strip), lag.apps.map(strip));
  const act = (id, label, risk, args, run, on, confirm = null) => ({ id, label, risk, args, run, on, confirm });
  const byApp = id => reg.apps.find(a => a.id === id);
  assert.deepEqual(byApp('desk-tool').actions, [
    act('ping', 'Ping', 'read', {}, ['desk-cli', 'ping'], ['box-one']),
    act('sync', 'Sync', 'internal', { mode: { enum: ['fast', 'full'] } }, ['desk-cli', 'sync', '{mode}'], ['box-one']),
    act('send', 'Send note', 'outward', { note: 'string' }, ['desk-cli', 'send', '{note}'], ['box-one'], 'Send this note?'),
    act('wipe', 'Wipe', 'critical', {}, ['desk-cli', 'wipe'], ['box-one'])]);
  assert.deepEqual(byApp('shop-app').actions, [act('publish', 'Publish', 'outward', {}, ['shop-cli', 'publish'], [], 'Publish the shop page?')]);
  assert.deepEqual(byApp('loop-app').actions, [
    act('status', 'Status', 'read', {}, ['agent-ops', 'status'], ['srv-main']),
    act('restart', 'Restart', 'outward', { name: 'string' }, ['agent-ops', 'restart-container', '{name}'], ['srv-main']),
    act('purge', 'Purge', 'critical', {}, ['agent-ops', 'prune-docker'], ['srv-main'], 'Remove unused images?')]);
  assert.deepEqual(byApp('vault-app').actions, [act('peek', 'Peek', 'read', {}, ['vault-cli', 'peek'], ['box-one'])]);
  assert.deepEqual(byApp('desk-tool').views, [{ id: 'panel', label: 'Panel', open: 'http://127.0.0.1:4010/panel', on: ['box-one'] }]);
  assert.deepEqual(byApp('shop-app').views, [{ id: 'board', label: 'Board', open: 'https://shop-app.invalid/board', on: ['box-one', 'box-two'] }]);
  assert.deepEqual(byApp('vault-app').views, [{ id: 'vault', label: 'Vault', open: { app: 'Vault' }, on: ['box-one'] }]);
  for (const id of ['quiet-app', 'shop-site', 'workbench', 'plans', 'ops-bot']) assert.deepEqual([byApp(id).actions, byApp(id).views], [[], []]);
  assert.deepEqual(reg.grants, [
    { to: 'lina', app: '*', actions: ['*'], max_risk: 'read' },
    { to: 'lina', app: 'desk-tool', actions: ['sync', 'send'], max_risk: 'outward' },
    { to: 'lina', app: 'loop-app', actions: ['restart'], max_risk: 'outward' },
    { to: 'hermes', app: 'desk-tool', actions: ['ping', 'send'], max_risk: 'outward' },
    { to: 'hermes', app: 'shop-app', actions: ['publish'], max_risk: 'outward' },
    { to: 'shop-app', app: 'desk-tool', actions: ['sync'], max_risk: 'internal' },
    { to: 'orch', app: 'desk-tool', actions: ['ping'], max_risk: 'read' }]);
  const risks = new Set(reg.apps.flatMap(a => a.actions.map(x => x.risk)));
  assert.deepEqual([...risks].sort(), ['critical', 'internal', 'outward', 'read']);

  assert.deepEqual(zr.setRegistry(befRegistry()), { ok: true, rev: 'beftest00001' });
  assert.equal(zr.appOf('desk-tool').actions.length, 4);
  assert.equal(zr.appOf('desk-tool').views.length, 1);
  assert.equal(zr.zentraleRegistry().grants.length, 7);

  const box = await pairLink(app, { name: 'Box One', kind: 'node', id: 'box-one' });
  const shop = await pairLink(app, { name: 'Shop App', kind: 'app', id: 'shop-app' });
  for (const [l, kind, src] of [[box, 'node', 'box-one'], [shop, 'app', 'shop-app']]) {
    assert.ok(l.id && l.token);
    const row = db.prepare('SELECT kind, source_id FROM links WHERE id = ?').get(l.id);
    assert.deepEqual({ ...row }, { kind, source_id: src });
    assert.equal(db.prepare('SELECT token_hash FROM devices WHERE id = ?').get(l.id).token_hash, createHash('sha256').update(l.token).digest('hex'));
  }
  await assert.rejects(pairLink(app, { name: 'Vault App', kind: 'app', id: 'vault-app' }), /422|400/);

  const node = fakeLink(app, box.token);
  const snap = await node.snapshot({ v: 1, at: Date.now(), source: { kind: 'node', id: 'box-one', device: 'box-one' },
    apps: [{ id: 'desk-tool', rev: 'abc123', lage: { state: 'ok', line: 'All fine' } }] });
  assert.equal(snap.status, 200);
  assert.deepEqual(snap.body, { ok: true, apps: 1, rejected: [] });
  assert.ok([404, 200].includes((await node.poll()).status));
  assert.ok([404, 200].includes((await node.result('cmd_' + '0'.repeat(24), true, 'x')).status));

  if (zentraleAct.routes.length === 0) {
    for (const [path, body] of [['/api/zentrale/act', { app: 'desk-tool', action: 'ping' }], ['/api/zentrale/open', { app: 'desk-tool', view: 'panel' }]]) {
      const res = await master('POST', path, body);
      assert.equal(res.status, 404);
      assert.deepEqual(await res.json(), { error: 'Not found' });
    }
    assert.equal(db.prepare('SELECT COUNT(*) n FROM commands').get().n, 0);
  }
});

test('BEF G1: the server still answers with the new router, and nothing went to the network', async () => {
  assert.equal((await app.request('/api/health')).status, 200);
  assert.deepEqual(fetched, []);
});
