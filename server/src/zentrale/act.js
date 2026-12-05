// Act and open (D18, D19): the one place that decides whether a command runs, waits or is refused. It only writes
// the queue and the log; it never calls a computer and never runs anything (D2): there is no fetch and no
// child_process here. Hermes gets a server-op task through createTask, and Kevin's yes reaches its approval through decideApproval (D8). Contract: docs/zentrale.md.
import { db, j } from '../db.js';
import { READ_VERBS, WRITE_VERBS, createTask, cancelTask } from '../routes/tasks.js';
import { decideApproval } from '../routes/approvals.js';
import { zentraleRegistry, appOf, ownDevice, labelOf } from './registry.js';
import { listLinks } from './links.js';
import { countUsage } from './usage.js';
import { createCommand, getCommand, markSent, sweep } from './commands.js';
import { writeAudit, looksSecret } from './audit.js';
import { mayCall, mayOpen } from './grants.js';
import { targetFor, currentSpeaker } from './speaker.js';
import { notify } from '../notify/index.js';

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,59}$/;
const SAFE_RE = /^[A-Za-z0-9_.:@/-]{1,120}$/;
const MAX_OPEN = 50;
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isPlain = v => isObject(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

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
  if (!isPlain(args)) return null;
  const values = Object.values(args);
  if (values.length > 20) return null;
  for (const v of values) {
    if (typeof v === 'string' ? v.length > 500 : !(typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))) return null;
  }
  return args;
}
const goodDevice = d => d === undefined || (typeof d === 'string' && d.length <= 60);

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
    const mine = links.filter(x => x.kind === 'app' && x.source === app.id);
    if (mine.length) return { target: 'app', device: '', online: mine.some(l => l.online) };
  }
  let cands = Array.isArray(entry.on) && entry.on.length ? entry.on : Array.isArray(app.on) && app.on.length ? app.on : null;
  if (!cands) {
    cands = kind === 'open'
      ? (zentraleRegistry().devices || []).filter(d => d && d.status === 'active' && typeof d.name === 'string').map(d => d.name)
      : [];
  }
  const own = ownDevice();
  const nodeLinks = d => links.filter(l => l.kind === 'node' && l.source === d);
  const online = d => d === own || nodeLinks(d).some(l => l.online);
  let pick;
  if (device !== undefined) {
    if (!cands.includes(device)) throw new Stop(422, `not available on ${device}`);
    pick = device;
  } else {
    if (!cands.length) throw new Stop(422, 'no device to run on');
    // D13: an open from Kevin's sentence goes to the computer he speaks on, even when its node is off right now
    pick = (kind === 'open' && targetFor(cands, currentSpeaker())) || cands.find(online) || cands[0];
  }
  if (pick === own) return { target: 'hermes', device: pick, online: true };
  const mine = nodeLinks(pick);
  if (!mine.length) throw new Stop(409, `${pick} has no link`, { device: pick, online: false });
  return { target: 'node', device: pick, online: mine.some(l => l.online) };
}

/* ---------- the shared flow ---------- */

// Hand-overs to Hermes that passed the cap check but whose command is not stored yet (createTask is async). They count as
// open, so two calls at 49 open commands cannot both pass: the check and the reservation happen in one synchronous step.
let reserved = 0;
function openCount(now) {
  sweep(now);
  return db.get("SELECT COUNT(*) AS n FROM commands WHERE status IN ('waiting', 'ready', 'sent')").n + reserved;
}

async function run(kind, { caller, app: appId, name, args, device, formOk }, now) {
  const info = { risk: null, device: null, online: null };
  const toLog = (res, argsLog) => {
    writeAudit({ kind: kind === 'open' ? 'open' : 'act', caller, how: null, app: appId, name, risk: res.risk, device: res.device || null,
      outcome: res.status, reason: res.reason, args: argsLog, ref: res.command, message: null }, now);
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
    const logArgs = kind === 'open' ? {} : args;
    const make = () => createCommand({ app: app.id, kind: kind === 'open' ? 'open' : 'action', name, args: logArgs, rev: app.rev, by: caller,
      risk, target: way.target, device: way.device, status: waits ? 'waiting' : 'ready' }, now);
    if (way.target !== 'hermes' || waits) {
      // The command, its log line and the counter are one transaction: all of them, or none.
      const res = db.tx(() => {
        const made = make();
        const base = { status: 'sent', command: made.id, risk, device: way.device, online: way.online, task: null };
        return toLog(waits ? answer(202, { ...base, status: 'waiting', approval: made.id }) : answer(200, base), logArgs);
      });
      if (waits && caller !== 'kevin' && caller !== 'lina') {
        const label = entry.label ? String(entry.label) : name;
        try {
          await notify(app.data === 'offen'
            ? { title: `Approve: ${labelOf(app)} · ${label}`, body: entry.confirm ? String(entry.confirm) : label, url: '#/needs', priority: 4, kind: 'agent', ref: 'zc:' + res.command, feed: false }
            : { title: `${labelOf(app)}: something needs you`, body: 'Open Needs you to decide.', url: '#/needs', priority: 4, kind: 'agent', ref: 'zc:' + res.command, feed: false });
        } catch (e) { console.error('zentrale: notify', e.message); }
      }
      return res;
    }
    // Hermes, ready: the task comes from createTask, then the command, its move to sent, the log line and the counter
    // are one transaction. The contract is read again right inside it, and if anything fails the task is withdrawn.
    let made = null;
    reserved++;                                  // no await between the cap check above and here
    try {
      const task = await makeTask({ app: app.id, name, args, rev: app.rev });
      made = task;
      const res = db.tx(() => {
        const cmd = make();
        const sent = commit(cmd, task, now);
        const base = { status: 'sent', command: cmd.id, risk, device: way.device, online: way.online, task: task.id };
        return toLog(sent.approvalId ? answer(202, { ...base, status: 'waiting', approval: sent.approvalId }) : answer(200, base), logArgs);
      });
      return res;
    } catch (e) {
      if (made) withdraw(made);
      if (!(e instanceof HandOverError)) throw e;
      console.error('zentrale: dispatch', e.message);
      return toLog(answer(502, { status: 'refused', reason: 'could not hand this over to Hermes', ...info }), logArgs);
    } finally { reserved--; }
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

const handing = new Map();

/** Hands a ready command for Hermes over as a server-op task. Returns the command; BEF-F1 calls it after Kevin's yes.
    Two calls for one command share one hand-over; a failure is thrown and leaves the command ready. */
export async function dispatch(id, now = Date.now()) {
  if (handing.has(id)) return handing.get(id);   // claimed before the first await
  const p = handOver(id, now);
  handing.set(id, p);
  try { return await p; } finally { handing.delete(id); }
}

class HandOverError extends Error {}

/** Reads the contract again and makes the server-op task with createTask (so its approval is Hermes' own, as always).
    Throws HandOverError when the contract is gone or changed, or when createTask refuses. Returns the task. */
async function makeTask({ app: appId, name, args, rev }) {
  let input;
  try { input = taskInput({ app: appId, name, args, rev }); } catch (e) { throw new HandOverError(`dispatch: ${e.message}`); }
  return serial(async () => {
    const before = openApprovals(input.params);
    try { return await createTask(input, 'zentrale'); } catch (e) {
      dropOrphans(input.params, before);
      throw new HandOverError(`dispatch: ${e.message}`);
    }
  });
}

// createTask stores a write verb's approval before the task row (and awaits its push in between). When the task row
// then fails, nobody holds that approval. One createTask at a time from here, so what is new afterwards, matches the
// verb and has no task is ours; it is rejected with decideApproval (D8), not left for Kevin to approve.
let chain = Promise.resolve();
const serial = fn => { const next = chain.then(fn); chain = next.catch(() => {}); return next; };
const openApprovals = ({ verb, args }) => db.all("SELECT id FROM approvals WHERE source = 'lina' AND verb = ? AND args = ? AND status = 'pending'", verb, j.str(args)).map(r => r.id);
function dropOrphans(params, before) {
  for (const id of openApprovals(params)) {
    if (before.includes(id) || db.get('SELECT 1 FROM agent_tasks WHERE approval_id = ?', id)) continue;
    try { decideApproval(id, false, 'zentrale-withdrawn'); } catch (e) { console.error('zentrale: withdraw approval', e.message); }
  }
}

/** What createTask gets for a command; throws when the command no longer matches the contract it was made for. */
function taskInput({ app: appId, name, args, rev }) {
  const app = appOf(appId);
  // the command was made and approved for exactly this contract; a changed one never runs under the old yes
  if (!app || app.rev !== rev) throw new Error(`the contract of ${appId} changed since this command was made`);
  const entry = Array.isArray(app.actions) ? app.actions.find(x => x && x.id === name) : null;
  if (!entry) throw new Error(`${appId}/${name} is no longer declared`);
  const way = resolveForServer(entry, args);
  const label = entry.label ? String(entry.label) : name;
  return { kind: 'server-op', title: label, params: way, reason: entry.confirm ? String(entry.confirm) : label };
}

/** Synchronous, inside the caller's transaction: checks the contract once more, moves the command ready to sent, and
    gives Kevin's yes to Hermes' own approval when the command carries it. Returns { approvalId } (open one or null). */
function commit(cmd, task, now) {
  try { taskInput(cmd); } catch (e) { throw new HandOverError(`dispatch: ${e.message}`); }
  const hold = task.approvalId && !cmd.decidedBy;
  if (!markSent(cmd.id, hold ? { taskId: task.id, approvalId: task.approvalId } : { taskId: task.id }, now)) {
    throw new HandOverError(`dispatch: ${cmd.id} ended while its task was made`);
  }
  if (task.approvalId && cmd.decidedBy) decideApproval(task.approvalId, true, cmd.decidedBy);
  return { approvalId: hold ? task.approvalId : null };
}

/** The transaction did not commit: the task made for it is withdrawn (cancelTask also rejects its approval). */
function withdraw(task) {
  try { cancelTask(task.id); } catch (e) { console.error('zentrale: withdraw', e.message); }
}

async function handOver(id, now) {
  const cmd = getCommand(id, now);
  if (!cmd || cmd.status !== 'ready' || cmd.target !== 'hermes') return cmd;
  const task = await makeTask(cmd);
  try {
    db.tx(() => { commit(getCommand(id, now) || cmd, task, now); });
  } catch (e) {
    withdraw(task);
    throw e instanceof HandOverError ? e : new HandOverError(`dispatch: ${e.message}`);
  }
  return getCommand(id, now);
}
