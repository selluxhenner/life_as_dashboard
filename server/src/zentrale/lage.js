// The whole picture of the Zentrale: every source ordered by venture, with state, line, apps and what waits for
// Kevin. Reads only; own-tasks ventures give three numbers and never a title. Docs: docs/zentrale.md (D19 to D21, D24).
import { db } from '../db.js';
import { sha256 } from '../lib/crypto.js';
import { localDate, localTime, localWeekday, addDays, zonedInstant } from '../lib/time.js';
import { zentraleRegistry, labelOf, ownDevice } from './registry.js';
import { derived, SILENT_MS } from './sources.js';
import { workbenchControl } from '../workbench/link.js';
import { taskGroups } from '../routes/todos.js';

const RANK = { bad: 3, warn: 2, ok: 1 };
const LEVEL = { ask: 0, warn: 1, info: 2 };
const NODE_MS = 3 * 60000;
const norm = s => String(s == null ? '' : s).trim().toLowerCase();
const safe = (name, fn, fallback) => { try { return fn(); } catch (e) { console.error('zentrale: ' + name, e.message); return fallback; } };
const isLoopback = v => { try { const u = new URL(v); return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname); } catch { return false; } };

function sourceOf(app) {
  const l = app.lage;
  if (app.data === 'lokal' || !l || typeof l !== 'object' || !l.from) return null;
  if (['push', 'file', 'cmd'].includes(l.from)) return 'link';
  if (l.from === 'http') return Array.isArray(app.on) && app.on.includes(ownDevice()) && isLoopback(l.url) ? 'loopback' : 'link';
  return ['health', 'workbench-link', 'ops-reports'].includes(l.from) ? l.from : null;
}

const silent = (l, now) => now - l.at > (SILENT_MS[l.source] ?? SILENT_MS.link);

/** Every Lage per app id (stored rows of known, non-local apps, plus the derived ones). */
function lagenByApp(apps, now, d) {
  const by = new Map(apps.map(a => [a.id, []]));
  const rows = safe('app_lage', () => db.all('SELECT app_id, source, device, at, lage FROM app_lage WHERE user_id = 1'), []);
  for (const r of rows) {
    const list = by.get(r.app_id);
    if (!list) continue;
    try { const lage = JSON.parse(r.lage); if (lage && typeof lage === 'object') list.push({ app: r.app_id, source: r.source, device: r.device || '', at: r.at, lage, stored: true }); } catch { /* unreadable row */ }
  }
  for (const l of d.lagen) { const list = by.get(l.app); if (list) list.push({ ...l, stored: false }); }
  return by;
}

function appView(app, lagen, now) {
  const base = { id: app.id, name: labelOf(app), data: app.data, source: null, state: 'none', line: '', at: null, since: null, device: null, cards: [], events: [] };
  if (app.data === 'lokal') return { ...base, line: 'Stays on its computer' };
  const source = sourceOf(app);
  if (!source) return { ...base, line: 'No status source' };
  base.source = source;
  const live = lagen.filter(l => !silent(l, now));
  if (live.length) {
    const w = live.reduce((a, b) => (RANK[b.lage.state] > RANK[a.lage.state] || (RANK[b.lage.state] === RANK[a.lage.state] && b.at > a.at) ? b : a));
    return { ...base, state: w.lage.state, line: w.lage.line, at: w.at, device: w.device || null, cards: w.lage.cards || [], events: w.lage.events || [] };
  }
  if (lagen.length) {
    const j = lagen.reduce((a, b) => (b.at > a.at ? b : a));
    return { ...base, state: 'off', since: j.at, at: j.at, line: j.lage.line };
  }
  return { ...base, state: 'off', line: 'No status yet' };
}

function itemsOf(apps, by, now, d) {
  const out = [];
  for (const a of apps) {
    for (const l of by.get(a.id) || []) {
      if (!l.stored || silent(l, now)) continue;
      for (const i of l.lage.items || []) {
        out.push({ id: 'zli_' + sha256(a.id + '\n' + i.key + '\n' + i.rev).slice(0, 16), app: a.id, key: i.key, rev: i.rev, title: i.title, level: i.level,
          kind: i.kind ?? null, detail: i.detail ?? '', href: i.href ?? null, at: l.at });
      }
    }
  }
  const known = new Set(apps.map(a => a.id));
  for (const i of d.items) {
    if (!known.has(i.app) || now - i.at > SILENT_MS['workbench-link']) continue;
    out.push({ id: i.id, app: i.app, key: i.key, rev: i.rev, title: i.title, level: i.level, kind: i.kind ?? null, detail: i.detail ?? '', href: i.href ?? null, at: i.at });
  }
  return out;
}

const byLevelThenNewest = (a, b) => (LEVEL[a.level] ?? 3) - (LEVEL[b.level] ?? 3) || b.at - a.at;

/** Three numbers for a venture that lives from Kevin's own entries: open tasks, overdue ones, calendar hours this week. */
export function ownTasks(venture, now = Date.now()) {
  const names = [norm(venture.name), norm(venture.id)];
  const groups = taskGroups().filter(g => names.includes(norm(g.name)) || names.includes(norm(g.id))).map(g => g.id);
  const today = localDate(new Date(now));
  const rows = db.all('SELECT due, task_group, project FROM todos WHERE done = 0 AND deleted = 0');
  const mine = rows.filter(r => (r.task_group && groups.includes(r.task_group)) || r.project === venture.id);
  const overdue = mine.filter(r => r.due && r.due < today).length;

  const monday = addDays(today, -((['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(localWeekday(new Date(now)))) || 0));
  const from = zonedInstant(monday).getTime(), to = zonedInstant(addDays(monday, 7)).getTime();
  let ms = 0;
  for (const e of db.all('SELECT start, end, calendar FROM calendar_events WHERE all_day = 0')) {
    if (!names.includes(norm(e.calendar))) continue;
    const s = Date.parse(e.start), t = Date.parse(e.end);
    if (Number.isFinite(s) && Number.isFinite(t) && s >= from && s < to && t > s) ms += t - s;
  }
  return { tasks: mine.length, overdue, hours: Math.round(ms / 3600000 * 2) / 2 };
}

const clip = s => (s.length > 140 ? s.slice(0, 140) : s);

function machinesOf(registry, now) {
  const own = ownDevice();
  const wb = safe('workbench', () => workbenchControl(now).machines || [], []);
  const nodes = safe('links', () => db.all("SELECT source_id, seen_at FROM links WHERE kind = 'node' AND user_id = 1"), []);
  return (registry.devices || []).filter(x => x && x.status === 'active' && x.name).map(x => {
    const base = { id: x.name, name: x.name, os: x.os ?? null, role: x.role ?? null };
    if (x.name === own) return { ...base, online: true, seenAt: now, via: 'self' };
    const seenNode = Math.max(0, ...nodes.filter(n => n.source_id === x.name).map(n => n.seen_at || 0)) || null;
    const w = wb.find(m => norm(m.id) === norm(x.name) || norm(m.name) === norm(x.name));
    const last = Math.max(seenNode || 0, (w && w.seenAt) || 0) || null;
    if (seenNode && now - seenNode <= NODE_MS) return { ...base, online: true, seenAt: seenNode, via: 'node' };
    if (w && w.online) return { ...base, online: true, seenAt: w.seenAt ?? last, via: 'workbench' };
    return { ...base, online: false, seenAt: last, via: null };
  });
}

/** { at, rev, ventures, machines, waiting } (D19). A source that throws is left out. */
export function zentraleLage(now = Date.now()) {
  const registry = zentraleRegistry();
  const apps = (registry.apps || []).filter(a => a && a.id);
  const d = safe('derived', () => derived(now), { lagen: [], items: [], running: {} });
  const by = lagenByApp(apps, now, d);
  const views = new Map(apps.map(a => [a.id, appView(a, by.get(a.id) || [], now)]));
  const items = safe('items', () => itemsOf(apps, by, now, d), []);
  const wbLive = d.lagen.some(l => l.source === 'workbench-link' && !silent(l, now));

  const ventures = [];
  const asks = [];
  for (const v of (registry.ventures || []).filter(x => x && x.id)) {
    try {
      const name = v.name || v.id;
      if (v.lage === 'own-tasks') {
        const o = safe('own-tasks ' + v.id, () => ownTasks({ id: v.id, name }, now), { tasks: 0, overdue: 0, hours: 0 });
        const none = o.tasks === 0 && o.hours === 0;
        ventures.push({ id: v.id, name, kind: 'own-tasks', state: none ? 'none' : o.overdue > 0 ? 'warn' : 'ok',
          line: none ? `Nothing marked for ${name} yet` : `${o.tasks} open tasks, ${o.hours} h on the calendar this week`,
          since: null, running: 0, apps: [], items: [], ...o });
        continue;
      }
      const vApps = (Array.isArray(v.projects) ? v.projects : []).map(id => views.get(id)).filter(Boolean);
      const ids = new Set(vApps.map(a => a.id));
      const all = [];
      const seen = new Set();
      for (const i of items.filter(x => ids.has(x.app)).sort(byLevelThenNewest)) if (!seen.has(i.id)) { seen.add(i.id); all.push(i); }
      const running = wbLive ? vApps.reduce((s, a) => s + (Number(d.running[a.id]) || 0), 0) : 0;
      const asking = all.filter(i => i.level === 'ask');

      let state = ['bad', 'warn', 'ok'].find(s => vApps.some(a => a.state === s)) || null;
      let since = null;
      if (!state) {
        const off = vApps.filter(a => a.state === 'off');
        state = off.length ? 'off' : 'none';
        if (off.length) { const s = off.map(a => a.since).filter(x => x != null); since = s.length ? Math.max(...s) : null; }
      }
      if (all.some(i => i.level === 'ask' || i.level === 'warn') && ['ok', 'off', 'none'].includes(state)) state = 'warn';

      const worst = vApps.find(a => a.state === 'bad') || vApps.find(a => a.state === 'warn') || null;
      const parts = [];
      if (asking.length) parts.push(`${asking.length} waiting for you`);
      if (worst) parts.push(`${worst.name}: ${worst.line}`);
      if (running > 0) parts.push(running === 1 ? '1 plan running' : `${running} plans running`);
      const quiet = vApps.find(a => a.state === 'off' && a.since != null);
      if (!worst && quiet) parts.push(`${quiet.name} silent since ${localTime(new Date(quiet.since))}`);
      const line = clip(parts.length ? parts.join(', ') : state === 'ok' ? 'All quiet' : state === 'off' ? 'No status yet' : 'No source yet');
      ventures.push({ id: v.id, name, kind: 'apps', state, line, since, running, apps: vApps, items: all.slice(0, 20) });
      for (const i of asking) asks.push({ ...i, venture: v.id });
    } catch (e) { console.error('zentrale: venture ' + v.id, e.message); }
  }
  const seenAsk = new Set();
  const waiting = asks.filter(i => !seenAsk.has(i.id) && seenAsk.add(i.id)).slice(0, 50);
  return { at: now, rev: registry.rev ?? null, ventures, machines: safe('machines', () => machinesOf(registry, now), []), waiting };
}

/** What Lina gets (D24): no cards, no events, no detail, no link, and own-tasks as numbers only. */
export function lageBrief(now = Date.now()) {
  const l = zentraleLage(now);
  return { at: l.at, waiting: l.waiting.length, ventures: l.ventures.map(v => {
    const w = v.apps.find(a => a.state === 'bad') || v.apps.find(a => a.state === 'warn') || null;
    const asking = v.items.filter(i => i.level === 'ask');
    const o = { id: v.id, name: v.name, kind: v.kind, state: v.state, line: v.line, since: v.since, waiting: asking.length, running: v.running,
      worst: w ? { name: w.name, state: w.state, line: w.line } : null, asks: asking.slice(0, 3).map(i => i.title) };
    if (v.kind === 'own-tasks') { o.tasks = v.tasks; o.overdue = v.overdue; o.hours = v.hours; }
    return o;
  }) };
}

/** The app a word names: its id, its name or label, else the one app whose id or name contains it (3 letters or more). */
function findApp(apps, query) {
  const q = norm(query);
  if (!q) return null;
  const exact = apps.find(a => norm(a.id) === q) || apps.find(a => norm(a.name) === q || norm(labelOf(a)) === q);
  if (exact) return exact;
  if (q.length < 3) return null;
  const some = apps.filter(a => norm(a.id).includes(q) || norm(a.name).includes(q));
  return some.length === 1 ? some[0] : null;
}

/** What Lina gets for one app (L1): its state and line, its cards as label and value, and the titles of its open
 * points, also when the app is fine. No events, no detail, no link. A lokal app gives nothing but that it stays home. */
export function appBrief(query, now = Date.now()) {
  const registry = zentraleRegistry();
  const apps = (registry.apps || []).filter(a => a && a.id);
  const app = findApp(apps, query);
  if (!app) return { error: 'No app of that name', apps: apps.filter(a => a.data !== 'lokal').map(a => ({ id: a.id, name: labelOf(a) })) };
  const ventures = (registry.ventures || []).filter(v => v && Array.isArray(v.projects) && v.projects.includes(app.id)).map(v => v.name || v.id);
  const base = { id: app.id, name: labelOf(app), ventures };
  if (app.data === 'lokal') return { ...base, state: 'none', line: 'Stays on its computer', at: null, since: null, cards: [], items: [] };
  const d = safe('derived', () => derived(now), { lagen: [], items: [], running: {} });
  const by = lagenByApp([app], now, d);
  const v = appView(app, by.get(app.id) || [], now);
  const seen = new Set();
  const items = safe('items', () => itemsOf([app], by, now, d), []).sort(byLevelThenNewest).filter(i => !seen.has(i.id) && seen.add(i.id));
  return { ...base, state: v.state, line: v.line, at: v.at, since: v.since,
    cards: v.cards.map(c => ({ title: c.title, rows: (c.rows || []).map(r => ({ label: r.label, value: r.value ?? null, percent: r.percent ?? null, tone: r.tone ?? null })) })),
    items: items.slice(0, 10).map(i => ({ title: i.title, level: i.level })) };
}
