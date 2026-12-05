// STI G1: the scaffold of voice everywhere: column hub_device, speaker.js, test registry, docs.
// Run: node --experimental-sqlite --test server/test/sti-g1.test.js
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-sti-g1-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-sti-g1-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';

globalThis.fetch = async url => { throw new Error('no network in tests: ' + url); };

const { stiRegistry, pairDevice } = await import('./fixtures/sti-registry.js');
const root = new URL('../../', import.meta.url);

let app, db, zr, sp;
before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.sqlite;
  ({ app } = await import('../src/app.js'));
  zr = await import('../src/zentrale/registry.js');
  sp = await import('../src/zentrale/speaker.js');
  zr.setRegistry(stiRegistry());
});

test('STI G1 B1: migration 0021 adds only the column hub_device to devices', async () => {
  const c = db.prepare('PRAGMA table_info(devices)').all();
  assert.deepEqual(c.map(x => x.name), ['id', 'user_id', 'name', 'platform', 'token_hash', 'created_at', 'last_seen_at',
    'revoked', 'push_token', 'scope', 'hub_device']);
  const h = c.find(x => x.name === 'hub_device');
  assert.equal(h.type, 'TEXT');
  assert.equal(h.notnull, 0);
  assert.equal(h.dflt_value, null);
  const { id } = await pairDevice(app, 'ada-test');
  assert.equal(db.prepare('SELECT hub_device FROM devices WHERE id = ?').get(id).hub_device, null);
  const sql = readFileSync(new URL('server/migrations/0021_stimme.sql', root), 'utf8');
  assert.doesNotMatch(sql, /\b(CREATE|DROP|UPDATE)\b/i);
  assert.equal((sql.match(/ALTER TABLE/gi) || []).length, 1);
});

test('STI G1 B2: matchHost, deviceIn, whereName and targetFor follow the agreed rules', () => {
  const reg = stiRegistry();
  const { matchHost, deviceIn, whereName, targetFor } = sp;
  assert.equal(matchHost('desk-one.local', 'macos', reg), 'box-one');
  assert.equal(matchHost('DESK-ONE', 'macos', reg), 'box-one');
  assert.equal(matchHost('box-one', 'macos', reg), 'box-one');
  assert.equal(matchHost('desk-one', 'windows', reg), null);
  assert.equal(matchHost('tower-01.lan', 'windows', reg), 'box-two');
  assert.equal(matchHost('nobody', 'macos', reg), null);
  assert.equal(matchHost('desk-one', 'beos', reg), null);
  assert.equal(matchHost('desk-one', 'macos', { apps: [] }), null);

  const dev = (name, os, status = 'active') => ({ name, os, status });
  const list = [dev('ada-mac', 'macos'), dev('ada-pc', 'windows'), dev('ada-laptop', 'windows'), dev('ada-old', 'windows', 'planned')];
  assert.deepEqual(deviceIn('die Schnittliste auf dem PC', list), { device: 'ada-pc', said: 'pc', rest: 'die Schnittliste' });
  assert.equal(deviceIn('die Schnittliste am Mac', list).device, 'ada-mac');
  assert.equal(deviceIn('the cut list on my laptop', list).device, 'ada-laptop');
  assert.equal(deviceIn('die Liste auf ada-pc', list).device, 'ada-pc');
  const toaster = deviceIn('the cut list on the toaster', list);
  assert.equal(toaster.device, null);
  assert.equal(toaster.said, 'toaster');
  assert.deepEqual(deviceIn('open the cut list', list), { device: null, said: null, rest: 'open the cut list' });
  const dv = stiRegistry().devices;
  assert.equal(deviceIn('Liste auf dem PC', dv).device, 'box-two');
  assert.equal(deviceIn('Liste am Mac', dv).device, 'box-one');
  assert.equal(deviceIn('Liste auf dem PC', [dev('aa-one', 'windows'), dev('bb-two', 'windows')]).device, null);

  assert.equal(whereName('box-one', 'en'), 'the Mac');
  assert.equal(whereName('box-one', 'de'), 'dem Mac');
  assert.equal(whereName('box-two', 'en'), 'the PC');
  assert.equal(whereName('ada-laptop', 'de', list), 'dem Laptop');
  assert.equal(whereName('srv-main', 'en'), 'srv-main');
  assert.equal(whereName('nope', 'en'), 'nope');

  assert.equal(targetFor(['box-one', 'box-two'], 'box-two'), 'box-two');
  for (const s of ['srv-main', null, undefined]) assert.equal(targetFor(['box-one', 'box-two'], s), null);
  assert.equal(targetFor('box-one', 'box-one'), null);
});

test('STI G1 B3: withSpeaker carries the speaker through awaits and speakerOf prefers a valid hint, then hub_device', async () => {
  const { withSpeaker, currentSpeaker, speakerOf } = sp;
  assert.equal(currentSpeaker(), null);
  const slow = d => withSpeaker(d, async () => { await new Promise(r => setTimeout(r, 5)); return currentSpeaker(); });
  assert.equal(await slow('box-one'), 'box-one');
  assert.deepEqual(await Promise.all([slow('box-one'), slow('box-two')]), ['box-one', 'box-two']);
  assert.equal(withSpeaker(null, () => currentSpeaker()), null);
  assert.equal(currentSpeaker(), null);

  const { id } = await pairDevice(app, 'ada-speaker');
  const u = { userId: 1, deviceId: id };
  assert.equal(speakerOf(u), null);
  db.prepare("UPDATE devices SET hub_device = 'box-one' WHERE id = ?").run(id);
  assert.equal(speakerOf(u), 'box-one');
  assert.equal(speakerOf(u, 'box-two'), 'box-two');
  for (const bad of ['box-old', 'Box-Two', 'nope', 5]) assert.equal(speakerOf(u, bad), 'box-one');
  assert.equal(speakerOf({ userId: 1, deviceId: 'master' }), null);
  assert.equal(speakerOf({ userId: 1, deviceId: 'master' }, 'box-two'), 'box-two');

  const doc = readFileSync(new URL('docs/zentrale.md', root), 'utf8');
  const sec = doc.split("## Speaker's computer")[1];
  assert.ok(sec, 'section exists');
  const body = sec.split('\n## ')[0];
  for (const w of ['hub_device', 'PUT /api/devices/self', 'computer', 'The master token is no device', 'no device matches hostname', 'registry not loaded'])
    assert.ok(body.includes(w), w);
});
