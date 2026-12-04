// Zentrale link routes. Docs: docs/zentrale.md.
// `link`  (token scope link): PUT /api/link/snapshot. Every other /api/link/* path is 404 and never falls through.
// `links` (app token):        POST/GET /api/links, DELETE /api/links/:id.
import { Hono } from 'hono';
import { HttpError } from '../http.js';
import { requireLink } from '../auth.js';
import { db } from '../db.js';
import { pairLink, unpairLink, listLinks, putLinkSnapshot } from '../zentrale/links.js';
import { nextCommands, finishCommand } from '../zentrale/commands.js';

const MAX_SNAPSHOT = 512 * 1024;
const MAX_PAIR = 2048;
const MAX_RESULT = 8192;
const MAX_WAIT_S = 25;

/** The body as text, at most max bytes. */
async function text(c, max) {
  if (Number(c.req.header('Content-Length') || 0) > max) throw new HttpError(413, 'Too large');
  // count the bytes as they arrive: decoding to text first would drop a UTF-8 byte order mark from the count
  const chunks = [];
  let size = 0;
  if (c.req.raw.body) {
    for await (const chunk of c.req.raw.body) {
      size += chunk.byteLength;
      if (size > max) throw new HttpError(413, 'Too large');
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

export const link = new Hono();
link.use('/link/*', requireLink);
link.put('/link/snapshot', async c => {
  let body;
  try { body = JSON.parse(await text(c, MAX_SNAPSHOT)); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'snapshot: not JSON'); }
  return c.json(await putLinkSnapshot(c.get('user').deviceId, body));
});

/** The link row of this token, with seen_at set; 404 when the token has none. */
function ownLink(c) {
  const row = db.get('SELECT id, kind, source_id FROM links WHERE id = ?', c.get('user').deviceId);
  if (!row) throw new HttpError(404, 'Not a paired source');
  db.run('UPDATE links SET seen_at = ? WHERE id = ?', Date.now(), row.id);
  return row;
}
link.get('/link/commands', async c => {
  const row = ownLink(c);
  const wait = c.req.query('wait');
  const secs = wait === undefined ? MAX_WAIT_S : Math.min(Number(wait), MAX_WAIT_S);
  return c.json({ commands: await nextCommands(row, Number.isFinite(secs) && secs > 0 ? secs * 1000 : 0, c.req.raw.signal) });
});
link.post('/link/commands/:id', async c => {
  const row = ownLink(c);
  let body;
  try { body = JSON.parse(await text(c, MAX_RESULT)); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'result: not JSON'); }
  return c.json(finishCommand(row, c.req.param('id'), body));
});
link.all('/link/*', () => { throw new HttpError(404, 'Not found'); });

export const links = new Hono();
links.post('/links', async c => {
  let body;
  try { body = JSON.parse(await text(c, MAX_PAIR)); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'Invalid JSON'); }
  return c.json(pairLink(body && typeof body === 'object' && !Array.isArray(body) ? body : {}), 201);
});
links.get('/links', c => c.json({ links: listLinks() }));
links.delete('/links/:id', c => { unpairLink(c.req.param('id')); return c.json({ ok: true }); });
