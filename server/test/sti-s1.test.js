// STI S1: the speaker at the server: PUT /api/devices/self, the speaker in the voice and chat routes, the rule in route().
// Run: node --experimental-sqlite --test server/test/sti-s1.test.js
import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-sti-s1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-sti-s1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
process.env.OPENAI_API_KEY = 'sk-test';
process.env.ELEVENLABS_API_KEY = 'xi-test';
process.env.ELEVENLABS_API_URL = 'https://eleven.test';
process.env.ZENTRALE_DEVICE = 'srv-main';

const { stiRegistry, pairLink, fakeLink, pairDevice, reportComputer } = await import('./fixtures/sti-registry.js');
const MASTER = process.env.API_TOKEN;

/* ---------- fake upstream APIs: the model, speech, and nothing else ---------- */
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
  if (u === 'http://127.0.0.1:4020/lage') return new Response('{}', { status: 503 });
  fetched.push(u);
  throw new Error('no network in this test: ' + u);
};

let app, db, setSetting, reg, actMod, spk, dev;
before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  ({ app } = await import('../src/app.js'));
  ({ setSetting } = await import('../src/settings.js'));
  reg = await import('../src/zentrale/registry.js');
  actMod = await import('../src/zentrale/act.js');
  spk = await import('../src/zentrale/speaker.js');
  reg.setRegistry(stiRegistry());
  for (const id of ['box-one', 'box-two']) {
    const b = await pairLink(app, { name: id, kind: 'node', id });
    await fakeLink(app, b.token).poll();
  }
  dev = await pairDevice(app, 'Desk');
});
beforeEach(() => { calls.length = 0; fetched.length = 0; script = []; reg.setRegistry(stiRegistry()); });
afterEach(() => { assert.deepEqual(fetched, []); });

async function api(method, path, token, body) {
  const res = await app.fetch(new Request('http://test.local' + path, {
    method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body === undefined ? undefined : JSON.stringify(body)
  }));
  return { status: res.status, body: await res.json().catch(() => null) };
}
const hub = id => db.get('SELECT hub_device FROM devices WHERE id = ?', id).hub_device;
const view = (extra = {}, now) => actMod.openView({ caller: 'kevin', app: 'cut-app', view: 'liste', ...extra }, now);

test('STI S1 B1: PUT /api/devices/self sets hub_device from hostname and os and GET /api/devices shows it', async () => {
  let r = await reportComputer(app, dev.token, 'desk-one.local', 'macos');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, hub_device: 'box-one' });
  assert.equal(hub(dev.id), 'box-one');
  r = await reportComputer(app, dev.token, 'TOWER-01', 'windows');
  assert.deepEqual(r.body, { ok: true, hub_device: 'box-two' });
  assert.equal(hub(dev.id), 'box-two');

  r = await reportComputer(app, MASTER, 'desk-one', 'macos');
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'The master token is no device');
  for (const b of [{ os: 'macos' }, { hostname: 'desk-one', os: 5 }, { hostname: 'a'.repeat(254), os: 'macos' }, { hostname: 'desk-one' }]) {
    r = await api('PUT', '/api/devices/self', dev.token, b);
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'hostname and os are required');
  }
  r = await reportComputer(app, dev.token, 'nobody', 'macos');
  assert.equal(r.status, 422);
  assert.equal(r.body.error, 'no device matches hostname nobody');
  assert.equal(hub(dev.id), 'box-two');

  const empty = stiRegistry(); empty.rev = null;
  reg.setRegistry(empty);
  r = await reportComputer(app, dev.token, 'desk-one', 'macos');
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'registry not loaded');
  reg.setRegistry(stiRegistry());

  const other = await pairDevice(app, 'Other');
  const list = (await api('GET', '/api/devices', MASTER)).body.devices;
  assert.equal(list.find(d => d.id === dev.id).hub_device, 'box-two');
  assert.equal(list.find(d => d.id === other.id).hub_device, null);
});

test('STI S1 B2: openView without a device goes to the speaker\'s computer when the view runs there', async () => {
  let r = await spk.withSpeaker('box-two', () => view());
  assert.equal(r.status, 'sent');
  assert.equal(r.device, 'box-two');
  assert.equal((await view()).device, 'box-one');
  assert.equal((await spk.withSpeaker('box-two', () => view({ device: 'box-one' }))).device, 'box-one');
  assert.equal((await spk.withSpeaker('srv-main', () => view())).device, 'box-one');
  assert.equal((await spk.withSpeaker('box-two', () => actMod.openView({ caller: 'kevin', app: 'desk-tool', view: 'panel' }))).device, 'box-one');

  const later = Date.now() + 4 * 60 * 1000;
  r = await spk.withSpeaker('box-two', () => view({}, later));
  assert.equal(r.device, 'box-two');
  assert.equal(r.online, false);
  assert.equal((await view({}, later)).device, 'box-one');

  const a = await spk.withSpeaker('box-two', () => actMod.act({ caller: 'orch', app: 'desk-tool', action: 'ping' }));
  assert.equal(a.device, 'box-one');
});

test('STI S1 B3: a voice turn and an agent chat carry the speaker, the computer hint wins and the master token chooses as before', async () => {
  db.run("UPDATE devices SET hub_device = 'box-two' WHERE id = ?", dev.id);
  setSetting('lina', { people: [], quick: true, instant: false });
  const open = () => script.push(
    () => [{ type: 'tool_use', id: 'tu_o', name: 'open_view', input: { app: 'cut-app', view: 'liste' } }],
    () => [{ type: 'text', text: 'Done.' }]);
  const lastOpen = () => db.get("SELECT * FROM commands WHERE kind = 'open' ORDER BY rowid DESC");
  const turn = async (token, query = '') => {
    heard = 'open the cut room list';
    open();
    const res = await app.fetch(new Request('http://test.local/api/voice/turn' + query, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'audio/wav' }, body: new Uint8Array(8000)
    }));
    assert.equal(res.status, 200);
    await res.json();
    return lastOpen();
  };
  let c = await turn(dev.token);
  assert.equal(c.kind, 'open');
  assert.equal(c.device, 'box-two');
  assert.equal((await turn(dev.token, '?computer=box-one')).device, 'box-one');
  assert.equal((await turn(dev.token, '?computer=nope')).device, 'box-two');
  assert.equal((await turn(MASTER)).device, 'box-one');

  const before = db.get("SELECT COUNT(*) n FROM commands WHERE kind = 'open'").n;
  open();
  const res = await app.fetch(new Request('http://test.local/api/agent/chat', {
    method: 'POST', headers: { Authorization: 'Bearer ' + dev.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'open the cut room list' })
  }));
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(text.includes('"type":"done"'));
  assert.equal(db.get("SELECT COUNT(*) n FROM commands WHERE kind = 'open'").n, before + 1);
  assert.equal(lastOpen().device, 'box-two');
  assert.equal(spk.currentSpeaker(), null);
});
