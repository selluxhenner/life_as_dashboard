// Ventures: the logic of the Ventures view, without DOM. The server gathers one "lage" per app and orders it by
// venture (GET /api/zentrale/lage); this file turns that into rows. The first five functions are pure and never throw,
// whatever shape comes in: an unknown state, level or key breaks nothing.
import { remote, refresh } from './remote.js';
import { api } from './api.js';

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const list = v => (Array.isArray(v) ? v : []);
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const LIGHTS = new Set(['ok', 'warn', 'bad', 'off']);
export const lightOf = state => (LIGHTS.has(state) ? state : 'none');

export function ventureRows(lage) {
  if (!isObj(lage)) return [];
  return list(lage.ventures).filter(isObj).map(v => ({
    ...v,
    id: v.id, name: v.name, kind: v.kind,
    light: lightOf(v.state),
    line: v.line, since: v.since, running: v.running,
    waiting: list(v.items).filter(i => isObj(i) && i.level === 'ask').length,
    apps: list(v.apps).filter(isObj).map(a => ({ ...a, light: lightOf(a.state), cards: list(a.cards), events: list(a.events) })),
    items: list(v.items),
    tasks: num(v.tasks), overdue: num(v.overdue), hours: num(v.hours)
  }));
}

export function headline(lage) {
  if (!isObj(lage)) return 'How every venture is doing, and what waits for you.';
  const n = list(lage.waiting).length;
  const machines = list(lage.machines).filter(isObj);
  const online = machines.filter(m => m.online).length;
  const rest = `${online} of ${machines.length} computers online`;
  return n === 0 ? `Nothing waits for you · ${rest}` : `${n} waiting for you · ${rest}`;
}

/* Links from apps are shown only when they are https or point at this computer. */
export function safeHref(href) {
  if (typeof href !== 'string') return null;
  try {
    const u = new URL(href);
    if (u.protocol === 'https:') return href;
    if (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return href;
  } catch { /* not a link */ }
  return null;
}

/* What can be paired: apps whose status comes over a link, and other computers. Reads nothing else. */
export function pairChoices(lage) {
  const apps = [], seen = new Set();
  for (const v of ventureRows(lage)) for (const a of v.apps) {
    if (a.source === 'link' && a.id && !seen.has(a.id)) { seen.add(a.id); apps.push({ id: a.id, name: a.name || a.id }); }
  }
  const nodes = isObj(lage) ? list(lage.machines).filter(m => isObj(m) && m.id && m.via !== 'self').map(m => ({ id: m.id, name: m.name || m.id })) : [];
  return { apps, nodes };
}

/* ---------- loading ---------- */

const LAGE = '/api/zentrale/lage';
/* Times that tick with every read are no news. */
const TIMES = new Set(['at', 'seenAt', 'since']);
const same = (a, b) => JSON.stringify(a, (k, v) => (TIMES.has(k) ? undefined : v)) === JSON.stringify(b, (k, v) => (TIMES.has(k) ? undefined : v));

export const venturesData = () => remote('zentrale-lage', LAGE, 60000);
export const openVentures = () => refresh('zentrale-lage', LAGE + '?seen=1');
export const reloadVentures = () => refresh('zentrale-lage', LAGE, { same });
export const sourcesData = () => remote('zentrale-links', '/api/links', 60000);
export const pairSource = ({ name, kind, id }) => api.post('/api/links', { name, kind, id });
export const revokeSource = id => api.del('/api/links/' + encodeURIComponent(id));
