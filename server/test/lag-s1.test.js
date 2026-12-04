// LAG S1: the whole picture (GET /api/zentrale/lage), the per-day counter and the project list.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-lag-s1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-lag-s1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';

const { testRegistry } = await import('./fixtures/lag-registry.js');
let app, db, zr, clean, wb, hub, lage, usage, docs, time, token, T0;
const realFetch = globalThis.fetch;

async function api(method, path, body, tok = 'test-master-token') {
  const res = await app.fetch(new Request('http://test.local' + path, {
    method, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  }));
  const text = await res.text();
  return { status: res.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}

const putLink = (appId, device, state, line, at, over = {}) => {
  const l = clean.cleanLage({ state, line, at, ...over }, at).lage;
  db.run(`INSERT OR REPLACE INTO app_lage (app_id, device, source, link_id, rev, lage, at) VALUES (?, ?, 'link', 'dev_test', 'r1', ?, ?)`, appId, device, JSON.stringify(l), at);
};

before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  ({ app } = await import('../src/app.js'));
  zr = await import('../src/zentrale/registry.js');
  clean = await import('../src/zentrale/clean.js');
  wb = await import('../src/workbench/link.js');
  hub = await import('../src/hub/registry.js');
  lage = await import('../src/zentrale/lage.js');
  usage = await import('../src/zentrale/usage.js');
  docs = await import('../src/routes/docs.js');
  time = await import('../src/lib/time.js');
  zr.setRegistry(testRegistry());
  T0 = Date.now();

  // 1. a link: shop-app is ok, with a card and one ask
  db.run("INSERT INTO links (id, name, kind, source_id, seen_at, created_at) VALUES ('dev_test', 'Shop link', 'app', 'shop-app', ?, ?)", T0, T0);
  putLink('shop-app', '', 'ok', 'Orders flow', T0, {
    cards: [{ id: 'orders', title: 'Orders', rows: [{ label: 'Open', value: '3', percent: 30 }] }],
    items: [{ key: 'ship-1', rev: 'r1', title: 'Approve the refund', level: 'ask', options: [{ id: 'x', label: 'Yes' }], push: true }]
  });

  // 2. the Workbench picture
  const c = wb.pairWorkbench('Box Two');
  token = JSON.parse(Buffer.from(c.code.slice('aos1.'.length), 'base64url')).t;
  await wb.putSnapshot(c.id, {
    v: 1, machine: { id: 'box-two', platform: 'windows' }, orch: { configured: true, paused: false },
    hosts: [{ id: 'box-two', short: 'b2', total: 7, working: 3, lanes: [] }],
    plans: [{ id: 'P1', project: 'shop-app', title: 'Refunds', state: 'active', done: 1, total: 4 }],
    items: [{ key: 'orch-ask', rev: 'r1', kind: 'plan-approval', scope: 'orch', project: 'shop-app', title: 'Start the refunds plan', detail: 'd', level: 'ask', options: [{ id: 'go', label: 'Go', yes: true }] }]
  });

  // 3. a health check
  writeFileSync(join(process.env.DATA_DIR, 'hub-registry.json'), JSON.stringify({ projects: [], devices: [], pulledAt: T0, error: null,
    services: [{ id: 'shop-site', status: 'up', code: 200, ms: 120, checkedAt: T0 }] }));
  hub.resetRegistry();

  // the loopback app answers, everything else is 404
  globalThis.fetch = async url => (String(url) === 'http://127.0.0.1:4020/lage' ? new Response(JSON.stringify({ state: 'ok', line: 'Loop fine' })) : new Response('no', { status: 404 }));
  await (await import('../src/zentrale/sources.js')).refreshLoopback(T0, { force: true });
});

const venture = (r, id) => r.ventures.find(v => v.id === id);
const appOf = (v, id) => v.apps.find(a => a.id === id);

test('LAG S1 B1: GET /api/zentrale/lage sorts a link, the Workbench picture and a health check by venture, with state, line, apps, items, machines and waiting', async () => {
  const r = await api('GET', '/api/zentrale/lage');
  assert.equal(r.status, 200);
  const z = r.body;
  assert.deepEqual(Object.keys(z).sort(), ['at', 'machines', 'rev', 'ventures', 'waiting']);
  assert.equal(z.rev, 'lagtest00001');
  assert.deepEqual(z.ventures.map(v => v.id), ['alpha', 'beta', 'home', 'solo']);

  const alpha = venture(z, 'alpha');
  assert.equal(alpha.kind, 'apps');
  assert.equal(alpha.state, 'warn');
  assert.equal(alpha.line, '2 waiting for you, 1 plan running');
  assert.equal(alpha.running, 1);
  const shop = appOf(alpha, 'shop-app');
  assert.deepEqual([shop.source, shop.state, shop.cards.length], ['link', 'ok', 1]);
  const site = appOf(alpha, 'shop-site');
  assert.deepEqual([site.source, site.state, site.line], ['health', 'ok', 'Up, 120 ms']);
  assert.equal(alpha.items.length, 2);
  assert.ok(alpha.items.some(i => /^zli_[0-9a-f]{16}$/.test(i.id)));
  assert.ok(alpha.items.some(i => i.id.startsWith('wbk_')));
  for (const i of alpha.items) { assert.ok(!('options' in i)); assert.ok(!('push' in i)); assert.deepEqual(Object.keys(i).sort(), ['app', 'at', 'detail', 'href', 'id', 'key', 'kind', 'level', 'rev', 'title']); }

  const beta = venture(z, 'beta');
  assert.deepEqual([beta.state, beta.line, beta.since], ['off', 'No status yet', null]);
  const desk = appOf(beta, 'desk-tool');
  assert.deepEqual([desk.source, desk.state], ['link', 'off']);
  assert.deepEqual([appOf(beta, 'quiet-app').state, appOf(beta, 'quiet-app').line], ['none', 'No status source']);

  const home = venture(z, 'home');
  assert.equal(home.state, 'warn');
  assert.ok(home.line.startsWith('Plans and orch: '));
  const wbk = appOf(home, 'workbench');
  assert.deepEqual([wbk.state, wbk.line], ['ok', '3 of 7 lanes busy on 1 computer']);
  assert.deepEqual([appOf(home, 'loop-app').source, appOf(home, 'loop-app').state], ['loopback', 'ok']);
  assert.equal(appOf(home, 'ops-bot').state, 'off');
  const vault = appOf(home, 'vault-app');
  assert.deepEqual([vault.state, vault.line, vault.source], ['none', 'Stays on its computer', null]);

  const solo = venture(z, 'solo');
  assert.deepEqual([solo.kind, solo.state, solo.line], ['own-tasks', 'none', 'Nothing marked for Solo yet']);

  assert.equal(z.waiting.length, 2);
  assert.ok(z.waiting.every(i => i.venture === 'alpha' && i.level === 'ask'));

  const m = Object.fromEntries(z.machines.map(x => [x.id, x]));
  assert.deepEqual(Object.keys(m).sort(), ['box-one', 'box-two', 'srv-main']);
  assert.deepEqual([m['box-one'].via, m['box-one'].online], [null, false]);
  assert.deepEqual([m['box-two'].via, m['box-two'].online], ['workbench', true]);
  assert.equal(m['srv-main'].via, 'self');

  db.run("INSERT INTO links (id, name, kind, source_id, seen_at, created_at) VALUES ('dev_node1', 'Node', 'node', 'box-one', ?, ?)", Date.now(), Date.now());
  const again = (await api('GET', '/api/zentrale/lage')).body;
  assert.equal(again.machines.find(x => x.id === 'box-one').via, 'node');
  db.run("DELETE FROM links WHERE id = 'dev_node1'");

  assert.ok(!r.text.includes(token));
  assert.ok(!r.text.includes('aos1.'));
  assert.ok(!r.text.includes('token_hash'));
  assert.equal((await api('GET', '/api/zentrale/lage', undefined, null)).status, 401);
});

const SOLO_TITLES = ['Zebra ledger', 'Quartz review', 'Mango audit', 'Plum errand', 'Fig report', 'Kiwi standup', 'Pear sync'];

test('LAG S1 B2: GET /api/zentrale/lage shows a source that was silent for 10 minutes as off with since, never shows a lokal app, and gives own-tasks as numbers only', async () => {
  const late = T0 + 11 * 60000;
  const z = lage.zentraleLage(late);
  const alpha = venture(z, 'alpha');
  const shop = appOf(alpha, 'shop-app');
  assert.deepEqual([shop.state, shop.since, shop.line, shop.cards], ['off', T0, 'Orders flow', []]);
  assert.equal(appOf(venture(z, 'home'), 'workbench').state, 'off');
  assert.equal(appOf(venture(z, 'home'), 'plans').state, 'off');
  assert.equal(appOf(alpha, 'shop-site').state, 'ok');
  assert.equal(alpha.state, 'ok');
  assert.deepEqual([alpha.items.length, alpha.running], [0, 0]);
  assert.equal(alpha.line, `Shop App silent since ${time.localTime(new Date(T0))}`);
  assert.deepEqual(z.waiting, []);

  // two computers for one app
  const now = Date.now();
  const desk = n => appOf(venture(lage.zentraleLage(now), 'beta'), 'desk-tool');
  putLink('desk-tool', 'box-one', 'ok', 'One is fine', now - 1000);
  putLink('desk-tool', 'box-two', 'bad', 'Two is broken', now - 2000);
  assert.deepEqual([desk().state, desk().device, desk().line], ['bad', 'box-two', 'Two is broken']);
  putLink('desk-tool', 'box-two', 'bad', 'Two is broken', now - 11 * 60000);
  assert.deepEqual([desk().state, desk().device], ['ok', 'box-one']);
  putLink('desk-tool', 'box-one', 'ok', 'One is fine', now - 12 * 60000);
  assert.deepEqual([desk().state, desk().since], ['off', now - 11 * 60000]);

  // a lokal app and an unknown one
  putLink('vault-app', '', 'ok', 'Secret', now, { cards: [{ id: 'c', title: 'C', rows: [] }] });
  putLink('ghost-app', '', 'ok', 'Ghost', now);
  const g = await api('GET', '/api/zentrale/lage');
  const vault = appOf(venture(g.body, 'home'), 'vault-app');
  assert.deepEqual([vault.state, vault.cards, vault.line], ['none', [], 'Stays on its computer']);
  assert.ok(!g.text.includes('ghost-app'));
  assert.ok(!g.text.includes('Secret'));

  // own-tasks
  docs.writeDoc('taskGroups', [{ id: 'grp-solo', name: 'Solo' }, { id: 'grp-other', name: 'Other' }]);
  const todo = (id, title, over = {}) => db.run(`INSERT INTO todos (id, title, done, due, project, task_group, created_at, updated_at, deleted, rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1)`,
    id, title, over.done || 0, over.due || null, over.project || null, over.group || null, now, now);
  const yesterday = time.addDays(time.localDate(new Date(now)), -1);
  todo('t1', SOLO_TITLES[0], { group: 'grp-solo', due: yesterday });
  todo('t2', SOLO_TITLES[1], { group: 'grp-solo' });
  todo('t3', SOLO_TITLES[2], { group: 'grp-solo' });
  todo('t4', SOLO_TITLES[3], { project: 'solo' });
  todo('t5', SOLO_TITLES[4], { group: 'grp-solo', done: 1 });
  todo('t6', SOLO_TITLES[5], { group: 'grp-other' });
  const today = time.localDate(new Date(now));
  const monday = time.addDays(today, -['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(time.localWeekday(new Date(now))));
  const event = (id, title, calendar, start, minutes, allDay = 0) => db.run(
    `INSERT INTO calendar_events (id, connection_id, kind, calendar, title, start, end, all_day, updated_at) VALUES (?, 'c1', 'event', ?, ?, ?, ?, ?, ?)`,
    id, calendar, title, allDay ? monday : start.toISOString(), allDay ? monday : new Date(start.getTime() + minutes * 60000).toISOString(), allDay, now);
  event('e1', SOLO_TITLES[5], 'solo', time.zonedInstant(monday, '10:00'), 90);
  event('e2', SOLO_TITLES[6], 'solo', time.zonedInstant(monday, '14:00'), 130);
  event('e3', 'Whole day thing', 'solo', null, 0, 1);
  event('e4', 'Elsewhere thing', 'Other', time.zonedInstant(monday, '16:00'), 60);
  event('e5', 'Last week thing', 'solo', time.zonedInstant(time.addDays(monday, -7), '10:00'), 60);

  const r = await api('GET', '/api/zentrale/lage');
  const solo = venture(r.body, 'solo');
  assert.deepEqual([solo.tasks, solo.overdue, solo.hours, solo.state, solo.line, solo.since], [4, 1, 3.5, 'warn', '4 open tasks, 3.5 h on the calendar this week', null]);
  assert.deepEqual([solo.apps, solo.items, solo.running], [[], [], 0]);
  assert.deepEqual(Object.keys(lage.ownTasks({ id: 'solo', name: 'Solo' }, now)).sort(), ['hours', 'overdue', 'tasks']);
  const brief = JSON.stringify(lage.lageBrief(now));
  for (const t of [...SOLO_TITLES, 'Whole day thing', 'Elsewhere thing', 'Last week thing']) {
    assert.ok(!r.text.includes(t), t);
    assert.ok(!brief.includes(t), t);
  }
  const b = lage.lageBrief(now);
  assert.equal(b.ventures.length, 4);
  assert.equal(b.ventures.find(v => v.id === 'solo').tasks, 4);
  for (const v of b.ventures.filter(x => x.id !== 'solo')) { assert.ok(!('tasks' in v)); assert.ok(v.asks.length <= 3); }
  assert.ok(!brief.includes('cards') && !brief.includes('href') && !brief.includes('detail'));
});

test('LAG S1 B3: GET /api/zentrale/usage?days=7 gives the counts of three views on two days, and GET /api/zentrale/projects lists the registry\'s projects', async () => {
  const today = time.localDate(new Date());
  const yesterday = time.addDays(today, -1);
  const noon = time.zonedInstant(yesterday, '12:00').getTime();
  usage.countUsage('lage', noon);
  usage.countUsage('lage', noon);
  await api('GET', '/api/zentrale/lage?seen=1');
  await api('GET', '/api/zentrale/lage');
  await api('GET', '/api/zentrale/lage?seen=0');
  const u = (await api('GET', '/api/zentrale/usage?days=7')).body.days;
  assert.equal(u.length, 7);
  assert.deepEqual(u.map(d => d.date), Array.from({ length: 7 }, (_, i) => time.addDays(today, i - 6)));
  assert.equal(u[6].date, today);
  assert.equal(u[6].lage, 1);
  assert.equal(u[5].lage, 2);
  assert.ok(u.slice(0, 5).every(d => d.lage === 0));
  assert.ok(u.every(d => d.act === 0 && d.open === 0));
  assert.equal((await api('GET', '/api/zentrale/usage')).body.days.length, 7);
  assert.equal((await api('GET', '/api/zentrale/usage?days=1')).body.days.length, 1);
  for (const d of ['0', '91', 'x']) assert.equal((await api('GET', '/api/zentrale/usage?days=' + d)).status, 400, d);
  assert.throws(() => usage.countUsage('nope'), /usage: unknown kind/);

  const p = (await api('GET', '/api/zentrale/projects')).body;
  assert.equal(p.rev, 'lagtest00001');
  assert.equal(p.projects.length, 9);
  assert.deepEqual(p.projects.map(x => x.id), testRegistry().apps.map(a => a.id));
  assert.deepEqual(p.projects.find(x => x.id === 'shop-site'), { id: 'shop-site', name: 'Shop Site', venture: 'alpha', folder: 'shop_site' });
  assert.equal(p.projects.find(x => x.id === 'desk-tool').folder, null);
  assert.equal(p.ventures.length, 4);
  assert.ok(p.ventures.every(v => Object.keys(v).sort().join() === 'id,name'));
  for (const path of ['/api/zentrale/usage', '/api/zentrale/projects']) assert.equal((await api('GET', path, undefined, null)).status, 401);
  globalThis.fetch = realFetch;
});
