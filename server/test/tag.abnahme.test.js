// TAG Abnahme: one working day over taps only (HTTP routes of the app), without a model and without a voice: the lage,
// the work layout, a render, a post with a typed yes, a command for a computer that is off, a revoked node, and the log.
// Run: node --experimental-sqlite --test --test-name-pattern='^TAG Abnahme:' server/test/tag.abnahme.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-tag-abn-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-tag-abn-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
process.env.OPENAI_API_KEY = 'sk-test';
process.env.ELEVENLABS_API_KEY = 'xi-test';
process.env.ELEVENLABS_API_URL = 'https://eleven.test';
process.env.ZENTRALE_DEVICE = 'srv-main';

const { tagRegistry, roomLage, pairLink, fakeLink, pairDevice, reportComputer } = await import('./fixtures/tag-registry.js');

/* ---------- fake upstream APIs: the model (must never be called), the room app's lage, nothing else ---------- */
const calls = [], fetched = [];

globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('https://api.anthropic.com/')) {
    const body = JSON.parse(opts.body);
    calls.push(body);
    if (!body.stream) return new Response(JSON.stringify({ id: 'msg_warm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: 'max_tokens', stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } }), { headers: { 'content-type': 'application/json' } });
    assert.fail('unexpected model turn');
  }
  if (u === 'http://127.0.0.1:4370/lage/room-app') return new Response(JSON.stringify(roomLage(Date.now())), { headers: { 'content-type': 'application/json' } });
  if (u === 'http://127.0.0.1:4020/lage') return new Response('{}', { status: 503 }); // the loop app of the shared fixture, down
  fetched.push(u);
  throw new Error('no network in this test: ' + u);
};

const MASTER = 'test-master-token';
const modelCalls = () => calls.filter(c => c.stream);

test('TAG Abnahme: Lage, Fenster, Aktion, Freigabe, ausgeschalteter Rechner und Widerruf in einem Durchgang', async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate();
  const db = dbm.db;
  const { app } = await import('../src/app.js');
  const { setSetting } = await import('../src/settings.js');
  const reg = await import('../src/zentrale/registry.js');
  const { getCommand } = await import('../src/zentrale/commands.js');
  reg.setRegistry(tagRegistry());
  setSetting('lina', { people: [], quick: true, instant: true });

  const bodies = [];
  const request = async (method, path, token, body) => {
    const res = await app.fetch(new Request('http://test.local' + path, {
      method, headers: { Authorization: 'Bearer ' + token, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    }));
    const text = await res.text();
    bodies.push(text);
    return { status: res.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() };
  };

  // box-one (the Mac) is polling, box-two (the PC) is paired and never polls: it is off
  const one = await pairLink(app, { name: 'box-one', kind: 'node', id: 'box-one' });
  const oneNode = fakeLink(app, one.token);
  await oneNode.poll();
  const two = await pairLink(app, { name: 'box-two', kind: 'node', id: 'box-two' });
  const twoNode = fakeLink(app, two.token);

  const dev = await pairDevice(app, 'Desk');
  const rep = await reportComputer(app, dev.token, 'desk-one.local', 'macos');
  assert.equal(rep.status, 200);
  const T = dev.token;

  // ---- the lage ----
  const lg = await request('GET', '/api/zentrale/lage?seen=1', T);
  assert.equal(lg.status, 200, lg.text);
  const room = lg.body.ventures.find(v => v.id === 'nest').apps.find(a => a.id === 'room-app');
  assert.equal(room.line, '2 new today, 1 liked');

  // ---- the windows ----
  const lay = await request('POST', '/api/zentrale/layout', T, { venture: 'nest' });
  assert.equal(lay.status, 200, lay.text);
  assert.equal(lay.body.opened.length, 3);
  assert.ok(lay.body.opened.every(o => o.device === 'box-one'));
  const opens = (await oneNode.poll()).body.commands;
  assert.deepEqual(opens.map(c => [c.kind, `${c.app}/${c.name}`]), [['open', 'cut-app/liste'], ['open', 'room-app/board'], ['open', 'cut-app/stueck']]);
  for (const c of opens) assert.equal((await oneNode.result(c.id, true, 'opened')).status, 200);

  // ---- the action ----
  const rn = await request('POST', '/api/zentrale/act', T, { app: 'cut-app', action: 'render', args: { stueck: 'probe-bereit' } });
  assert.equal(rn.status, 200, rn.text);
  const renderId = rn.body.command;
  const rGot = (await oneNode.poll()).body.commands;
  assert.deepEqual(rGot.map(c => c.id), [renderId]);
  assert.equal((await oneNode.result(renderId, true, 'rendered')).status, 200);
  assert.equal(getCommand(renderId).status, 'done');
  assert.deepEqual(db.all('SELECT title FROM lina_feed WHERE ref = ?', 'zc:' + renderId).map(f => f.title), ['Cut Room · Render a piece: done']);

  // ---- the approval ----
  const po = await request('POST', '/api/zentrale/act', T, { app: 'cut-app', action: 'post', args: { projekt: 'probe', video: 'probe-bereit' } });
  assert.equal(po.status, 202, po.text);
  const postId = po.body.command;
  assert.equal(getCommand(postId).status, 'waiting');
  assert.deepEqual((await oneNode.poll()).body.commands, []);
  const wt = await request('GET', '/api/zentrale/waiting', T);
  assert.ok(wt.body.items.some(i => i.id === postId), 'post in Needs you');
  const dc = await request('POST', `/api/zentrale/waiting/${postId}/decide`, T, { option: 'approve' });
  assert.equal(dc.status, 200, dc.text);
  const pGot = (await oneNode.poll()).body.commands;
  assert.deepEqual(pGot.map(c => c.id), [postId]);
  assert.equal((await oneNode.result(postId, true, 'scheduled')).status, 200);
  assert.equal(getCommand(postId).status, 'done');

  // ---- a computer that is off ----
  const off = await request('POST', '/api/zentrale/open', T, { app: 'room-app', view: 'board', device: 'box-two' });
  assert.equal(off.status, 200, off.text);
  const offId = off.body.command;
  assert.equal(off.body.status, 'sent');
  assert.equal(off.body.online, false);
  assert.equal(getCommand(offId, Date.now() + 600001).status, 'expired');
  assert.deepEqual((await twoNode.poll()).body.commands, []);

  // ---- the revoke ----
  // the wait of a long-poll is an unref'd timer on the server: hold the loop open so a bare process (CI) still reaches its end
  const keepAlive = setInterval(() => {}, 100);
  const waiting = oneNode.poll(1);
  await new Promise(r => setTimeout(r, 50));
  const t0 = Date.now();
  const del = await request('DELETE', `/api/links/${one.id}`, MASTER);
  assert.equal(del.status, 200, del.text);
  const ended = await waiting.finally(() => clearInterval(keepAlive));
  assert.equal(ended.status, 200);
  assert.deepEqual(ended.body.commands, []);
  assert.ok(Date.now() - t0 < 60000);
  assert.equal((await oneNode.poll()).status, 401);
  assert.equal((await oneNode.result(renderId, true, 'x')).status, 401);
  assert.equal((await oneNode.snapshot({ v: 1, at: Date.now(), source: { device: 'box-one', kind: 'node', id: 'box-one' }, apps: [] })).status, 401);

  // ---- the log ----
  const au = await request('GET', '/api/zentrale/audit?limit=200', T);
  assert.equal(au.status, 200, au.text);
  const lines = au.body.lines;
  const ids = [...opens.map(c => c.id), renderId, postId, offId];
  assert.equal(new Set(ids).size, 6);
  for (const id of ids) {
    const l = lines.filter(x => x.ref === id);
    assert.ok(l.length > 0, id);
    for (const x of l) {
      assert.equal(x.caller, 'kevin');
      assert.ok(x.app && x.name && x.risk && x.outcome, JSON.stringify(x));
      assert.equal(x.message, null);
    }
  }
  assert.ok(lines.some(x => x.ref === postId && x.kind === 'decide'));
  assert.ok(lines.some(x => x.ref === offId && x.kind === 'expire'));

  // ---- the count ----
  const ub = await request('GET', '/api/zentrale/usage?days=1', MASTER);
  const today = ub.body.days[ub.body.days.length - 1];
  assert.equal(today.lage, 1);
  assert.equal(today.act, 2);
  assert.equal(today.open, 4);

  // ---- the end ----
  assert.equal(modelCalls().length, 0);
  assert.deepEqual(fetched, []);
  const all = bodies.join('\n');
  for (const bad of ['cut-cli', 'cut-app.invalid', 'room-app.invalid', T, MASTER, one.token, two.token]) assert.ok(!all.includes(bad), bad);
});
