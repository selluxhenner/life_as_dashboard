// Zentrale reads for the apps (app token): /api/zentrale/lage, /usage, /projects. Docs: docs/zentrale.md.
import { Hono } from 'hono';
import { HttpError } from '../http.js';
import { zentraleRegistry, labelOf } from '../zentrale/registry.js';
import { zentraleLage } from '../zentrale/lage.js';
import { refreshLoopback } from '../zentrale/sources.js';
import { countUsage, usageDays } from '../zentrale/usage.js';

export const zentrale = new Hono();

zentrale.get('/zentrale/lage', async c => {
  const now = Date.now();
  try { await refreshLoopback(now); } catch (e) { console.error('zentrale: loopback', e.message); }
  if (c.req.query('seen') === '1') countUsage('lage', now);
  return c.json(zentraleLage(now));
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
