// ZEN L2: a revoked link gets no command any more, not even from a poll that was already waiting when it was revoked.
// Run: node --experimental-sqlite --test server/test/zen-l2.test.js
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-zen-l2-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-zen-l2-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';
process.env.ZENTRALE_DEVICE = 'srv-main';

globalThis.fetch = async url => { throw new Error('no network in tests: ' + url); };

const { befRegistry, pairLink, fakeLink } = await import('./fixtures/bef-registry.js');

let app, db, cmds;
before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate(); db = dbm.db;
  ({ app } = await import('../src/app.js'));
  cmds = await import('../src/zentrale/commands.js');
  (await import('../src/zentrale/registry.js')).setRegistry(befRegistry());
});

const del = id => app.request('/api/links/' + id, { method: 'DELETE', headers: { Authorization: 'Bearer test-master-token' } });
const ready = () => cmds.createCommand({ app: 'desk-tool', kind: 'action', name: 'ping', args: {}, rev: 'beftest00001', by: 'kevin',
  risk: 'read', target: 'node', device: 'box-one', status: 'ready' });
const rowOf = id => db.get('SELECT id, kind, source_id FROM links WHERE id = ?', id);
// the wait of a long-poll is an unref'd timer: hold the loop open so a bare process still reaches the end of a test
const hold = () => { const t = setInterval(() => {}, 100); return () => clearInterval(t); };

test('ZEN L2 B1: a poll that waits when its link is revoked ends at once with no command', async () => {
  const one = await pairLink(app, { name: 'Box one', kind: 'node', id: 'box-one' });
  const release = hold();
  const waiting = fakeLink(app, one.token).poll(25);
  await new Promise(r => setTimeout(r, 50));
  const t0 = Date.now();
  assert.equal((await del(one.id)).status, 200);
  const ended = await waiting.finally(release);
  assert.ok(Date.now() - t0 < 2000, 'ended at once, not after 25 seconds');
  assert.equal(ended.status, 200);
  assert.deepEqual(ended.body.commands, []);
  assert.equal((await fakeLink(app, one.token).poll()).status, 401);
});

test('ZEN L2 B2: a command that becomes ready after the revoke is never handed to the old poll, and stays ready', async () => {
  const one = await pairLink(app, { name: 'Box one', kind: 'node', id: 'box-one' });
  const old = rowOf(one.id);
  assert.equal((await del(one.id)).status, 200);
  const c = ready();
  // the link row the poll read before the revoke: takeCommands checks that the link still exists
  assert.deepEqual(cmds.takeCommands(old), []);
  assert.deepEqual(await cmds.nextCommands(old, 0), []);
  assert.equal(cmds.getCommand(c.id).status, 'ready');
  assert.equal(cmds.getCommand(c.id, Date.now() + cmds.EXPIRE_MS + 1).status, 'expired');
});

test('ZEN L2 B3: revoking one link ends only its own poll; another link of the same computer keeps waiting and gets the command', async () => {
  const one = await pairLink(app, { name: 'Box one', kind: 'node', id: 'box-one' });
  const two = await pairLink(app, { name: 'Box one again', kind: 'node', id: 'box-one' });
  const release = hold();
  const p1 = fakeLink(app, one.token).poll(25);
  const p2 = fakeLink(app, two.token).poll(25);
  await new Promise(r => setTimeout(r, 50));
  assert.equal((await del(one.id)).status, 200);
  assert.deepEqual((await p1).body.commands, []);
  let settled = false;
  p2.then(() => { settled = true; });
  await new Promise(r => setTimeout(r, 50));
  assert.equal(settled, false, 'the other link still waits');
  const c = ready();
  const got = await p2.finally(release);
  assert.deepEqual(got.body.commands.map(x => x.id), [c.id]);
  assert.equal(cmds.getCommand(c.id).sentTo, two.id);
  assert.equal(await del(two.id).then(r => r.status), 200);
});

test('ZEN L2 B4: a waiting poll that is woken by a command right after a revoke in the same tick takes nothing', async () => {
  const one = await pairLink(app, { name: 'Box one', kind: 'node', id: 'box-one' });
  const row = rowOf(one.id);
  const release = hold();
  const waiting = cmds.nextCommands(row, 25000);
  // the revoke as unpairLink does it in the database, without ending the polls: only the check in takeCommands is left
  db.run("UPDATE devices SET revoked = 1 WHERE id = ?", one.id);
  const c = ready();
  assert.deepEqual(await waiting.finally(release), []);
  assert.equal(cmds.getCommand(c.id).status, 'ready');
  db.run("UPDATE commands SET status = 'expired' WHERE id = ?", c.id);
});
