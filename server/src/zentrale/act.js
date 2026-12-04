// Act and open (D18, D19): the one place that decides whether a command runs, waits or is refused. It only writes
// the queue and the log; it never calls a computer and never runs anything (D2): there is no fetch and no
// child_process here. Hermes gets a server-op task through createTask. Contract: docs/zentrale.md.
import { db } from '../db.js';
import { createTask, READ_VERBS, WRITE_VERBS } from '../routes/tasks.js';
import { decideApproval } from '../routes/approvals.js';
import { zentraleRegistry, appOf, ownDevice, labelOf } from './registry.js';
import { listLinks } from './links.js';
import { countUsage } from './usage.js';
import { createCommand, getCommand, markSent, sweep } from './commands.js';
import { writeAudit, looksSecret } from './audit.js';
import { mayCall, mayOpen } from './grants.js';
import { notify } from '../notify/index.js';

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,59}$/;
const SAFE_RE = /^[A-Za-z0-9_.:@/-]{1,120}$/;
const MAX_OPEN = 50;
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);

/** The answer. The status code hangs on it as a property that is not listed; only the route reads it. */
function answer(httpStatus, { status, command = null, approval = null, reason = null, risk = null, device = null, online = null, task = null }) {
  const out = { status, command, approval, reason, risk, device, online, task };
  if (status === 'refused') out.error = reason;
  Object.defineProperty(out, 'httpStatus', { value: httpStatus, enumerable: false });
  return out;
}

class Stop extends Error {
  constructor(code, reason, info = {}) { super(reason); this.code = code; this.info = info; }
}

/* ---------- form (step 1) ---------- */

function goodArgs(args) {
  if (args === undefined) return {};
  if (!isObject(args)) return null;
  const values = Object.values(args);
  if (values.length > 20) return null;
  for (const v of values) {
    if (typeof v === 'string' ? v.length > 500 : !(typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))) return null;
  }
  return args;
}
const goodDevice = d => d === undefined || d === null || d === '' || (typeof d === 'string' && d.length <= 60);

/* ---------- target and way (D17) ---------- */

/** The argv for the server (D21): { verb, args }. Throws Stop 422. */
function resolveForServer(action, args) {
  const nope = () => new Stop(422, 'no way to run this on the server');
  let argv = action.run;
  if (isObject(argv)) argv = argv.linux;
  if (!Array.isArray(argv) || argv.length < 2 || argv.length > 8 || argv.some(e => typeof e !== 'string')) throw nope();
  if (argv[0] !== 'agent-ops' || ![...READ_VERBS, ...WRITE_VERBS].includes(argv[1])) throw nope();
  const out = [];
  for (const el of argv) {
    const names = [...el.matchAll(/\{([^{}]*)\}/g)].map(m => m[1]);
    if (names.some(n => n === 'uid' || n === 'home')) throw nope();
    if (names.some(n => !Object.hasOwn(args, n))) throw nope();
    const next = el.replace(/\{([^{}]*)\}/g, (_, n) => String(args[n]));
    if (!SAFE_RE.test(next)) {
      if (names.length) throw new Stop(422, `argument ${names[0]} is not safe for the server`);
      throw nope();
    }
    out.push(next);
  }
  return { verb: out[1], args: out.slice(2) };
}

/** Where a command goes. Throws Stop with what is known so far. */
function route(app, entry, kind, device, now) {
  const links = listLinks(now);
  if (kind === 'action') {
    const l = links.find(x => x.kind === 'app' && x.source === app.id);
    if (l) return { target: 'app', device: '', online: l.online };
  }
  let cands = Array.isArray(entry.on) && entry.on.length ? entry.on : Array.isArray(app.on) && app.on.length ? app.on : null;
  if (!cands) {
    cands = kind === 'open'
      ? (zentraleRegistry().devices || []).filter(d => d && d.status === 'active' && typeof d.name === 'string').map(d => d.name)
      : [];
  }
  const own = ownDevice();
  const online = d => d === own || links.some(l => l.kind === 'node' && l.source === d && l.online);
  let pick;
  if (device) {
    if (!cands.includes(device)) throw new Stop(422, `not available on ${device}`);
    pick = device;
  } else {
    if (!cands.length) throw new Stop(422, 'no device to run on');
    pick = cands.find(online) || cands[0];
  }
  if (pick === own) return { target: 'hermes', device: pick, online: true };
  const link = links.find(l => l.kind === 'node' && l.source === pick);
  if (!link) throw new Stop(409, `${pick} has no link`, { device: pick, online: false });
  return { target: 'node', device: pick, online: link.online };
}

/* ---------- the shared flow ---------- */

function openCount(now) {
  sweep(now);
  return db.get("SELECT COUNT(*) AS n FROM commands WHERE status IN ('waiting', 'ready', 'sent')").n;
}

async function run(kind, { caller, app: appId, name, args, device, formOk }, now) {
  const info = { risk: null, device: null, online: null };
  const toLog = (res, argsLog) => {
    try {
      writeAudit({ kind: kind === 'open' ? 'open' : 'act', caller, how: null, app: appId, name, risk: res.risk, device: res.device || null,
        outcome: res.status, reason: res.reason, args: argsLog, ref: res.command, message: null }, now);
    } catch (e) { console.error('zentrale: audit', e.message); }
    if ((res.status === 'sent' || res.status === 'waiting') && (caller === 'kevin' || caller === 'lina')) countUsage(kind === 'open' ? 'open' : 'act', now);
    return res;
  };
  if (!formOk) return answer(400, { status: 'refused', reason: 'malformed request' });
  try {
    if (zentraleRegistry().rev === null) throw new Stop(503, 'registry not loaded');
    const app = appOf(appId);
    if (!app) throw new Stop(404, 'unknown app');
    const list = kind === 'open' ? app.views : app.actions;
    const entry = Array.isArray(list) ? list.find(x => x && x.id === name) : null;
    if (!entry) throw new Stop(404, kind === 'open' ? 'unknown view' : 'unknown action');
    const risk = kind === 'open' ? 'read' : entry.risk;
    info.risk = risk;
    if (kind === 'action' && app.data === 'lokal') throw new Stop(422, 'lokal apps only open views');
    const may = kind === 'open' ? mayOpen(caller, appId, name) : mayCall(caller, appId, name);
    if (!may.allowed) throw new Stop(403, may.reason);
    if (kind === 'action') {
      const declared = isObject(entry.args) ? entry.args : {};
      for (const n of Object.keys(args)) if (!Object.hasOwn(declared, n)) throw new Stop(422, `undeclared argument ${n}`);
      for (const n of Object.keys(declared)) if (!Object.hasOwn(args, n)) throw new Stop(422, `missing argument ${n}`);
      for (const [n, type] of Object.entries(declared)) {
        if (isObject(type) && Array.isArray(type.enum)) {
          if (!type.enum.includes(args[n])) throw new Stop(422, `argument ${n} is not one of its values`);
        } else if (typeof args[n] !== type) throw new Stop(422, `argument ${n} is not a ${type}`);
      }
      for (const [n, v] of Object.entries(args)) if (looksSecret(n, v)) throw new Stop(422, `argument ${n} looks like a secret`);
    }
    let way;
    try { way = route(app, entry, kind, device, now); } catch (e) { if (e instanceof Stop) Object.assign(info, e.info); throw e; }
    info.device = way.device; info.online = way.online;
    if (way.target === 'hermes') {
      if (kind === 'open') throw new Stop(422, 'no way to open this on the server');
      resolveForServer(entry, args);
    }
    if (kind === 'action' && risk === 'critical' && way.target !== 'hermes') throw new Stop(422, 'critical actions do not run over a link yet');
    if (openCount(now) >= MAX_OPEN) throw new Stop(429, 'too many open commands');

    const waits = kind === 'action' && (risk === 'outward' || risk === 'critical');
    const made = createCommand({ app: app.id, kind: kind === 'open' ? 'open' : 'action', name, args: kind === 'open' ? {} : args, rev: app.rev, by: caller,
      risk, target: way.target, device: way.device, status: waits ? 'waiting' : 'ready' }, now);
    let res = { status: 'sent', command: made.id, risk, device: way.device, online: way.online, task: null };
    let code = 200;
    if (waits) {
      res = { ...res, status: 'waiting', approval: made.id }; code = 202;
      if (caller !== 'kevin' && caller !== 'lina') {
        const label = entry.label ? String(entry.label) : name;
        try {
          await notify(app.data === 'offen'
            ? { title: `Approve: ${labelOf(app)} · ${label}`, body: entry.confirm ? String(entry.confirm) : label, url: '#/needs', priority: 4, kind: 'agent', ref: 'zc:' + made.id, feed: false }
            : { title: `${labelOf(app)}: something needs you`, body: 'Open Needs you to decide.', url: '#/needs', priority: 4, kind: 'agent', ref: 'zc:' + made.id, feed: false });
        } catch (e) { console.error('zentrale: notify', e.message); }
      }
    }
    else if (way.target === 'hermes') {
      const after = await dispatch(made.id, now);
      if (after && after.taskId) res.task = after.taskId;
      if (after && after.approvalId) { res = { ...res, status: 'waiting', approval: after.approvalId }; code = 202; }
    }
    return toLog(answer(code, res), args);
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    return toLog(answer(e.code, { status: 'refused', reason: e.message, ...info }), args);
  }
}

function checkCaller(caller) {
  if (typeof caller !== 'string' || !caller) throw new Error('act: bad caller');
}

/** Fire an action of an app. Returns { status, command, approval, reason, risk, device, online, task }. */
export async function act({ caller, app, action, args, device } = {}, now = Date.now()) {
  checkCaller(caller);
  const clean = goodArgs(args);
  const formOk = typeof app === 'string' && ID_RE.test(app) && typeof action === 'string' && ID_RE.test(action) && clean !== null && goodDevice(device);
  return run('action', { caller, app, name: action, args: clean || {}, device, formOk }, now);
}

/** Open a view of an app on a device. Same answer as act. */
export async function openView({ caller, app, view, device } = {}, now = Date.now()) {
  checkCaller(caller);
  const formOk = typeof app === 'string' && ID_RE.test(app) && typeof view === 'string' && ID_RE.test(view) && goodDevice(device);
  return run('open', { caller, app, name: view, args: {}, device, formOk }, now);
}

/** Hands a ready command for Hermes over as a server-op task. Returns the command; BEF-F1 calls it after Kevin's yes. */
export async function dispatch(id, now = Date.now()) {
  const cmd = getCommand(id, now);
  if (!cmd || cmd.status !== 'ready' || cmd.target !== 'hermes') return cmd;
  const app = appOf(cmd.app);
  const entry = app && Array.isArray(app.actions) ? app.actions.find(x => x && x.id === cmd.name) : null;
  if (!entry) return cmd;
  let way;
  try { way = resolveForServer(entry, cmd.args); } catch { return cmd; }
  const label = entry.label ? String(entry.label) : cmd.name;
  let task;
  try {
    task = await createTask({ kind: 'server-op', title: label, params: way, reason: entry.confirm ? String(entry.confirm) : label }, 'zentrale');
  } catch (e) { console.error('zentrale: dispatch', e.message); return cmd; }
  if (!task.approvalId) markSent(id, { taskId: task.id }, now);
  else if (cmd.decidedBy) {
    markSent(id, { taskId: task.id }, now);
    try { decideApproval(task.approvalId, true, cmd.decidedBy); } catch (e) { console.error('zentrale: approval', e.message); }
  } else markSent(id, { taskId: task.id, approvalId: task.approvalId }, now);
  return getCommand(id, now);
}
