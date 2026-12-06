// TAG S1: lage, work layout, rooms and a new app by sentence, with the invented registry and no model.
// Run: node --experimental-sqlite --test --test-name-pattern='^TAG S1 B1:' server/test/tag-s1.test.js
import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-tag-s1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-tag-s1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
process.env.OPENAI_API_KEY = 'sk-test';
process.env.ELEVENLABS_API_KEY = 'xi-test';
process.env.ELEVENLABS_API_URL = 'https://eleven.test';
process.env.ZENTRALE_DEVICE = 'srv-main';

const { tagRegistry, roomLage, pairLink, fakeLink, pairDevice, reportComputer } = await import('./fixtures/tag-registry.js');

/* ---------- fake upstream APIs: the model, speech, the room app over loopback, nothing else ---------- */
let heard = '', roomReads = 0;
const calls = [], fetched = [];
const ROOM_URL = 'http://127.0.0.1:4370/lage/room-app';

globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('https://api.anthropic.com/')) {
    const body = JSON.parse(opts.body);
    calls.push(body);
    if (!body.stream) return new Response(JSON.stringify({ id: 'msg_warm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: 'max_tokens', stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } }), { headers: { 'content-type': 'application/json' } });
    assert.fail('unexpected model turn');
  }
  if (u.endsWith('/v1/audio/transcriptions')) return new Response(JSON.stringify({ text: heard }), { headers: { 'content-type': 'application/json' } });
  if (u.startsWith('https://eleven.test/')) return new Response(Buffer.from('ID3-lina'));
  if (u === ROOM_URL) { roomReads++; return new Response(JSON.stringify(roomLage(Date.now())), { status: 200, headers: { 'content-type': 'application/json' } }); }
  if (u === 'http://127.0.0.1:4020/lage') return new Response('{}', { status: 503 });
  fetched.push(u);
  throw new Error('no network in this test: ' + u);
};

const MASTER = 'test-master-token';
const modelCalls = () => calls.filter(c => c.stream).length;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

let app, db, reg, dev, lageMod, catalog;
const nodes = {};
const bodies = [];

before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  ({ app } = await import('../src/app.js'));
  const { setSetting } = await import('../src/settings.js');
  reg = await import('../src/zentrale/registry.js');
  lageMod = await import('../src/zentrale/lage.js');
  catalog = await import('../src/zentrale/catalog.js');
  reg.setRegistry(tagRegistry());
  setSetting('lina', { people: [], quick: true, instant: true });
  for (const id of ['box-one', 'box-two']) {
    const b = await pairLink(app, { name: id, kind: 'node', id });
    nodes[id] = fakeLink(app, b.token);
    await nodes[id].poll();
  }
  dev = await pairDevice(app, 'Desk');
  const rep = await reportComputer(app, dev.token, 'desk-one.local', 'macos');
  assert.equal(rep.status, 200);
  assert.equal(rep.body.hub_device, 'box-one');
});
afterEach(() => { assert.deepEqual(fetched, []); });

const request = async (method, path, token, body) => {
  const res = await app.fetch(new Request('http://test.local' + path, {
    method, headers: { Authorization: 'Bearer ' + token, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  }));
  const text = await res.text();
  bodies.push(text);
  return { status: res.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() };
};
const turn = async text => {
  heard = text;
  const res = await app.fetch(new Request('http://test.local/api/voice/turn', {
    method: 'POST', headers: { Authorization: 'Bearer ' + dev.token, 'Content-Type': 'audio/wav' }, body: new Uint8Array(8000)
  }));
  const t = await res.text();
  bodies.push(t);
  assert.equal(res.status, 200);
  return JSON.parse(t);
};
const opensOf = async id => (await nodes[id].poll()).body.commands.filter(c => c.kind === 'open');
const noSecrets = () => {
  const all = bodies.join('\n');
  for (const bad of ['.invalid', dev.token, MASTER]) assert.ok(!all.includes(bad), bad);
};

test('TAG S1 B1: the morning lage comes from the room app over loopback and the spoken question needs no model', async () => {
  bodies.length = 0; roomReads = 0;
  const lg = await request('GET', '/api/zentrale/lage?seen=1', dev.token);
  assert.equal(lg.status, 200, lg.text);
  const nest = lg.body.ventures.find(v => v.id === 'nest');
  assert.ok(nest, 'nest in lage');
  const room = nest.apps.find(a => a.id === 'room-app');
  assert.ok(room, 'room-app in nest');
  assert.equal(room.state, 'ok');
  assert.equal(room.line, '2 new today, 1 liked');
  assert.ok(room.cards.some(c => c.title === 'Today'));
  assert.equal(nest.items.length, 2);
  assert.deepEqual(nest.items.map(i => i.title).sort(), ['Room by the river', 'Room near the park']);
  assert.ok(nest.items.every(i => i.level === 'info'));
  assert.equal(roomReads, 1);

  const r = await turn('Wie ist die Lage?');
  assert.equal(r.instant, true);
  assert.equal(modelCalls(), 0);
  for (const v of lageMod.zentraleLage(Date.now()).ventures) assert.ok(r.reply.includes(v.name), `${v.name} in: ${r.reply}`);
  assert.ok(r.reply.includes('Nest') && r.reply.includes('Gamma'));

  const u = await request('GET', '/api/zentrale/usage?days=1', MASTER);
  assert.equal(u.status, 200, u.text);
  assert.ok(u.body.days[u.body.days.length - 1].lage >= 1);
  noSecrets();
});

test('TAG S1 B2: «Öffne Nest zum Arbeiten» opens the day layout on the speaker\'s computer', async () => {
  bodies.length = 0;
  const { getCommand } = await import('../src/zentrale/commands.js');
  const before = db.all("SELECT * FROM audit WHERE kind = 'open'").length;
  await opensOf('box-one'); await opensOf('box-two');
  const r = await turn('Öffne Nest zum Arbeiten');
  assert.equal(r.instant, true);
  assert.equal(modelCalls(), 0);
  assert.equal(r.reply, 'Ich öffne Day für Nest auf dem Mac.');

  const got = await opensOf('box-one');
  assert.deepEqual(got.map(c => `${c.app}/${c.name}`), ['cut-app/liste', 'room-app/board', 'cut-app/stueck']);
  assert.deepEqual(await opensOf('box-two'), []);
  for (const c of got) assert.equal((await nodes['box-one'].result(c.id, true, 'opened')).status, 200);
  for (const c of got) assert.equal(getCommand(c.id).status, 'done');

  const rows = db.all("SELECT * FROM audit WHERE kind = 'open' ORDER BY rowid").slice(before);
  assert.equal(rows.length, 3);
  for (const a of rows) { assert.equal(a.caller, 'lina'); assert.equal(a.device, 'box-one'); assert.ok(!JSON.stringify(a).includes('.invalid')); }
  noSecrets();
});

test('TAG S1 B3: new rooms show on the Nest page and «Öffne Room Finder Board» opens the board without the model', async () => {
  bodies.length = 0;
  await opensOf('box-one'); await opensOf('box-two');
  const pg = await request('GET', '/api/zentrale/venture/nest', dev.token);
  assert.equal(pg.status, 200, pg.text);
  assert.equal(pg.body.here, 'box-one');
  assert.equal(pg.body.benches.length, 1);
  const bench = pg.body.benches[0];
  assert.equal(bench.app, 'room-app');
  assert.equal(bench.state, 'ok');
  assert.equal(bench.line, '2 new today, 1 liked');
  assert.ok(bench.cards.some(c => c.title === 'Today'));
  assert.deepEqual(bench.items.map(i => i.title).sort(), ['Room by the river', 'Room near the park']);
  const view = bench.views.find(v => v.id === 'board');
  assert.equal(view.here, true);
  const day = pg.body.layouts.find(l => l.id === 'day');
  assert.equal(day.open.length, 3);
  assert.ok(!pg.text.includes('room-app.invalid'));

  const r = await turn('Öffne Room Finder Board');
  assert.equal(r.instant, true);
  assert.equal(modelCalls(), 0);
  assert.equal(r.reply, 'Ich öffne Board auf dem Mac.');
  const got = await opensOf('box-one');
  assert.equal(got.length, 1);
  assert.equal(`${got[0].app}/${got[0].name}`, 'room-app/board');
  noSecrets();
});

function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p)); else out.push(p);
  }
  return out;
}

test('TAG S1 B4: a new app joins by registry alone and shows in lage, catalog and venture page', async () => {
  bodies.length = 0;
  try {
    const next = tagRegistry();
    next.apps.push({ id: 'fern-app', name: 'Fern App', repo: null, role: 'Fern', ventures: ['nest'], venture: 'nest', data: 'privat', health: null,
      runs_on: [], on: ['box-one'], excluded_from_remote: false, lage: { from: 'push' }, actions: [],
      views: [{ id: 'list', label: 'List', open: 'https://fern-app.invalid/list', on: ['box-one'] }],
      provides: [], consumes: [], rev: 'fernapp00001' });
    next.ventures.find(v => v.id === 'nest').projects.push('fern-app');
    assert.equal(reg.setRegistry(next).ok, true);

    const b = await pairLink(app, { name: 'Fern', kind: 'app', id: 'fern-app' });
    const link = fakeLink(app, b.token);
    const s = await link.snapshot({ v: 1, at: Date.now(), source: { kind: 'app', id: 'fern-app', device: null }, apps: [{ id: 'fern-app', rev: 'fernapp00001',
      lage: { state: 'warn', line: 'One list waits', items: [{ key: 'list-1', rev: 'r1', title: 'A list waits', level: 'warn', push: false }] } }] });
    assert.equal(s.status, 200, JSON.stringify(s.body));

    const lg = await request('GET', '/api/zentrale/lage', dev.token);
    const nest = lg.body.ventures.find(v => v.id === 'nest');
    assert.equal(nest.apps.find(a => a.id === 'fern-app').line, 'One list waits');

    const pg = await request('GET', '/api/zentrale/venture/nest', dev.token);
    assert.deepEqual(pg.body.benches.map(x => x.app).sort(), ['fern-app', 'room-app']);

    assert.ok(catalog.catalogContext(20000).split('\n').some(l => l.startsWith('fern-app | Fern App')));

    for (const dir of [join(ROOT, 'server', 'src'), join(ROOT, 'src')]) {
      for (const f of filesUnder(dir)) {
        const src = readFileSync(f, 'utf8');
        for (const name of ['room-app', 'fern-app', 'Room Finder', 'Fern App']) assert.ok(!src.includes(name), `${f} names ${name}`);
      }
    }
  } finally {
    reg.setRegistry(tagRegistry());
  }
});
