// Zentrale act and open: POST /zentrale/act and POST /zentrale/open. Each route checks the token itself
// (requireCaller, never a use('*')): the router hangs before the api block and would lock out everything behind it.
// The caller comes from the token (kevin or hermes); a caller field in the body is never read (D16). Docs: docs/zentrale.md.
import { Hono } from 'hono';
import { requireCaller } from '../zentrale/grants.js';
import { HttpError } from '../http.js';
import { act, openView } from '../zentrale/act.js';

export const zentraleAct = new Hono();

async function read(c) {
  const text = await c.req.text();
  if (Buffer.byteLength(text) > 16 * 1024) throw new HttpError(413, 'Too large');
  try {
    const b = JSON.parse(text);
    return b && typeof b === 'object' && !Array.isArray(b) ? b : {};
  } catch { return {}; }
}

zentraleAct.post('/zentrale/act', requireCaller, async c => {
  const b = await read(c);
  const r = await act({ caller: c.get('caller'), app: b.app, action: b.action, args: b.args, device: b.device });
  return c.json(r, r.httpStatus);
});

zentraleAct.post('/zentrale/open', requireCaller, async c => {
  const b = await read(c);
  const r = await openView({ caller: c.get('caller'), app: b.app, view: b.view, device: b.device });
  return c.json(r, r.httpStatus);
});
