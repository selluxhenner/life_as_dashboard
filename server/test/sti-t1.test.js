// STI T1: instant commands "open <view>" and "show what's waiting", without the model, and their place in the voice turn.
// Run: node --experimental-sqlite --test server/test/sti-t1.test.js
import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-sti-t1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-sti-t1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
process.env.OPENAI_API_KEY = 'sk-test';
process.env.ELEVENLABS_API_KEY = 'xi-test';
process.env.ELEVENLABS_API_URL = 'https://eleven.test';
process.env.ZENTRALE_DEVICE = 'srv-main';

const { stiRegistry, pairLink, fakeLink, pairDevice } = await import('./fixtures/sti-registry.js');

/* ---------- fake upstream APIs: the model, speech, and nothing else ---------- */
let heard = '', script = [];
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

let app, db, setSetting, reg, spk, tpl, dev;
const nodes = {};
before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  ({ app } = await import('../src/app.js'));
  ({ setSetting } = await import('../src/settings.js'));
  reg = await import('../src/zentrale/registry.js');
  spk = await import('../src/zentrale/speaker.js');
  tpl = await import('../src/voice/templates.js');
  reg.setRegistry(stiRegistry());
  for (const id of ['box-one', 'box-two']) {
    const b = await pairLink(app, { name: id, kind: 'node', id });
    nodes[id] = fakeLink(app, b.token);
    await nodes[id].poll();
  }
  dev = await pairDevice(app, 'Desk');
  db.run("UPDATE devices SET hub_device = 'box-one' WHERE id = ?", dev.id);
});
beforeEach(() => {
  calls.length = 0; fetched.length = 0; script = [];
  reg.setRegistry(stiRegistry());
  setSetting('lina', { people: [], quick: true, instant: true });
});
afterEach(() => { assert.deepEqual(fetched, []); });

const modelCalls = () => calls.filter(c => c.stream);
const world = (speaker, extra = {}) => spk.withSpeaker(speaker, () => ({ todos: [], events: [], lage: null, ...pickWorld(), speaker, ...extra }));
const pickWorld = () => { const w = tpl.loadWorld(); return { views: w.views, devices: w.devices }; };
const plan = (text, w) => tpl.planCommand(text, w);
const SCHNITT = { app: 'cut-app', view: 'liste' };

test('STI T1 B1: an open sentence becomes one open_view call on the speaker\'s computer or the one named, else it falls through', () => {
  const w = world('box-one');
  assert.ok(w.views.some(v => v.app === 'cut-app' && v.view === 'liste' && v.label === 'Schnittliste' && v.appLabel === 'Cut Room'));
  assert.equal(w.devices.length, stiRegistry().devices.length);

  let p = plan('Öffne die Schnittliste', w);
  assert.equal(p.lang, 'de');
  assert.equal(p.kind, 'open_view');
  assert.deepEqual(p.calls, [{ name: 'open_view', input: { ...SCHNITT, device: 'box-one' } }]);
  assert.equal(p.expect, 'Ich öffne Schnittliste auf dem Mac.');

  p = plan('Öffne die Schnittliste auf dem PC', w);
  assert.equal(p.calls[0].input.device, 'box-two');
  assert.equal(p.expect, 'Ich öffne Schnittliste auf dem PC.');

  p = plan('Hey Lina, open the Schnittliste on the Mac', w);
  assert.equal(p.lang, 'en');
  assert.equal(p.expect, 'Opening Schnittliste on the Mac.');

  for (const s of ['öffne Cut Room Schnittliste', 'open cut-app liste']) {
    assert.deepEqual(plan(s, w).calls[0].input, { ...SCHNITT, device: 'box-one' }, s);
  }

  // no speaker, or one the view does not run on: route() chooses
  for (const sp of [null, 'srv-main']) {
    p = plan('Öffne die Schnittliste', world(sp));
    assert.deepEqual(p.calls, [{ name: 'open_view', input: SCHNITT }]);
    assert.equal(p.expect, 'Ich öffne Schnittliste.');
  }

  // a computer that is not known: the model asks
  assert.equal(plan('Öffne die Schnittliste auf dem Toaster', w), null);

  // not a view: the block falls through as if there were no views
  const bare = { ...w, views: [] };
  for (const s of ['Öffne den Kalender', 'zeig mir die Termine am Montag']) assert.deepEqual(plan(s, w), plan(s, bare), s);

  // two views with the same label: no instant command
  const twin = stiRegistry();
  const copy = JSON.parse(JSON.stringify(twin.apps.find(a => a.id === 'cut-app')));
  copy.id = 'cut-two'; copy.name = 'Cut Two';
  twin.apps.push(copy);
  reg.setRegistry(twin);
  const w2 = world('box-one');
  assert.equal(w2.views.filter(v => v.label === 'Schnittliste').length, 2);
  assert.deepEqual(plan('Öffne die Schnittliste', w2), plan('Öffne die Schnittliste', { ...w2, views: [] }));
  assert.equal(plan('Öffne Cut Two Schnittliste', w2).calls[0].input.app, 'cut-two');

  // no grant for lina: no view
  const closed = stiRegistry(); closed.grants = [];
  reg.setRegistry(closed);
  assert.deepEqual(tpl.loadWorld().views, []);
  reg.setRegistry(stiRegistry());

  // after: what the run did
  const de = plan('Öffne die Schnittliste auf dem PC', w), en = plan('open the Schnittliste on the PC', w);
  assert.equal(de.after([{ result: { status: 'sent', device: 'box-two', online: true } }]), 'Ich öffne Schnittliste auf dem PC.');
  assert.equal(de.after([{ result: { status: 'sent', device: 'box-two', online: false } }]), 'Der PC ist aus; es öffnet sich, wenn er in 10 Minuten wieder da ist.');
  assert.equal(de.after([{ result: { status: 'refused', reason: 'box-two has no link' } }]), 'Das hat nicht geklappt: box-two has no link');
  assert.equal(en.after([{ result: { status: 'sent', device: 'box-two', online: false } }]), 'The PC is off; it opens if it is back within 10 minutes.');
  assert.equal(en.after([{ result: { status: 'sent', device: 'box-two', online: true } }]), 'Opening Schnittliste on the PC.');
  assert.equal(en.after([{ result: { status: 'refused', reason: 'no link' } }]), 'That didn’t work: no link');
  assert.equal(plan('Öffne die Schnittliste', world(null)).after([{ result: { status: 'sent', device: 'box-one', online: true } }]), 'Ich öffne Schnittliste auf dem Mac.');
  assert.equal(plan('Öffne die Schnittliste', world(null)).after([{ result: { status: 'sent', online: true } }]), 'Ich öffne Schnittliste.');

  // an old caller without views or waiting: neither command
  assert.equal(plan('Öffne die Schnittliste', { todos: [], events: [], lage: null }), null);
});

test('STI T1 B2: show what\'s waiting opens Needs you and says how many things wait', () => {
  const long = 'Approve the invented archive of the long winter shoot with every take ever made';
  assert.ok(long.length > 60);
  const t = ['Approve the invented price list', 'Reply to the invented supplier', long, 'Fourth invented item'];
  const base = { todos: [], events: [], lage: null };
  const withItems = n => ({ ...base, waiting: { items: t.slice(0, n).map(title => ({ title })) } });
  const cut = long.slice(0, 60);

  const cases = [
    ['Zeig, was wartet', 'de', ['Nichts wartet auf dich.', `1 Sache wartet auf dich: ${t[0]}.`, `4 Sachen warten auf dich: ${t[0]}, ${t[1]} und ${cut}.`]],
    ["What's waiting?", 'en', ['Nothing needs you.', `1 thing needs you: ${t[0]}.`, `4 things need you: ${t[0]}, ${t[1]} and ${cut}.`]]
  ];
  for (const [said, lang, [none, one, four]] of cases) {
    for (const [n, say] of [[0, none], [1, one], [4, four]]) {
      const p = plan(said, withItems(n));
      assert.equal(p.lang, lang, said);
      assert.equal(p.kind, 'waiting');
      assert.deepEqual(p.calls, [{ name: 'open_page', input: { page: 'needs' } }]);
      assert.equal(p.expect, say);
      assert.equal(p.done, p.expect);
    }
  }
  for (const s of ['was wartet auf mich', 'was muss ich entscheiden', 'zeig mir Needs you']) {
    assert.equal(plan(s, withItems(1)).expect, `1 Sache wartet auf dich: ${t[0]}.`, s);
  }
  for (const s of ['show me what\'s waiting', 'what needs me', 'open Needs you']) {
    assert.equal(plan(s, withItems(1)).expect, `1 thing needs you: ${t[0]}.`, s);
  }
  assert.equal(plan('Zeig, was wartet', { ...base, waiting: null }), null);
  assert.ok(!plan('Zeig, was wartet', base) || plan('Zeig, was wartet', base).kind !== 'waiting');   // without waiting: not this command
});

async function turn(text, { token = dev.token, query = '' } = {}) {
  heard = text;
  const res = await app.fetch(new Request('http://test.local/api/voice/turn' + query, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'audio/wav' }, body: new Uint8Array(8000)
  }));
  assert.equal(res.status, 200);
  return res.json();
}
const opens = () => db.get("SELECT COUNT(*) n FROM commands WHERE kind = 'open'").n;
const lastOpen = () => db.get("SELECT * FROM commands WHERE kind = 'open' ORDER BY rowid DESC");
const answer = text => () => [{ type: 'text', text }];

test('STI T1 B3: through the voice turn an open sentence runs without the model on the speaker\'s computer', async () => {
  let before = opens();
  let r = await turn('Öffne die Schnittliste');
  assert.equal(r.instant, true);
  assert.equal(modelCalls().length, 0);
  assert.equal(r.reply, 'Ich öffne Schnittliste auf dem Mac.');
  assert.equal(opens(), before + 1);
  let c = lastOpen();
  assert.deepEqual([c.kind, c.app, c.name, c.device, c.target, c.status], ['open', 'cut-app', 'liste', 'box-one', 'node', 'ready']);
  const got = await nodes['box-one'].poll();
  assert.ok(got.body.commands.some(x => x.id === c.id));

  r = await turn('Öffne die Schnittliste auf dem PC');
  assert.equal(r.reply, 'Ich öffne Schnittliste auf dem PC.');
  assert.equal(lastOpen().device, 'box-two');
  r = await turn('Öffne die Schnittliste', { query: '?computer=box-two' });
  assert.equal(lastOpen().device, 'box-two');
  assert.equal(r.instant, true);

  before = opens();
  r = await turn('Open the Shop App Board');
  assert.equal(r.instant, true);
  assert.equal(modelCalls().length, 0);
  c = lastOpen();
  assert.deepEqual([c.app, c.name, c.device], ['shop-app', 'board', 'box-one']);
  assert.equal(opens(), before + 1);

  r = await turn('Zeig, was wartet');
  assert.equal(modelCalls().length, 0);
  assert.ok(r.ui.some(u => u.action === 'open_page' && u.data.page === 'needs'));

  before = opens();
  script.push(answer('The board has nothing new.'));
  r = await turn('What is on the Shop App Board?');
  assert.equal(modelCalls().length, 1);
  assert.equal(opens(), before);
  assert.notEqual(r.instant, true);

  setSetting('lina', { people: [], quick: true, instant: false });
  calls.length = 0;
  script.push(answer('Opening it.'));
  r = await turn('Öffne die Schnittliste');
  assert.equal(modelCalls().length, 1);
  assert.equal(opens(), before);
});
