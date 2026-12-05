// STI Abnahme: the whole way of plan STI with stand-in nodes: a paired app reports its computer, a spoken instant
// command opens a view there without the model, "on the PC" redirects it.
// Run: node --experimental-sqlite --test --test-name-pattern='^STI Abnahme:' server/test/stimme.abnahme.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-sti-abn-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-sti-abn-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
process.env.OPENAI_API_KEY = 'sk-test';
process.env.ELEVENLABS_API_KEY = 'xi-test';
process.env.ELEVENLABS_API_URL = 'https://eleven.test';
process.env.ZENTRALE_DEVICE = 'srv-main';

const { stiRegistry, pairLink, fakeLink, pairDevice, reportComputer } = await import('./fixtures/sti-registry.js');

/* ---------- fake upstream APIs: the model, speech, and nothing else ---------- */
let heard = '';
const script = [];
const calls = [], fetched = [];

function sse(model, content, stopReason) {
  const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  let out = ev('message_start', { message: { id: 'msg_' + calls.length, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } } });
  content.forEach((b, index) => {
    out += ev('content_block_start', { index, content_block: { type: 'text', text: '' } });
    out += ev('content_block_delta', { index, delta: { type: 'text_delta', text: b.text } });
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
    return sse(body.model, next(body), 'end_turn');
  }
  if (u.endsWith('/v1/audio/transcriptions')) return new Response(JSON.stringify({ text: heard }), { headers: { 'content-type': 'application/json' } });
  if (u.startsWith('https://eleven.test/')) return new Response(Buffer.from('ID3-lina'));
  if (u === 'http://127.0.0.1:4020/lage') return new Response('{}', { status: 503 });
  fetched.push(u);
  throw new Error('no network in this test: ' + u);
};

const MASTER = 'test-master-token';
let app, db, setSetting, reg;
const modelCalls = () => calls.filter(c => c.stream);

async function turn(text, { token, query = '' }) {
  heard = text;
  const res = await app.fetch(new Request('http://test.local/api/voice/turn' + query, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'audio/wav' }, body: new Uint8Array(8000)
  }));
  assert.equal(res.status, 200);
  return res.json();
}
const getJson = async path => {
  const res = await app.fetch(new Request('http://test.local' + path, { headers: { Authorization: 'Bearer ' + MASTER } }));
  assert.equal(res.status, 200, path);
  return res.json();
};

test('STI Abnahme: ein Sofortbefehl vom Mac öffnet eine Ansicht auf dem Mac ohne Modellaufruf, «auf dem PC» lenkt ihn um', async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  ({ app } = await import('../src/app.js'));
  ({ setSetting } = await import('../src/settings.js'));
  reg = await import('../src/zentrale/registry.js');
  reg.setRegistry(stiRegistry());
  setSetting('lina', { people: [], quick: true, instant: true });

  const nodes = {};
  for (const id of ['box-one', 'box-two']) {
    const b = await pairLink(app, { name: id, kind: 'node', id });
    nodes[id] = fakeLink(app, b.token);
    await nodes[id].poll();
  }

  // a fresh desktop app reports its computer
  const dev = await pairDevice(app, 'Desk');
  const rep = await reportComputer(app, dev.token, 'desk-one.local', 'macos');
  assert.equal(rep.status, 200);
  assert.equal(rep.body.hub_device, 'box-one');
  const listed = await getJson('/api/devices');
  const rows = Array.isArray(listed) ? listed : listed.devices;
  assert.equal(rows.find(d => d.id === dev.id).hub_device, 'box-one');

  const opens = () => db.all("SELECT * FROM commands WHERE kind = 'open' ORDER BY rowid");
  const opensOf = async id => (await nodes[id].poll()).body.commands.filter(c => c.kind === 'open');
  const opened = async (said, query = '') => {
    const n = opens().length;
    const r = await turn(said, { token: dev.token, query });
    assert.equal(r.instant, true, said);
    assert.equal(modelCalls().length, 0, said);
    assert.equal(opens().length, n + 1, said);
    return { r, c: opens().at(-1) };
  };

  // 1: from the Mac, to the Mac
  let { r, c } = await opened('Öffne die Schnittliste');
  assert.equal(r.reply, 'Ich öffne Schnittliste auf dem Mac.');
  assert.deepEqual([c.kind, c.app, c.name, c.device, c.target], ['open', 'cut-app', 'liste', 'box-one', 'node']);
  const got = await opensOf('box-one');
  assert.equal(got.length, 1);
  assert.equal(got[0].id, c.id);
  assert.equal(got[0].app, 'cut-app');
  assert.equal(got[0].name, 'liste');
  assert.deepEqual(await opensOf('box-one'), []);
  assert.deepEqual(await opensOf('box-two'), []);
  const done = await nodes['box-one'].result(c.id, true, 'opened');
  assert.equal(done.status, 200);
  assert.equal(db.get('SELECT status FROM commands WHERE id = ?', c.id).status, 'done');
  const audit = await getJson('/api/zentrale/audit?limit=200');
  assert.ok(audit.lines.some(l => l.kind === 'open' && l.caller === 'lina'));

  // 2: "on the PC"
  ({ r, c } = await opened('Öffne die Schnittliste auf dem PC'));
  assert.equal(r.reply, 'Ich öffne Schnittliste auf dem PC.');
  assert.equal(c.device, 'box-two');
  assert.deepEqual(await opensOf('box-one'), []);
  assert.deepEqual((await opensOf('box-two')).map(x => x.id), [c.id]);

  // 3: the same pairing reports as the PC; the hint of the key goes first
  const rep2 = await reportComputer(app, dev.token, 'TOWER-01', 'windows');
  assert.equal(rep2.status, 200);
  assert.equal(rep2.body.hub_device, 'box-two');
  ({ c } = await opened('Öffne die Schnittliste'));
  assert.equal(c.device, 'box-two');
  assert.deepEqual((await opensOf('box-two')).map(x => x.id), [c.id]);
  assert.deepEqual(await opensOf('box-one'), []);
  ({ c } = await opened('Öffne die Schnittliste', '?computer=box-one'));
  assert.equal(c.device, 'box-one');
  assert.deepEqual((await opensOf('box-one')).map(x => x.id), [c.id]);

  // 4: what waits
  r = await turn('Zeig, was wartet', { token: dev.token });
  assert.equal(modelCalls().length, 0);
  assert.ok(r.ui.some(u => u.action === 'open_page' && u.data.page === 'needs'));
  assert.match(r.reply, /^(\d|Nichts wartet auf dich\.)/);

  // 5: the situation
  r = await turn('Wie ist die Lage?', { token: dev.token });
  assert.equal(r.instant, true);
  assert.equal(modelCalls().length, 0);

  // end: no model, no foreign address, four opens counted
  assert.equal(modelCalls().length, 0);   // a cache warm-up (not streamed, no output) is not a turn
  assert.ok(calls.every(c => !c.stream));
  assert.deepEqual(fetched, []);
  const ub = await getJson('/api/zentrale/usage?days=1');
  assert.equal(ub.days[ub.days.length - 1].open, 4);
});
