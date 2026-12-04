// LAG Abnahme (LAG-Z1): the whole plan in one test. Three sources report, the Zentrale sorts them by venture, a silent
// source shows as off, Lina says the Lage in one call, and the counter is right.
// Run: node --experimental-sqlite --disable-warning=ExperimentalWarning --test --test-name-pattern='^LAG Abnahme:' server/test/lage.abnahme.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const API_TOKEN = 'test-master-token';
process.env.API_TOKEN = API_TOKEN;
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-lag-z1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-lag-z1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';
process.env.GITHUB_TOKEN = 'gh-read';
process.env.GITHUB_API_URL = 'http://gh.test';
delete process.env.ANTHROPIC_API_KEY;

const { testRegistry } = await import('./fixtures/lag-registry.js');

const PROJECTS = `projects:
  - id: shop-site
    name: Shop Site
    health: https://shop-site.invalid/health
`;
const DEVICES = `devices:
  - name: box-one
    os: macos
    role: laptop
  - name: box-two
    os: windows
    role: desktop
  - name: srv-main
    os: ubuntu
    role: server
`;

// No network: the Hub, the app with health and the loopback app are replaced; any other address is noted and refused.
const foreign = [];
globalThis.fetch = async url => {
  url = String(url);
  if (url.startsWith('http://gh.test')) {
    if (url.includes('projects.yaml')) return new Response(PROJECTS);
    if (url.includes('devices.yaml')) return new Response(DEVICES);
    if (url.includes('registry.json')) return new Response(JSON.stringify(testRegistry()));
  }
  if (url === 'https://shop-site.invalid/health') return new Response('{"ok":true}', { status: 200 });
  if (url === 'http://127.0.0.1:4020/lage') return new Response('down', { status: 503 });
  foreign.push(url);
  throw new Error('no network in tests: ' + url);
};

const dbm = await import('../src/db.js');
dbm.migrate();
const { db } = dbm;
const { app } = await import('../src/app.js');
const { zentraleLage } = await import('../src/zentrale/lage.js');
const { planCommand, loadWorld } = await import('../src/voice/templates.js');
const { TOOLS } = await import('../src/agent/tools.js');
const { localDate } = await import('../src/lib/time.js');

async function api(method, path, body, token = API_TOKEN) {
  const res = await app.fetch(new Request('http://test.local' + path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  }));
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
}
const unpack = code => JSON.parse(Buffer.from(code.slice('aos1.'.length), 'base64url'));
const venture = (z, id) => z.ventures.find(v => v.id === id);
const appOf = (v, id) => v.apps.find(a => a.id === id);
const lageRow = id => db.get('SELECT lage, at FROM app_lage WHERE app_id = ?', id);

test('LAG Abnahme: drei Quellen ergeben eine Lage je Venture, eine stumme Quelle steht als off, und Lina sagt sie in einem Aufruf', async t => {
  let steps = 0;
  const step = (name, fn) => t.test(name, async () => { await fn(); steps++; });

  const appToken = (await api('POST', '/api/devices/pair', { name: 'Phone', platform: 'android' })).body.token;
  assert.ok(appToken);
  let wbToken, linkToken, z2, at;

  await step('1 three sources report', async () => {
    const pulled = await api('POST', '/api/hub/refresh', undefined, appToken);
    assert.equal(pulled.status, 200, pulled.text);
    assert.equal(pulled.body.pulled, true);
    assert.equal(pulled.body.zentrale.rev, 'lagtest00001');

    const wl = await api('POST', '/api/workbench/links', { name: 'Box Two' }, appToken);
    assert.equal(wl.status, 201, wl.text);
    wbToken = unpack(wl.body.code).t;
    const snap = await api('PUT', '/api/workbench-link/snapshot', {
      v: 1, machine: { id: 'box-two', platform: 'windows', version: '1.0' }, orch: { configured: true, paused: false },
      hosts: [{ id: 'box-two', short: 'b2', total: 7, working: 3, lanes: [] }],
      plans: [{ id: 'P1', project: 'shop-app', title: 'Refunds', state: 'active', done: 1, total: 4 },
        { id: 'P2', project: 'plans', title: 'Planner', state: 'active', done: 2, total: 5 }],
      items: [{ key: 'orch-ask', rev: 'r1', kind: 'plan-approval', scope: 'orch', project: 'shop-app', title: 'Start the refunds plan', detail: 'Four tasks.', level: 'ask',
        options: [{ id: 'go', label: 'Go', yes: true }] }]
    }, wbToken);
    assert.equal(snap.status, 200, snap.text);

    const made = await api('POST', '/api/links', { name: 'Shop App', kind: 'app', id: 'shop-app' }, appToken);
    assert.equal(made.status, 201, made.text);
    assert.ok(made.body.code.startsWith('aos1.'));
    linkToken = unpack(made.body.code).t;
    const put = await api('PUT', '/api/link/snapshot', {
      v: 1, at: Date.now(), source: { kind: 'app', id: 'shop-app', device: null },
      apps: [{ id: 'shop-app', rev: 'r1', lage: {
        state: 'warn', line: '2 orders wait for a refund',
        cards: [{ id: 'orders', title: 'Orders', rows: [{ label: 'Open', value: '2', percent: 20 }, { label: 'Late', value: '1', tone: 'warn' }] }],
        items: [{ key: 'order-17', rev: 'r1', title: 'Order 17 waits for a refund', level: 'ask', push: true }],
        events: [{ key: 'shipped-9', at: Date.now() - 3600000, title: 'Order 9 shipped', level: 'good' }]
      } }]
    }, linkToken);
    assert.equal(put.status, 200, put.text);
    assert.deepEqual(put.body, { ok: true, apps: 1, rejected: [] });
  });

  await step('2 the whole Lage by venture', async () => {
    const r = await api('GET', '/api/zentrale/lage?seen=1', undefined, appToken);
    assert.equal(r.status, 200, r.text);
    const z = z2 = r.body;
    assert.deepEqual(z.ventures.map(v => v.id), ['alpha', 'beta', 'home', 'solo']);
    for (const v of z.ventures) {
      assert.ok(v.state, v.id);
      assert.ok(v.line.length >= 1 && v.line.length <= 140, v.id);
      assert.ok(Array.isArray(v.apps) && Array.isArray(v.items), v.id);
    }

    const alpha = venture(z, 'alpha');
    assert.equal(alpha.state, 'warn');
    assert.equal(alpha.running, 1);
    assert.equal(alpha.line, '2 waiting for you, Shop App: 2 orders wait for a refund, 1 plan running');
    const shop = appOf(alpha, 'shop-app');
    assert.deepEqual([shop.source, shop.state, shop.line], ['link', 'warn', '2 orders wait for a refund']);
    assert.equal(shop.cards.length, 1);
    assert.equal(shop.cards[0].rows.length, 2);
    at = shop.at;
    const site = appOf(alpha, 'shop-site');
    assert.deepEqual([site.source, site.state], ['health', 'ok']);
    assert.ok(site.line.startsWith('Up, '), site.line);
    assert.equal(alpha.items.length, 2);
    assert.ok(alpha.items.every(i => i.level === 'ask'));
    assert.equal(alpha.items.filter(i => /^zli_/.test(i.id)).length, 1);
    assert.equal(alpha.items.filter(i => /^wbk_/.test(i.id)).length, 1);
    assert.ok(alpha.items.every(i => !('options' in i)));

    const beta = venture(z, 'beta');
    assert.deepEqual([beta.state, beta.line], ['off', 'No status yet']);
    const desk = appOf(beta, 'desk-tool');
    assert.deepEqual([desk.state, desk.since], ['off', null]);
    const quiet = appOf(beta, 'quiet-app');
    assert.deepEqual([quiet.state, quiet.line], ['none', 'No status source']);

    const home = venture(z, 'home');
    assert.equal(home.state, 'warn');
    assert.equal(home.running, 1);
    const wbk = appOf(home, 'workbench');
    assert.deepEqual([wbk.source, wbk.line], ['workbench-link', '3 of 7 lanes busy on 1 computer']);
    assert.ok(appOf(home, 'plans').line.startsWith('2 plans active'), appOf(home, 'plans').line);
    for (const id of ['ops-bot', 'loop-app']) assert.deepEqual([appOf(home, id).state, appOf(home, id).line], ['off', 'No status yet'], id);
    const vault = appOf(home, 'vault-app');
    assert.deepEqual([vault.state, vault.line, vault.source, vault.cards], ['none', 'Stays on its computer', null, []]);

    const solo = venture(z, 'solo');
    assert.equal(solo.kind, 'own-tasks');
    assert.deepEqual([solo.state, solo.line, solo.apps, solo.items], ['none', 'Nothing marked for Solo yet', [], []]);

    assert.equal(z.waiting.length, 2);
    assert.deepEqual(z.waiting.map(i => i.id).sort(), alpha.items.map(i => i.id).sort());
    assert.ok(z.waiting.every(i => i.venture === 'alpha'));

    const names = z.machines.map(m => m.id);
    assert.deepEqual(names.sort(), ['box-one', 'box-two', 'srv-main']);
    const m = id => z.machines.find(x => x.id === id);
    assert.equal(m('srv-main').via, 'self');
    assert.deepEqual([m('box-two').via, m('box-two').online], ['workbench', true]);
    assert.equal(m('box-one').online, false);

    for (const secret of [appToken, wbToken, linkToken, API_TOKEN, 'aos1.', 'token_hash']) assert.ok(!r.text.includes(secret), 'the answer leaks ' + secret.slice(0, 6));
  });

  await step('3 a picture with a lokal app is refused', async () => {
    const node = await api('POST', '/api/links', { name: 'Box One', kind: 'node', id: 'box-one' }, appToken);
    assert.equal(node.status, 201, node.text);
    const nodeToken = unpack(node.body.code).t;
    const r = await api('PUT', '/api/link/snapshot', {
      v: 1, at: Date.now(), source: { kind: 'node', id: 'box-one', device: null },
      apps: [{ id: 'desk-tool', rev: 'r1', lage: { state: 'ok', line: 'Desk is fine' } }, { id: 'vault-app', rev: 'r1', lage: { state: 'ok', line: 'Vault is fine' } }]
    }, nodeToken);
    assert.equal(r.status, 422, r.text);
    assert.ok(r.text.includes('vault-app') && r.text.includes('lokal'), r.text);
    assert.equal(lageRow('desk-tool'), undefined);
    assert.equal(lageRow('vault-app'), undefined);
    const z = (await api('GET', '/api/zentrale/lage', undefined, appToken)).body;
    const desk = appOf(venture(z, 'beta'), 'desk-tool');
    assert.deepEqual([desk.state, desk.line], ['off', 'No status yet']);

    assert.equal((await api('POST', '/api/links', { name: 'Vault', kind: 'app', id: 'vault-app' }, appToken)).status, 400);
    assert.equal((await api('PUT', '/api/link/snapshot', { v: 1, apps: [] }, appToken)).status, 403);
    assert.equal((await api('GET', '/api/todos', undefined, linkToken)).status, 403);
  });

  await step('4 Lina says the Lage in one call', async () => {
    const plan = planCommand('Wie ist die Lage?', await loadWorld());
    assert.ok(plan, 'a fixed plan, not the model');
    assert.deepEqual(plan.calls, [{ name: 'lage', input: {} }]);
    const say = plan.done;
    assert.equal(typeof say, 'string');
    const pos = ['Alpha', 'Beta', 'Home'].map(n => say.indexOf(n));
    assert.ok(pos.every(p => p >= 0) && pos[0] < pos[1] && pos[1] < pos[2], say);
    assert.ok(say.includes('Solo'), say);
    assert.ok(say.includes('Alpha: 2 Punkte warten auf dich'), say);

    assert.equal(TOOLS.lage.risk, 'read');
    const out = await TOOLS.lage.run({});
    assert.equal(out.waiting, 2);
    assert.deepEqual(out.ventures.map(v => v.id), ['alpha', 'beta', 'home', 'solo']);
    const alpha = out.ventures[0];
    assert.equal(alpha.state, 'warn');
    assert.equal(alpha.worst.name, 'Shop App');
    assert.ok(alpha.asks.includes('Order 17 waits for a refund'), JSON.stringify(alpha.asks));
    assert.deepEqual(foreign, [], 'no model call');
  });

  await step('5 a source silent for 10 minutes shows as off with since', async () => {
    assert.ok(at, 'at of shop-app from step 2');
    const early = appOf(venture(zentraleLage(at + 9 * 60000), 'alpha'), 'shop-app');
    assert.equal(early.state, 'warn');
    const z = zentraleLage(at + 11 * 60000);
    const alpha = venture(z, 'alpha');
    const shop = appOf(alpha, 'shop-app');
    assert.equal(shop.state, 'off');
    assert.equal(shop.since, at);
    assert.equal(shop.line, '2 orders wait for a refund');
    assert.deepEqual([shop.cards, shop.events], [[], []]);
    assert.ok(!alpha.items.some(i => i.key === 'order-17'));
    assert.ok(!z.waiting.some(i => i.key === 'order-17'));
    assert.ok(alpha.line.includes('Shop App silent since '), alpha.line);
    assert.equal(appOf(alpha, 'shop-site').state, 'ok');
    assert.equal(JSON.parse(lageRow('shop-app').lage).state, 'warn', 'off is never stored');
  });

  await step('6 the counter: three asks on two days', async () => {
    const real = Date.now();
    const today = localDate(new Date(real));
    const yesterday = localDate(new Date(real - 86400000));
    t.mock.timers.enable({ apis: ['Date'], now: real - 86400000 });
    try {
      assert.equal((await api('GET', '/api/zentrale/lage?seen=1', undefined, appToken)).status, 200);
    } finally { t.mock.timers.reset(); }
    const r = await api('GET', '/api/zentrale/usage?days=7', undefined, appToken);
    assert.equal(r.status, 200, r.text);
    const days = r.body.days;
    assert.equal(days.length, 7);
    assert.deepEqual(days[6], { date: today, lage: 2, act: 0, open: 0 });
    assert.deepEqual(days[5], { date: yesterday, lage: 1, act: 0, open: 0 });
    for (const d of days.slice(0, 5)) assert.deepEqual([d.lage, d.act, d.open], [0, 0, 0], d.date);
  });

  assert.equal(steps, 6, 'all six steps ran');
  assert.deepEqual(foreign, [], 'no model call and no call to a computer');
});
