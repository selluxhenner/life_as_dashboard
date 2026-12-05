// Venture page: one venture with its work layouts, its benches (one per app) and its product. The page draws what
// the server sends (docs/zentrale.md, "Venture page and work layouts"), as text: it knows no app by name, so a new
// app shows up as a new bench. Texts from the registry and the state are data and never choose a layout, a computer
// or an action; only Kevin's tap does.
import { h } from '../core/dom.js';
import { fmt } from '../core/dates.js';
import { notify } from '../core/store.js';
import { panel } from '../components/panel.js';
import { viewHead, empty, chip } from '../components/ui.js';
import { confirmDialog } from '../components/overlay.js';
import { api, errorText } from '../core/api.js';
import { remote, refresh } from '../core/remote.js';
import { icon } from '../core/icons.js';
import { toast } from '../core/fx.js';
import { safeHref } from '../core/ventures.js';
import { ventureIdOf, pagePath, pageModel, actRequest, openRequest, layoutRequest, answerText, layoutText } from '../core/venture.js';

const POLL_MS = 60000;
const key = id => 'venture-page:' + id;
const TIMES = new Set(['at', 'since']);
const same = (a, b) => JSON.stringify(a, (k, v) => (TIMES.has(k) ? undefined : v)) === JSON.stringify(b, (k, v) => (TIMES.has(k) ? undefined : v));

let opened = '';                       // the venture asked once with seen=1 since the page was entered
let poll = 0, mounted = null;
const busy = new Set();                // buttons whose call is on its way
const drafts = new Map();              // action → what Kevin typed so far
const inputs = new Map();              // field label → its input

const dot = light => h('span.ven-dot', { dataset: { light }, 'aria-hidden': 'true' });
const LIGHT_WORD = { ok: 'ok', warn: 'needs a look', bad: 'broken', off: 'silent', none: 'no status' };
const back = () => h('a.vp-back', { href: '#/ventures' }, 'Back to Ventures');
const ago = at => (at != null ? fmt.ago(at) : null);

/* ---------- buttons ---------- */

async function press(id, name, ask, call, say) {
  if (busy.has(name)) return;
  if (ask && !(await confirmDialog({ title: ask.title, message: ask.message, confirm: ask.confirm, danger: ask.danger }))) return;
  busy.add(name); notify();
  try {
    const res = await call();
    const text = say(res);
    toast(text, res && res.status === 'refused' ? 'flare' : res && res.status === 'waiting' ? 'amber' : 'signal');
  } catch (e) { toast(errorText(e), 'flare'); }
  busy.delete(name);
  refresh(key(id), pagePath(id), { same });
  notify();
}

const post = req => api.post(req.path, req.body);

function runAction(id, bench, action) {
  const name = `act:${bench.app}/${action.id}`;
  const values = {};
  for (const f of action.fields) {
    const el = inputs.get(`${name}:${f.name}`);
    values[f.name] = el ? (f.kind === 'toggle' ? el.checked : el.value) : (drafts.get(`${name}:${f.name}`));
  }
  const req = actRequest(bench.app, action, values);
  if (req.error) { toast(req.error, 'amber'); return; }
  press(id, name, action.confirm ? { title: action.label, message: action.confirm, confirm: action.label, danger: action.risk === 'critical' } : null,
    () => post(req), answerText);
}

function field(name, f, label) {
  const k = `${name}:${f.name}`, aria = `${label} ${f.name}`;
  const save = e => drafts.set(k, f.kind === 'toggle' ? e.target.checked : e.target.value);
  let el;
  if (f.kind === 'choice') {
    el = h('select.field', { 'aria-label': aria, onchange: save }, h('option', { value: '' }, 'Choose'),
      f.options.map(o => h('option', { value: o, selected: drafts.get(k) === o }, o)));
  } else if (f.kind === 'toggle') {
    el = h('input', { type: 'checkbox', 'aria-label': aria, checked: drafts.get(k) === true, onchange: save });
  } else {
    el = h('input.field', { type: f.kind === 'number' ? 'number' : 'text', maxlength: 2000, placeholder: f.name, 'aria-label': aria, value: drafts.get(k) || '', oninput: save });
  }
  inputs.set(k, el);
  return h('label.vp-field', h('span.muted', f.name), el);
}

function actionRow(id, bench, a) {
  const name = `act:${bench.app}/${a.id}`;
  return h('div.vp-action',
    a.fields.length ? h('div.vp-fields', a.fields.map(f => field(name, f, bench.name + ' ' + a.label))) : null,
    h('div.vp-action-row',
      h('button.btn' + (a.tone === 'alert' ? '.danger' : ''), { type: 'button', disabled: busy.has(name), onclick: () => runAction(id, bench, a) }, a.label),
      chip(a.riskText, a.tone === 'plain' ? null : a.tone, a.tone === 'plain' ? 'plain' : '')));
}

function viewRow(id, page, bench, v) {
  const name = `open:${bench.app}/${v.id}`;
  const req = openRequest(bench.app, v, page.here);
  return h('div.vp-view',
    h('span.grow', v.label),
    v.here ? chip('here', 'plain', 'plain') : null,
    h('button.btn.ghost', { type: 'button', disabled: busy.has(name), onclick: () => press(id, name, null, () => post(req), answerText) }, icon('ext'), 'Open'));
}

/* ---------- parts ---------- */

const cardRows = c => h('div.ven-card', c && c.title ? h('div.ven-card-title', String(c.title)) : null,
  (Array.isArray(c && c.rows) ? c.rows : []).map(r => h('div.ven-card-row', { dataset: { tone: (r && r.tone) || '' } },
    h('span.grow', r && r.label != null ? String(r.label) : ''), r && r.value != null ? h('span.data', String(r.value)) : null,
    r && typeof r.percent === 'number' ? h('div.ven-bar', h('i', { style: { width: Math.max(0, Math.min(100, r.percent)) + '%' } })) : null)));

const eventRow = e => h('div.ven-event', h('span.grow', e.title), ago(e.at) ? h('span.muted', ago(e.at)) : null);

function itemRow(i) {
  const href = safeHref(i.href), ask = i.level === 'ask';
  return h('div.ven-item', { dataset: { level: i.level || '' } },
    h('div.ven-item-head', chip(String(i.kind || i.level || ''), ask ? 'warn' : i.level === 'warn' ? 'alert' : null, i.level === 'info' ? 'plain' : ''),
      h('b.grow', String(i.title || ''))),
    i.detail ? h('p.ven-detail', String(i.detail)) : null,
    href || ask ? h('div.ven-links',
      href ? h('a', { href, target: '_blank', rel: 'noopener' }, 'Look', icon('ext')) : null,
      ask ? h('a', { href: '#/needs' }, 'Decide in Needs you') : null) : null);
}

function bench(id, page, b) {
  const meta = [b.source, b.device].filter(Boolean).join(' · ');
  return panel({ title: b.name },
    h('div.vp-bench',
      h('div.ven-app-head', dot(b.light), h('span.sr-only', LIGHT_WORD[b.light] + ': '), h('span.grow.ven-line', b.line), meta ? h('span.muted.ven-meta', meta) : null),
      b.cards.length ? h('div.ven-cards', b.cards.map(cardRows)) : null,
      b.events.length ? h('div.ven-events', b.events.map(eventRow)) : null,
      b.items.length ? h('div.ven-items', b.items.map(itemRow)) : null,
      b.actions.length ? h('div.vp-actions', b.actions.map(a => actionRow(id, b, a))) : null,
      b.views.length ? h('div.vp-views', b.views.map(v => viewRow(id, page, b, v))) : null,
      !b.line && !b.cards.length && !b.events.length && !b.items.length && !b.actions.length && !b.views.length ? h('p.hint', 'Nothing to show yet.') : null));
}

function layouts(id, page) {
  if (!page.layouts.length) return null;
  return panel({ title: 'Work layouts' },
    h('div.vp-layouts', page.layouts.map(l => {
      const name = 'layout:' + l.id;
      const skipped = l.skipped.map(s => `${s.label} (${s.reason})`).join(', ');
      return h('div.vp-layout',
        h('div.grow',
          h('div.title', l.label),
          h('div.sub', `${l.open.length} open${page.here ? ' on ' + page.here : ' here'}`, skipped ? ` · skipped: ${skipped}` : '')),
        h('button.btn.primary', { type: 'button', disabled: busy.has(name), onclick: () => press(id, name, null, () => post(layoutRequest(id, l.id)), layoutText) }, 'Open'));
    })));
}

const fraction = x => (x.done != null && x.total != null ? `${x.done}/${x.total}` : '');

function product(page) {
  const p = page.product;
  if (!p.plans.length && !p.hauptplaene.length && !p.health.length && !p.events.length) return null;
  return panel({ title: 'Product' },
    h('div.vp-product',
      p.hauptplaene.length ? h('div.vp-block', h('h3', 'Main plans'), p.hauptplaene.map(m => h('div.vp-plan',
        h('div.vp-plan-head', h('b.grow', m.title || m.id), m.state ? chip(m.state, null, 'plain') : null, h('span.data.muted', fraction(m))),
        m.phases.length ? h('div.vp-phases', m.phases.map(f => h('div.vp-phase', h('span.grow', f.title || f.id), f.status ? h('span.muted', f.status) : null, h('span.data.muted', fraction(f))))) : null))) : null,
      p.plans.length ? h('div.vp-block', h('h3', 'Plans'), p.plans.map(x => h('div.vp-phase', h('span.grow', x.title || x.id), x.step ? h('span.muted', x.step) : null,
        x.state ? chip(x.state, null, 'plain') : null, h('span.data.muted', fraction(x))))) : null,
      p.health.length ? h('div.vp-block', h('h3', 'Health'), p.health.map(x => h('div.vp-phase', dot(x.light), h('b', x.name), h('span.grow.ven-line', x.line), ago(x.at) ? h('span.muted', ago(x.at)) : null))) : null,
      p.events.length ? h('div.vp-block', h('h3', 'Latest events'), p.events.map(e => h('div.ven-event', h('b', e.name), h('span.grow', e.title), ago(e.at) ? h('span.muted', ago(e.at)) : null))) : null));
}

/* ---------- the page ---------- */

const gone = () => h('div.view.venture', viewHead('Venture'), empty('This venture is not in the registry.', null, back()));

export default {
  id: 'venture',
  render(root) {
    const id = ventureIdOf(location.hash);
    inputs.clear();
    if (!id) { mounted = gone(); root.append(mounted); return; }
    if (opened !== id) { opened = id; refresh(key(id), pagePath(id) + '?seen=1', { same }); }
    const { data, error, connected } = remote(key(id), pagePath(id), POLL_MS);
    if (!connected) mounted = h('div.view.venture', viewHead('Venture'), empty('Not connected', 'Pair this device in Settings to see this venture here.', back()));
    else if (error && error.kind === 'server' && error.msg === 'unknown venture') mounted = gone();
    else if (!data) mounted = h('div.view.venture', viewHead('Venture'), error ? empty('Could not load this venture', errorText(error), back()) : empty('Loading'));
    else {
      const page = pageModel(data), v = page.venture;
      mounted = h('div.view.venture',
        viewHead(v.name || id, v.line || null, back()),
        h('div.vp-state', dot(v.light), h('span', LIGHT_WORD[v.light]),
          v.running > 0 ? h('span.data.ven-run', `${v.running} running`) : null,
          v.since != null ? h('span.muted', 'since ' + fmt.ago(v.since)) : null,
          [['Open tasks', v.tasks], ['Overdue', v.overdue], ['Hours this week', v.hours]].filter(p => p[1] != null).map(([k, n]) => h('span', h('span.muted', k + ' '), h('b.data', String(n))))),
        layouts(id, page),
        page.benches.length ? h('div.vp-benches', page.benches.map(b => bench(id, page, b))) : null,
        product(page));
    }
    root.append(mounted);
    const tick = () => { const at = ventureIdOf(location.hash); if (at && mounted && mounted.isConnected && document.visibilityState === 'visible') refresh(key(at), pagePath(at), { same }); };
    if (!poll) poll = setInterval(tick, POLL_MS);
  },
  unmount() {
    setTimeout(() => {
      if (mounted && mounted.isConnected) return;
      clearInterval(poll); poll = 0; opened = '';
    }, 0);
  }
};
