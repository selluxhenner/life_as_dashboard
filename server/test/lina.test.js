// Lina's quick spoken turns against a fake Claude API: what is sent (fast model, no thinking, the snapshot), and that a
// change is done in one model call while lookups and failures still get a second one. Run: npm test (inside server/)
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-lina-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-lina-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
process.env.OPENAI_API_KEY = 'sk-test';                  // speech-to-text
process.env.ELEVENLABS_API_KEY = 'xi-test';              // the voice
process.env.ELEVENLABS_API_URL = 'https://eleven.test';

/* ---------- fake upstream APIs (installed before the SDK captures fetch) ---------- */
let heard = '', script = [], sttCalls = 0;
const calls = [], tts = [];
const realFetch = globalThis.fetch;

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
    if (!body.stream) {                                   // the cache warm-up (max_tokens 0)
      return new Response(JSON.stringify({ id: 'msg_warm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: 'max_tokens', stop_sequence: null, usage: { input_tokens: 5, cache_creation_input_tokens: 4000, output_tokens: 0 } }), { headers: { 'content-type': 'application/json' } });
    }
    const next = script.shift();
    assert.ok(next, 'unexpected extra model call');
    const content = await next(body);                    // a script step may take its time (a slow lookup)
    return sse(body.model, content, content.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn');
  }
  if (u.endsWith('/v1/audio/transcriptions')) return (sttCalls++, new Response(JSON.stringify({ text: heard }), { headers: { 'content-type': 'application/json' } }));
  if (u === 'https://eleven.test/v1/single-use-token/realtime_scribe') {
    assert.equal(opts.headers['xi-api-key'], 'xi-test');
    return new Response(JSON.stringify({ token: 'sutkn_test' }), { headers: { 'content-type': 'application/json' } });
  }
  if (u.startsWith('https://eleven.test/')) {
    tts.push({ path: new URL(u).pathname, body: JSON.parse(opts.body) });
    return new Response(Buffer.from('ID3-lina'));
  }
  return realFetch(url, opts);
};

let app, db, setSetting, localDate, addDays;
before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate();
  db = dbm.db;
  ({ app } = await import('../src/app.js'));
  ({ setSetting } = await import('../src/settings.js'));
  ({ localDate, addDays } = await import('../src/lib/time.js'));
});
// instant commands off: these tests are about the model path (the prepared commands have their own test below)
beforeEach(() => { calls.length = 0; tts.length = 0; script = []; setSetting('lina', { people: [], quick: true, instant: false }); });

async function api(method, path, body) {
  const res = await app.fetch(new Request('http://test.local' + path, {
    method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-master-token' }, body: body === undefined ? undefined : JSON.stringify(body)
  }));
  return { status: res.status, body: await res.json().catch(() => null) };
}
const turn = (text, query = '') => {
  heard = text;
  return app.fetch(new Request('http://test.local/api/voice/turn' + query, {
    method: 'POST', headers: { Authorization: 'Bearer test-master-token', 'Content-Type': 'audio/wav' }, body: new Uint8Array(8000)
  })).then(r => r.json());
};
const modelCalls = () => calls.filter(c => c.stream);
const systemText = body => body.system.map(b => b.text).join('\n');

test('a spoken change is one fast model call: Haiku, no thinking, everything Lina needs in the prompt', async () => {
  const gym = (await api('POST', '/api/todos', { title: 'Gym', due: localDate() })).body;
  const tomorrow = addDays(localDate(), 1);
  script.push(body => [
    { type: 'text', text: 'Added “Buy milk” for tomorrow.' },
    { type: 'tool_use', id: 'tu_1', name: 'create_todo', input: { title: 'Buy milk', due: tomorrow } }
  ]);
  const r = await turn('Hey Lina, add buy milk for tomorrow', '?wake=1');

  assert.equal(r.reply, 'Added “Buy milk” for tomorrow.');
  assert.equal(r.heard, 'add buy milk for tomorrow');
  assert.deepEqual(r.tools.map(t => [t.name, t.status]), [['create_todo', 'done']]);
  assert.equal(modelCalls().length, 1);                                  // no second call just to confirm
  const todo = db.get("SELECT * FROM todos WHERE title = 'Buy milk'");
  assert.equal(todo.due, tomorrow);
  assert.equal(todo.source, 'voice');

  const [req] = modelCalls();
  assert.equal(req.model, 'claude-haiku-5-5');
  assert.deepEqual(req.thinking, { type: 'disabled' });
  assert.equal(req.output_config.effort, 'low');
  assert.equal(req.fallbacks, undefined);                               // Haiku 5.5 has no server-side fallback
  assert.deepEqual(req.cache_control, { type: 'ephemeral' });
  assert.ok(req.tools.some(t => t.name === 'check_habit'));
  const sys = systemText(req);
  assert.match(sys, new RegExp(`${gym.id} \\| Gym \\| due ${localDate()}`));   // ids at hand: no list_todos first
  assert.match(sys, new RegExp(`${tomorrow} \\(tomorrow\\)`));

  // the warm-up ran while the speech was transcribed, with the same cached prefix
  const warm = calls.find(c => !c.stream);
  assert.equal(warm.max_tokens, 0);
  assert.deepEqual(warm.system, req.system.slice(0, 2));
  assert.deepEqual(warm.tools, req.tools);
  assert.deepEqual(warm.thinking, req.thinking);
  assert.equal(warm.cache_control, undefined);

  // the reply is spoken with ElevenLabs Flash
  assert.equal(tts.length, 1);
  assert.match(tts[0].path, /^\/v1\/text-to-speech\//);
  assert.equal(tts[0].body.model_id, 'eleven_flash_v2_5');
  assert.equal(Buffer.from(r.audio, 'base64').toString(), 'ID3-lina');
});

test('habits and notes by voice land in the synced documents the app reads', async () => {
  const t = Date.now();
  await api('POST', '/api/docs/sync', { since: 0, upserts: [{ key: 'habit:id_read', value: { id: 'id_read', label: 'Read 20 pages', icon: '◆', history: {}, mode: 'daily', createdAt: localDate() }, updatedAt: t }] });
  const cursor = (await api('POST', '/api/docs/sync', { since: 0, upserts: [] })).body.cursor;

  script.push(body => {
    assert.match(systemText(body), /id_read \| Read 20 pages \| daily/);
    return [
      { type: 'text', text: 'Ticked off reading and noted your idea.' },
      { type: 'tool_use', id: 'tu_h', name: 'check_habit', input: { id: 'id_read' } },
      { type: 'tool_use', id: 'tu_n', name: 'add_note', input: { title: 'Idea', body: 'A widget for the gym plan' } },
      { type: 'tool_use', id: 'tu_a', name: 'add_habit', input: { label: 'Stretch', mode: 'weekly', target: 4 } }
    ];
  });
  const r = await turn('I read today, note the idea a widget for the gym plan, and add stretching four times a week');
  assert.equal(r.reply, 'Ticked off reading and noted your idea.');
  assert.equal(modelCalls().length, 1);

  const docs = (await api('POST', '/api/docs/sync', { since: cursor, upserts: [] })).body.docs;
  const read = docs.find(d => d.key === 'habit:id_read');
  assert.equal(read.value.history[localDate()], true);
  const note = docs.find(d => d.key.startsWith('capture:'));
  assert.equal(note.value.type, 'note');
  assert.equal(note.value.text, 'Idea: A widget for the gym plan');
  const stretch = docs.find(d => d.key.startsWith('habit:') && d.value.label === 'Stretch');
  assert.deepEqual([stretch.value.mode, stretch.value.target], ['weekly', 4]);

  script.push(() => [
    { type: 'text', text: 'Deleted the habit “Stretch”.' },
    { type: 'tool_use', id: 'tu_d', name: 'delete_habit', input: { id: stretch.value.id, label: 'Stretch' } }
  ]);
  await turn('delete the stretching habit');
  const after = (await api('POST', '/api/docs/sync', { since: 0, upserts: [] })).body.docs.find(d => d.key === stretch.key);
  assert.equal(after.deleted, true);
});

test('instant commands: the usual ones skip the model entirely, and a cancel still asks first', async () => {
  setSetting('lina', { people: [], quick: true, instant: true });
  const { zonedInstant } = await import('../src/lib/time.js');
  const tomorrow = addDays(localDate(), 1);

  let r = await turn('Hey Lina, add pick up the parcel for tomorrow', '?wake=1');
  assert.equal(r.reply, 'Added “Pick up the parcel” for tomorrow.');
  assert.equal(r.instant, true);
  assert.equal(modelCalls().length, 0);                                  // no model call at all
  assert.deepEqual(r.tools.map(t => [t.name, t.status]), [['create_todo', 'done']]);
  const todo = db.get("SELECT * FROM todos WHERE title = 'Pick up the parcel'");
  assert.deepEqual([todo.due, todo.source], [tomorrow, 'voice']);
  assert.equal(tts.length, 1);                                           // voiced while the change ran, used as is
  assert.equal(tts[0].body.model_id, 'eleven_flash_v2_5');
  assert.equal(Buffer.from(r.audio, 'base64').toString(), 'ID3-lina');

  r = await turn('mark pick up the parcel as done', '?conversationId=' + r.conversationId);
  assert.equal(r.reply, 'Marked “Pick up the parcel” as done.');
  assert.equal(db.get('SELECT done FROM todos WHERE id = ?', todo.id).done, 1);
  // the exchange is in the conversation, so the model has it for a follow-up
  const said = db.all('SELECT role, content FROM agent_messages WHERE conversation_id = ? ORDER BY id', r.conversationId).map(m => m.role);
  assert.deepEqual(said, ['user', 'assistant', 'user', 'assistant']);

  db.run(`INSERT INTO calendar_events (id, connection_id, kind, title, start, end, all_day, updated_at) VALUES (?, 'g1', 'event', 'Dentist', ?, ?, 0, ?)`,
    'g1:dentist', zonedInstant(tomorrow, '15:00').toISOString(), zonedInstant(tomorrow, '16:00').toISOString(), Date.now());
  tts.length = 0;
  r = await turn('cancel the dentist');
  assert.equal(r.reply, 'Shall I cancel “Dentist”?');
  assert.equal(r.listen, true);
  assert.equal(r.awaiting.length, 1);
  assert.equal(db.get('SELECT tool, status FROM agent_actions WHERE id = ?', r.awaiting[0].id).status, 'pending');
  assert.equal(tts.length, 1);
  const no = await turn('no', '?awaiting=' + r.awaiting[0].id);
  assert.equal(no.reply, 'Okay, I’ll leave it.');
  assert.equal(db.get('SELECT status FROM agent_actions WHERE id = ?', r.awaiting[0].id).status, 'rejected');

  r = await turn('what\'s on tomorrow');
  assert.match(r.reply, /^1 event tomorrow: Dentist at 3 PM\./);
  assert.equal(modelCalls().length, 0);

  // not a prepared command: the model, as before
  script.push(() => [{ type: 'text', text: 'Nothing new from Max.' }]);
  assert.equal((await turn('did Max write me?')).instant, false);
  assert.equal(modelCalls().length, 1);
});

test('thinking ahead: what Kevin said up to a pause is transcribed and voiced early, and changed only at the end', async () => {
  setSetting('lina', { people: [], quick: true, instant: true });
  const post = (path, body = new Uint8Array(8000)) => app.fetch(new Request('http://test.local' + path, {
    method: 'POST', headers: { Authorization: 'Bearer test-master-token', 'Content-Type': 'audio/wav' }, body
  }));

  heard = 'add water the plants for tomorrow';
  sttCalls = 0;
  const { id } = await (await post('/api/voice/prepare')).json();
  assert.match(id, /^prep_/);
  await new Promise(r => setTimeout(r, 50));                              // the pause goes on: thinking ahead runs
  assert.equal(db.get("SELECT COUNT(*) n FROM todos WHERE title = 'Water the plants'").n, 0);   // nothing changed yet
  assert.equal(tts.length, 1);                                            // but the answer is already voiced

  const r = await (await post('/api/voice/turn?prepared=' + id, null)).json();
  assert.equal(r.reply, 'Added “Water the plants” for tomorrow.');
  assert.equal(r.ahead, true);
  assert.equal(sttCalls, 1);                                              // transcribed once, during the pause
  assert.equal(tts.length, 1);                                            // and voiced once
  assert.equal(modelCalls().length, 0);
  assert.equal(db.get("SELECT COUNT(*) n FROM todos WHERE title = 'Water the plants'").n, 1);

  // used once; an unknown or used id is refused, so the app sends the recording instead
  assert.equal((await post('/api/voice/turn?prepared=' + id, null)).status, 409);
});

test('a pause in the middle of a request is not the end: the app hears whether the sentence is finished', async () => {
  setSetting('lina', { people: [], quick: true, instant: true });
  const { finished } = await import('../src/voice/lina.js');
  for (const s of ['', 'add a task.', 'Add a new task', 'remind me to', 'Erinnere mich', 'füge einen Termin', 'add milk and', 'move the dentist to', 'Can you tell me-'])
    assert.equal(finished(s), false, s);
  for (const s of ['add a task buy some groceries for tomorrow', 'Add buy milk.', 'what\'s on tomorrow?', 'Did Max write me?', 'neue Aufgabe Wäsche waschen'])
    assert.equal(finished(s), true, s);

  heard = 'Hey Lina, add a task.';
  const res = await app.fetch(new Request('http://test.local/api/voice/prepare', {
    method: 'POST', headers: { Authorization: 'Bearer test-master-token', 'Content-Type': 'audio/wav' }, body: new Uint8Array(8000)
  }));
  const { id } = await res.json();
  assert.deepEqual((await api('GET', '/api/voice/prepare/' + id)).body, { heard: 'add a task.', finished: false, say: null, lang: null });
  assert.equal((await api('GET', '/api/voice/prepare/prep_nope')).status, 404);
});

test('live transcription: the app gets a single-use token, sends the words, and the answer needs no speech-to-text', async () => {
  setSetting('lina', { people: [], quick: true, instant: true });
  const tok = await api('POST', '/api/voice/live-token');
  assert.deepEqual(tok.body, { token: 'sutkn_test', url: 'wss://eleven.test/v1/speech-to-text/realtime' });

  sttCalls = 0; tts.length = 0;
  // half a request: he is still talking, nothing to voice yet
  let p = (await api('POST', '/api/voice/prepare', { text: 'Hey Lina, add a task.' })).body;
  assert.deepEqual([p.heard, p.finished], ['add a task.', false]);
  // live transcripts with full-width punctuation are read like any other
  p = (await api('POST', '/api/voice/prepare', { text: 'Hey, Lena。' })).body;
  assert.deepEqual([p.heard, p.finished], ['', false]);
  p = (await api('POST', '/api/voice/prepare', { text: 'Hey, Lena。 Can you tell me what are my open tasks right now？' })).body;
  assert.deepEqual([p.heard, p.finished], ['Can you tell me what are my open tasks right now?', true]);
  tts.length = 0;
  // the whole request: known at once, and its answer is voiced ahead
  p = (await api('POST', '/api/voice/prepare', { text: 'Hey Lina, add a task. Feed the cat tomorrow.' })).body;
  assert.equal(p.finished, true);
  assert.deepEqual([p.say, p.lang], ['Added “Feed the cat” for tomorrow.', 'en']);   // what she will say …
  const v = await app.fetch(new Request('http://test.local/api/voice/prepare/' + p.id + '/voice', { headers: { Authorization: 'Bearer test-master-token' } }));
  assert.equal(v.status, 200);                                            // … and its voice, before the turn
  assert.equal(Buffer.from(await v.arrayBuffer()).toString(), 'ID3-lina');
  assert.equal(tts.length, 1);
  assert.equal(db.get("SELECT COUNT(*) n FROM todos WHERE title = 'Feed the cat'").n, 0);   // nothing changed yet

  const r = await app.fetch(new Request('http://test.local/api/voice/turn?prepared=' + p.id, {
    method: 'POST', headers: { Authorization: 'Bearer test-master-token', 'Content-Type': 'audio/wav' }
  })).then(x => x.json());
  assert.equal(r.reply, 'Added “Feed the cat” for tomorrow.');
  assert.equal(sttCalls, 0);                                              // the app's live transcript was enough
  assert.equal(tts.length, 1);                                            // the voice from the pause, reused
  assert.equal(db.get("SELECT COUNT(*) n FROM todos WHERE title = 'Feed the cat'").n, 1);
  assert.equal((await api('POST', '/api/voice/prepare', { text: ' ' })).status, 400);
});

test('a lookup or a failed change still gets the second call, and its answer is what Lina says', async () => {
  script.push(() => [{ type: 'tool_use', id: 'tu_s', name: 'search_emails', input: { unread_only: true } }]);
  script.push(body => {
    const last = body.messages.at(-1);
    assert.equal(last.content[0].type, 'tool_result');
    return [{ type: 'text', text: 'No unread emails.' }];
  });
  assert.equal((await turn('any new emails?')).reply, 'No unread emails.');
  assert.equal(modelCalls().length, 2);

  calls.length = 0;
  script.push(() => [
    { type: 'text', text: 'Deleted it.' },
    { type: 'tool_use', id: 'tu_x', name: 'delete_todo', input: { id: 'no-such-todo' } }
  ]);
  script.push(body => {
    assert.equal(body.messages.at(-1).content[0].is_error, true);
    return [{ type: 'text', text: 'I couldn’t find that task.' }];
  });
  assert.equal((await turn('delete the dentist task')).reply, 'I couldn’t find that task.');
  assert.equal(modelCalls().length, 2);
});

test('a follow-up turn sends the recent exchange, and quick mode can be switched off', async () => {
  const first = await (script.push(() => [{ type: 'text', text: 'Hi!' }]), turn('hello'));
  script.push(body => {
    assert.deepEqual(body.messages.map(m => m.role), ['user', 'assistant', 'user']);
    return [{ type: 'text', text: 'Sure.' }];
  });
  await turn('and now?', '?conversationId=' + first.conversationId);

  setSetting('lina', { people: [], quick: false });
  calls.length = 0;
  script.push(body => {
    assert.equal(body.model, 'claude-sonnet-5-5');
    assert.equal(body.fallbacks, 'default');
    assert.doesNotMatch(systemText(body), /Open todos/);
    return [{ type: 'text', text: 'Okay, adding it.' }, { type: 'tool_use', id: 'tu_q', name: 'create_todo', input: { title: 'Call mom' } }];
  });
  script.push(() => [{ type: 'text', text: 'Added “Call mom”.' }]);
  const r = await turn('add call mom');
  assert.equal(r.reply, 'Added “Call mom”.');
  assert.equal(modelCalls().length, 2);                                  // the thorough path confirms after the fact
  assert.equal(tts.at(-1).path, '/v1/text-to-dialogue');                // and speaks with the chosen model
});

test('settled: only finished changes skip the second call; anything waiting needs the question already asked', async () => {
  const { settled } = await import('../src/agent/runner.js');
  const ok = { content: '{}', result: { ok: true } };
  assert.equal(settled([{ name: 'create_todo' }], [ok], 'Added it.'), true);
  assert.equal(settled([{ name: 'create_todo' }], [ok], ''), false);                          // nothing said yet
  assert.equal(settled([{ name: 'list_todos' }], [ok], 'Let me look.'), false);               // a lookup needs its answer
  assert.equal(settled([{ name: 'create_todo' }], [{ ...ok, isError: true }], 'Added it.'), false);
  assert.equal(settled([{ name: 'draft_email' }], [{ content: '', queued: true }], 'Drafted it.'), false);
  assert.equal(settled([{ name: 'draft_email' }], [{ content: '', queued: true }], 'Shall I send it?'), true);
  const moved = { content: '', result: { ok: true, waiting: 'Guests would be emailed' } };
  assert.equal(settled([{ name: 'move_event' }], [moved], 'Moved it to 4.'), false);
  assert.equal(settled([{ name: 'move_event' }], [moved], 'Max is on it too: shall I tell him?'), true);
  const meeting = { content: '', result: { ok: true, invitation: "queued for Kevin's approval (act_1), NOT sent yet" } };
  assert.equal(settled([{ name: 'schedule_meeting' }], [meeting], 'It is on your calendar for 3.'), false);
  assert.equal(settled([{ name: 'schedule_meeting' }], [meeting], 'It is on your calendar for 3. Shall I send Max the invite?'), true);
});

test('recentHistory starts at something Kevin said, drops thinking and shortens old tool results', async () => {
  const { recentHistory } = await import('../src/agent/runner.js');
  const user = text => ({ role: 'user', content: [{ type: 'text', text }] });
  const history = [
    user('old question'),
    { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'tool_use', id: 't1', name: 'get_today', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(5000) }] },
    { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'y' }, { type: 'text', text: 'Busy day.' }] }
  ];
  const all = recentHistory(history);
  assert.deepEqual(all.map(m => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.ok(all.every(m => m.content.every(b => b.type !== 'thinking')));
  assert.ok(all[2].content[0].content.length < 2100);
  // cut in the middle of a tool exchange: start at the next thing Kevin said instead
  assert.deepEqual(recentHistory([...history, user('next')], 3), [user('next')]);
});

test('notes from background jobs stay out of the Capture inbox; /voice/warm answers at once', async () => {
  const { TOOLS } = await import('../src/agent/tools.js');
  const before = db.get("SELECT COUNT(*) n FROM docs WHERE key LIKE 'capture:%'").n;
  TOOLS.add_note.run({ title: 'Prep: Stand-up', body: 'Nothing new' }, { trigger: 'meeting-prep', source: 'agent' });
  assert.equal(db.get("SELECT COUNT(*) n FROM docs WHERE key LIKE 'capture:%'").n, before);
  assert.equal((await api('POST', '/api/voice/warm')).status, 200);
});

test('agent tasks by voice: Lina asks, a spoken yes approves the task, and she sees the result later', async () => {
  script.push(() => [
    { type: 'text', text: 'Shall I have Hermes restart the shop container?' },
    { type: 'tool_use', id: 'tu_t1', name: 'start_task', input: { kind: 'server-op', title: 'Restart the shop container', params: { verb: 'restart-container', args: ['shop'] } } }
  ]);
  const r = await turn('Hey Lina, the shop is down, restart it', '?wake=1');
  assert.equal(modelCalls().length, 1, 'asked in the same call: settled');
  assert.equal(r.awaiting.length, 1);
  assert.match(r.awaiting[0].id, /^tsk_/);
  assert.equal(r.awaiting[0].summary, 'Approve: Restart the shop container');
  assert.equal(r.listen, true);
  const task = db.get('SELECT * FROM agent_tasks WHERE id = ?', r.awaiting[0].id);
  assert.equal(task.source, 'voice');

  const yes = await turn('Ja, mach', '?awaiting=' + r.awaiting[0].id);
  assert.equal(yes.reply, 'Freigegeben, es läuft. Ich sage dir, wenn es fertig ist.');
  assert.equal(modelCalls().length, 1, 'a plain yes needs no model');
  const a = db.get('SELECT status, decided_by FROM approvals WHERE id = ?', task.approval_id);
  assert.deepEqual([a.status, a.decided_by], ['approved', 'lina-voice']);
  // an approved task no longer waits: the next "yes" is an ordinary turn for the model
  script.push(() => [{ type: 'text', text: 'It is already running.' }]);
  const again = await turn('yes', '?awaiting=' + r.awaiting[0].id);
  assert.equal(again.reply, 'It is already running.');
  assert.equal(modelCalls().length, 2);

  // Hermes finishes; on the next turn Lina has the result in her prompt
  db.run("UPDATE agent_tasks SET status = 'done', result = 'shop is Up again', finished_at = ?, updated_at = ? WHERE id = ?", Date.now(), Date.now(), task.id);
  calls.length = 0;
  script.push(() => [{ type: 'text', text: 'The shop is back up.' }]);
  await turn('Hey Lina, anything new?', '?wake=1');
  const sys = systemText(modelCalls()[0]);
  assert.match(sys, /Agent tasks/);
  assert.match(sys, new RegExp(`${task.id} \\| Restart the shop container \\| done \\| result: shop is Up again`));

  // a no rejects it
  script.push(() => [
    { type: 'text', text: 'Deploy nextup now?' },
    { type: 'tool_use', id: 'tu_t2', name: 'start_task', input: { kind: 'server-op', title: 'Deploy nextup', params: { verb: 'deploy', args: ['nextup'] } } }
  ]);
  const d = await turn('Hey Lina, deploy nextup', '?wake=1');
  const no = await turn('no', '?awaiting=' + d.awaiting[0].id);
  assert.equal(no.reply, 'Okay, I’ll leave it.');
  assert.equal(db.get('SELECT a.status FROM agent_tasks t JOIN approvals a ON a.id = t.approval_id WHERE t.id = ?', d.awaiting[0].id).status, 'rejected');
});

test('on watch: a failed ops report gets one background look, and her proposal waits for Kevin', async () => {
  const { watchIdle, watchServices } = await import('../src/agent/watch.js');
  setSetting('lina', { people: [], quick: true, instant: false, watch: true, watchPerDay: 6 });
  let offered = null, prompt = '';
  script.push(body => {
    offered = body.tools.map(t => t.name);
    prompt = JSON.stringify(body.messages);
    return [{ type: 'tool_use', id: 'tu_w1', name: 'propose_task', input: { kind: 'server-op', title: 'Restart the shop container', params: { verb: 'restart-container', args: ['shop'] }, reason: 'shop exited 2 h ago and answers 502' } }];
  });
  script.push(() => [{ type: 'text', text: 'Proposed restarting shop: it exited 2 h ago.' }]);
  const report = { job: 'site-check', status: 'fail', summary: 'shop answers 502', findings: [{ level: 'fail', text: 'container shop exited 2 hours ago' }, { level: 'ok', text: 'blog fine' }] };
  assert.equal((await api('POST', '/api/ops/report', report)).status, 201, 'the report itself never waits for Lina');
  await watchIdle();

  assert.ok(offered.includes('propose_task') && offered.includes('get_today'));
  for (const t of ['start_task', 'create_todo', 'write_vault_note', 'draft_email', 'ask_hermes']) assert.ok(!offered.includes(t), t + ' must not be offered on watch');
  assert.match(prompt, /container shop exited 2 hours ago/);
  assert.doesNotMatch(prompt, /blog fine/, 'only what is wrong');

  const ev = db.get("SELECT * FROM watch_events WHERE kind = 'ops'");
  assert.match(ev.ref, /^ops:site-check:\d{4}-\d{2}-\d{2}:fail$/);
  const [taskId] = JSON.parse(ev.task_ids);
  const t = db.get('SELECT * FROM agent_tasks WHERE id = ?', taskId);
  assert.deepEqual([t.source, t.status, t.kind], ['lina-watch', 'awaiting_approval', 'server-op']);
  const a = db.get('SELECT * FROM approvals WHERE id = ?', t.approval_id);
  assert.deepEqual([a.verb, a.args, a.source, a.status], ['restart-container', '["shop"]', 'lina', 'pending']);
  assert.equal(a.reason, 'Lina suggests: shop exited 2 h ago and answers 502');
  assert.ok(db.get('SELECT 1 AS x FROM notifications WHERE ref = ?', 'approval:' + a.id), 'Kevin gets the Approve / Reject push');

  // the same report again: no second look
  const before = modelCalls().length;
  await api('POST', '/api/ops/report', report);
  await watchIdle();
  assert.equal(modelCalls().length, before);

  // a service that went down: even a read verb waits for Kevin when Lina proposes it
  script.push(() => [{ type: 'tool_use', id: 'tu_w2', name: 'propose_task', input: { kind: 'server-op', title: 'Check the containers', params: { verb: 'docker' }, reason: 'life-os health check fails' } }]);
  script.push(() => [{ type: 'text', text: 'Asked to check docker first.' }]);
  watchServices([{ id: 'life-os', status: 'up' }, { id: 'blog', status: 'down' }],
    [{ id: 'life-os', name: 'LIFE OS', status: 'unreachable', code: null, health: 'https://x/api/health', runsOn: ['hetzner-main'] }, { id: 'blog', status: 'down' }]);
  await watchIdle();
  const svc = db.get("SELECT * FROM watch_events WHERE kind = 'service'");
  assert.match(svc.ref, /^svc:life-os:/, 'only the one that was up before');
  const read = db.get('SELECT * FROM agent_tasks WHERE id = ?', JSON.parse(svc.task_ids)[0]);
  assert.equal(read.status, 'awaiting_approval', 'a read verb proposal still needs the OK');
});

test('on watch: off switch, daily cap, and proposals only from the watch', async () => {
  const { watchEvent, watchIdle } = await import('../src/agent/watch.js');
  const { TOOLS } = await import('../src/agent/tools.js');
  setSetting('lina', { people: [], quick: true, instant: false, watch: false });
  assert.deepEqual(await watchEvent({ ref: 'x:1', kind: 'ops', summary: 's', data: {} }), { skipped: 'off' });
  setSetting('lina', { people: [], quick: true, instant: false, watch: true, watchPerDay: 0 });
  assert.deepEqual(await watchEvent({ ref: 'x:2', kind: 'ops', summary: 's', data: {} }), { skipped: 'cap' });
  await watchIdle();

  await assert.rejects(TOOLS.propose_task.run({ kind: 'server-op', title: 'Restart shop', params: { verb: 'restart-container', args: ['shop'] }, reason: 'because' }, { trigger: 'chat' }), /only come from Lina’s watch/);
  const ctx = { trigger: 'watch' };
  const p = { kind: 'server-op', title: 'Check pm2', params: { verb: 'pm2', args: [] }, reason: 'apps restarting' };
  await TOOLS.propose_task.run(p, ctx); await TOOLS.propose_task.run(p, ctx);
  await assert.rejects(TOOLS.propose_task.run(p, ctx), /At most two/);
  await assert.rejects(TOOLS.propose_task.run({ ...p, params: { verb: 'restart-container', args: ['shop; reboot'] } }, { trigger: 'watch' }), /params/);
});

test('Lina: "danke" and "thanks, that\'s all" end the conversation; a thanks with a request does not', async () => {
  const { isClosing } = await import('../src/voice/lina.js');
  for (const t of ['Ah ja, hey, danke', 'Okay danke', 'Thanks Lina', 'Passt, das wär\'s', 'that\'s all, thanks', 'super, danke dir', 'tschüss'])
    assert.equal(isClosing(t), true, t);
  for (const t of ['danke, und jetzt noch den Termin verschieben', 'thanks, now add milk', 'stop the container', 'ja', 'was ist neu'])
    assert.equal(isClosing(t), false, t);
});

test('Lina: "öffne mir den Kalender" opens a page without the model; mixed requests go to the model', async () => {
  const { pageFor } = await import('../src/voice/lina.js');
  const cases = { 'öffne mir den Kalender': 'calendar', 'öffne mir die Captures': 'captures', 'Hey, öffne mir die Inbox': 'inbox',
    'zeig mir die Worldview': 'world', 'öffne mir Settings': 'settings', 'open my calendar': 'calendar', 'zurück': 'lina' };
  for (const [t, page] of Object.entries(cases)) assert.equal(pageFor(t), page, t);
  for (const t of ['öffne die Captures und sortiere sie', 'was steht im Kalender', 'add milk to my list']) assert.equal(pageFor(t), null, t);
});

/* ---------- streamed turns: she speaks while she is still writing ---------- */
const streamTurn = async (text, query = '') => {
  heard = text;
  const res = await app.fetch(new Request('http://test.local/api/voice/turn/stream' + query, {
    method: 'POST', headers: { Authorization: 'Bearer test-master-token', 'Content-Type': 'audio/wav' }, body: new Uint8Array(8000)
  }));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /ndjson/);
  return (await res.text()).split('\n').filter(Boolean).map(l => JSON.parse(l));
};

test('streamed turn: the first sentence comes alone and voiced, the rest follows in order, then the result', async () => {
  const { sentenceCutter } = await import('../src/voice/lina.js');
  const pieces = [];
  const cut = sentenceCutter(p => pieces.push(p));
  for (const d of ['Sure. ', 'You have three ', 'meetings tomorrow. The first is at nine with Anna. ', 'Then lunch.', ' Shall I move it?']) cut.push(d);
  cut.flush();
  // "Sure." alone is too short to voice on its own; later pieces gather sentences to about 60 characters
  assert.deepEqual(pieces, ['Sure. You have three meetings tomorrow.', 'The first is at nine with Anna. Then lunch. Shall I move it?']);
  // a long first sentence: she starts with its first clause; a short clause ("Kevin,") waits for more
  const long = [];
  const cutLong = sentenceCutter(p => long.push(p));
  for (const d of ['Kevin, heute bin ich gut aufgestellt: ', 'du hast den Hackathon von 9:15 bis 20:30, ', 'dazwischen um 12:30 eine Besichtigung. Danach ist frei.']) cutLong.push(d);
  cutLong.flush();
  assert.deepEqual(long, ['Kevin, heute bin ich gut aufgestellt:', 'du hast den Hackathon von 9:15 bis 20:30, dazwischen um 12:30 eine Besichtigung.', 'Danach ist frei.']);   // times keep their colon
  const nums = [];
  const cutNums = sentenceCutter(p => nums.push(p));
  for (const d of ['Morgen wird es tagsüber zwischen 18 – ', '22 Grad warm, ', 'am Abend regnet es. Deine Termine sind um 9, 10 und 11 Uhr.']) cutNums.push(d);
  cutNums.flush();
  assert.deepEqual(nums, ['Morgen wird es tagsüber zwischen 18 – 22 Grad warm,', 'am Abend regnet es. Deine Termine sind um 9, 10 und 11 Uhr.']);
  const dash = [];
  const cutDash = sentenceCutter(p => dash.push(p));
  for (const d of ['Ich habe es in den Kalender gelegt, ', '– morgen um neun.']) cutDash.push(d);
  cutDash.flush();
  assert.deepEqual(dash, ['Ich habe es in den Kalender gelegt,', 'morgen um neun.']);
  const list = [];
  const cutList = sentenceCutter(p => list.push(p));
  cutList.push('Your todos for today:\nMilk\nBread\nEggs\nCall the dentist about Friday.\n');
  cutList.flush();
  assert.deepEqual(list, ['Your todos for today:', 'Milk\nBread\nEggs\nCall the dentist about Friday.']);   // a list is not one voice per line

  const tomorrow = addDays(localDate(), 1);
  script.push(() => [
    { type: 'text', text: 'Added “Oat milk” for tomorrow. And I put the dentist at three, as you said earlier today.' },
    { type: 'tool_use', id: 'tu_s1', name: 'create_todo', input: { title: 'Oat milk', due: tomorrow } }
  ]);
  const ev = await streamTurn('Hey Lina, add oat milk for tomorrow', '?wake=1');
  assert.deepEqual(ev.map(e => e.type), ['heard', 'say', 'say', 'tool', 'done']);   // all she wrote is said before the tools run
  assert.equal(ev[0].heard, 'add oat milk for tomorrow');
  const says = ev.filter(e => e.type === 'say');
  assert.deepEqual(says.map(s => [s.seq, s.text, s.lang]), [[0, 'Added “Oat milk” for tomorrow.', 'en'], [1, 'And I put the dentist at three, as you said earlier today.', 'en']]);
  for (const s of says) assert.equal(Buffer.from(s.audio, 'base64').toString(), 'ID3-lina');
  assert.equal(tts.length, 2);                                           // one voice per piece, Flash
  assert.ok(tts.every(t => t.body.model_id === 'eleven_flash_v2_5'));
  const done = ev.at(-1);
  assert.equal(done.reply, says.map(s => s.text).join(' '));
  assert.equal(done.audio, null);                                        // the voice went with the pieces
  assert.deepEqual(done.tools.map(t => t.name), ['create_todo']);
  assert.ok(db.get("SELECT * FROM todos WHERE title = 'Oat milk' AND due = ?", tomorrow));
});

test('streamed turn: a slow lookup gets a short filler first, unless fillers are off', async () => {
  const { FILLERS, FILLER_MS } = await import('../src/voice/lina.js');
  const slow = () => new Promise(r => setTimeout(() => r([{ type: 'text', text: 'Morgen hast du um neun das Training.' }]), FILLER_MS + 250));
  script.push(slow);
  let ev = await streamTurn('Hey Lina, was habe ich morgen');
  let says = ev.filter(e => e.type === 'say');
  assert.equal(says.length, 2);
  assert.ok(FILLERS.de.includes(says[0].text), says[0].text);           // in his language
  assert.equal(says[0].lang, 'de');
  assert.equal(says[1].text, 'Morgen hast du um neun das Training.');
  assert.equal(ev.at(-1).reply, 'Morgen hast du um neun das Training.');  // the filler is not part of her answer

  // a line before a lookup is said before it, and then no filler: she is already talking
  script.push(() => [{ type: 'text', text: 'Ich schau in deine Mails.' }, { type: 'tool_use', id: 'tu_f1', name: 'list_todos', input: {} }]);
  script.push(() => new Promise(r => setTimeout(() => r([{ type: 'text', text: 'Nichts Neues von Anna.' }]), FILLER_MS + 250)));
  ev = await streamTurn('Hey Lina, hat Anna geschrieben');
  assert.deepEqual(ev.filter(e => e.type === 'say').map(e => e.text), ['Ich schau in deine Mails.', 'Nichts Neues von Anna.']);
  // a short line that already ends in a line break is said before the lookup too
  script.push(() => [{ type: 'text', text: 'Moment.\n' }, { type: 'tool_use', id: 'tu_f2', name: 'list_todos', input: {} }]);
  script.push(() => [{ type: 'text', text: 'Drei Aufgaben sind offen.' }]);
  const ev2 = await streamTurn('Hey Lina, was ist offen');
  assert.deepEqual(ev2.filter(e => e.type !== 'heard' && e.type !== 'done').map(e => e.type === 'say' ? e.text : e.type),
    ['Moment.', 'tool', 'Drei Aufgaben sind offen.']);
  assert.deepEqual(ev.filter(e => e.type !== 'heard' && e.type !== 'done').map(e => e.type === 'say' ? e.text : e.type),
    ['Ich schau in deine Mails.', 'tool', 'Nichts Neues von Anna.']);

  setSetting('lina', { people: [], quick: true, instant: false, fillers: false });
  script.push(slow);
  ev = await streamTurn('Hey Lina, was habe ich morgen');
  says = ev.filter(e => e.type === 'say');
  assert.deepEqual(says.map(s => s.text), ['Morgen hast du um neun das Training.']);
});

test('streamed turn: answers without the model come as one piece; a closing thanks says nothing; cut=1 tells her she was interrupted', async () => {
  let ev = await streamTurn('danke, das wärs');
  assert.deepEqual(ev.map(e => e.type), ['heard', 'done']);
  assert.equal(ev.at(-1).end, true);

  setSetting('lina', { people: [], quick: true, instant: true });
  ev = await streamTurn('Hey Lina, add task buy bread');
  const says = ev.filter(e => e.type === 'say');
  assert.equal(says.length, 1);
  assert.equal(says[0].text, ev.at(-1).reply);
  assert.ok(says[0].audio);
  assert.equal(modelCalls().length, 0);

  setSetting('lina', { people: [], quick: true, instant: false });
  script.push(() => [{ type: 'text', text: 'Okay, the second one is at four.' }]);
  await streamTurn('the second one', '?cut=1');
  assert.match(systemText(modelCalls().at(-1)), /talked over your last answer/);

  // a prepared turn the server forgot is still a 409 before anything is streamed
  const res = await app.fetch(new Request('http://test.local/api/voice/turn/stream?prepared=prep_gone', {
    method: 'POST', headers: { Authorization: 'Bearer test-master-token', 'Content-Type': 'audio/wav' }
  }));
  assert.equal(res.status, 409);
});
