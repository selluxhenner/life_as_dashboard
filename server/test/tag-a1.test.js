// TAG A1: a spoken render and a spoken post through the Zentrale, with the model as a script.
// Run: node --experimental-sqlite --test server/test/tag-a1.test.js
import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-tag-a1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-tag-a1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
process.env.OPENAI_API_KEY = 'sk-test';
process.env.ELEVENLABS_API_KEY = 'xi-test';
process.env.ELEVENLABS_API_URL = 'https://eleven.test';
process.env.ZENTRALE_DEVICE = 'srv-main';

const { tagRegistry, roomLage, pairLink, fakeLink } = await import('./fixtures/tag-registry.js');

/* ---------- fake upstream APIs: the model, speech, the room app's lage, and nothing else ---------- */
let heard = '', script = [];
const calls = [], fetched = [];

function sse(model, content, stopReason) {
  const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  let out = ev('message_start', { message: { id: 'msg_' + calls.length, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } } });
  content.forEach((b, index) => {
    if (b.type === 'text') {
      out += ev('content_block_start', { index, content_block: { type: 'text', text: '' } });
      out += ev('content_block_delta', { index, delta: { type: 'text_delta', text: b.text } });
    } else {
      out += ev('content_block_start', { index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
      out += ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
    }
    out += ev('content_block_stop', { index });
  });
  out += ev('message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 20 } });
  out += ev('message_stop', {});
  return new Response(out, { headers: { 'content-type': 'text/event-stream' } });
}

globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('https://api.anthropic.com/')) {
    const body = JSON.parse(opts.body);
    calls.push(body);
    if (!body.stream) return new Response(JSON.stringify({ id: 'msg_warm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: 'max_tokens', stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } }), { headers: { 'content-type': 'application/json' } });
    const next = script.shift();
    assert.ok(next, 'unexpected extra model call');
    const content = next(body);
    return sse(body.model, content, content.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn');
  }
  if (u.endsWith('/v1/audio/transcriptions')) return new Response(JSON.stringify({ text: heard }), { headers: { 'content-type': 'application/json' } });
  if (u.startsWith('https://eleven.test/')) return new Response(Buffer.from('ID3-lina'));
  if (u === 'http://127.0.0.1:4370/lage/room-app') return new Response(JSON.stringify(roomLage(Date.now())), { headers: { 'content-type': 'application/json' } });
  fetched.push(u);
  throw new Error('no network in this test: ' + u);
};

let app, db, setSetting, reg, node, getCommand;
before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  ({ app } = await import('../src/app.js'));
  ({ setSetting } = await import('../src/settings.js'));
  reg = await import('../src/zentrale/registry.js');
  ({ getCommand } = await import('../src/zentrale/commands.js'));
  reg.setRegistry(tagRegistry());
  const b = await pairLink(app, { name: 'Box One', kind: 'node', id: 'box-one' });
  node = fakeLink(app, b.token);
  await node.poll();
});
beforeEach(() => { calls.length = 0; fetched.length = 0; script = []; setSetting('lina', { people: [], quick: true, instant: false }); });
afterEach(() => { assert.deepEqual(fetched, []); });

const MASTER = 'test-master-token';
async function api(method, path) {
  const res = await app.fetch(new Request('http://test.local' + path, { method, headers: { Authorization: 'Bearer ' + MASTER } }));
  return { status: res.status, body: await res.json().catch(() => null) };
}
const turn = async (text, query = '') => {
  heard = text;
  const r = await app.fetch(new Request('http://test.local/api/voice/turn' + query, {
    method: 'POST', headers: { Authorization: 'Bearer ' + MASTER, 'Content-Type': 'audio/wav' }, body: new Uint8Array(8000)
  }));
  assert.equal(r.status, 200);
  return r.json();
};
const modelCalls = () => calls.filter(c => c.stream);
const say = text => () => [{ type: 'text', text }];
const act = (text, input) => () => [{ type: 'text', text }, { type: 'tool_use', id: 'tu_1', name: 'act', input }];
const feedOf = id => db.all('SELECT * FROM lina_feed WHERE ref = ?', 'zc:' + id);
const auditOf = async id => (await api('GET', '/api/zentrale/audit?limit=200')).body.lines.filter(l => l.ref === id).reverse();
const actUsage = async () => (await api('GET', '/api/zentrale/usage?days=1')).body.days.at(-1).act;

test('TAG A1 B1: a spoken render runs on the Mac and Lina reports when it is done', async () => {
  const used = await actUsage();
  script.push(act('Rendering it.', { app: 'cut-app', action: 'render', args: { stueck: 'probe-bereit' } }));
  script.push(say('It is on its way.'));
  const r = await turn('Hey Lina, rendere das Video probe-bereit neu', '?wake=1');
  assert.deepEqual(r.awaiting || [], []);
  const { id } = db.get("SELECT id FROM commands WHERE app = 'cut-app' AND name = 'render' ORDER BY created_at DESC, rowid DESC");
  const cmd = getCommand(id);
  assert.ok(['sent', 'ready'].includes(cmd.status), cmd.status);

  const got = (await node.poll()).body.commands;
  assert.equal(got.length, 1);
  assert.deepEqual([got[0].id, got[0].app, got[0].name, got[0].args], [id, 'cut-app', 'render', { stueck: 'probe-bereit' }]);

  assert.equal((await node.result(id, true, 'rendered')).status, 200);
  assert.equal(getCommand(id).status, 'done');
  const feed = feedOf(id);
  assert.equal(feed.length, 1);
  assert.equal(feed[0].title, 'Cut Room · Render a piece: done');

  const lines = await auditOf(id);
  const a = lines.filter(l => l.kind === 'act'), res = lines.filter(l => l.kind === 'result');
  assert.equal(a.length, 1);
  assert.deepEqual([a[0].caller, a[0].app, a[0].name, a[0].risk], ['lina', 'cut-app', 'render', 'internal']);
  assert.equal(res.length, 1);
  assert.ok(lines.every(l => l.message === null));
  assert.equal(await actUsage() - used, 1);
});

test('TAG A1 B2: a spoken post waits for the yes and «Ja, mach» sends it without the model', async () => {
  const used = await actUsage();
  script.push(act('Shall I schedule it?', { app: 'cut-app', action: 'post', args: { projekt: 'probe', video: 'probe-bereit' } }));
  script.push(say('Waiting for your yes.'));
  const ask = await turn('Hey Lina, stell das Video ein', '?wake=1');
  assert.equal(ask.awaiting.length, 1);
  const id = ask.awaiting[0].id;
  assert.deepEqual(ask.awaiting, [{ id, summary: 'Approve: Cut Room · Schedule a video' }]);
  assert.equal(getCommand(id).status, 'waiting');
  assert.equal((await node.poll()).body.commands.length, 0);

  calls.length = 0;
  const yes = await turn('Ja, mach', '?awaiting=' + id);
  assert.equal(yes.reply, 'Freigegeben, es ist unterwegs.');
  assert.equal(modelCalls().length, 0);
  assert.equal(calls.length, 0);
  const cmd = getCommand(id);
  assert.ok(['ready', 'sent'].includes(cmd.status), cmd.status);
  assert.deepEqual([cmd.decidedBy, cmd.decidedHow], ['lina-voice', 'word']);

  const got = (await node.poll()).body.commands;
  assert.equal(got.length, 1);
  assert.deepEqual([got[0].id, got[0].name, got[0].args], [id, 'post', { projekt: 'probe', video: 'probe-bereit' }]);
  assert.equal((await node.result(id, true, 'scheduled')).status, 200);
  assert.equal(getCommand(id).status, 'done');
  const feed = feedOf(id);
  assert.equal(feed.length, 1);
  assert.equal(feed[0].title, 'Cut Room · Schedule a video: done');

  const lines = await auditOf(id);
  assert.deepEqual(lines.map(l => l.kind), ['act', 'decide', 'result']);
  assert.equal(lines[0].risk, 'outward');
  assert.equal(await actUsage() - used, 1);
});
