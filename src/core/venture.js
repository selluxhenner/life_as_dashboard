// Venture page: the logic of the #/venture/<id> view, without DOM and without imports. The server answers one
// venture from the registry and the state (GET /api/zentrale/venture/:id, docs/zentrale.md); this file turns the answer
// into a model and builds the calls the buttons make. No function throws, whatever shape comes in, and none knows an app
// by name: a new app in the venture is a new bench.

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const list = v => (Array.isArray(v) ? v : []);
const objs = v => list(v).filter(isObj);
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = v => (typeof v === 'string' ? v : v == null ? '' : String(v));

const LIGHTS = new Set(['ok', 'warn', 'bad', 'off']);
const light = state => (LIGHTS.has(state) ? state : 'none');

/* The four stages of an action: what Kevin reads on every button. */
export const RISK = {
  read: ['Runs at once', 'plain'],
  internal: ['Runs and is logged', 'plain'],
  outward: ['Asks you first', 'warn'],
  critical: ['Needs your typed yes', 'alert']
};
const UNKNOWN_RISK = ['Unknown stage', 'alert'];
const riskOf = risk => (typeof risk === 'string' && Object.hasOwn(RISK, risk) ? RISK[risk] : UNKNOWN_RISK);
export const riskText = risk => riskOf(risk)[0];

/* ---------- address ---------- */

export function ventureIdOf(hash) {
  const m = typeof hash === 'string' ? hash.match(/^#\/venture\/([a-z0-9][a-z0-9_-]{0,59})\/?$/) : null;
  return m ? m[1] : null;
}
export const pagePath = id => '/api/zentrale/venture/' + encodeURIComponent(text(id));

/* ---------- the answer ---------- */

/* What a button needs to ask for: one field per declared argument. */
export function argFields(args) {
  if (!isObj(args)) return [];
  return Object.entries(args).map(([name, type]) => {
    if (isObj(type) && Array.isArray(type.enum)) return { name, kind: 'choice', options: type.enum.map(o => text(o)) };
    if (type === 'number') return { name, kind: 'number' };
    if (type === 'boolean') return { name, kind: 'toggle' };
    return { name, kind: 'text' };
  });
}

function actionModel(a) {
  const [riskLabel, tone] = riskOf(a.risk);
  return { id: text(a.id), label: text(a.label) || text(a.id), risk: text(a.risk), riskText: riskLabel, tone,
    confirm: typeof a.confirm === 'string' && a.confirm ? a.confirm : null, fields: argFields(a.args) };
}

const viewModel = v => ({ id: text(v.id), label: text(v.label) || text(v.id), on: list(v.on).filter(d => typeof d === 'string'), here: v.here === true });

function benchModel(b) {
  const local = b.data === 'lokal';
  return {
    app: text(b.app), name: text(b.name) || text(b.app), data: text(b.data), source: text(b.source), state: text(b.state), light: light(b.state),
    line: text(b.line), at: num(b.at), since: num(b.since), device: text(b.device),
    cards: list(b.cards), events: objs(b.events), items: objs(b.items),
    actions: local ? [] : objs(b.actions).map(actionModel), views: objs(b.views).map(viewModel)
  };
}

const planModel = p => ({ id: text(p.id), title: text(p.title), state: text(p.state), done: num(p.done), total: num(p.total), step: text(p.step), haupt: p.haupt === true });
const hauptModel = p => ({ id: text(p.id), title: text(p.title), state: text(p.state), done: num(p.done), total: num(p.total),
  phases: objs(p.phases).map(f => ({ id: text(f.id), title: text(f.title), status: text(f.status), done: num(f.done), total: num(f.total) })) });
const healthModel = x => ({ app: text(x.app), name: text(x.name) || text(x.app), state: text(x.state), light: light(x.state), line: text(x.line), at: num(x.at) });
const eventModel = e => ({ app: text(e.app), name: text(e.name) || text(e.app), key: text(e.key), title: text(e.title), level: text(e.level), at: num(e.at) });
const layoutModel = l => ({
  id: text(l.id), label: text(l.label) || text(l.id),
  open: objs(l.open).map(o => ({ app: text(o.app), view: text(o.view), label: text(o.label) || text(o.view), appLabel: text(o.appLabel) })),
  skipped: objs(l.skipped).map(s => ({ app: text(s.app), view: text(s.view), label: text(s.label) || text(s.view), reason: text(s.reason) }))
});

export function pageModel(data) {
  const d = isObj(data) ? data : {};
  const v = isObj(d.venture) ? d.venture : {};
  const p = isObj(d.product) ? d.product : {};
  return {
    at: num(d.at), rev: text(d.rev), here: typeof d.here === 'string' && d.here ? d.here : null,
    venture: { id: text(v.id), name: text(v.name) || text(v.id), kind: text(v.kind), state: text(v.state), light: light(v.state), line: text(v.line),
      since: num(v.since), running: num(v.running) || 0, tasks: num(v.tasks), overdue: num(v.overdue), hours: num(v.hours) },
    benches: objs(d.benches).map(benchModel),
    product: { plans: objs(p.plans).map(planModel), hauptplaene: objs(p.hauptplaene).map(hauptModel), health: objs(p.health).map(healthModel), events: objs(p.events).map(eventModel) },
    layouts: objs(d.layouts).map(layoutModel)
  };
}

/* ---------- calls ---------- */

/* values: what Kevin typed, by argument name. An empty text, an empty choice or something that is no number is asked for again. */
export function actRequest(app, action, values) {
  const a = isObj(action) ? action : {};
  const fields = Array.isArray(a.fields) ? a.fields : argFields(a.args);
  const given = isObj(values) ? values : {};
  const args = {};
  for (const f of fields) {
    const raw = given[f.name];
    if (f.kind === 'toggle') { args[f.name] = raw === true; continue; }
    if (f.kind === 'number') {
      const s = typeof raw === 'number' ? String(raw) : text(raw).trim();
      const n = s === '' ? NaN : Number(s);
      if (!Number.isFinite(n)) return { error: `Fill in ${f.name}.` };
      args[f.name] = n; continue;
    }
    const s = text(raw).trim();
    if (!s || (f.kind === 'choice' && !list(f.options).includes(s))) return { error: `Fill in ${f.name}.` };
    args[f.name] = s;
  }
  return { path: '/api/zentrale/act', body: { app: text(app), action: text(a.id), args } };
}

/* device only when the view runs on the computer the page is read from. */
export function openRequest(app, view, here) {
  const v = isObj(view) ? view : {};
  const body = { app: text(app), view: text(v.id) };
  if (typeof here === 'string' && here && list(v.on).includes(here)) body.device = here;
  return { path: '/api/zentrale/open', body };
}

export const layoutRequest = (venture, layout) => ({ path: '/api/zentrale/layout', body: { venture: text(venture), layout: text(layout) } });

/* ---------- what the toast says ---------- */

export function answerText(res) {
  const r = isObj(res) ? res : {};
  if (r.status === 'sent') {
    if (!r.device) return 'Sent.';
    return r.online === false ? `${r.device} is off; it runs if it is back within 10 minutes.` : `Sent to ${r.device}.`;
  }
  if (r.status === 'waiting') return 'Waits for your yes in Needs you.';
  if (r.status === 'refused') return `Not done: ${text(r.reason) || 'no reason given'}`;
  return 'Something went wrong.';
}

export function layoutText(res) {
  const r = isObj(res) ? res : {};
  const n = list(r.opened).length;
  const head = n ? (r.device ? `Opened ${n} on ${text(r.device)}.` : `Opened ${n}.`) : 'Nothing opened.';
  const skipped = objs(r.skipped).map(s => `${text(s.label) || text(s.view)} (${text(s.reason)})`);
  return skipped.length ? `${head} Skipped: ${skipped.join(', ')}` : head;
}
