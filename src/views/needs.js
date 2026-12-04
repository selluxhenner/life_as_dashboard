// Needs you: one list of everything that waits for Kevin, decided here. The page draws the items and options the
// server sends, as they come (docs/zentrale.md): it knows no kinds of items, risks or sources.
import { h } from '../core/dom.js';
import { fmt } from '../core/dates.js';
import { notify } from '../core/store.js';
import { viewHead, empty, chip } from '../components/ui.js';
import { api, errorText } from '../core/api.js';
import { remote, refresh } from '../core/remote.js';
import { safeHref } from '../core/ventures.js';
import { needsRows, optionRequest, needsCount } from '../core/needs.js';

const KEY = 'zentrale-waiting', PATH = '/api/zentrale/waiting', POLL_MS = 30000;
const same = (a, b) => JSON.stringify(a, (k, v) => (k === 'at' ? undefined : v)) === JSON.stringify(b, (k, v) => (k === 'at' ? undefined : v));

const drafts = new Map();     // item id → what Kevin typed so far
const errors = new Map();     // item id → the error of his last try
const busy = new Set();       // items whose decision is on its way
const fields = new Map();     // item id → its text field (to focus it)

const expiresIn = at => {
  const min = Math.max(1, Math.round((at - Date.now()) / 60000));
  return 'expires in ' + (min >= 60 ? Math.round(min / 60) + ' h' : min + ' min');
};

async function decide(item, option) {
  if (busy.has(item.id)) return;
  const field = fields.get(item.id);
  const req = optionRequest(item, option, field ? field.value : drafts.get(item.id));
  if (!req) { if (field) field.focus(); return; }
  busy.add(item.id); errors.delete(item.id); notify();
  try {
    await api.post(req.path, req.body);
    drafts.delete(item.id);
  } catch (e) { errors.set(item.id, errorText(e)); }
  busy.delete(item.id);
  refresh(KEY, PATH);
  notify();
}

function card(item) {
  const needsText = item.options.find(o => o && o.text === 'required');
  const link = !item.options.length ? safeHref(item.href) : null;
  const meta = [item.app, item.by, item.at != null ? fmt.ago(item.at) : null].filter(Boolean).join(' · ');
  const off = busy.has(item.id);
  return h('article.nds-item', { dataset: { source: item.source, risk: item.risk } },
    h('div.nds-head', chip(item.source), item.risk ? chip(item.risk) : null, meta ? h('span.data.muted', meta) : null),
    h('h3', item.title),
    item.detail && item.detail !== item.title ? h('p.nds-detail', item.detail) : null,
    item.expiresAt ? h('p.nds-expires', expiresIn(item.expiresAt)) : null,
    needsText ? (() => {
      const hint = needsText.confirm || 'Your answer';
      const f = h('input.field', { type: 'text', maxlength: 2000, placeholder: hint, 'aria-label': hint, value: drafts.get(item.id) || '',
        oninput: e => drafts.set(item.id, e.target.value) });
      fields.set(item.id, f);
      return f;
    })() : (fields.delete(item.id), null),
    item.options.length ? h('div.nds-options', item.options.filter(o => o && o.id).map(o =>
      h('button.btn' + (o.style === 'primary' ? '.primary' : o.style === 'danger' ? '.danger' : ''), { type: 'button', disabled: off, onclick: () => decide(item, o) }, o.label || o.id))) : null,
    link ? h('a.btn.ghost', { href: link, target: '_blank', rel: 'noopener' }, 'Open') : null,
    errors.has(item.id) ? h('p.nds-error', errors.get(item.id)) : null);
}

let poll = 0, mounted = null;
export default {
  id: 'needs',
  render(root) {
    const { data } = remote(KEY, PATH, POLL_MS);
    const rows = needsRows(data), n = needsCount(data);
    mounted = h('div.view.needs',
      viewHead('Needs you', n ? `${n} waiting for you` : null),
      rows.length ? h('div.nds-items', rows.map(card)) : empty('Nothing needs you.'));
    root.append(mounted);
    const tick = () => { if (mounted && mounted.isConnected && document.visibilityState === 'visible') refresh(KEY, PATH, { same }); };
    if (!poll) poll = setInterval(tick, POLL_MS);
  },
  unmount() {
    setTimeout(() => {
      if (mounted && mounted.isConnected) return;
      clearInterval(poll); poll = 0;
    }, 0);
  }
};
