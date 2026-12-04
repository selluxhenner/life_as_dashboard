// Where the Zentrale gets a Lage without being sent one: the Workbench picture, health checks and Hermes's reports are
// derived on every read (never stored); apps on the server's own computer are read over loopback and stored. All
// texts run through the same cleaning as cleanLage. Contract: docs/zentrale.md.
import { db } from '../db.js';
import { zentraleRegistry, ownDevice } from './registry.js';
import { cleanLage, cleanText, cleanCards, cleanHref } from './clean.js';
import { workbenchControl } from '../workbench/link.js';
import { registryState } from '../hub/registry.js';
import { latestOps } from '../routes/ops.js';

/** How long a Lage may be silent per source, in ms. */
export const SILENT_MS = { link: 600000, 'workbench-link': 600000, loopback: 2400000, health: 2400000, 'ops-reports': 93600000 };

const MAX_BYTES = 256 * 1024;
const LOOP_EVERY_MS = 60000;
const empty = () => ({ lagen: [], items: [], running: {} });
const appsOf = registry => (Array.isArray(registry) ? registry : (registry && registry.apps) || []).filter(a => a && a.id);
const declares = (registry, from) => appsOf(registry).filter(a => a.lage && a.lage.from === from);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;

function lageOf(app, source, at, raw, now) {
  const r = cleanLage({ ...raw, at }, now);
  return r.ok ? { app, source, device: '', at: r.lage.at, lage: r.lage } : null;
}

/** The Workbench picture as the Lage of `plans` (orch) and of the other workbench-link apps (computers). */
export function fromWorkbench(control, registry, now = Date.now()) {
  if (!control || !control.linked) return empty();
  const out = empty();
  const byId = id => appsOf(registry).find(a => a.id === id) || null;
  const apps = declares(registry, 'workbench-link');
  const planApp = apps.find(a => a.id === 'plans') || null;
  const machineApp = apps.find(a => a.id !== 'plans') || null;
  const machines = (control.machines || []).filter(m => m);
  const seen = machines.filter(m => m.deviceId && m.seenAt).map(m => m.seenAt);
  if (!seen.length) return out;
  const at = Math.max(...seen);

  const plans = control.plans || [];
  const active = plans.filter(p => p.state === 'active');
  for (const p of active) if (p.project && byId(p.project)) out.running[p.project] = (out.running[p.project] || 0) + 1;

  const items = (control.items || []).filter(i => !(i.decision && ['pending', 'sent'].includes(i.decision.status)));
  const target = i => {
    const own = i.project && byId(i.project);
    if (own && own.data !== 'lokal') return own.id;
    if (i.scope === 'orch' && planApp) return planApp.id;
    return machineApp ? machineApp.id : null;
  };
  for (const i of items) {
    const app = target(i);
    const key = typeof i.key === 'string' ? i.key : '';
    if (!app || !key || !ID_RE.test(String(i.id || '')) || !ID_RE.test(String(i.rev || ''))) continue;
    out.items.push({ app, id: i.id, key, rev: i.rev, title: cleanText(i.title, 200), level: i.level, kind: ID_RE.test(String(i.kind || '')) ? i.kind : null,
      detail: cleanText(i.detail, 2000), href: cleanHref(i.href), at });
  }

  if (planApp) {
    // a computer whose orch fails is never the lead, so the error may only show on its machine
    const failing = machines.find(m => m.orchError);
    const o = control.orch && Object.keys(control.orch).length > 1 ? control.orch : failing ? { error: failing.orchError } : control.orch || null;
    const asking = items.some(i => i.scope === 'orch' && i.level === 'ask');
    const d = active.reduce((s, p) => s + (Number(p.done) || 0), 0), t = active.reduce((s, p) => s + (Number(p.total) || 0), 0);
    const line = o && o.error ? 'orch: ' + o.error : `${active.length} plans active, ${d} of ${t} tasks done` + (o && o.paused ? ', orch is paused' : '');
    const state = o && o.error ? 'bad' : (o && o.paused) || asking ? 'warn' : 'ok';
    const l = lageOf(planApp.id, 'workbench-link', at, { state, line }, now);
    if (l) out.lagen.push(l);
  }
  if (machineApp) {
    const withLanes = machines.filter(m => m.lanes);
    const w = withLanes.reduce((s, m) => s + (Number(m.lanes.working) || 0), 0), t = withLanes.reduce((s, m) => s + (Number(m.lanes.total) || 0), 0);
    const n = machines.filter(m => m.online).length;
    const state = items.some(i => i.scope === 'machine' && ['ask', 'warn'].includes(i.level)) ? 'warn' : 'ok';
    const l = lageOf(machineApp.id, 'workbench-link', at, { state, line: `${w} of ${t} lanes busy on ${n} ${n === 1 ? 'computer' : 'computers'}`, cards: cleanCards(control.cards) }, now);
    if (l) out.lagen.push(l);
  }
  return out;
}

/** A health check as a Lage: up is ok, down and unreachable are bad. */
export function fromHealth(services, registry, now = Date.now()) {
  const out = empty();
  for (const app of declares(registry, 'health')) {
    const s = (services || []).find(x => x && x.id === app.id && ['up', 'down', 'unreachable'].includes(x.status));
    if (!s) continue;
    const line = s.status === 'up' ? (s.ms == null ? 'Up' : `Up, ${s.ms} ms`) : s.status === 'down' ? `Answers with an error (${s.code})` : 'No answer';
    const l = lageOf(app.id, 'health', s.checkedAt || now, { state: s.status === 'up' ? 'ok' : 'bad', line }, now);
    if (l) out.lagen.push(l);
  }
  return out;
}

/** Hermes's newest reports as a Lage: the worst one gives state and line. */
export function fromOps(reports, registry, now = Date.now()) {
  const out = empty();
  const rows = (reports || []).filter(r => r && ['ok', 'warn', 'fail'].includes(r.status));
  if (!rows.length) return out;
  const rank = { ok: 0, warn: 1, fail: 2 };
  const worst = rows.reduce((a, b) => (rank[b.status] > rank[a.status] || (rank[b.status] === rank[a.status] && b.createdAt > a.createdAt) ? b : a));
  const tone = { ok: 'ok', warn: 'warn', fail: 'alert' };
  const raw = { state: worst.status === 'fail' ? 'bad' : worst.status, line: worst.summary,
    cards: [{ id: 'reports', title: 'Reports', rows: rows.slice(0, 12).map(r => ({ label: r.job, value: r.summary, tone: tone[r.status] })) }] };
  const at = Math.max(...rows.map(r => r.createdAt || 0));
  for (const app of declares(registry, 'ops-reports')) {
    const l = lageOf(app.id, 'ops-reports', at, raw, now);
    if (l) out.lagen.push(l);
  }
  return out;
}

/** Everything derived from what the server already holds. A source that throws is left out. */
export function derived(now = Date.now()) {
  const registry = zentraleRegistry();
  const out = empty();
  const take = (name, fn) => {
    try {
      const r = fn();
      out.lagen.push(...r.lagen); out.items.push(...r.items);
      for (const [k, v] of Object.entries(r.running)) out.running[k] = (out.running[k] || 0) + v;
    } catch (e) { console.error('zentrale: ' + name, e.message); }
  };
  take('workbench', () => fromWorkbench(workbenchControl(now), registry, now));
  take('health', () => fromHealth(registryState().services || [], registry, now));
  take('ops', () => fromOps(latestOps({ days: 7 }), registry, now));
  return out;
}

const loopbackUrl = v => {
  try {
    const u = new URL(v);
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) && !u.username && !u.password ? u.href : null;
  } catch { return null; }
};

let lastRun = 0;

/** Read the apps on this computer over loopback and store their Lage. At most once a minute unless forced. */
export async function refreshLoopback(now = Date.now(), { force = false } = {}) {
  const res = { read: 0, failed: 0 };
  if (!force && now - lastRun < LOOP_EVERY_MS) return res;
  lastRun = now;
  const own = ownDevice();
  for (const app of declares(zentraleRegistry(), 'http')) {
    const url = app.lage && loopbackUrl(app.lage.url);
    if (!url || !Array.isArray(app.on) || !app.on.includes(own)) continue;
    try {
      const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(3000), headers: { Accept: 'application/json' } });
      if (!r.ok) throw new Error('answered ' + r.status);
      const text = await r.text();
      if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('answer is too large');
      const c = cleanLage(JSON.parse(text), now);
      if (!c.ok) throw new Error(c.reason);
      db.run(`INSERT INTO app_lage (app_id, device, source, link_id, rev, lage, at) VALUES (?, ?, 'loopback', NULL, ?, ?, ?)
        ON CONFLICT (user_id, app_id, device) DO UPDATE SET source = 'loopback', link_id = NULL, rev = excluded.rev, lage = excluded.lage, at = excluded.at`,
        app.id, own, app.rev == null ? null : String(app.rev), JSON.stringify(c.lage), now);
      res.read++;
    } catch (e) { res.failed++; console.error('zentrale: loopback ' + app.id + ':', e.message); }
  }
  return res;
}
