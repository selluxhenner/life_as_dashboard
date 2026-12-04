// LAG Q1: the format of the Lage and the sources the server reads itself.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-lag-q1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-lag-q1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';

const { testRegistry } = await import('./fixtures/lag-registry.js');
let db, zr, clean, src, wb, ops;
before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  zr = await import('../src/zentrale/registry.js');
  clean = await import('../src/zentrale/clean.js');
  src = await import('../src/zentrale/sources.js');
  wb = await import('../src/workbench/link.js');
  ops = await import('../src/routes/ops.js');
  zr.setRegistry(testRegistry());
});

const full = (over = {}) => ({ state: 'warn', line: 'Three orders wait', at: 1000, cards: [{ id: 'c1', title: 'Orders', rows: [{ label: 'Open', value: '3', percent: 30, tone: 'warn' }] }],
  items: [{ key: 'k1', rev: 'r1', title: 'Ship it', level: 'ask', kind: 'order', detail: 'Details', push: true, href: 'https://example.invalid/x' }],
  events: [{ key: 'e1', at: 900, title: 'Shipped', level: 'good' }], extra: 'dropped', ...over });
const item = over => ({ key: 'k', rev: 'r', title: 't', level: 'info', ...over });

test('LAG Q1 B1: cleanLage keeps a lage 1.0.0, clips texts, drops options and bad links, and refuses state off and a missing line', () => {
  const { cleanLage } = clean;
  const ok = cleanLage(full(), 5000);
  assert.equal(ok.ok, true);
  assert.deepEqual(Object.keys(ok.lage).sort(), ['at', 'cards', 'events', 'items', 'line', 'state']);
  assert.equal(ok.lage.at, 1000);
  assert.equal(ok.lage.items[0].href, 'https://example.invalid/x');
  const long = cleanLage(full({ line: 'a'.repeat(100) + '\n' + 'b'.repeat(200) }), 5000).lage.line;
  assert.equal(long.length, 140);
  assert.ok(!/[\n\r]/.test(long));
  const many = cleanLage(full({ cards: Array.from({ length: 14 }, (_, i) => ({ id: 'c' + i, title: 'C', rows: [] })), items: Array.from({ length: 60 }, (_, i) => item({ key: 'k' + i })) }), 5000).lage;
  assert.equal(many.cards.length, 12);
  assert.equal(many.items.length, 50);
  const o = cleanLage(full({ items: [item({ options: [{ id: 'x', label: 'Yes' }] })] }), 5000).lage.items[0];
  assert.ok(!('options' in o));
  const href = h => cleanLage(full({ items: [item({ href: h })] }), 5000).lage.items[0].href;
  assert.equal(href('javascript:alert(1)'), null);
  assert.equal(href('http://example.invalid/'), null);
  assert.equal(href('file:///etc/passwd'), null);
  assert.equal(href('https://example.invalid/x'), 'https://example.invalid/x');
  assert.equal(href('http://127.0.0.1:4010/x'), 'http://127.0.0.1:4010/x');
  assert.equal(cleanLage(full({ items: [item({ rev: undefined })] }), 5000).lage.items.length, 0);
  assert.deepEqual(cleanLage(full({ state: 'off' })), { ok: false, reason: 'state off is set by the Zentrale' });
  assert.deepEqual(cleanLage(full({ state: 'fine' })), { ok: false, reason: 'state is missing or unknown' });
  assert.deepEqual(cleanLage(full({ line: '  \n ' })), { ok: false, reason: 'line is missing' });
  for (const bad of [null, [], 7]) assert.equal(cleanLage(bad).ok, false);
  assert.equal(cleanLage(full({ at: 9000 }), 5000).lage.at, 5000);
});

const plan = (id, project, over = {}) => ({ id, project, title: id, state: 'active', done: 2, total: 5, ...over });
const wbItem = (key, over = {}) => ({ key, rev: 'r1', kind: 'plan-approval', scope: 'machine', title: key, detail: 'd', level: 'ask', options: [{ id: 'go', label: 'Go', yes: true }], ...over });

test('LAG Q1 B2: the Workbench picture, a health check and Hermes\'s reports each become a lage, and asks go to the app of their project', async () => {
  const c = wb.pairWorkbench('Box Two');
  await wb.putSnapshot(c.id, {
    v: 1, machine: { id: 'box-two', platform: 'windows' }, orch: { configured: true, paused: false },
    hosts: [{ id: 'box-two', short: 'b2', total: 7, working: 3, lanes: [] }],
    plans: [plan('P1', 'shop-app'), plan('P2', 'plans')],
    items: [wbItem('shop', { scope: 'orch', project: 'shop-app' }), wbItem('orch-any', { scope: 'orch' }), wbItem('mach', { scope: 'machine' }), wbItem('vault', { project: 'vault-app' })],
    cards: [{ id: 'usage', title: 'Usage', rows: [{ label: 'Now', value: null, percent: 43 }] }]
  });
  const d = src.derived();
  const lage = app => d.lagen.find(l => l.app === app);
  assert.equal(lage('plans').lage.state, 'warn');
  assert.match(lage('plans').lage.line, /^2 plans active, 4 of 10 tasks done/);
  assert.equal(lage('workbench').lage.line, '3 of 7 lanes busy on 1 computer');
  assert.equal(lage('workbench').lage.cards[0].rows[0].value, '');
  const at = key => d.items.find(i => i.key === key);
  assert.equal(at('shop').app, 'shop-app');
  assert.match(at('shop').id, /^wbk_/);
  assert.equal(at('orch-any').app, 'plans');
  assert.equal(at('mach').app, 'workbench');
  assert.notEqual(at('vault').app, 'vault-app');
  assert.ok(d.items.every(i => !('options' in i)));
  assert.deepEqual(d.running, { 'shop-app': 1, plans: 1 });
  await wb.putSnapshot(c.id, { v: 1, machine: { id: 'box-two' }, orch: { configured: true, error: 'cannot read plans' }, hosts: [], plans: [], items: [] });
  const bad = src.derived().lagen.find(l => l.app === 'plans').lage;
  assert.equal(bad.state, 'bad');
  assert.equal(bad.line, 'orch: cannot read plans');

  const reg = zr.zentraleRegistry();
  const svc = (id, o) => ({ id, status: 'up', code: 200, ms: 120, checkedAt: Date.now() - 1000, ...o });
  assert.deepEqual(src.fromHealth([svc('shop-site')], reg).lagen.map(l => [l.app, l.lage.state, l.lage.line]), [['shop-site', 'ok', 'Up, 120 ms']]);
  assert.equal(src.fromHealth([svc('shop-site', { status: 'down', code: 503, ms: 5 })], reg).lagen[0].lage.line, 'Answers with an error (503)');
  const un = src.fromHealth([svc('shop-site', { status: 'unreachable', code: null, ms: null })], reg).lagen[0].lage;
  assert.deepEqual([un.state, un.line], ['bad', 'No answer']);
  assert.equal(src.fromHealth([svc('quiet-app')], reg).lagen.length, 0);

  ops.saveReport('ops-bot', { job: 'morning', status: 'ok', summary: 'All fine' });
  ops.saveReport('ops-bot', { job: 'site-check', status: 'fail', summary: 'Site is down' });
  const o = src.derived().lagen.find(l => l.app === 'ops-bot').lage;
  assert.equal(o.state, 'bad');
  assert.equal(o.line, 'Site is down');
  assert.equal(o.cards.find(x => x.id === 'reports').rows.length, 2);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM app_lage').n, 0);
});

test('LAG Q1 B3: loopback reads only an own-device app on 127.0.0.1, stores its lage, and never fetches another address', async () => {
  const realFetch = globalThis.fetch, calls = [];
  let reply = () => new Response(JSON.stringify({ state: 'ok', line: 'Loop fine', extra: 1 }));
  globalThis.fetch = async url => { calls.push(String(url)); return reply(); };
  try {
    const base = Date.now() + 10_000_000;
    assert.deepEqual(await src.refreshLoopback(base, { force: true }), { read: 1, failed: 0 });
    assert.deepEqual(calls, ['http://127.0.0.1:4020/lage']);
    const row = db.get("SELECT * FROM app_lage WHERE app_id = 'loop-app'");
    assert.equal(row.source, 'loopback');
    assert.equal(row.device, 'srv-main');
    assert.equal(row.link_id, null);
    assert.equal(JSON.parse(row.lage).line, 'Loop fine');

    for (const url of ['http://shop-site.invalid/lage', 'https://127.0.0.1:4020/lage', 'http://127.0.0.1.example.invalid/lage']) {
      const reg = testRegistry();
      reg.apps.find(a => a.id === 'loop-app').lage.url = url;
      zr.setRegistry(reg);
      calls.length = 0;
      await src.refreshLoopback(base + 1, { force: true });
      assert.deepEqual(calls, [], url);
    }
    zr.setRegistry(testRegistry());
    for (const r of [() => new Response(JSON.stringify({ state: 'off', line: 'x' })), () => new Response(JSON.stringify({ state: 'ok', line: 'x'.repeat(300 * 1024) })), () => new Response('boom', { status: 500 })]) {
      reply = r;
      await src.refreshLoopback(base + 2, { force: true });
      assert.equal(JSON.parse(db.get("SELECT lage FROM app_lage WHERE app_id = 'loop-app'").lage).line, 'Loop fine');
    }
    reply = () => new Response(JSON.stringify({ state: 'ok', line: 'Again' }));
    calls.length = 0;
    await src.refreshLoopback(base + 1_000_000);
    await src.refreshLoopback(base + 1_010_000);
    assert.equal(calls.length, 1);
    assert.equal(src.SILENT_MS.link, 600000);
  } finally { globalThis.fetch = realFetch; }
});
