// Venture page (plan VEN, P1): one venture's page, built only from the registry and the Lage.
// D1: no code here knows an app by name; a new app in a venture is a new bench without a change to this file.
// D2: only what the contracts declare is shown, and never how it runs: no answer carries the `run` of an action or
//     the address (`open`) of a view. Every field is set explicitly; no object of the registry or the Lage is passed on.
// Reads only: no database query of its own, no fetch, no writing. Texts from apps and agents are data (D5).
import { zentraleRegistry, appOf } from './registry.js';
import { zentraleLage } from './lage.js';
import { workbenchControl } from '../workbench/link.js';
import { mayCall, mayOpen } from './grants.js';
import { candidatesOf, resolveLayout } from './layout.js';
import { cleanText } from './clean.js';

const list = x => (Array.isArray(x) ? x : []);
const str = x => (typeof x === 'string' ? x : null);
const num = x => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const isObj = x => x && typeof x === 'object' && !Array.isArray(x);
const title = x => cleanText(x, 200);
const copy = x => { try { return JSON.parse(JSON.stringify(x)); } catch { return {}; } };
const fail = (status, error) => ({ error, status });

const card = c => ({
  id: c.id, title: c.title,
  rows: list(c.rows).map(r => ({ label: r.label, value: r.value, percent: r.percent ?? null, tone: r.tone ?? null }))
});
const event = e => ({ key: e.key, at: e.at, title: e.title, level: e.level });
const item = i => ({ id: i.id, key: i.key, rev: i.rev, title: i.title, level: i.level, kind: i.kind ?? null, detail: i.detail ?? '', href: i.href ?? null, at: i.at });

function actionsOf(reg) {
  return list(reg.actions).filter(isObj).filter(a => typeof a.id === 'string' && mayCall('kevin', reg.id, a.id).allowed).map(a => ({
    id: a.id, label: str(a.label) || a.id, risk: a.risk, args: isObj(a.args) ? copy(a.args) : {}, confirm: typeof a.confirm === 'string' ? a.confirm : null
  }));
}

function viewsOf(reg, here) {
  return list(reg.views).filter(isObj).filter(v => typeof v.id === 'string' && mayOpen('kevin', reg.id, v.id).allowed).map(v => {
    const on = candidatesOf(reg, v);
    return { id: v.id, label: str(v.label) || v.id, on, here: here != null && on.includes(here) };
  });
}

function bench(a, reg, items, here) {
  const local = a.data === 'lokal';
  return {
    app: a.id, name: a.name, data: a.data ?? null, source: a.source ?? null, state: a.state, line: a.line, at: a.at ?? null,
    since: a.since ?? null, device: a.device ?? null,
    cards: list(a.cards).filter(isObj).map(card), events: list(a.events).filter(isObj).map(event),
    items: items.filter(i => i.app === a.id).map(item),
    actions: local || !reg ? [] : actionsOf(reg),
    views: reg ? viewsOf(reg, here) : []
  };
}

function productOf(venture, sections, now) {
  const projects = new Set(list(venture.projects));
  let plans = [], hauptplaene = [];
  try {
    const wb = workbenchControl(now);
    plans = list(wb && wb.plans).filter(p => isObj(p) && projects.has(p.project)).slice(0, 20).map(p => ({
      id: p.id, title: title(p.title), state: p.state ?? null, done: num(p.done) ?? 0, total: num(p.total) ?? 0, step: p.step ?? null, haupt: p.haupt ?? null
    }));
    hauptplaene = list(wb && wb.hauptplaene).filter(h => isObj(h) && projects.has(h.project)).slice(0, 10).map(h => ({
      id: h.id, title: title(h.title), state: h.state ?? null, done: num(h.done) ?? 0, total: num(h.total) ?? 0,
      phases: list(h.phases).filter(isObj).map(p => ({ id: p.id, title: title(p.title), status: p.status ?? null, done: num(p.done) ?? 0, total: num(p.total) ?? 0 }))
    }));
  } catch { plans = []; hauptplaene = []; }
  const health = sections.filter(a => a.source === 'health').map(a => ({ app: a.app, name: a.name, state: a.state, line: a.line, at: a.at }));
  const events = sections.flatMap(a => a.events.map(e => ({ app: a.app, name: a.name, key: e.key, title: title(e.title), level: e.level, at: e.at })))
    .sort((x, y) => (y.at || 0) - (x.at || 0)).slice(0, 10);
  return { plans, hauptplaene, health, events };
}

/** The page of one venture, or { error, status }. `here` is the asking computer (a device name) or null. */
export function venturePage(id, { here = null } = {}, now = Date.now()) {
  const registry = zentraleRegistry();
  if (!registry || registry.rev == null) return fail(503, 'registry not loaded');
  const venture = list(registry.ventures).find(v => v && typeof id === 'string' && v.id === id);
  if (!venture) return fail(404, 'unknown venture');
  const lage = zentraleLage(now);
  const entry = list(lage.ventures).find(v => v && v.id === id);
  if (!entry) return fail(404, 'unknown venture');
  const where = typeof here === 'string' && list(registry.devices).some(d => d && d.name === here && d.status === 'active') ? here : null;

  const own = entry.kind === 'own-tasks';
  const benches = own ? [] : list(entry.apps).map(a => bench(a, appOf(a.id), list(entry.items), where));
  const layouts = [];
  for (const l of list(venture.layouts)) {
    if (!isObj(l) || typeof l.id !== 'string') continue;
    const r = resolveLayout({ caller: 'kevin', venture: id, layout: l.id, device: where }, registry);
    if (!r.ok) continue;
    layouts.push({
      id: r.layout.id, label: r.layout.label,
      open: r.open.map(o => ({ app: o.app, view: o.view, label: o.label, appLabel: o.appLabel })),
      skipped: r.skipped.map(s => ({ app: s.app, view: s.view, label: s.label, reason: s.reason }))
    });
  }
  return {
    at: lage.at, rev: lage.rev, here: where,
    venture: {
      id: entry.id, name: entry.name, kind: entry.kind, state: entry.state, line: entry.line, since: entry.since ?? null, running: entry.running ?? 0,
      tasks: own ? entry.tasks : null, overdue: own ? entry.overdue : null, hours: own ? entry.hours : null
    },
    benches,
    product: own ? { plans: [], hauptplaene: [], health: [], events: [] } : productOf(venture, benches, now),
    layouts
  };
}
