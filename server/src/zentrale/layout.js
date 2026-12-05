// Work layouts (plan VEN, G1): a venture's layout is a list of `app/view` pairs; resolveLayout turns it into the
// views to open and names what it skips. Pure: no fetch, no writing, no clock, and no function here throws.
// It only opens, never places (D10): a layout is a sequence of open calls, no monitor, no position, no size.
// Labels in the registry (views, layouts, apps) are data and never choose a computer or a view (D5); only the
// caller's own tap or sentence does. Contract: docs/zentrale.md, section "Venture page and work layouts".
import { zentraleRegistry, labelOf } from './registry.js';
import { mayOpen } from './grants.js';
import { openView } from './act.js';

export const LAYOUT_MAX = 12;

const PAIR = /^([a-z0-9][a-z0-9_-]{0,59})\/([a-z0-9][a-z0-9_-]{0,59})$/;
const list = x => (Array.isArray(x) ? x : []);

/** The computers a view can open on, as route() does for open: view.on, else app.on, else all active devices. */
export function candidatesOf(app, view, registry = zentraleRegistry()) {
  try {
    if (view && Array.isArray(view.on) && view.on.length) return view.on.slice();
    if (app && Array.isArray(app.on) && app.on.length) return app.on.slice();
    return list(registry && registry.devices).filter(d => d && d.status === 'active').map(d => d.name);
  } catch { return []; }
}

/** { venture, layout } or null; without layoutId the first layout of the venture. */
export function findLayout(ventureId, layoutId, registry = zentraleRegistry()) {
  try {
    const venture = list(registry && registry.ventures).find(v => v && v.id === ventureId);
    if (!venture) return null;
    const layouts = list(venture.layouts).filter(l => l && typeof l === 'object');
    const layout = layoutId == null ? layouts[0] : layouts.find(l => l.id === layoutId);
    return layout ? { venture, layout } : null;
  } catch { return null; }
}

const fail = (status, reason) => ({ ok: false, status, reason });

/** Turn a work layout into { open, skipped }. Never throws; errors come as { ok: false, status, reason }. */
export function resolveLayout(input, registry = zentraleRegistry()) {
  try {
    const { caller, venture, layout, device } = input && typeof input === 'object' ? input : {};
    const reg = registry || {};
    if (reg.rev == null) return fail(503, 'registry not loaded');
    const v = typeof venture === 'string' ? list(reg.ventures).find(x => x && x.id === venture) : null;
    if (!v) return fail(404, 'unknown venture');
    const named = layout != null;
    const hit = named ? (typeof layout === 'string' ? findLayout(venture, layout, reg) : null) : findLayout(venture, null, reg);
    if (!hit) return fail(404, named ? 'unknown layout' : 'no layout');
    const dev = device == null ? null : device;
    if (dev !== null && !(typeof dev === 'string' && list(reg.devices).some(d => d && d.name === dev && d.status === 'active')))
      return fail(422, 'unknown device ' + String(dev));

    const open = [];
    const skipped = [];
    const seen = new Set();
    for (const entry of list(hit.layout.views)) {
      const m = typeof entry === 'string' ? PAIR.exec(entry) : null;
      if (!m) {
        skipped.push({ app: null, view: null, label: (typeof entry === 'string' ? entry : JSON.stringify(entry) ?? String(entry)).slice(0, 60), reason: 'malformed view' });
        continue;
      }
      if (seen.has(entry)) continue;
      seen.add(entry);
      const [, appId, viewId] = m;
      const app = list(reg.apps).find(a => a && a.id === appId) || null;
      const view = app ? list(app.views).find(x => x && x.id === viewId) || null : null;
      const label = (view && (view.label || view.id)) || viewId;
      const skip = reason => skipped.push({ app: appId, view: viewId, label, reason });
      if (!app || !view) { skip('unknown view'); continue; }
      const may = mayOpen(caller, appId, viewId);
      if (!may.allowed) { skip(may.reason); continue; }
      if (dev !== null && !candidatesOf(app, view, reg).includes(dev)) { skip('not on ' + dev); continue; }
      if (open.length >= LAYOUT_MAX) { skip('more than ' + LAYOUT_MAX + ' views'); continue; }
      open.push({ app: appId, view: viewId, label, appLabel: labelOf(app), device: dev });
    }
    return {
      ok: true,
      venture: { id: v.id, name: v.name || v.id },
      layout: { id: hit.layout.id, label: hit.layout.label || hit.layout.id },
      device: dev,
      open,
      skipped
    };
  } catch {
    return fail(500, 'layout failed');
  }
}

/** Open every view of a work layout, in order, as a sequence of openView calls (D15). Writes and counts nothing itself:
    each openView writes its own `open` line and counts it. The status hangs on the answer as httpStatus, like act. */
export async function openLayout({ caller, venture, layout, device } = {}, now = Date.now()) {
  const r = resolveLayout({ caller, venture, layout, device });
  const done = (httpStatus, body) => Object.defineProperty(body, 'httpStatus', { value: httpStatus, enumerable: false });
  if (!r.ok) return done(r.status, { error: r.reason });
  const opened = [];
  const skipped = r.skipped.slice();
  for (const e of r.open) {
    const a = await openView({ caller, app: e.app, view: e.view, device: e.device ?? undefined }, now);
    if (a.status === 'sent') opened.push({ app: e.app, view: e.view, label: e.label, command: a.command, device: a.device, online: a.online });
    else skipped.push({ app: e.app, view: e.view, label: e.label, reason: a.reason });
  }
  return done(200, { venture: r.venture, layout: r.layout, device: r.device, opened, skipped });
}
