// BEF A1: act and open with all the checks.
// Run: node --experimental-sqlite --test server/test/bef-a1.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-bef-a1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-bef-a1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';

const { befRegistry, pairLink, fakeLink } = await import('./fixtures/bef-registry.js');

const fetched = [];
globalThis.fetch = async url => { fetched.push(String(url)); throw new Error('no network in tests: ' + url); };

let app, db, reg, cmds, audit, actMod, auth, tasks, phone, ops;
const rowsOf = () => db.all('SELECT * FROM commands ORDER BY created_at, rowid');
const post = async (path, body, token = phone.token) => {
  const res = await app.request(path, { method: 'POST', headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const usage = async () => {
  const res = await app.request('/api/zentrale/usage?days=1', { headers: { Authorization: 'Bearer ' + phone.token } });
  const b = await res.json();
  const d = b.days[b.days.length - 1];
  return { act: d.act, open: d.open };
};
const ping = () => post('/api/zentrale/act', { app: 'desk-tool', action: 'ping' });
const link = async (name, id, kind = 'node') => { const l = await pairLink(app, { name, kind, id }); return { ...l, ...fakeLink(app, l.token) }; };

before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  ({ app } = await import('../src/app.js'));
  reg = await import('../src/zentrale/registry.js');
  cmds = await import('../src/zentrale/commands.js');
  audit = await import('../src/zentrale/audit.js');
  actMod = await import('../src/zentrale/act.js');
  auth = await import('../src/auth.js');
  tasks = await import('../src/routes/tasks.js');
  phone = auth.pairDevice({ name: 'Phone', platform: 'android' });
  ops = auth.pairDevice({ name: 'Ops Box', platform: 'linux', scope: 'ops' });
});
after(() => assert.deepEqual(fetched, []));

const fresh = () => {
  for (const t of ['commands', 'audit', 'links', 'zentrale_usage', 'agent_tasks', 'approvals']) db.run(`DELETE FROM ${t}`);
  db.run("DELETE FROM devices WHERE scope = 'link'");
  reg.setRegistry(befRegistry());
};
const copy = fn => { const r = befRegistry(); fn(r); reg.setRegistry(r); return r; };
const act = (o, now) => actMod.act({ caller: 'kevin', ...o }, now);

test('BEF A1 B1: POST /api/zentrale/act queues a read and an internal action exactly once, counts it and writes one audit line', async () => {
  fresh();
  const one = await link('Box One', 'box-one'); const two = await link('Box Two', 'box-two');
  assert.deepEqual((await one.poll()).body.commands, []);
  assert.deepEqual(await usage(), { act: 0, open: 0 });
  const a = await ping();
  assert.equal(a.status, 200);
  assert.deepEqual(a.body, { status: 'sent', command: a.body.command, approval: null, reason: null, risk: 'read', device: 'box-one', online: true, task: null });
  assert.match(a.body.command, /^cmd_[0-9a-f]{24}$/);
  assert.deepEqual(await usage(), { act: 1, open: 0 });
  const b = await post('/api/zentrale/act', { app: 'desk-tool', action: 'sync', args: { mode: 'fast' }, caller: 'lina' }, 'test-master-token');
  assert.equal(b.status, 200); assert.equal(b.body.risk, 'internal');
  assert.deepEqual(await usage(), { act: 2, open: 0 });

  const rows = rowsOf();
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.equal(r.status, 'ready'); assert.equal(r.kind, 'action'); assert.equal(r.target, 'node'); assert.equal(r.device, 'box-one');
    assert.equal(r.by, 'kevin'); assert.equal(r.rev, reg.appOf('desk-tool').rev); assert.ok(r.ready_at);
  }
  assert.equal(rows[1].args, '{"mode":"fast"}');
  const got = (await one.poll()).body.commands;
  assert.deepEqual(got.map(c => c.id), [a.body.command, b.body.command]);
  for (const c of got) assert.deepEqual(Object.keys(c).sort(), ['app', 'args', 'by', 'id', 'kind', 'name', 'rev']);
  assert.deepEqual((await one.poll()).body.commands, []);
  assert.deepEqual((await two.poll()).body.commands, []);

  const lines = audit.listAudit({ limit: 10 }).reverse();
  assert.equal(lines.length, 2);
  lines.forEach((l, i) => {
    assert.equal(l.kind, 'act'); assert.equal(l.caller, 'kevin'); assert.equal(l.how, null); assert.equal(l.outcome, 'sent');
    assert.equal(l.reason, null); assert.equal(l.device, 'box-one'); assert.equal(l.ref, rows[i].id); assert.equal(l.message, null);
  });
  assert.equal(lines[1].risk, 'internal'); assert.deepEqual(lines[1].args, { mode: 'fast' });
  assert.equal(db.all('SELECT * FROM agent_tasks').length, 0);
  assert.deepEqual(Object.keys(actMod).sort(), ['act', 'dispatch', 'openView']);
});

test('BEF A1 B2: an outward action waits, a critical one over a link is refused at once, and every check answers in the agreed order with its status and reason', async () => {
  fresh();
  const check = async (fn, code, reason, extra = {}) => {
    const c0 = rowsOf().length, u0 = await usage(), a0 = audit.listAudit({ limit: 200 }).length;
    const res = await fn();
    assert.equal(res.status, code); assert.equal(res.body.status, 'refused');
    assert.equal(res.body.reason, reason); assert.equal(res.body.error, reason);
    assert.equal(res.body.command, null); assert.equal(res.body.approval, null); assert.equal(res.body.task, null);
    for (const [k, v] of Object.entries(extra)) assert.equal(res.body[k], v, k);
    assert.equal(rowsOf().length, c0); assert.deepEqual(await usage(), u0);
    const lines = audit.listAudit({ limit: 200 });
    assert.equal(lines.length, a0 + 1);
    assert.equal(lines[0].kind, 'act'); assert.equal(lines[0].outcome, 'refused'); assert.equal(lines[0].reason, reason); assert.equal(lines[0].ref, null);
    return res;
  };
  const no = (body, code, reason, extra) => check(() => post('/api/zentrale/act', body), code, reason, extra);
  const sync = { app: 'desk-tool', action: 'sync', args: { mode: 'fast' } };

  for (const p of ['/api/zentrale/act', '/api/zentrale/open']) {
    assert.equal((await post(p, {}, null)).status, 401);
    // from BEF-R1 on the refusal of hermes is logged, so the log is not checked here
    assert.equal((await post(p, p.endsWith('act') ? sync : { app: 'vault-app', view: 'vault' }, ops.token)).status, 403);
  }
  assert.equal(rowsOf().length, 0);

  // step 1: no line in the log
  const n1 = audit.listAudit().length;
  for (const body of ['{}', '[]', 'not json', { app: 'Desk', action: 'ping' }, { app: 'desk-tool', action: '' }, { app: 'desk-tool', action: 'ping', args: [] },
    { app: 'desk-tool', action: 'ping', args: { a: null } }, { app: 'desk-tool', action: 'ping', args: { a: { b: 1 } } },
    { app: 'desk-tool', action: 'ping', args: Object.fromEntries(Array.from({ length: 21 }, (_, i) => ['k' + i, 1])) },
    { app: 'desk-tool', action: 'ping', args: { a: 'x'.repeat(501) } }, { app: 'desk-tool', action: 'ping', device: 5 },
    { app: 'desk-tool', action: 'ping', device: 'd'.repeat(61) }]) {
    const r = await post('/api/zentrale/act', body);
    assert.deepEqual([r.status, r.body.status, r.body.reason], [400, 'refused', 'malformed request'], JSON.stringify(body));
  }
  assert.equal(audit.listAudit().length, n1);
  assert.deepEqual(await post('/api/zentrale/act', 'x'.repeat(17000)), { status: 413, body: { error: 'Too large' } });

  // step 2
  rmSync(join(process.env.DATA_DIR, 'zentrale-registry.json'), { force: true });
  reg.resetZentraleRegistry();
  assert.equal(reg.zentraleRegistry().rev, null);
  await check(ping, 503, 'registry not loaded', { risk: null });
  reg.setRegistry(befRegistry());

  // steps 3 to 5
  await no({ app: 'nope-app', action: 'ping' }, 404, 'unknown app');
  await no({ app: 'desk-tool', action: 'nope' }, 404, 'unknown action');
  await no({ app: 'vault-app', action: 'nope' }, 404, 'unknown action');
  await no({ app: 'vault-app', action: 'peek' }, 422, 'lokal apps only open views', { risk: 'read' });

  // step 6
  for (const caller of ['hermes', 'orch']) {
    const res = await actMod.act({ caller, app: 'desk-tool', action: 'sync', args: {} });
    assert.equal(res.status, 'refused'); assert.equal(res.reason, 'no grant'); assert.equal(res.httpStatus, 403);
    assert.equal(audit.listAudit({ limit: 1 })[0].caller, caller);
  }
  const lina = await actMod.act({ caller: 'lina', app: 'vault-app', action: 'peek' });
  assert.equal(lina.reason, 'lokal apps only open views'); assert.equal(lina.httpStatus, 422);

  // step 7
  await no({ ...sync, args: { mode: 'fast', extra: 1 } }, 422, 'undeclared argument extra');
  await no({ ...sync, args: {} }, 422, 'missing argument mode');
  await no({ ...sync, args: { mode: 'slow' } }, 422, 'argument mode is not one of its values');
  await no({ app: 'desk-tool', action: 'send', args: { note: 5 } }, 422, 'argument note is not a string');
  await no({ app: 'desk-tool', action: 'send', args: { note: 'Bearer ' + 'example' } }, 422, 'argument note looks like a secret');
  assert.deepEqual(audit.listAudit({ limit: 1 })[0].args, { note: '[redacted]' });

  // step 8
  await no({ app: 'desk-tool', action: 'ping', device: 'box-two' }, 422, 'not available on box-two');
  await no({ app: 'shop-app', action: 'publish' }, 422, 'no device to run on');
  await no({ app: 'desk-tool', action: 'ping' }, 409, 'box-one has no link', { device: 'box-one' });
  await no({ app: 'desk-tool', action: 'wipe' }, 409, 'box-one has no link', { device: 'box-one' });
  await no({ app: 'loop-app', action: 'restart', args: { name: 'web app' } }, 422, 'argument name is not safe for the server', { device: 'srv-main' });
  copy(r => { r.apps.find(a => a.id === 'desk-tool').actions[0].on = ['srv-main']; });
  await no({ app: 'desk-tool', action: 'ping' }, 422, 'no way to run this on the server');
  reg.setRegistry(befRegistry());

  // linked
  const one = await link('Box One', 'box-one'); await one.poll();
  assert.equal((await post('/api/zentrale/act', sync, one.token)).status, 403);
  const u0 = (await usage()).act, a0 = audit.listAudit({ limit: 200 }).length;
  const w = await post('/api/zentrale/act', { app: 'desk-tool', action: 'send', args: { note: 'hello' } });
  assert.equal(w.status, 202);
  assert.deepEqual(w.body, { status: 'waiting', command: w.body.command, approval: w.body.command, reason: null, risk: 'outward', device: 'box-one', online: true, task: null });
  assert.equal(db.get('SELECT status FROM commands WHERE id = ?', w.body.command).status, 'waiting');
  assert.deepEqual((await one.poll()).body.commands, []);
  const wl = audit.listAudit({ limit: 200 });
  assert.equal(wl.length, a0 + 1); assert.equal(wl[0].outcome, 'waiting');
  assert.equal((await usage()).act, u0 + 1);

  await no({ app: 'desk-tool', action: 'wipe' }, 422, 'critical actions do not run over a link yet', { risk: 'critical' });
  assert.equal(rowsOf().filter(r => r.name === 'wipe').length, 0);

  const shop = await link('Shop', 'shop-app', 'app'); void shop;
  const p = await post('/api/zentrale/act', { app: 'shop-app', action: 'publish', device: 'box-one' });
  assert.equal(p.status, 202); assert.equal(p.body.status, 'waiting'); assert.equal(p.body.device, ''); assert.equal(p.body.online, false);
  const pr = db.get('SELECT * FROM commands WHERE id = ?', p.body.command);
  assert.equal(pr.target, 'app'); assert.equal(pr.device, '');
  assert.equal(audit.listAudit({ limit: 1 })[0].device, null);

  // step 10
  const two = await link('Box Two', 'box-two'); void two;
  const open = rowsOf().filter(r => ['waiting', 'ready', 'sent'].includes(r.status)).length;
  for (let i = open; i < 50; i++) cmds.createCommand({ app: 'shop-app', kind: 'open', name: 'board', rev: 'beftest00001', by: 'kevin', risk: 'read', target: 'node', device: 'box-two', status: 'ready' });
  await no({ app: 'desk-tool', action: 'ping' }, 429, 'too many open commands');
  await no({ app: 'desk-tool', action: 'wipe' }, 422, 'critical actions do not run over a link yet');
});

test('BEF A1 B3: POST /api/zentrale/open queues a view for the chosen device, a lokal app only opens views, and an action on the server becomes a server-op task', async () => {
  fresh();
  const one = await link('Box One', 'box-one'); await one.poll();
  const o = () => post('/api/zentrale/open', { app: 'shop-app', view: 'board' });
  const a = await o();
  assert.equal(a.status, 200);
  assert.deepEqual(a.body, { status: 'sent', command: a.body.command, approval: null, reason: null, risk: 'read', device: 'box-one', online: true, task: null });
  const r = db.get('SELECT * FROM commands WHERE id = ?', a.body.command);
  assert.deepEqual([r.kind, r.name, r.args, r.risk, r.target, r.status, r.by], ['open', 'board', '{}', 'read', 'node', 'ready', 'kevin']);
  const got = (await one.poll()).body.commands;
  assert.deepEqual(got.map(c => [c.id, c.kind]), [[a.body.command, 'open']]);
  assert.deepEqual(await usage(), { act: 0, open: 1 });
  const l = audit.listAudit({ limit: 1 })[0]; assert.deepEqual([l.kind, l.outcome], ['open', 'sent']);

  const post2 = body => post('/api/zentrale/open', body);
  let res = await post2({ app: 'shop-app', view: 'board', device: 'box-two' });
  assert.deepEqual([res.status, res.body.reason], [409, 'box-two has no link']);
  const two = await link('Box Two', 'box-two');
  res = await post2({ app: 'shop-app', view: 'board', device: 'box-two' });
  assert.equal(res.status, 200); assert.equal(res.body.device, 'box-two'); assert.equal(res.body.online, false);
  assert.equal((await two.poll()).body.commands.length, 1);

  res = await post2({ app: 'shop-app', view: 'board', device: 'srv-main' });
  assert.deepEqual([res.status, res.body.reason], [422, 'not available on srv-main']);
  res = await post2({ app: 'shop-app', view: 'nope' });
  assert.deepEqual([res.status, res.body.reason], [404, 'unknown view']);
  res = await post2({ app: 'nope-app', view: 'board' });
  assert.deepEqual([res.status, res.body.reason], [404, 'unknown app']);
  res = await post2({ app: 'shop-app' });
  assert.deepEqual([res.status, res.body.reason], [400, 'malformed request']);

  let v = await actMod.openView({ caller: 'kevin', app: 'shop-app', view: 'board' }, Date.now() + 4 * 60000);
  assert.equal(v.device, 'box-one'); assert.equal(v.online, false); assert.equal(v.httpStatus, 200);
  v = await actMod.openView({ caller: 'orch', app: 'shop-app', view: 'board' });
  assert.deepEqual([v.status, v.reason, v.httpStatus], ['refused', 'no grant', 403]);

  copy(x => { x.apps.find(a => a.id === 'shop-app').views[0].on = []; });
  res = await post2({ app: 'shop-app', view: 'board', device: 'srv-main' });
  assert.deepEqual([res.status, res.body.reason], [422, 'no way to open this on the server']);
  res = await post2({ app: 'shop-app', view: 'board', device: 'box-old' });
  assert.deepEqual([res.status, res.body.reason], [422, 'not available on box-old']);
  reg.setRegistry(befRegistry());

  res = await post2({ app: 'vault-app', view: 'vault' });
  assert.equal(res.status, 200); assert.equal(res.body.status, 'sent'); assert.equal(res.body.device, 'box-one');
  res = await post('/api/zentrale/act', { app: 'vault-app', action: 'peek' });
  assert.deepEqual([res.status, res.body.reason], [422, 'lokal apps only open views']);

  // on the server
  await one.poll();
  const st = await post('/api/zentrale/act', { app: 'loop-app', action: 'status' });
  assert.equal(st.status, 200); assert.equal(st.body.status, 'sent'); assert.equal(st.body.risk, 'read');
  assert.equal(st.body.device, 'srv-main'); assert.equal(st.body.online, true); assert.match(st.body.task, /^tsk_/);
  const t = tasks.getTask(st.body.task);
  assert.deepEqual([t.kind, t.target, t.title, t.source, t.status], ['server-op', 'hermes', 'Status', 'zentrale', 'queued']);
  assert.deepEqual(t.params, { verb: 'status', args: [] });
  const sc = cmds.getCommand(st.body.command);
  assert.equal(sc.status, 'sent'); assert.equal(sc.taskId, st.body.task);
  assert.deepEqual((await one.poll()).body.commands, []);

  db.run("UPDATE agent_tasks SET status = 'done', result = 'All services up' WHERE id = ?", st.body.task);
  const done = cmds.getCommand(st.body.command);
  assert.equal(done.status, 'done'); assert.equal(done.message, 'All services up');
  const st2 = await post('/api/zentrale/act', { app: 'loop-app', action: 'status' });
  db.run("UPDATE agent_tasks SET status = 'failed' WHERE id = ?", st2.body.task);
  assert.equal(cmds.getCommand(st2.body.command).status, 'failed');
  const st3 = await post('/api/zentrale/act', { app: 'loop-app', action: 'status' });
  cmds.sweep(Date.now() + cmds.UNKNOWN_MS + 1000);
  assert.equal(cmds.getCommand(st3.body.command).status, 'sent');

  // restart waits for Kevin, then dispatch
  // a task withdrawn by the hand-over (cancelTask) stays as a cancelled row; what counts is that nothing live is left
  const tn = () => db.all("SELECT * FROM agent_tasks WHERE status != 'cancelled'").length;
  const apprs = () => db.all("SELECT * FROM approvals WHERE status != 'rejected'");
  fresh();
  const rs = await post('/api/zentrale/act', { app: 'loop-app', action: 'restart', args: { name: 'web' } });
  assert.equal(rs.status, 202);
  assert.deepEqual(rs.body, { status: 'waiting', command: rs.body.command, approval: rs.body.command, reason: null, risk: 'outward', device: 'srv-main', online: true, task: null });
  assert.equal(tn(), 0); assert.equal(db.all('SELECT * FROM approvals').length, 0);
  assert.equal(cmds.setReady(rs.body.command, { by: phone.id, how: 'typed' }), true);
  await actMod.dispatch(rs.body.command);
  const rc = cmds.getCommand(rs.body.command);
  assert.equal(rc.status, 'sent'); assert.ok(rc.taskId); assert.equal(rc.approvalId, null);
  const rt = tasks.getTask(rc.taskId);
  assert.deepEqual([rt.title, rt.reason, rt.status], ['Restart', 'Restart', 'queued']);
  assert.deepEqual(rt.params, { verb: 'restart-container', args: ['web'] });
  const ap = db.get('SELECT * FROM approvals WHERE id = ?', rt.approvalId);
  assert.deepEqual([ap.status, ap.decided_by], ['approved', phone.id]);
  await actMod.dispatch(rs.body.command);
  assert.equal(tn(), 1);

  const pg = await post('/api/zentrale/act', { app: 'loop-app', action: 'purge' });
  assert.equal(pg.status, 202);
  assert.deepEqual([pg.body.status, pg.body.risk, pg.body.device, pg.body.approval === pg.body.command], ['waiting', 'critical', 'srv-main', true]);
  assert.equal(tn(), 1);

  fresh();
  copy(x => { x.apps.find(a => a.id === 'loop-app').actions.find(a => a.id === 'restart').risk = 'internal'; });
  const ir = await post('/api/zentrale/act', { app: 'loop-app', action: 'restart', args: { name: 'web' } });
  assert.equal(ir.status, 202); assert.equal(ir.body.status, 'waiting');
  assert.match(ir.body.approval, /^apr_/); assert.match(ir.body.task, /^tsk_/);
  assert.equal(db.get('SELECT status FROM approvals WHERE id = ?', ir.body.approval).status, 'pending');
  const ic = cmds.getCommand(ir.body.command);
  assert.equal(ic.status, 'sent'); assert.equal(ic.approvalId, ir.body.approval);
  assert.equal(audit.listAudit({ limit: 1 })[0].outcome, 'waiting');
  reg.setRegistry(befRegistry());
});

test('BEF A1 B2: the form check refuses null devices and non-plain arguments before any command or log line, and a given device is always checked', async () => {
  fresh();
  const lines = () => audit.listAudit({ limit: 100 }).length;
  const none = async (res, ...extra) => {
    assert.equal(res.httpStatus, 400); assert.equal(res.reason, 'malformed request');
    assert.equal(rowsOf().length, 0); assert.equal(lines(), 0);
    void extra;
  };
  await none(await act({ app: 'desk-tool', action: 'ping', device: null }));
  await none(await actMod.openView({ caller: 'kevin', app: 'shop-app', view: 'board', device: null }));
  await none(await act({ app: 'desk-tool', action: 'ping', args: new Date() }));
  await none(await act({ app: 'desk-tool', action: 'ping', args: new Map() }));
  const empty = await act({ app: 'desk-tool', action: 'ping', device: '' });
  assert.equal(empty.httpStatus, 422); assert.equal(empty.reason, 'not available on ');
  const emptyOpen = await actMod.openView({ caller: 'kevin', app: 'shop-app', view: 'board', device: '' });
  assert.equal(emptyOpen.httpStatus, 422); assert.equal(emptyOpen.reason, 'not available on ');
  assert.equal(rowsOf().length, 0); assert.equal(lines(), 2);
  assert.deepEqual(fetched, []);
});

test('BEF A1 B3: a hand-over to Hermes happens once, only under the contract it was made for, and its failures reach the caller without leaving a command or a half log behind', async () => {
  // a task withdrawn by the hand-over (cancelTask) stays as a cancelled row; what counts is that nothing live is left
  const tn = () => db.all("SELECT * FROM agent_tasks WHERE status != 'cancelled'").length;
  const apprs = () => db.all("SELECT * FROM approvals WHERE status != 'rejected'");
  const waitingRestart = async () => {
    const r = await post('/api/zentrale/act', { app: 'loop-app', action: 'restart', args: { name: 'web' } });
    assert.equal(r.status, 202);
    assert.equal(cmds.setReady(r.body.command, { by: phone.id, how: 'typed' }), true);
    return r.body.command;
  };
  const trap = (table, name) => db.exec(`CREATE TRIGGER ${name} BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'boom'); END`);
  const untrap = name => db.exec(`DROP TRIGGER IF EXISTS ${name}`);

  // two parallel hand-overs of one command: one task, one approval
  fresh();
  let id = await waitingRestart();
  const both = await Promise.all([actMod.dispatch(id), actMod.dispatch(id)]);
  assert.equal(tn(), 1); assert.equal(apprs().length, 1);
  assert.deepEqual(both.map(c => c.status), ['sent', 'sent']);
  assert.equal(db.get('SELECT status FROM approvals').status, 'approved');

  // the contract changed while it waited: nothing is handed over, the command stays ready
  fresh();
  id = await waitingRestart();
  copy(x => { x.apps.find(a => a.id === 'loop-app').rev = 'beftest00002'; });
  await assert.rejects(actMod.dispatch(id), /contract of loop-app changed/);
  assert.equal(tn(), 0); assert.equal(cmds.getCommand(id).status, 'ready');
  reg.setRegistry(befRegistry());
  copy(x => { x.apps.find(a => a.id === 'loop-app').actions = []; });
  await assert.rejects(actMod.dispatch(id), /no longer declared/);
  assert.equal(tn(), 0);
  reg.setRegistry(befRegistry());

  // creating the task (or, for a write verb, its approval) fails: 502, the command is rolled back, one log line, no count,
  // nothing in the queue, no open approval; the command is not ended by hand, sweep is the only way to expiry
  const queue = async () => (await app.request('/api/tasks/queue?target=hermes', { headers: { Authorization: 'Bearer ' + ops.token } })).json();
  for (const [table, name, body] of [['agent_tasks', 'tasks', { app: 'loop-app', action: 'status' }], ['approvals', 'approvals', { app: 'loop-app', action: 'restart', args: { name: 'web' } }]]) {
    fresh();
    let id = null;
    if (body.action === 'restart') { id = await waitingRestart(); }
    trap(table, 'bef_a1_trap_' + name);
    try {
      if (id) { await assert.rejects(actMod.dispatch(id), /dispatch: /); assert.equal(cmds.getCommand(id).status, 'ready'); }
      else {
        const f = await post('/api/zentrale/act', body);
        assert.equal(f.status, 502);
        assert.deepEqual([f.body.status, f.body.reason, f.body.command, f.body.task], ['refused', 'could not hand this over to Hermes', null, null]);
      }
    } finally { untrap('bef_a1_trap_' + name); }
    assert.deepEqual(rowsOf().map(r => r.status), id ? ['ready'] : []);
    assert.equal(tn(), 0); assert.equal(apprs().length, 0);
    assert.deepEqual((await queue()).tasks, []);
    assert.deepEqual(audit.listAudit({ limit: 10 }).map(l => [l.kind, l.outcome]), id ? [['act', 'waiting']] : [['act', 'refused']]);
    assert.deepEqual(await usage(), id ? { act: 1, open: 0 } : { act: 0, open: 0 });
  }

  // the marking as sent fails: the task is not left behind
  fresh();
  id = await waitingRestart();
  db.exec("CREATE TRIGGER bef_a1_trap_sent BEFORE UPDATE OF status ON commands WHEN NEW.status = 'sent' BEGIN SELECT RAISE(ABORT, 'boom'); END");
  try { await assert.rejects(actMod.dispatch(id), /dispatch: /); } finally { untrap('bef_a1_trap_sent'); }
  assert.equal(tn(), 0); assert.equal(apprs().length, 0); assert.equal(cmds.getCommand(id).status, 'ready');
  assert.deepEqual((await queue()).tasks, []);

  // the log line or the counter fails on the Hermes path: 500-style throw, no task, no command, an empty queue
  for (const table of ['audit', 'zentrale_usage']) {
    fresh();
    trap(table, 'bef_a1_trap_h' + table);
    try { await assert.rejects(act({ app: 'loop-app', action: 'status' })); } finally { untrap('bef_a1_trap_h' + table); }
    assert.equal(rowsOf().length, 0); assert.equal(tn(), 0);
    assert.deepEqual((await queue()).tasks, []);
    const again = await act({ app: 'loop-app', action: 'status' });
    assert.equal(again.status, 'sent'); assert.equal(tn(), 1); assert.equal((await queue()).tasks.length, 1);
  }

  // the approval and the task come from the existing functions: Hermes' own approval is kept as 'lina' does, and Kevin's
  // yes goes through decideApproval; the end of the task is Hermes' real finish, and sweep makes the one zentrale entry
  const startAndFinish = async (taskId, status, result) => {
    const st = await app.request(`/api/tasks/${taskId}/start`, { method: 'POST', headers: { Authorization: 'Bearer ' + ops.token } });
    assert.equal(st.status, 200);
    assert.equal(await tasks.finishTask(taskId, { status, result }), true);
  };
  fresh();
  id = await waitingRestart();
  const feeds = key => db.all('SELECT * FROM lina_feed WHERE ref = ?', 'zc:' + key);
  await actMod.dispatch(id);
  const ap = db.get('SELECT * FROM approvals');
  assert.deepEqual([ap.source, ap.status, ap.decided_by], ['lina', 'approved', phone.id]);
  await startAndFinish(cmds.getCommand(id).taskId, 'done', 'ok');
  assert.equal(cmds.sweep(), 1);
  assert.equal(cmds.getCommand(id).status, 'done');
  assert.equal(feeds(id).length, 1); assert.equal(feeds(id)[0].body, '');
  cmds.sweep(); assert.equal(feeds(id).length, 1);
  id = await waitingRestart();
  await actMod.dispatch(id);
  await startAndFinish(cmds.getCommand(id).taskId, 'failed', 'broke');
  cmds.sweep();
  assert.equal(cmds.getCommand(id).status, 'failed');
  assert.equal(feeds(id).length, 1); assert.equal(feeds(id)[0].body, ''); assert.equal(feeds(id)[0].level, 'warn');

  // an open approval of Hermes is kept as 'lina' keeps it too
  fresh();
  copy(x => { x.apps.find(a => a.id === 'loop-app').actions.find(a => a.id === 'restart').risk = 'internal'; });
  const open = await act({ app: 'loop-app', action: 'restart', args: { name: 'web' } });
  assert.equal(open.status, 'waiting');
  assert.equal(db.get('SELECT source FROM approvals WHERE id = ?', open.approval).source, 'lina');
  reg.setRegistry(befRegistry());

  // one clock: the command is marked with the time that was passed in, from the first call to the hand-over
  fresh();
  const T = Date.now() + 5000;
  const st1 = await act({ app: 'loop-app', action: 'status' }, T);
  assert.equal(st1.status, 'sent');
  assert.deepEqual([cmds.getCommand(st1.command, T).readyAt, cmds.getCommand(st1.command, T).sentAt], [T, T]);
  id = await waitingRestart();
  const T2 = T + 7000;
  assert.equal(cmds.sweep(T2), 0);
  await actMod.dispatch(id, T2);
  assert.equal(cmds.getCommand(id, T2).sentAt, T2);

  // the log line or the counter fails: the call fails and no command stays behind
  fresh();
  const one = await link('Box One', 'box-one'); await one.poll();
  for (const [table, rest] of [['audit', { act: 0, open: 0 }], ['zentrale_usage', null]]) {
    trap(table, 'bef_a1_trap_' + table);
    try { await assert.rejects(act({ app: 'desk-tool', action: 'ping' })); } finally { untrap('bef_a1_trap_' + table); }
    assert.equal(rowsOf().length, 0);
    assert.equal(audit.listAudit({ limit: 10 }).length, 0);
    if (rest) assert.deepEqual(await usage(), rest);
  }
  assert.deepEqual((await one.poll()).body.commands, []);
  const okAgain = await act({ app: 'desk-tool', action: 'ping' });
  assert.equal(okAgain.status, 'sent');

  // a second pairing of the same device: the fresh one is in touch, so the answer says online
  fresh();
  await link('Box One old', 'box-one');
  const newer = await link('Box One new', 'box-one'); await newer.poll();
  const on = await act({ app: 'desk-tool', action: 'ping' });
  assert.deepEqual([on.status, on.device, on.online], ['sent', 'box-one', true]);
  const view = await actMod.openView({ caller: 'kevin', app: 'shop-app', view: 'board' });
  assert.deepEqual([view.device, view.online], ['box-one', true]);
  const s1 = await link('Shop old', 'shop-app', 'app');
  const s2 = await link('Shop new', 'shop-app', 'app'); await s2.poll();
  const pub = await act({ app: 'shop-app', action: 'publish' });
  assert.deepEqual([pub.status, pub.online], ['waiting', true]);
  void s1;
  assert.deepEqual(fetched, []);
});

test('BEF A1 B2: two parallel Hermes calls at 49 open commands cannot both pass the cap', async () => {
  fresh();
  await link('Box Two', 'box-two');
  const open = () => db.get("SELECT COUNT(*) AS n FROM commands WHERE status IN ('waiting', 'ready', 'sent')").n;
  for (let i = 0; i < 49; i++) cmds.createCommand({ app: 'desk-tool', kind: 'action', name: 'ping', rev: 'beftest00001', by: 'kevin', risk: 'read', target: 'node', device: 'box-two', status: 'ready' });
  const res = await Promise.all([act({ app: 'loop-app', action: 'status' }), act({ app: 'loop-app', action: 'status' })]);
  assert.deepEqual(res.map(r => r.status).sort(), ['refused', 'sent']);
  const no = res.find(r => r.status === 'refused');
  assert.deepEqual([no.httpStatus, no.reason, no.command, no.task], [429, 'too many open commands', null, null]);
  assert.equal(open(), 50);
  assert.equal(db.all('SELECT * FROM agent_tasks').length, 1);
  // the reservation is given back: after one command ends, the next call passes again
  db.run("UPDATE commands SET status = 'done' WHERE id = ?", res.find(r => r.status === 'sent').command);
  assert.equal((await act({ app: 'loop-app', action: 'status' })).status, 'sent');
  assert.deepEqual(fetched, []);
});

test('BEF A1 B3: a write verb whose task row fails leaves no open approval of Hermes behind, on act and on dispatch', async () => {
  const live = () => db.all("SELECT * FROM approvals WHERE status = 'pending'").length;
  const trap = () => db.exec("CREATE TRIGGER bef_a1_trap_orphan BEFORE INSERT ON agent_tasks BEGIN SELECT RAISE(ABORT, 'boom'); END");
  const untrap = () => db.exec('DROP TRIGGER IF EXISTS bef_a1_trap_orphan');
  // act: Hermes' own approval is open (internal restart), the task row fails
  fresh();
  copy(x => { x.apps.find(a => a.id === 'loop-app').actions.find(a => a.id === 'restart').risk = 'internal'; });
  trap();
  try {
    const r = await act({ app: 'loop-app', action: 'restart', args: { name: 'web' } });
    assert.deepEqual([r.httpStatus, r.status, r.command, r.approval, r.task], [502, 'refused', null, null, null]);
  } finally { untrap(); }
  assert.equal(live(), 0); assert.equal(rowsOf().length, 0);
  assert.deepEqual(db.all('SELECT decided_by FROM approvals').map(a => a.decided_by), ['zentrale-withdrawn']);
  // an approval of someone else for the same verb is not touched
  fresh();
  db.run("INSERT INTO approvals (id, source, verb, args, reason, expires_at, created_at) VALUES ('apr_other', 'lina', 'restart-container', '[\"web\"]', 'other', ?, ?)", Date.now() + 600000, Date.now());
  trap();
  try { await assert.rejects(actMod.dispatch((await (async () => { reg.setRegistry(befRegistry()); const w = await act({ app: 'loop-app', action: 'restart', args: { name: 'web' } }); cmds.setReady(w.command, { by: phone.id, how: 'typed' }); return w.command; })())), /dispatch: /); } finally { untrap(); }
  assert.deepEqual(db.all("SELECT id FROM approvals WHERE status = 'pending'").map(a => a.id), ['apr_other']);
  assert.deepEqual(fetched, []);
});
