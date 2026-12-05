// Zentrale reads for the apps (app token): /api/zentrale/lage, /usage, /projects. Docs: docs/zentrale.md.
import { Hono } from 'hono';
import { HttpError } from '../http.js';
import { zentraleRegistry, labelOf } from '../zentrale/registry.js';
import { zentraleLage } from '../zentrale/lage.js';
import { refreshLoopback } from '../zentrale/sources.js';
import { countUsage, usageDays } from '../zentrale/usage.js';
import { waitingList, decideWaiting } from '../zentrale/waiting.js';
import { listAudit } from '../zentrale/audit.js';
import { venturePage } from '../zentrale/venture.js';
import { speakerOf } from '../zentrale/speaker.js';

export const zentrale = new Hono();

zentrale.get('/zentrale/lage', async c => {
  const now = Date.now();
  try { await refreshLoopback(now); } catch (e) { console.error('zentrale: loopback', e.message); }
  if (c.req.query('seen') === '1') countUsage('lage', now);
  return c.json(zentraleLage(now));
});

zentrale.get('/zentrale/venture/:id', async c => {
  const now = Date.now();
  try { await refreshLoopback(now); } catch (e) { console.error('zentrale: loopback', e.message); }
  if (c.req.query('seen') === '1') countUsage('lage', now);
  const said = speakerOf(c.get('user'), c.req.query('computer'));
  const here = said && (zentraleRegistry().devices || []).some(d => d && d.name === said && d.status === 'active') ? said : null;
  const page = venturePage(c.req.param('id'), { here }, now);
  if (page.error) throw new HttpError(page.status, page.error);
  return c.json(page);
});

zentrale.get('/zentrale/usage', c => {
  const q = c.req.query('days');
  const days = q === undefined ? 7 : /^\d{1,3}$/.test(q) ? Number(q) : NaN;
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new HttpError(400, 'days must be 1 to 90');
  return c.json({ days: usageDays(days) });
});

zentrale.get('/zentrale/projects', c => {
  const r = zentraleRegistry();
  return c.json({
    rev: r.rev ?? null,
    projects: (r.apps || []).filter(a => a && a.id).map(a => {
      const last = typeof a.repo === 'string' ? a.repo.split('/').filter(Boolean).pop() : null;
      return { id: a.id, name: labelOf(a), venture: a.venture ?? null, folder: last ? last.toLowerCase() : null };
    }),
    ventures: (r.ventures || []).filter(v => v && v.id).map(v => ({ id: v.id, name: v.name || v.id }))
  });
});

/* ---------- Needs you: the waiting list, deciding on it, and the log ---------- */

const MAX_BODY = 16 * 1024;
const MAX_TEXT = 2000;

zentrale.get('/zentrale/waiting', c => c.json(waitingList()));

zentrale.post('/zentrale/waiting/:id/decide', async c => {
  if (Number(c.req.header('Content-Length') || 0) > MAX_BODY) throw new HttpError(413, 'Too large');
  const raw = await c.req.text();
  if (Buffer.byteLength(raw) > MAX_BODY) throw new HttpError(413, 'Too large');
  let b;
  try { b = JSON.parse(raw); } catch { throw new HttpError(400, 'Invalid JSON'); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) b = {};
  const text = typeof b.text === 'string' ? b.text : undefined;
  if (text !== undefined && text.length > MAX_TEXT) throw new HttpError(400, `At most ${MAX_TEXT} characters`);
  const user = c.get('user');
  return c.json(await decideWaiting(c.req.param('id'), { option: b.option, text }, { by: user.deviceId, how: 'typed', user }));
});

zentrale.get('/zentrale/audit', c => {
  const limit = c.req.query('limit');
  const before = c.req.query('before');
  return c.json({ lines: listAudit({ limit: limit === undefined ? 50 : limit, before: before === undefined ? null : before }) });
});
