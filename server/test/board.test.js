// Plan board: the todo status column. Run: npm test (inside server/)
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.API_TOKEN = 'test-master-token';
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'agentic-board-')), 'test.db');
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'agentic-board-data-'));
process.env.PUBLIC_URL = 'http://test.local';
process.env.NO_SCHEDULER = '1';

let app;
before(async () => {
  const dbm = await import('../src/db.js');
  dbm.migrate();
  ({ app } = await import('../src/app.js'));
});

async function api(method, path, body, token = 'test-master-token') {
  const res = await app.fetch(new Request('http://test.local' + path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  }));
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body: json };
}

test('a todo keeps its board column through sync, and old clients do not wipe it', async () => {
  const t0 = Date.now();
  let r = await api('POST', '/api/sync', { since: 0, upserts: [{ id: 'b1', title: 'Board card', status: 'doing', project: 'life-os', updatedAt: t0, createdAt: t0 }] });
  assert.equal(r.status, 200);
  assert.equal(r.body.todos.find(t => t.id === 'b1').status, 'doing');
  // an app version without the board edits the title and sends no status
  r = await api('POST', '/api/sync', { since: 0, upserts: [{ id: 'b1', title: 'Board card, renamed', project: 'life-os', updatedAt: t0 + 5, createdAt: t0 }] });
  const t = r.body.todos.find(x => x.id === 'b1');
  assert.equal(t.title, 'Board card, renamed');
  assert.equal(t.status, 'doing');
});

test('status is validated and a todo without one reads as null', async () => {
  const bad = await api('POST', '/api/todos', { title: 'x', status: 'someday' });
  assert.equal(bad.status, 400);
  const plain = await api('POST', '/api/todos', { title: 'plain' });
  assert.equal(plain.status, 201);
  assert.equal(plain.body.status, null);
  const moved = await api('PATCH', '/api/todos/' + plain.body.id, { status: 'backlog' });
  assert.equal(moved.body.status, 'backlog');
});
