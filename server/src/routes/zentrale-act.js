// Zentrale act and open: POST /zentrale/act and POST /zentrale/open. Each route checks the token itself
// (requireCaller, never a use('*')): the router hangs before the api block and would lock out everything behind it.
// The caller comes from the token (kevin or hermes); a caller field in the body is never read (D16). Docs: docs/zentrale.md.
import { Hono } from 'hono';
import { requireCaller } from '../zentrale/grants.js';
import { HttpError } from '../http.js';
import { act, openView } from '../zentrale/act.js';
import { openLayout } from '../zentrale/layout.js';
import { speakerOf } from '../zentrale/speaker.js';
import { zentraleRegistry } from '../zentrale/registry.js';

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

const VENTURE_RE = /^[a-z0-9][a-z0-9_-]{0,59}$/;
const DEVICE_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;

// A work layout: the named computer, else the computer of the tapping device, else none (route() then picks per view).
zentraleAct.post('/zentrale/layout', requireCaller, async c => {
  const b = await read(c);
  const ok = typeof b.venture === 'string' && VENTURE_RE.test(b.venture)
    && (b.layout === undefined || (typeof b.layout === 'string' && VENTURE_RE.test(b.layout)))
    && (b.device === undefined || (typeof b.device === 'string' && DEVICE_RE.test(b.device)));
  if (!ok) return c.json({ error: 'malformed request' }, 400);
  let device = b.device;
  if (device === undefined) {
    const s = speakerOf(c.get('user'), c.req.query('computer'));
    const devs = zentraleRegistry().devices;
    device = s && Array.isArray(devs) && devs.some(d => d && d.name === s && d.status === 'active') ? s : undefined;
  }
  const r = await openLayout({ caller: c.get('caller'), venture: b.venture, layout: b.layout, device });
  return c.json(r, r.httpStatus);
});
