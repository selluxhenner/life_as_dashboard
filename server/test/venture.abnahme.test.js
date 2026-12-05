// VEN Abnahme: the whole way of plan VEN with the invented registry: a venture page grows out of contracts and lage
// only, a tap and a spoken sentence open a work layout on the speaker's computer without the model, a view that is not
// there is skipped and named.
// Run: node --experimental-sqlite --test --test-name-pattern='^VEN Abnahme:' server/test/venture.abnahme.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-ven-abn-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-ven-abn-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
process.env.OPENAI_API_KEY = 'sk-test';
process.env.ELEVENLABS_API_KEY = 'xi-test';
process.env.ELEVENLABS_API_URL = 'https://eleven.test';
process.env.ZENTRALE_DEVICE = 'srv-main';

const { venRegistry, pairLink, fakeLink, pairDevice, reportComputer } = await import('./fixtures/ven-registry.js');

/* ---------- fake upstream APIs: the model, speech, the invented health address, nothing else ---------- */
let heard = '';
const calls = [], fetched = [];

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
  if (u === 'https://mill-app.invalid/health') return new Response(JSON.stringify({ ok: true }), { status: 200 });
  if (u === 'http://127.0.0.1:4020/lage') return new Response('{}', { status: 503 });
  fetched.push(u);
  throw new Error('no network in this test: ' + u);
};

const MASTER = 'test-master-token';
const modelCalls = () => calls.filter(c => c.stream);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p)); else out.push(p);
  }
  return out;
}

test('VEN Abnahme: eine Venture-Seite entsteht nur aus Verträgen und Lage, und eine Arbeitslage öffnet ihre Ansichten auf dem Rechner des Sprechers', async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate();
  const db = dbm.db;
  const { app } = await import('../src/app.js');
  const { setSetting } = await import('../src/settings.js');
  const reg = await import('../src/zentrale/registry.js');
  reg.setRegistry(venRegistry());
  setSetting('lina', { people: [], quick: true, instant: true });

  const bodies = [];
  const request = async (method, path, token, body, extra = {}) => {
    const res = await app.fetch(new Request('http://test.local' + path, {
      method, headers: { Authorization: 'Bearer ' + token, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body)
    }));
    const text = await res.text();
    bodies.push(text);
    return { status: res.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() };
  };

  const nodes = {}, nodeTokens = {};
  for (const id of ['box-one', 'box-two']) {
    const b = await pairLink(app, { name: id, kind: 'node', id });
    nodeTokens[id] = b.token;
    nodes[id] = fakeLink(app, b.token);
    await nodes[id].poll();
  }

  // the lage of note-app: one card, one event
  const note = await pairLink(app, { name: 'Note App', kind: 'app', id: 'note-app' });
  const pushed = await request('PUT', '/api/link/snapshot', note.token, {
    v: 1, at: Date.now(), source: { device: null, kind: 'app', id: 'note-app' },
    apps: [{ id: 'note-app', rev: 'a', lage: {
      state: 'ok', line: 'Notes synced',
      cards: [{ id: 'notes', title: 'Notes', rows: [{ label: 'Open', value: '12' }] }],
      events: [{ key: 'synced', title: 'Notes synced', at: Date.now(), level: 'info' }]
    } }]
  });
  assert.equal(pushed.status, 200, pushed.text);

  // a fresh desktop app reports its computer
  const dev = await pairDevice(app, 'Desk');
  const rep = await reportComputer(app, dev.token, 'desk-one.local', 'macos');
  assert.equal(rep.status, 200);
  assert.equal(rep.body.hub_device, 'box-one');

  const opensOf = async id => (await nodes[id].poll()).body.commands.filter(c => c.kind === 'open');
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

  // ---- the page ----
  const pg = await request('GET', '/api/zentrale/venture/gamma?seen=1', dev.token);
  assert.equal(pg.status, 200, pg.text);
  assert.deepEqual(pg.body.benches.map(b => b.app), ['note-app', 'dock-app', 'mill-app']);
  assert.equal(pg.body.here, 'box-one');
  const work = pg.body.layouts.find(l => l.id === 'work');
  assert.equal(work.open.length, 3);

  const { pageModel } = await import('../../src/core/venture.js');
  const model = pageModel(pg.body);
  assert.equal(model.benches.length, 3);
  assert.deepEqual(Object.keys(model.product).sort(), ['events', 'hauptplaene', 'health', 'plans'], 'product section');
  assert.equal(model.layouts.length, 2);
  assert.equal(model.layouts.length, pg.body.layouts.length);

  // a fourth invented app is a fourth bench, with no code change
  const four = venRegistry();
  four.apps.push({ id: 'fern-app', name: 'Fern App', repo: null, role: 'Fern', ventures: ['gamma'], venture: 'gamma', data: 'privat', health: null, runs_on: [], on: [],
    excluded_from_remote: false, lage: null, actions: [], views: [], provides: [], consumes: [], rev: 'fernapp01234' });
  four.ventures.find(v => v.id === 'gamma').projects.push('fern-app');
  reg.setRegistry(four);
  const pg4 = await request('GET', '/api/zentrale/venture/gamma', dev.token);
  assert.equal(pg4.body.benches.length, 4);
  assert.equal(pageModel(pg4.body).benches.length, 4);
  reg.setRegistry(venRegistry());

  // no file of the code knows an app by name
  for (const dir of [join(ROOT, 'server', 'src'), join(ROOT, 'src')]) {
    for (const f of filesUnder(dir)) {
      const src = readFileSync(f, 'utf8');
      for (const name of ['note-app', 'dock-app', 'mill-app', 'fern-app']) assert.ok(!src.includes(name), `${f} names ${name}`);
    }
  }

  // ---- the tap ----
  const tap = await request('POST', '/api/zentrale/layout', dev.token, { venture: 'gamma' });
  assert.equal(tap.status, 200, tap.text);
  assert.equal(tap.body.opened.length, 3);
  assert.ok(tap.body.opened.every(o => o.device === 'box-one'));
  const tapGot = await opensOf('box-one');
  assert.equal(tapGot.length, 3);
  assert.deepEqual(tapGot.map(c => `${c.app}/${c.name}`), ['note-app/board', 'dock-app/deck', 'mill-app/panel']);
  assert.deepEqual(await opensOf('box-two'), []);

  // ---- the sentence ----
  let r = await turn('Öffne Gamma zum Arbeiten');
  assert.equal(r.instant, true);
  assert.equal(r.reply, 'Ich öffne Work für Gamma auf dem Mac.');
  assert.equal((await opensOf('box-one')).length, 3);
  assert.deepEqual(await opensOf('box-two'), []);

  // ---- skipped ----
  r = await turn('Öffne Gamma zum Arbeiten auf dem PC');
  assert.equal(r.instant, true);
  assert.ok(r.reply.endsWith('Nicht dabei: Mill Panel.'), r.reply);
  assert.equal((await opensOf('box-two')).length, 2);
  assert.deepEqual(await opensOf('box-one'), []);

  const tap2 = await request('POST', '/api/zentrale/layout', dev.token, { venture: 'gamma', device: 'box-two' });
  assert.equal(tap2.status, 200, tap2.text);
  assert.equal(tap2.body.opened.length, 2);
  assert.deepEqual(tap2.body.skipped.map(s => [`${s.app}/${s.view}`, s.reason]), [['mill-app/panel', 'not on box-two']]);
  assert.equal((await opensOf('box-two')).length, 2);

  // ---- the end ----
  assert.equal(modelCalls().length, 0);
  assert.ok(calls.every(c => !c.stream));
  assert.deepEqual(fetched, []);

  const audit = db.all("SELECT * FROM audit WHERE kind = 'open' ORDER BY rowid");
  assert.equal(audit.length, 10);
  assert.deepEqual(audit.map(a => a.caller), [...Array(3).fill('kevin'), ...Array(3).fill('lina'), ...Array(2).fill('lina'), ...Array(2).fill('kevin')]);

  const ub = await request('GET', '/api/zentrale/usage?days=1', MASTER);
  const today = ub.body.days[ub.body.days.length - 1];
  assert.equal(today.lage, 1);
  assert.equal(today.open, 10);

  const all = bodies.join('\n');
  for (const bad of ['note-cli', '.invalid/board', dev.token, MASTER, note.token, ...Object.values(nodeTokens)]) assert.ok(!all.includes(bad), bad);
});
