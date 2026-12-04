// BEF C1: the queue of commands: fetched at most once, with deadlines, and written to the log.
// Run: node --experimental-sqlite --test server/test/bef-c1.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-bef-c1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-bef-c1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';

const { befRegistry, pairLink, fakeLink } = await import('./fixtures/bef-registry.js');

const fetched = [];
globalThis.fetch = async url => { fetched.push(String(url)); throw new Error('no network in tests: ' + url); };

let app, db, cmds, audit, auth, one, two, shop, rows, oneT, twoT, shopT;
const MIN = 60000;
const cmd = over => ({ app: 'desk-tool', kind: 'action', name: 'sync', args: { mode: 'fast' }, rev: 'beftest00001', by: 'kevin', risk: 'internal',
  target: 'node', device: 'box-one', status: 'ready', ...over });
const row = id => db.get('SELECT * FROM commands WHERE id = ?', id);
const auditOf = id => audit.listAudit({ limit: 200 }).filter(l => l.ref === id);
const feedOf = id => db.all('SELECT * FROM lina_feed WHERE ref = ?', 'zc:' + id);
const raw = async (method, path, token, body) => {
  const res = await app.request(path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : body });
  return { status: res.status, body: await res.json().catch(() => null) };
};

before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  ({ app } = await import('../src/app.js'));
  (await import('../src/zentrale/registry.js')).setRegistry(befRegistry());
  cmds = await import('../src/zentrale/commands.js');
  audit = await import('../src/zentrale/audit.js');
  auth = await import('../src/auth.js');
  const a = await pairLink(app, { name: 'Box One', kind: 'node', id: 'box-one' });
  const b = await pairLink(app, { name: 'Box Two', kind: 'node', id: 'box-two' });
  const c = await pairLink(app, { name: 'Shop', kind: 'app', id: 'shop-app' });
  oneT = a.token; twoT = b.token; shopT = c.token;
  one = fakeLink(app, a.token); two = fakeLink(app, b.token); shop = fakeLink(app, c.token);
  rows = { one: a.id, two: b.id, shop: c.id };
});
after(() => assert.deepEqual(fetched, []));

const clear = () => db.run('DELETE FROM commands');

test('BEF C1 B1: GET /api/link/commands hands a ready command to its own link exactly once, and POST /api/link/commands/:id stores the result and writes the audit', async () => {
  clear();
  const loose = auth.pairDevice({ name: 'Loose', platform: 'link', scope: 'link' });
  for (const [m, p] of [['GET', '/api/link/commands'], ['POST', '/api/link/commands/cmd_x']]) {
    assert.equal((await raw(m, p, null, '{}')).status, 401);
    assert.deepEqual(await raw(m, p, 'test-master-token', '{}'), { status: 403, body: { error: 'Use a link token' } });
    assert.deepEqual(await raw(m, p, loose.token, '{}'), { status: 404, body: { error: 'Not a paired source' } });
  }

  const made = cmds.createCommand(cmd());
  assert.match(made.id, /^cmd_[0-9a-f]{24}$/);
  assert.equal(made.status, 'ready');
  assert.deepEqual((await two.poll()).body, { commands: [] });
  assert.deepEqual((await shop.poll()).body, { commands: [] });
  const got = await one.poll();
  assert.equal(got.status, 200);
  assert.deepEqual(got.body.commands, [{ id: made.id, app: 'desk-tool', kind: 'action', name: 'sync', args: { mode: 'fast' }, rev: 'beftest00001', by: 'kevin' }]);
  const r = row(made.id);
  assert.equal(r.status, 'sent'); assert.ok(r.sent_at); assert.equal(r.sent_to, rows.one);
  assert.ok(db.get('SELECT seen_at FROM links WHERE id = ?', rows.one).seen_at);
  assert.deepEqual((await one.poll()).body.commands, []);

  const forShop = cmds.createCommand(cmd({ app: 'shop-app', name: 'publish', args: {}, risk: 'outward', by: 'hermes', target: 'app', device: '' }));
  const forOne = cmds.createCommand(cmd({ kind: 'open', name: 'panel', args: {}, risk: 'read' }));
  cmds.createCommand(cmd({ app: 'loop-app', name: 'status', args: {}, risk: 'read', target: 'hermes', device: 'srv-main' }));
  assert.deepEqual((await two.poll()).body.commands, []);
  assert.deepEqual((await shop.poll()).body.commands.map(c => c.id), [forShop.id]);
  const o = (await one.poll()).body.commands;
  assert.deepEqual(o.map(c => c.id), [forOne.id]); assert.equal(o[0].kind, 'open');

  const w = cmds.createCommand(cmd({ status: 'waiting' }));
  assert.deepEqual((await one.poll()).body.commands, []);
  assert.equal(cmds.setReady(w.id, { by: 'dev_test', how: 'typed' }), true);
  assert.equal(cmds.setReady(w.id, { by: 'dev_test', how: 'typed' }), false);
  assert.deepEqual((await one.poll()).body.commands.map(c => c.id), [w.id]);
  assert.deepEqual((await one.poll()).body.commands, []);
  const wr = row(w.id);
  assert.equal(wr.decided_by, 'dev_test'); assert.equal(wr.decided_how, 'typed'); assert.ok(wr.decided_at);
  const n = cmds.createCommand(cmd({ status: 'waiting' }));
  assert.equal(cmds.setRejected(n.id, { by: 'dev_test', how: 'word' }), true);
  assert.equal(row(n.id).status, 'rejected');
  assert.deepEqual((await one.poll()).body.commands, []);

  clear();
  const t0 = Date.now() - 5000;
  const twelve = Array.from({ length: 12 }, (_, i) => cmds.createCommand(cmd(), t0 + i).id);
  assert.deepEqual((await one.poll()).body.commands.map(c => c.id), twelve.slice(0, 10));
  assert.deepEqual((await one.poll()).body.commands.map(c => c.id), twelve.slice(10));

  clear();
  const a = cmds.createCommand(cmd()), b = cmds.createCommand(cmd({ app: 'shop-app', name: 'publish', args: {}, risk: 'outward', by: 'hermes', target: 'app', device: '' }));
  const pending = cmds.createCommand(cmd());
  await one.poll(); await shop.poll();
  const idle = cmds.createCommand(cmd(), Date.now());
  assert.equal(row(pending.id).status, 'sent');
  assert.deepEqual(await two.result(a.id, true, 'x'), { status: 404, body: { error: 'No such command' } });
  assert.equal((await one.result('cmd_' + '0'.repeat(24), true, 'x')).status, 404);
  assert.deepEqual(await one.result(idle.id, true, 'x'), { status: 404, body: { error: 'No such command' } });
  for (const bad of [await one.result(a.id, 'yes', 'x'), await raw('POST', '/api/link/commands/' + a.id, oneT, JSON.stringify({ ok: true })),
    await one.result(a.id, true, 'm'.repeat(501))]) { assert.equal(bad.status, 400); assert.match(bad.body.error, /^result: /); }
  assert.equal((await raw('POST', '/api/link/commands/' + a.id, oneT, 'not json')).status, 400);
  assert.equal((await raw('POST', '/api/link/commands/' + a.id, oneT, JSON.stringify({ ok: true, message: 'x'.repeat(9000) }))).status, 413);
  assert.equal(row(a.id).status, 'sent');
  assert.deepEqual(await one.result(a.id, true, 'Synced\n 12   files'), { status: 200, body: { ok: true } });
  const done = row(a.id);
  assert.equal(done.status, 'done'); assert.equal(done.ok, 1); assert.equal(done.message, 'Synced 12 files'); assert.ok(done.finished_at);
  assert.deepEqual(await one.result(a.id, true, 'x'), { status: 409, body: { error: 'Command is done' } });
  assert.equal((await shop.result(b.id, false, 'Shop is closed')).status, 200);
  assert.equal(row(b.id).status, 'failed'); assert.equal(row(b.id).ok, 0);

  assert.equal(auditOf(made.id).length, 0);
  const la = auditOf(a.id), lb = auditOf(b.id);
  assert.equal(la.length, 1); assert.equal(lb.length, 1);
  assert.equal(la[0].kind, 'result'); assert.equal(la[0].outcome, 'done'); assert.equal(la[0].caller, 'kevin');
  assert.equal(la[0].app, 'desk-tool'); assert.equal(la[0].name, 'sync'); assert.equal(la[0].risk, 'internal'); assert.equal(la[0].device, 'box-one');
  assert.deepEqual(la[0].args, { mode: 'fast' });
  assert.equal(lb[0].outcome, 'failed'); assert.equal(lb[0].caller, 'hermes'); assert.equal(lb[0].device, null);
  const fa = feedOf(a.id), fb = feedOf(b.id);
  assert.equal(fa.length, 1); assert.equal(fb.length, 1);
  for (const f of [...fa, ...fb]) { assert.equal(f.source, 'zentrale'); assert.equal(f.kind, 'command'); assert.equal(f.url, '#/needs'); assert.ok(!f.body); }
  assert.equal(fa[0].title, 'Desk Tool · Sync: done'); assert.equal(fa[0].level, 'good');
  assert.equal(fb[0].title, 'Shop App · Publish: failed'); assert.equal(fb[0].level, 'warn');
});

test('BEF C1 B2: a command not fetched for 10 minutes expires, one without a result for 3 minutes is unknown, and neither is handed out again', async () => {
  clear();
  assert.equal(cmds.EXPIRE_MS, 600000); assert.equal(cmds.UNKNOWN_MS, 180000); assert.equal(cmds.WAIT_MS, 3600000);
  const young = cmds.createCommand(cmd(), Date.now() - 9 * MIN);
  const old = cmds.createCommand(cmd(), Date.now() - 11 * MIN);
  assert.deepEqual((await one.poll()).body.commands.map(c => c.id), [young.id]);
  assert.equal(row(old.id).status, 'expired'); assert.equal(row(old.id).sent_at, null);

  const sentCmd = cmds.createCommand(cmd());
  await one.poll();
  const t = row(sentCmd.id).sent_at;
  assert.equal(cmds.sweep(t + 2 * MIN), 0);
  assert.equal(row(sentCmd.id).status, 'sent');
  const swept = cmds.sweep(t + 4 * MIN);
  assert.ok(swept >= 1);
  assert.equal(row(sentCmd.id).status, 'unknown');
  assert.deepEqual(await one.result(sentCmd.id, true, 'late'), { status: 409, body: { error: 'Command is unknown' } });
  assert.deepEqual((await one.poll()).body.commands, []);

  const t0 = Date.now();
  const w = cmds.createCommand(cmd({ status: 'waiting', risk: 'outward', name: 'send', args: { note: 'Hi' } }), t0);
  assert.equal(cmds.sweep(t0 + 59 * MIN) >= 0, true);
  assert.equal(row(w.id).status, 'waiting');
  cmds.sweep(t0 + 61 * MIN);
  assert.equal(row(w.id).status, 'expired');
  assert.equal(cmds.setReady(w.id, { by: 'dev_test', how: 'typed' }), false);
  assert.deepEqual((await one.poll()).body.commands.map(c => c.id).includes(w.id), false);

  for (const [id, outcome, title] of [[old.id, 'expired', 'Desk Tool · Sync: expired'], [sentCmd.id, 'unknown', 'Desk Tool · Sync: no answer'], [w.id, 'expired', 'Desk Tool · Send note: expired']]) {
    const lines = auditOf(id).filter(l => l.kind === 'expire');
    assert.equal(lines.length, 1, id); assert.equal(lines[0].outcome, outcome);
    const f = feedOf(id);
    assert.equal(f.length, 1); assert.equal(f[0].level, 'warn'); assert.equal(f[0].title, title);
  }
  const before = db.get('SELECT COUNT(*) AS n FROM audit').n, feeds = db.get('SELECT COUNT(*) AS n FROM lina_feed').n;
  assert.equal(cmds.sweep(t0 + 61 * MIN), 0);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM audit').n, before); assert.equal(db.get('SELECT COUNT(*) AS n FROM lina_feed').n, feeds);

  clear();
  assert.deepEqual((await two.poll(0)).body, { commands: [] });
  const p = one.poll(5);
  await new Promise(r => setTimeout(r, 20));
  const made = cmds.createCommand(cmd());
  const res = await p;
  assert.deepEqual(res.body.commands.map(c => c.id), [made.id]);
  const w2 = cmds.createCommand(cmd({ status: 'waiting' }));
  const p2 = one.poll(5);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(cmds.setReady(w2.id, { by: 'dev_test', how: 'typed' }), true);
  assert.deepEqual((await p2).body.commands.map(c => c.id), [w2.id]);
  const m3 = cmds.createCommand(cmd());
  const t1 = Date.now();
  assert.deepEqual((await raw('GET', '/api/link/commands', oneT)).body.commands.map(c => c.id), [m3.id]);
  assert.ok(Date.now() - t1 < 2000);
});

// Pieces, so that no value in this file looks like a token.
const piece = (...p) => p.join('');

test('BEF C1 B3: the audit never stores a token or a secret-looking argument, and a private app\'s result text stays out of it', async () => {
  clear();
  const { looksSecret, cleanArgs, writeAudit, listAudit } = audit;
  for (const k of ['token', 'client_secret', 'password', 'api_key', 'apiKey', 'Authorization', 'cookie']) assert.equal(looksSecret(k, 'x'), true, k);
  for (const v of [piece('aos1', '.', 'example'), piece('sk', '-', 'example'), piece('ghp', '_', 'example'), piece('gho', '_', 'example'), piece('xoxb', '-', 'example'),
    piece('Bearer', ' ', 'example'), 'A'.repeat(32)]) assert.equal(looksSecret('note', v), true, v);
  for (const [k, v] of [['note', 'Call the plumber'], ['mode', 'fast'], ['count', 12], ['note', 'A'.repeat(31)], ['note', 'a'.repeat(20) + ' ' + 'b'.repeat(19)]]) assert.equal(looksSecret(k, v), false, String(v));
  const cleaned = cleanArgs({ note: 'word '.repeat(40), token: 'abc', key: piece('sk', '-', 'example'), count: 3, on: true });
  assert.equal(cleaned.note.length, 80); assert.equal(cleaned.token, '[redacted]'); assert.equal(cleaned.key, '[redacted]');
  assert.equal(cleaned.count, 3); assert.equal(cleaned.on, true);
  assert.deepEqual(cleanArgs(null), {});

  assert.throws(() => writeAudit({ kind: 'nope', caller: 'kevin', outcome: 'done' }), /writeAudit: bad kind/);
  assert.throws(() => writeAudit({ kind: 'act', caller: 'kevin', outcome: 'nope' }), /writeAudit: bad outcome/);
  assert.throws(() => writeAudit({ kind: 'act', outcome: 'done' }), /writeAudit: bad caller/);
  const wid = writeAudit({ kind: 'act', caller: 'kevin', outcome: 'sent', args: { note: piece('Bearer', ' ', 'example'), password: 'hunter' } });
  assert.equal(db.get('SELECT args FROM audit WHERE id = ?', wid).args, JSON.stringify({ note: '[redacted]', password: '[redacted]' }));

  // The text of a result: private, open, lokal.
  const run = async (over, link, text) => {
    const c = cmds.createCommand(cmd(over));
    await (link === shop ? shop : one).poll();
    assert.equal((await (link === shop ? shop : one).result(c.id, true, text)).status, 200);
    return c.id;
  };
  const priv = await run({}, one, 'Invoice 4411 sent');
  assert.equal(row(priv).message, 'Invoice 4411 sent'); assert.equal(auditOf(priv)[0].message, null);
  const open = await run({ app: 'shop-app', name: 'publish', args: {}, risk: 'outward', by: 'hermes', target: 'app', device: '' }, shop, 'z'.repeat(150) + ' ' + 'y'.repeat(149));
  assert.equal(row(open).message.length, 300); assert.equal(auditOf(open)[0].message.length, 200);
  const vault = await run({ app: 'vault-app', kind: 'open', name: 'vault', args: {}, risk: 'read' }, one, 'Balance moved');
  assert.equal(row(vault).message, null); assert.equal(auditOf(vault)[0].message, null);
  for (const t of ['commands', 'audit', 'lina_feed']) assert.ok(!JSON.stringify(db.all(`SELECT * FROM ${t}`)).includes('Balance'), t);
  for (const id of [priv, open, vault]) for (const f of feedOf(id)) { assert.equal(f.body, ''); assert.ok(!f.title.includes('Invoice')); }

  const sec = await run({ args: { note: piece('aos1', '.', 'example') } }, one, 'ok');
  assert.deepEqual(auditOf(sec)[0].args, { note: '[redacted]' });
  const all = JSON.stringify(listAudit({ limit: 200 }));
  for (const t of [oneT, twoT, shopT, 'test-master-token', 'aos1.']) assert.ok(!all.includes(t), 'token in audit');

  const two2 = listAudit({ limit: 2 });
  assert.equal(two2.length, 2);
  for (const l of two2) assert.deepEqual(Object.keys(l).sort(), ['app', 'args', 'at', 'caller', 'device', 'how', 'id', 'kind', 'message', 'name', 'outcome', 'reason', 'ref', 'risk'].sort());
  assert.ok(two2[0].id > two2[1].id);
  assert.ok(listAudit({ before: two2[0].id }).every(l => l.id < two2[0].id));
  assert.ok(listAudit({ limit: 999 }).length <= 200);
  assert.deepEqual(Object.keys(audit).sort(), ['cleanArgs', 'listAudit', 'looksSecret', 'writeAudit']);
});

test('a command that went to Hermes ends with its task', async () => {
  clear();
  const { createTask } = await import('../src/routes/tasks.js');
  const hermes = over => cmds.createCommand(cmd({ app: 'loop-app', name: 'status', args: {}, risk: 'read', target: 'hermes', device: 'srv-main', ...over }));
  const a = hermes(), b = hermes();
  const task = async () => (await createTask({ kind: 'server-op', title: 'Status', params: { verb: 'status', args: [] } }, 'zentrale')).id;
  const ta = await task(), tb = await task();
  assert.equal(cmds.markSent(a.id, { taskId: ta }), true);
  assert.equal(cmds.markSent(b.id, { taskId: tb }), true);
  const node = cmds.createCommand(cmd());
  assert.equal(cmds.markSent(node.id, { taskId: ta }), false);
  cmds.sweep(Date.now() + 4 * MIN);
  assert.equal(row(a.id).status, 'sent');
  db.run("UPDATE agent_tasks SET status = 'done', result = 'All up' WHERE id = ?", ta);
  db.run("UPDATE agent_tasks SET status = 'cancelled' WHERE id = ?", tb);
  cmds.sweep(Date.now() + 4 * MIN);
  assert.equal(row(a.id).status, 'done'); assert.equal(row(a.id).message, 'All up');
  assert.equal(row(b.id).status, 'failed');
  for (const id of [a.id, b.id]) assert.equal(auditOf(id).filter(l => l.kind === 'result').length, 1);
});
