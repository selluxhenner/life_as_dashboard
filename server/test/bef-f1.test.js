// BEF F1: the one list "Needs you" and the rules for a yes.
// Run: node --experimental-sqlite --test server/test/bef-f1.test.js
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-bef-f1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-bef-f1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';

const { befRegistry, pairLink, fakeLink } = await import('./fixtures/bef-registry.js');

const fetched = [];
globalThis.fetch = async url => { fetched.push(String(url)); return new Response('{}', { status: 404 }); };
after(() => assert.deepEqual(fetched, []));

const MASTER = 'test-master-token';
let app, db, reg, cmds, waiting, wbl, runner, approvals, tasks, auth;
let phone, ops, box, shop, wb, wbId;
const tokens = {};
const t0 = Date.now();

async function api(method, path, body, token = MASTER) {
  const res = await app.fetch(new Request('http://test.local' + path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  }));
  const text = await res.text();
  let parsed = null; try { parsed = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body: parsed, text };
}
const list = () => api('GET', '/api/zentrale/waiting', undefined, phone.token);
const decide = (id, body, token = phone.token) => api('POST', `/api/zentrale/waiting/${id}/decide`, body, token);
const audit = async (q = '') => (await api('GET', '/api/zentrale/audit' + q, undefined, phone.token)).body.lines;
const make = (over, now = t0) => cmds.createCommand({ rev: 'beftest00001', status: 'waiting', ...over }, now);
const send = (by, now = t0) => make({ app: 'desk-tool', kind: 'action', name: 'send', args: { note: 'hello' }, by, risk: 'outward', target: 'node', device: 'box-one' }, now);
const purge = (by, now = t0) => make({ app: 'loop-app', kind: 'action', name: 'purge', args: {}, by, risk: 'critical', target: 'hermes', device: 'srv-main' }, now);
const decides = id => db.all("SELECT * FROM audit WHERE kind = 'decide' AND ref = ?", id);

const item = (key, over = {}) => ({ key, rev: 'r1', kind: 'plan-approval', scope: 'machine', title: key, detail: '', level: 'ask', push: false, options: [], ...over });
const snap = items => ({ v: 1, machine: { id: 'box-two', platform: 'linux', version: '1.0' }, orch: { configured: true, paused: false }, hosts: [], plans: [], items, sessions: [], events: [], cards: [] });

before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  ({ app } = await import('../src/app.js'));
  reg = await import('../src/zentrale/registry.js');
  cmds = await import('../src/zentrale/commands.js');
  waiting = await import('../src/zentrale/waiting.js');
  wbl = await import('../src/workbench/link.js');
  runner = await import('../src/agent/runner.js');
  approvals = await import('../src/routes/approvals.js');
  tasks = await import('../src/routes/tasks.js');
  auth = await import('../src/auth.js');
  reg.setRegistry(befRegistry());

  const pairDev = async (name, extra = {}) => (await api('POST', '/api/devices/pair', { name, platform: 'android', ...extra })).body;
  const p = await pairDev('Phone'); phone = { token: p.token, id: p.id || p.deviceId };
  const o = await pairDev('Ops Box', { scope: 'ops', platform: 'linux' }); ops = { token: o.token };
  if (!phone.id) phone.id = db.get("SELECT id FROM devices WHERE name = 'Phone'").id;

  const b = await pairLink(app, { name: 'Box One', kind: 'node', id: 'box-one' }); box = fakeLink(app, b.token); tokens.box = b.token;
  const s = await pairLink(app, { name: 'Shop App', kind: 'app', id: 'shop-app' }); shop = fakeLink(app, s.token); tokens.shop = s.token;
  const r = await shop.snapshot({ v: 1, at: t0, source: { kind: 'app', id: 'shop-app', device: null }, apps: [{ id: 'shop-app', rev: 'beftest00001',
    lage: { state: 'warn', line: 'One order waits', items: [{ key: 'order-17', rev: 'r1', title: 'Order 17 waits for a refund', detail: 'Asked twice.', level: 'ask', push: false }] } }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const w = await api('POST', '/api/workbench/links', { name: 'Box Two' }, phone.token);
  assert.equal(w.status, 201);
  wbId = w.body.id;
  wb = JSON.parse(Buffer.from(w.body.code.slice('aos1.'.length), 'base64url').toString('utf8')).t;
  const yes = { id: 'approve', label: 'Approve plan', style: 'primary', yes: true, confirm: 'orch starts it.' };
  const ps = await api('PUT', '/api/workbench-link/snapshot', snap([
    item('approve-PLN', { options: [yes] }),
    item('waiting-s1', { kind: 'session-waiting', options: [{ id: 'reply', label: 'Answer', text: 'required' }] }),
    item('approve-OLD', { options: [yes] }),
    item('lane-slow', { level: 'warn', options: [yes] }),
    item('note-1')
  ]), wb);
  assert.equal(ps.status, 200, JSON.stringify(ps.body));
  const old = wbl.workbenchControl().items.find(i => i.key === 'approve-OLD');
  wbl.decideItem(old.id, 'approve', { by: 'dev_test' });

  await approvals.createApproval('dev_test', { verb: 'renew-cert', args: ['shop.invalid'], reason: 'Certificate ends soon' });
  await tasks.createTask({ kind: 'server-op', title: 'Restart the shop container', params: { verb: 'restart-container', args: ['shop'] } }, 'app');
  await runner.runDirect([{ name: 'draft_email', input: { to: 'pat@example.invalid', subject: 'Hello', body: 'Hi Pat' } }]);
});

const KEYS = ['at', 'app', 'by', 'detail', 'expiresAt', 'href', 'id', 'options', 'risk', 'source', 'title'].sort();
const OPT_KEYS = ['confirm', 'id', 'label', 'style', 'text', 'yes'];

test('BEF F1 B1: GET /api/zentrale/waiting lists one item from each source in one shape with the source\'s own options', async () => {
  await box.poll();
  const sendC = send('lina', t0 - 20000);
  const purgeC = purge('kevin', t0 - 10000);
  make({ app: 'desk-tool', kind: 'action', name: 'ping', args: {}, by: 'hermes', risk: 'read', target: 'node', device: 'box-one', status: 'ready' });

  assert.equal((await api('GET', '/api/zentrale/waiting', undefined, null)).status, 401);
  assert.equal((await api('GET', '/api/zentrale/waiting', undefined, ops.token)).status, 403);
  const r = await list();
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body).sort(), ['at', 'counts', 'items']);
  assert.deepEqual(r.body.counts, { hub: 2, lina: 1, workbench: 2, command: 2, app: 1 });
  for (const i of r.body.items) {
    assert.deepEqual(Object.keys(i).sort(), KEYS);
    for (const o of i.options) assert.deepEqual(Object.keys(o).sort(), OPT_KEYS);
  }
  const of = s => r.body.items.filter(i => i.source === s);
  const yn = [{ id: 'approve', label: 'Approve', style: 'primary', yes: true, text: 'none', confirm: null }, { id: 'reject', label: 'Reject', style: 'danger', yes: false, text: 'none', confirm: null }];

  const hub = of('hub');
  assert.ok(hub.every(i => i.id.startsWith('apr_') && i.risk === 'outward'));
  const cert = hub.find(i => i.title === 'Approve: renew-cert shop.invalid');
  assert.equal(cert.detail, 'Certificate ends soon');
  assert.ok(hub.find(i => i.title === 'Restart the shop container'));
  for (const i of hub) assert.deepEqual(i.options, yn);

  const [lina] = of('lina');
  assert.ok(lina.id.startsWith('act_'));
  assert.equal(lina.title, 'Email to pat@example.invalid: “Hello”');
  assert.match(lina.detail, /^To: pat@/);

  const wbItems = of('workbench');
  assert.ok(wbItems.every(i => i.id.startsWith('wbk_')));
  assert.deepEqual(wbItems.map(i => i.title).sort(), ['approve-PLN', 'waiting-s1']);
  assert.deepEqual(wbItems.find(i => i.title === 'approve-PLN').options, [{ id: 'approve', label: 'Approve plan', style: 'primary', yes: true, text: 'none', confirm: 'orch starts it.' }]);

  const cm = of('command');
  assert.equal(cm.length, 2);
  const s = cm.find(i => i.id === sendC.id), p = cm.find(i => i.id === purgeC.id);
  assert.equal(s.title, 'Desk Tool: Send note');
  assert.equal(s.by, 'lina'); assert.equal(s.risk, 'outward');
  assert.equal(s.expiresAt, s.at + 3600000);
  assert.match(s.detail, /^Send this note\?/); assert.match(s.detail, /note=hello/);
  assert.equal(p.title, 'Loop App: Purge');
  assert.equal(p.detail, 'Remove unused images?');
  assert.deepEqual(p.options[0], { id: 'approve', label: 'Approve', style: 'primary', yes: false, text: 'required', confirm: 'Type purge to approve' });
  assert.deepEqual(s.options, yn);

  const lageWaiting = (await import('../src/zentrale/lage.js')).zentraleLage().waiting;
  const [a] = of('app');
  assert.match(a.id, /^zli_[0-9a-f]{16}$/);
  assert.equal(a.app, 'shop-app'); assert.equal(a.title, 'Order 17 waits for a refund'); assert.equal(a.detail, 'Asked twice.'); assert.deepEqual(a.options, []);
  const l = lageWaiting.find(i => i.id === a.id);
  assert.equal(a.href, l.href ?? null); assert.equal(a.at, l.at);

  const dated = r.body.items.filter(i => i.at != null).map(i => i.at);
  assert.deepEqual(dated, [...dated].sort((x, y) => y - x));
  assert.ok(r.body.items.indexOf(p) < r.body.items.indexOf(s));
  for (const t of [phone.token, ops.token, tokens.box, tokens.shop, wb]) assert.ok(!r.text.includes(t));
  assert.ok(!r.text.includes('aos1.') && !r.text.includes('token_hash'));

  const late = t0 + 61 * 60000;
  assert.equal(waiting.waitingList(late).counts.command, 0);
  await assert.rejects(waiting.decideCommand(sendC.id, 'approve', { by: 'x', how: 'typed', user: { scope: 'full', deviceId: 'dev_x' } }, late),
    e => e.status === 409 && e.message === 'Command is expired');
});

test('BEF F1 B2: POST /api/zentrale/waiting/:id/decide calls the source\'s own way, a command runs only after the yes, and GET /api/zentrale/audit shows the decision', async () => {
  await box.poll();
  const items = (await list()).body.items;
  const byTitle = t => items.find(i => i.title === t);
  assert.equal((await decide('xyz_1', { option: 'approve' }, null)).status, 401);
  assert.equal((await decide('xyz_1', { option: 'approve' }, ops.token)).status, 403);
  for (const id of ['xyz_1', 'cmd_' + '0'.repeat(24)]) {
    const r = await decide(id, { option: 'approve' });
    assert.equal(r.status, 404); assert.equal(r.body.error, 'Nothing waiting with this id');
  }
  const nope = await decide('apr_nope', { option: 'approve' });
  assert.equal(nope.status, 404); assert.equal(nope.body.error, 'No such approval');
  const zli = items.find(i => i.source === 'app');
  const z = await decide(zli.id, { option: 'approve' });
  assert.equal(z.status, 409); assert.equal(z.body.error, 'Decide this in the app itself');

  const cert = byTitle('Approve: renew-cert shop.invalid');
  assert.equal((await decide(cert.id, { option: 'maybe' })).status, 400);
  const a = await decide(cert.id, { option: 'approve' });
  assert.equal(a.status, 200);
  assert.deepEqual({ ok: a.body.ok, id: a.body.id, source: a.body.source }, { ok: true, id: cert.id, source: 'hub' });
  assert.ok(a.body.result);
  const ar = db.get('SELECT * FROM approvals WHERE id = ?', cert.id);
  assert.equal(ar.status, 'approved'); assert.equal(ar.decided_by, phone.id);
  const again = await decide(cert.id, { option: 'approve' });
  assert.equal(again.status, 409); assert.equal(again.body.error, 'Approval is approved');

  const lina = items.find(i => i.source === 'lina');
  const l = await decide(lina.id, { option: 'approve' });
  assert.equal(l.status, 200); assert.equal(l.body.source, 'lina');
  assert.equal(db.get('SELECT status FROM agent_actions WHERE id = ?', lina.id).status, 'executed');

  const pln = byTitle('approve-PLN');
  assert.equal((await decide(pln.id, { option: 'nope' })).status, 400);
  const w = await decide(pln.id, { option: 'approve' });
  assert.equal(w.status, 200); assert.equal(w.body.source, 'workbench');
  const got = (await api('GET', '/api/workbench-link/decisions?wait=0', undefined, wb)).body.decisions;
  assert.ok(got.some(d => d.key === 'approve-PLN' && d.option === 'approve'));
  assert.ok(!(await list()).body.items.some(i => i.id === pln.id));
  assert.equal((await decide(pln.id, { option: 'approve' })).status, 409);
  const rep = await decide(byTitle('waiting-s1').id, { option: 'reply', text: 'use the old API zebra' });
  assert.equal(rep.status, 200);

  const act = await api('POST', '/api/zentrale/act', { app: 'desk-tool', action: 'send', args: { note: 'hello' } }, phone.token);
  assert.equal(act.status, 202);
  assert.equal(act.body.command, act.body.approval);
  assert.equal((await box.poll()).body.commands?.length ?? (await box.poll()).body.length ?? 0, 0);
  const yes = await decide(act.body.command, { option: 'approve' });
  assert.equal(yes.status, 200); assert.equal(yes.body.source, 'command');
  const got1 = (await box.poll()).body;
  const cs = got1.commands || got1;
  assert.equal(cs.length, 1); assert.equal(cs[0].id, act.body.command); assert.equal(cs[0].name, 'send'); assert.equal(cs[0].by, 'kevin');
  const got2 = (await box.poll()).body;
  assert.equal((got2.commands || got2).length, 0);
  const twice = await decide(act.body.command, { option: 'approve' });
  assert.equal(twice.status, 409); assert.equal(twice.body.error, 'Command is sent');

  const no = send('hermes');
  const rj = await decide(no.id, { option: 'reject' });
  assert.equal(rj.status, 200);
  assert.equal(cmds.getCommand(no.id).status, 'rejected');
  const g = (await box.poll()).body;
  assert.equal((g.commands || g).length, 0);
  const after = await decide(no.id, { option: 'approve' });
  assert.equal(after.status, 409); assert.equal(after.body.error, 'Command is rejected');

  assert.equal((await api('GET', '/api/zentrale/audit', undefined, null)).status, 401);
  const res = await api('GET', '/api/zentrale/audit', undefined, phone.token);
  const lines = res.body.lines;
  const ids = lines.map(x => x.id);
  assert.deepEqual(ids, [...ids].sort((x, y) => y - x));
  const one = ref => { const m = lines.filter(x => x.kind === 'decide' && x.ref === ref); assert.equal(m.length, 1, ref); assert.equal(m[0].caller, 'kevin'); assert.equal(m[0].how, 'typed'); return m[0]; };
  assert.equal(one(cert.id).outcome, 'approved');
  assert.equal(one(lina.id).outcome, 'approved');
  const pl = one(pln.id); assert.equal(pl.outcome, 'approved'); assert.equal(pl.name, 'approve');
  const f = one(act.body.command); assert.deepEqual([f.outcome, f.app, f.name, f.risk], ['approved', 'desk-tool', 'send', 'outward']);
  assert.equal(one(no.id).outcome, 'rejected');
  assert.equal(one(byTitle('waiting-s1').id).name, 'reply');
  for (const ref of ['xyz_1', 'apr_nope', zli.id]) assert.equal(lines.filter(x => x.kind === 'decide' && x.ref === ref).length, 0);
  assert.ok(!res.text.includes('zebra'));
  const lim = (await api('GET', '/api/zentrale/audit?limit=1', undefined, phone.token)).body.lines;
  assert.equal(lim.length, 1);
  const bef = (await api('GET', '/api/zentrale/audit?before=' + ids[2], undefined, phone.token)).body.lines;
  assert.ok(bef.length > 0 && bef.every(x => x.id < ids[2]));
});

test('BEF F1 B3: a critical command is approved only typed on a paired device with the action id, and a spoken yes is refused for critical, for a late ask and for a command Lina did not start', async () => {
  await box.poll();
  const act = await api('POST', '/api/zentrale/act', { app: 'loop-app', action: 'purge' }, phone.token);
  assert.equal(act.status, 202);
  const id = act.body.command;
  assert.equal(cmds.getCommand(id).risk, 'critical'); assert.equal(cmds.getCommand(id).target, 'hermes');
  const untouched = () => {
    assert.equal(cmds.getCommand(id).status, 'waiting');
    assert.equal(db.all("SELECT id FROM agent_tasks WHERE source = 'zentrale'").length, 0);
    assert.equal(decides(id).length, 0);
  };
  const refuse = async (token, body) => {
    const r = await decide(id, body, token);
    assert.equal(r.status, 403); assert.equal(r.body.error, 'Type purge to approve');
    untouched();
  };
  await refuse(MASTER, { option: 'approve', text: 'purge' });
  await refuse(phone.token, { option: 'approve' });
  await refuse(phone.token, { option: 'approve', text: 'yes' });
  await refuse(phone.token, { option: 'approve', text: 'Purge' });
  for (const option of ['approve', 'reject']) {
    await assert.rejects(waiting.decideCommand(id, option, { by: 'lina-voice', how: 'word' }), e => e.status === 403 && e.message === 'A critical action needs a typed yes');
    untouched();
  }
  await assert.rejects(waiting.decideCommand(id, 'approve', { by: 'dev_x', how: 'typed', text: 'purge', user: { scope: 'ops', deviceId: 'dev_x' } }),
    e => e.status === 403 && e.message === 'Type purge to approve');
  untouched();

  const ok = await decide(id, { option: 'approve', text: 'purge' });
  assert.equal(ok.status, 200);
  const c = cmds.getCommand(id);
  assert.equal(c.status, 'sent'); assert.equal(c.decidedBy, phone.id); assert.equal(c.decidedHow, 'typed'); assert.match(c.taskId, /^tsk_/);
  const t = tasks.getTask(c.taskId);
  assert.equal(t.kind, 'server-op'); assert.equal(t.source, 'zentrale'); assert.deepEqual(t.params, { verb: 'prune-docker', args: [] });
  const apr = db.get('SELECT * FROM approvals WHERE id = ?', db.get('SELECT approval_id FROM agent_tasks WHERE id = ?', c.taskId).approval_id);
  assert.equal(apr.status, 'approved'); assert.equal(apr.decided_by, phone.id);
  assert.equal(t.status, 'queued');
  assert.ok(!approvals.pendingApprovals().some(a => a.id === apr.id));
  const ds = decides(id);
  assert.equal(ds.length, 1); assert.equal(ds[0].how, 'typed'); assert.equal(ds[0].outcome, 'approved');

  const k = purge('kevin');
  const rj = await decide(k.id, { option: 'reject' }, MASTER);
  assert.equal(rj.status, 200);
  assert.equal(cmds.getCommand(k.id).status, 'rejected');
  assert.equal(db.all("SELECT id FROM agent_tasks WHERE source = 'zentrale'").length, 1);

  const voice = { by: 'lina-voice', how: 'word' };
  const late = send('lina', t0);
  await assert.rejects(waiting.decideCommand(late.id, 'approve', voice, t0 + 121000), e => e.status === 409 && e.message === 'Too late for a spoken yes. Decide it in Needs you.');
  assert.equal(cmds.getCommand(late.id, t0 + 121000).status, 'waiting');
  await waiting.decideCommand(late.id, 'approve', voice, t0 + 120000);
  const lc = cmds.getCommand(late.id, t0 + 120000);
  assert.equal(lc.status, 'ready'); assert.equal(lc.decidedBy, 'lina-voice'); assert.equal(lc.decidedHow, 'word');
  const dl = decides(late.id);
  assert.equal(dl.length, 1); assert.equal(dl[0].how, 'word');
  const p1 = (await box.poll()).body; const p2 = (await box.poll()).body;
  assert.equal((p1.commands || p1).filter(x => x.id === late.id).length, 1);
  assert.equal((p2.commands || p2).length, 0);

  for (const by of ['hermes', 'kevin']) {
    const x = send(by, t0);
    await assert.rejects(waiting.decideCommand(x.id, 'approve', voice, t0 + 1000), e => e.status === 409 && e.message === 'Too late for a spoken yes. Decide it in Needs you.');
    assert.equal(cmds.getCommand(x.id, t0 + 1000).status, 'waiting');
  }
  const rl = send('lina', t0);
  await waiting.decideCommand(rl.id, 'reject', voice, t0 + 5000);
  assert.equal(cmds.getCommand(rl.id, t0 + 5000).status, 'rejected');
  const g = (await box.poll()).body;
  assert.equal((g.commands || g).length, 0);
});
