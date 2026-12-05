// Ventures: one row per venture with a light, its apps, what waits for Kevin and the sources that feed it.
// The page knows no kinds of apps, cards or items: it draws what the server sends (docs/zentrale.md), as text,
// so a new app or a new key shows up without a change here. Deciding stays in Workbench.
import { h } from '../core/dom.js';
import { fmt } from '../core/dates.js';
import { notify } from '../core/store.js';
import { panel } from '../components/panel.js';
import { viewHead, empty, chip, select } from '../components/ui.js';
import { confirmDialog } from '../components/overlay.js';
import { errorText } from '../core/api.js';
import { refresh } from '../core/remote.js';
import { icon } from '../core/icons.js';
import { toast } from '../core/fx.js';
import { ventureRows, headline, safeHref, pairChoices, venturesData, openVentures, reloadVentures, sourcesData, pairSource, revokeSource } from '../core/ventures.js';

const POLL_MS = 60000;
const expanded = new Set();                  // ventures that are open
let opened = false;                          // asked once with seen=1 since the page was entered
let poll = 0, mounted = null;

const dot = light => h('span.ven-dot', { dataset: { light }, 'aria-hidden': 'true' });
const LIGHT_WORD = { ok: 'ok', warn: 'needs a look', bad: 'broken', off: 'silent', none: 'no status' };
const toggle = id => { if (expanded.has(id)) expanded.delete(id); else expanded.add(id); notify(); };

/* ---------- a venture ---------- */

const cardRows = c => h('div.ven-card', c && c.title ? h('div.ven-card-title', String(c.title)) : null,
  (Array.isArray(c && c.rows) ? c.rows : []).map(r => h('div.ven-card-row', { dataset: { tone: (r && r.tone) || '' } },
    h('span.grow', r && r.label != null ? String(r.label) : ''), r && r.value != null ? h('span.data', String(r.value)) : null,
    r && typeof r.percent === 'number' ? h('div.ven-bar', h('i', { style: { width: Math.max(0, Math.min(100, r.percent)) + '%' } })) : null)));

const eventRow = e => h('div.ven-event', h('span.grow', String(e && e.title != null ? e.title : '')), e && e.at ? h('span.muted', fmt.ago(e.at)) : null);

function appBlock(a) {
  return h('div.ven-app',
    h('div.ven-app-head', dot(a.light), h('b', a.name || a.id || ''), h('span.grow.ven-line', a.line || ''),
      h('span.muted.ven-meta', [a.source, a.device].filter(Boolean).join(' · '))),
    a.cards.length ? h('div.ven-cards', a.cards.map(cardRows)) : null,
    a.events.length ? h('div.ven-events', a.events.map(eventRow)) : null);
}

function itemRow(i) {
  const href = safeHref(i.href), id = String(i.id || '');
  return h('div.ven-item', { dataset: { level: i.level || '' } },
    h('div.ven-item-head', chip(String(i.kind || i.level || ''), i.level === 'ask' ? 'warn' : i.level === 'warn' ? 'alert' : null, i.level === 'info' ? 'plain' : ''),
      h('b.grow', String(i.title || ''))),
    i.detail ? h('p.ven-detail', String(i.detail)) : null,
    href || id.startsWith('wbk_') ? h('div.ven-links',
      href ? h('a', { href, target: '_blank', rel: 'noopener' }, 'Look', icon('ext')) : null,
      id.startsWith('wbk_') ? h('a', { href: '#/workbench' }, 'Decide in Workbench') : null) : null);
}

function numbers(v) {
  const pairs = [['Open tasks', v.tasks], ['Overdue', v.overdue], ['Hours this week', v.hours]].filter(p => p[1] != null);
  return pairs.length ? h('dl.ven-numbers', pairs.map(([k, n]) => h('div', h('dt', k), h('dd.data', String(n))))) : null;
}

function ventureRow(v) {
  const open = expanded.has(v.id);
  const body = !open ? null : h('div.ven-body', { id: 'ven-' + v.id },
    numbers(v),
    v.apps.length ? h('div.ven-apps', v.apps.map(appBlock)) : null,
    v.items.length ? h('div.ven-items', v.items.map(itemRow)) : null,
    !v.apps.length && !v.items.length && !numbers(v) ? h('p.hint', 'Nothing to show yet.') : null,
    v.id ? h('div.ven-links', h('a', { href: '#/venture/' + encodeURIComponent(String(v.id)) }, 'Open page')) : null);
  return h('article.ven-venture', { dataset: { light: v.light } },
    h('button.ven-row', { type: 'button', 'aria-expanded': String(open), 'aria-controls': open ? 'ven-' + v.id : null, onclick: () => toggle(v.id) },
      dot(v.light), h('span.sr-only', LIGHT_WORD[v.light] + ': '), h('b.ven-name', v.name || v.id || ''), h('span.grow.ven-line', v.line || ''),
      v.waiting > 0 ? chip(`${v.waiting} waiting`, 'warn') : null,
      v.running > 0 ? h('span.data.ven-run', `${v.running} running`) : null,
      v.since ? h('span.muted.ven-since', 'since ' + fmt.ago(v.since)) : null),
    body);
}

/* ---------- computers and sources ---------- */

function computers(lage) {
  const list = Array.isArray(lage && lage.machines) ? lage.machines.filter(m => m && typeof m === 'object') : [];
  return panel({ title: 'Computers' }, list.length ? h('div.rows', list.map(m => h('div.row',
    dot(m.online ? 'ok' : 'off'),
    h('div.grow', h('div.title', m.name || m.id || ''), h('div.sub', m.via ? String(m.via) : m.seenAt ? 'seen ' + fmt.ago(m.seenAt) : 'not seen yet'))))) : h('p.hint', 'No computers known.'));
}

async function revoke(l) {
  if (!(await confirmDialog({ title: `Revoke ${l.name}?`, message: 'It stops reporting. Pair it again with a new code to bring it back.', confirm: 'Revoke', danger: true }))) return;
  try { await revokeSource(l.id); toast(l.name + ' revoked', 'ink-3'); } catch (e) { toast(errorText(e), 'flare'); }
  reloadVentures(); refreshSources();
}
const refreshSources = () => refresh('zentrale-links', '/api/links');

function sources() {
  const { data, error } = sourcesData();
  const links = data && Array.isArray(data.links) ? data.links.filter(l => l && typeof l === 'object') : null;
  return panel({ title: 'Sources' },
    error ? h('p.hint', errorText(error))
      : !links ? h('p.hint', 'Loading')
      : !links.length ? h('p.hint', 'Nothing paired yet.')
      : h('div.rows', links.map(l => h('div.row', dot(l.online ? 'ok' : 'off'),
        h('div.grow', h('div.title', l.name || l.id || ''), h('div.sub', [l.kind, l.source, l.seenAt ? 'seen ' + fmt.ago(l.seenAt) : 'not seen yet'].filter(Boolean).join(' · '))),
        h('button.btn.ghost', { type: 'button', onclick: () => revoke(l) }, 'Revoke')))));
}

/* ---------- pairing ---------- */

let pairOpen = false;
let pairing = null;                          // { name, code }: the code lives only here, never stored or logged
let draft = { kind: 'app', id: '', name: '' };
let pairBusy = false;

async function doPair(choice) {
  const name = (draft.name || choice.name).trim().slice(0, 40);
  if (!name || !choice.id || pairBusy) return;
  pairBusy = true; notify();
  try {
    const res = await pairSource({ name, kind: draft.kind, id: choice.id });
    pairing = { name: res && res.name || name, code: res && res.code || '' };
  } catch (e) { toast(errorText(e), 'flare'); }
  pairBusy = false; notify(); refreshSources();
}
async function copyCode() {
  try { await navigator.clipboard.writeText(pairing.code); toast('Code copied', 'pulse'); } catch { toast('Select the code and copy it.', 'amber'); }
}
function pairPanel(lage) {
  const close = () => { pairOpen = false; pairing = null; draft = { kind: 'app', id: '', name: '' }; notify(); };
  if (pairing) return panel({ title: 'Pair ' + pairing.name },
    h('p', 'Paste this code on the other side. It is shown only now and works like a key.'),
    h('div.input-row', h('input.field.data', { readonly: true, value: pairing.code, 'aria-label': 'Pairing code', onfocus: e => e.target.select() }),
      h('button.btn.primary', { type: 'button', onclick: copyCode }, 'Copy'), h('button.btn.ghost', { type: 'button', onclick: close }, 'Done')));
  const choices = pairChoices(lage), list = draft.kind === 'app' ? choices.apps : choices.nodes;
  const choice = list.find(c => c.id === draft.id) || list[0] || null;
  return panel({ title: 'Pair a source' },
    h('div.ven-pair',
      h('div.seg', { role: 'group', 'aria-label': 'Kind' }, [['app', 'App'], ['node', 'Computer']].map(([k, label]) =>
        h('button', { type: 'button', 'aria-pressed': String(draft.kind === k), onclick: () => { draft = { kind: k, id: '', name: '' }; notify(); } }, label))),
      list.length ? select(list.map(c => ({ value: c.id, label: c.name })), choice.id, v => { draft.id = v; draft.name = ''; notify(); }, draft.kind === 'app' ? 'App' : 'Computer')
        : h('p.hint', draft.kind === 'app' ? 'No app reports over a link.' : 'No other computer known.'),
      h('input.field', { 'aria-label': 'Name', maxlength: 40, placeholder: choice ? choice.name : 'Name', value: draft.name, oninput: e => { draft.name = e.target.value; } }),
      h('div.input-row',
        h('button.btn.primary', { type: 'button', disabled: !choice || pairBusy, onclick: () => choice && doPair(choice) }, 'Pair'),
        h('button.btn.ghost', { type: 'button', onclick: close }, 'Cancel'))));
}

/* ---------- the page ---------- */

export default {
  id: 'ventures',
  render(root) {
    if (!opened) { opened = true; openVentures(); }
    const { data: lage, connected, error } = venturesData();
    const rows = ventureRows(lage);
    mounted = h('div.view.ventures',
      viewHead('Ventures', headline(lage),
        connected ? h('button.btn.ghost', { type: 'button', onclick: () => { pairOpen = !pairOpen; notify(); } }, icon('plus'), 'Pair a source') : null),
      pairOpen || pairing ? pairPanel(lage) : null,
      !connected ? empty('Not connected', 'Pair this device in Settings to see your ventures here.')
        : !lage ? empty(error ? 'Could not load ventures' : 'Loading', error ? errorText(error) : null)
        : h('div.ven-grid',
            h('div.stack.ven-main', rows.length ? h('div.ven-list', rows.map(ventureRow)) : empty('No ventures yet', 'Ventures show up here once the server knows them.')),
            h('aside.stack.ven-side', { 'aria-label': 'Computers and sources' }, computers(lage), sources())));
    root.append(mounted);
    const tick = () => { if (mounted && mounted.isConnected && document.visibilityState === 'visible') reloadVentures(); };
    if (!poll) poll = setInterval(tick, POLL_MS);
  },
  unmount() {
    // the router unmounts before every re-render too: only stop once the page is really gone
    setTimeout(() => {
      if (mounted && mounted.isConnected) return;
      clearInterval(poll); poll = 0; opened = false;
    }, 0);
  }
};
