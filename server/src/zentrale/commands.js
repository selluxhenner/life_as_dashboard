// The queue of commands (D14, D15): a command waits or is ready until its computer (a link of kind node) or its app
// (a link of kind app) fetches it, at most once, with deadlines, and everything is written to the log. The Zentrale
// never calls a computer (D2): there is no fetch here. Every transition is one UPDATE that names the old state, so it
// succeeds exactly once. Contract: docs/zentrale.md.
import { randomBytes } from 'node:crypto';
import { db, j } from '../db.js';
import { HttpError } from '../http.js';
import { addFeed } from '../lina/feed.js';
import { getTask } from '../routes/tasks.js';
import { appOf, labelOf } from './registry.js';
import { cleanText } from './clean.js';
import { writeAudit } from './audit.js';

export const EXPIRE_MS = 600000;
export const UNKNOWN_MS = 180000;
export const WAIT_MS = 3600000;

const RISKS = ['read', 'internal', 'outward', 'critical'];
const TARGETS = ['node', 'app', 'hermes'];
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = v => typeof v === 'string' && v.length > 0;

/* ---------- waiting requests (the pattern of nextDecisions) ---------- */

const waiting = new Map();                   // 'node:<device>' or 'app:<app>' → wake functions of its open long-polls
const keyOf = c => (c.target === 'node' ? 'node:' + c.device : c.target === 'app' ? 'app:' + c.app : null);
function wake(key) { if (key) for (const fn of [...(waiting.get(key) || [])]) fn(); }

/** Ends at once every waiting poll of this one link (it was revoked): each answers no commands. Others keep waiting. */
export function endPolls(linkId) {
  for (const set of [...waiting.values()]) for (const fn of [...set]) if (fn.linkId === linkId) fn.end();
}

/** The link still exists and its token is not revoked. A poll that began before a revoke must not take anything. */
const live = link => !!db.get("SELECT 1 FROM links l JOIN devices d ON d.id = l.id WHERE l.id = ? AND d.revoked = 0", link.id);

/* ---------- reading ---------- */

const shown = r => r && {
  id: r.id, app: r.app, kind: r.kind, name: r.name, args: j.parse(r.args, {}), rev: r.rev, by: r.by, risk: r.risk, target: r.target,
  device: r.device, status: r.status, decidedBy: r.decided_by, decidedHow: r.decided_how, decidedAt: r.decided_at, readyAt: r.ready_at,
  sentAt: r.sent_at, sentTo: r.sent_to, finishedAt: r.finished_at, ok: r.ok == null ? null : r.ok === 1, message: r.message,
  taskId: r.task_id, approvalId: r.approval_id, createdAt: r.created_at
};

export function getCommand(id, now = Date.now()) {
  sweep(now);
  return shown(db.get('SELECT * FROM commands WHERE id = ?', id));
}

/* ---------- log and feed ---------- */

function logLine(row, kind, outcome, message, now) {
  try {
    writeAudit({ kind, caller: row.by, app: row.app, name: row.name, risk: row.risk, device: row.device || null, outcome,
      args: j.parse(row.args, {}), ref: row.id, message }, now);
  } catch (e) { console.error('zentrale: audit', e.message); }
}

function labelOfCommand(row) {
  const app = appOf(row.app);
  const list = app ? (row.kind === 'open' ? app.views : app.actions) : null;
  const entry = Array.isArray(list) ? list.find(x => x && x.id === row.name) : null;
  return entry && entry.label ? String(entry.label) : row.name;
}

const WORDS = { done: 'done', failed: 'failed', expired: 'expired', unknown: 'no answer' };

/** One entry in Lina's feed per command that ends. The text of a result is never in it. */
function feed(row, word) {
  try {
    addFeed({ source: 'zentrale', kind: 'command', title: `${labelOf(appOf(row.app) || { id: row.app })} · ${labelOfCommand(row)}: ${WORDS[word]}`,
      body: '', level: word === 'done' ? 'good' : 'warn', url: '#/needs', ref: 'zc:' + row.id });
  } catch (e) { console.error('zentrale: feed', e.message); }
}

const keepText = (app, text, n) => (appOf(app) && appOf(app).data === 'lokal' ? null : cleanText(text, n));

/* ---------- making and moving ---------- */

export function createCommand({ app, kind, name, args = {}, rev, by, risk, target, device = '', status } = {}, now = Date.now()) {
  if (kind !== 'action' && kind !== 'open') throw new Error('createCommand: bad kind');
  if (!RISKS.includes(risk)) throw new Error('createCommand: bad risk');
  if (!TARGETS.includes(target)) throw new Error('createCommand: bad target');
  if (status !== 'waiting' && status !== 'ready') throw new Error('createCommand: bad status');
  for (const [k, v] of Object.entries({ app, name, rev, by })) if (!nonEmpty(v)) throw new Error(`createCommand: bad ${k}`);
  if (!isObject(args)) throw new Error('createCommand: bad args');
  if (typeof device !== 'string') throw new Error('createCommand: bad device');
  const id = 'cmd_' + randomBytes(12).toString('hex');
  db.run('INSERT INTO commands (id, app, kind, name, args, rev, by, risk, target, device, status, ready_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, app, kind, name, j.str(args), rev, by, risk, target, device, status, status === 'ready' ? now : null, now);
  if (status === 'ready') wake(keyOf({ target, device, app }));
  return shown(db.get('SELECT * FROM commands WHERE id = ?', id));
}

/** Hands out at most 10 ready commands of this link, oldest first, and marks them sent. */
export function takeCommands(link, now = Date.now()) {
  sweep(now);
  return db.tx(() => {
    if (!live(link)) return [];
    const rows = link.kind === 'node'
      ? db.all("SELECT * FROM commands WHERE status = 'ready' AND target = 'node' AND device = ? ORDER BY created_at, rowid LIMIT 10", link.source_id)
      : db.all("SELECT * FROM commands WHERE status = 'ready' AND target = 'app' AND app = ? ORDER BY created_at, rowid LIMIT 10", link.source_id);
    const out = [];
    for (const r of rows) {
      if (db.run("UPDATE commands SET status = 'sent', sent_at = ?, sent_to = ? WHERE id = ? AND status = 'ready'", now, link.id, r.id).changes !== 1) continue;
      out.push({ id: r.id, app: r.app, kind: r.kind, name: r.name, args: j.parse(r.args, {}), rev: r.rev, by: r.by });
    }
    return out;
  });
}

/** Commands for a link; waits up to waitMs for the first one. signal: the caller went away. */
export async function nextCommands(link, waitMs = 0, signal = null) {
  const first = takeCommands(link);
  if (first.length || !(waitMs > 0)) return first;
  const key = (link.kind === 'node' ? 'node:' : 'app:') + link.source_id;
  const why = await new Promise(done => {
    const set = waiting.get(key) || new Set();
    waiting.set(key, set);
    const finish = w => { clearTimeout(timer); set.delete(onWake); if (!set.size) waiting.delete(key); signal?.removeEventListener('abort', gone); done(w); };
    const onWake = () => finish('wake'), gone = () => finish('gone');
    onWake.linkId = link.id;
    onWake.end = () => finish('revoked');
    const timer = setTimeout(() => finish('time'), waitMs);
    timer.unref?.();
    set.add(onWake);
    if (signal) { if (signal.aborted) return gone(); signal.addEventListener('abort', gone); }
  });
  return why === 'wake' && !(signal && signal.aborted) ? takeCommands(link) : [];
}

/** The result of a command, from the link it went to. Throws 400, 404 or 409. */
export function finishCommand(link, id, body, now = Date.now()) {
  const bad = reason => new HttpError(400, 'result: ' + reason);
  if (!isObject(body)) throw bad('not a JSON object');
  if (typeof body.ok !== 'boolean') throw bad('ok must be true or false');
  if (typeof body.message !== 'string') throw bad('message must be a string');
  if (body.message.length > 500) throw bad('message is longer than 500 characters');
  sweep(now);
  const row = db.get('SELECT * FROM commands WHERE id = ?', id);
  if (!row || row.sent_to !== link.id) throw new HttpError(404, 'No such command');
  if (row.status !== 'sent') throw new HttpError(409, 'Command is ' + row.status);
  const message = keepText(row.app, body.message, 500);
  const to = body.ok ? 'done' : 'failed';
  if (db.run("UPDATE commands SET status = ?, ok = ?, message = ?, finished_at = ? WHERE id = ? AND status = 'sent'", to, body.ok ? 1 : 0, message, now, id).changes !== 1) {
    throw new HttpError(409, 'Command is ' + (db.get('SELECT status FROM commands WHERE id = ?', id)?.status || 'gone'));
  }
  logLine(row, 'result', to, message, now);
  feed(row, to);
  return { ok: true };
}

function decide(id, to, { by, how } = {}, now) {
  sweep(now);
  const n = db.run("UPDATE commands SET status = ?, decided_by = ?, decided_how = ?, decided_at = ?, ready_at = ? WHERE id = ? AND status = 'waiting'",
    to, by ?? null, how ?? null, now, to === 'ready' ? now : null, id).changes;
  if (n !== 1) return false;
  if (to === 'ready') { const r = db.get('SELECT target, device, app FROM commands WHERE id = ?', id); wake(keyOf(r)); }
  return true;
}
export const setReady = (id, who, now = Date.now()) => decide(id, 'ready', who, now);
export const setRejected = (id, who, now = Date.now()) => decide(id, 'rejected', who, now);

/** A command for Hermes went out as an agent task: ready becomes sent. */
export function markSent(id, { taskId = null, approvalId = null } = {}, now = Date.now()) {
  return db.run("UPDATE commands SET status = 'sent', sent_at = ?, task_id = ?, approval_id = ? WHERE id = ? AND status = 'ready' AND target = 'hermes'",
    now, taskId, approvalId, id).changes === 1;
}

const TASK_END = { done: 'done', failed: 'failed', cancelled: 'failed', rejected: 'failed', expired: 'failed' };

/** Moves what is due to expired, unknown, or (for Hermes) the end of its task. Never runs in a transaction. */
export function sweep(now = Date.now()) {
  let changed = 0;
  const due = [
    ...db.all("SELECT * FROM commands WHERE status = 'waiting' AND ? - created_at >= ?", now, WAIT_MS).map(r => [r, 'waiting', 'expired']),
    ...db.all("SELECT * FROM commands WHERE status = 'ready' AND ? - ready_at >= ?", now, EXPIRE_MS).map(r => [r, 'ready', 'expired']),
    ...db.all("SELECT * FROM commands WHERE status = 'sent' AND target IN ('node', 'app') AND ? - sent_at >= ?", now, UNKNOWN_MS).map(r => [r, 'sent', 'unknown'])
  ];
  for (const [row, from, to] of due) {
    if (db.run('UPDATE commands SET status = ?, finished_at = ? WHERE id = ? AND status = ?', to, now, row.id, from).changes !== 1) continue;
    changed++;
    logLine(row, 'expire', to, null, now);
    feed(row, to);
  }
  for (const row of db.all("SELECT * FROM commands WHERE status = 'sent' AND target = 'hermes' AND task_id IS NOT NULL")) {
    let task = null;
    try { task = getTask(row.task_id); } catch { task = null; }
    const to = task && TASK_END[task.status];
    if (!to) continue;
    const message = keepText(row.app, task.result, 500);
    if (db.run("UPDATE commands SET status = ?, ok = ?, message = ?, finished_at = ? WHERE id = ? AND status = 'sent'", to, to === 'done' ? 1 : 0, message, now, row.id).changes !== 1) continue;
    changed++;
    logLine(row, 'result', to, message, now);
    feed(row, to);
  }
  return changed;
}
