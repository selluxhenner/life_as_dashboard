// The one list "Needs you" and the decision on it (D11, D20, D22, D23): the approvals of the Hub, Lina's queued
// actions, the asks of Workbench, the commands that wait for Kevin's yes, and what the apps say they wait for. Deciding
// calls the source's own way (D8) and never rebuilds it. Nothing here is triggered by the text of an item (D6).
// Contract: docs/zentrale.md.
import { db, j } from '../db.js';
import { HttpError } from '../http.js';
import { pendingApprovals, decideApproval } from '../routes/approvals.js';
import { pendingActions, decideAction } from '../agent/runner.js';
import { workbenchControl, decideItem } from '../workbench/link.js';
import { appOf, labelOf } from './registry.js';
import { zentraleLage } from './lage.js';
import { sweep, setReady, setRejected, getCommand, WAIT_MS } from './commands.js';
import { writeAudit, cleanArgs } from './audit.js';
import { dispatch } from './act.js';

export const SPOKEN_MS = 120000;
const MAX_ITEMS = 100;
const SOURCES = ['hub', 'lina', 'workbench', 'command', 'app'];

const item = f => ({ id: f.id, source: f.source, app: f.app ?? null, title: f.title ?? null, detail: f.detail ?? null, risk: f.risk ?? null,
  by: f.by ?? null, at: f.at ?? null, expiresAt: f.expiresAt ?? null, href: f.href ?? null, options: f.options || [] });

/** Approve and reject. A critical action needs its id typed (D3, D20). */
function yesNo(id, risk, actionId) {
  const critical = risk === 'critical';
  return [
    { id: 'approve', label: 'Approve', style: 'primary', yes: !critical, text: critical ? 'required' : 'none', confirm: critical ? `Type ${actionId} to approve` : null },
    { id: 'reject', label: 'Reject', style: 'danger', yes: false, text: 'none', confirm: null }
  ];
}

function actionOf(row) {
  const app = appOf(row.app);
  const list = app ? (row.kind === 'open' ? app.views : app.actions) : null;
  return Array.isArray(list) ? list.find(x => x && x.id === row.name) || null : null;
}

/** Everything that waits for Kevin, in one shape, newest first (D22). */
export function waitingList(now = Date.now()) {
  sweep(now);
  const all = [];
  const part = (name, fn) => { try { all.push(...fn()); } catch (e) { console.error('zentrale: waiting ' + name, e.message); } };

  part('hub', () => pendingApprovals().map(a => {
    const task = db.get('SELECT title FROM agent_tasks WHERE approval_id = ?', a.id);
    return item({ id: a.id, source: 'hub', title: task && task.title ? task.title : `Approve: ${a.verb} ${a.args.join(' ')}`.trim(), detail: a.reason,
      risk: 'outward', by: a.source, at: a.createdAt, expiresAt: a.expiresAt, options: yesNo(a.id, 'outward', a.id) });
  }));

  part('lina', () => pendingActions().map(a => item({ id: a.id, source: 'lina', title: a.summary, detail: a.preview, risk: 'outward', at: a.createdAt,
    options: yesNo(a.id, 'outward', a.id) })));

  part('workbench', () => workbenchControl(now).items
    .filter(i => i.level === 'ask' && Array.isArray(i.options) && i.options.length && !(i.decision && ['pending', 'sent'].includes(i.decision.status)))
    .map(i => item({ id: i.id, source: 'workbench', title: i.title, detail: i.detail, href: i.href, options: i.options })));

  part('command', () => db.all("SELECT * FROM commands WHERE status = 'waiting' ORDER BY created_at DESC, rowid DESC").map(r => {
    const entry = actionOf(r);
    const label = entry && entry.label ? String(entry.label) : r.name;
    const parts = [entry && entry.confirm ? String(entry.confirm) : null, ...Object.entries(cleanArgs(j.parse(r.args, {}))).map(([k, v]) => `${k}=${v}`)].filter(Boolean);
    return item({ id: r.id, source: 'command', app: r.app, title: `${labelOf(appOf(r.app) || { id: r.app })}: ${label}`, detail: parts.length ? parts.join(' ') : null,
      risk: r.risk, by: r.by, at: r.created_at, expiresAt: r.created_at + WAIT_MS, options: yesNo(r.id, r.risk, r.name) });
  }));

  part('app', () => zentraleLage(now).waiting.filter(i => typeof i.id === 'string' && i.id.startsWith('zli_'))
    .map(i => item({ id: i.id, source: 'app', app: i.app, title: i.title, detail: i.detail, href: i.href, at: i.at })));

  all.sort((a, b) => (a.at == null) - (b.at == null) || (b.at ?? 0) - (a.at ?? 0));
  const items = all.slice(0, MAX_ITEMS);
  const counts = Object.fromEntries(SOURCES.map(s => [s, items.filter(i => i.source === s).length]));
  return { at: now, items, counts };
}

/** Kevin's yes or no on a waiting command (D20). Throws HttpError; a refused try changes nothing and writes nothing. */
export async function decideCommand(id, option, { by, how, text, user } = {}, now = Date.now()) {
  sweep(now);
  if (option !== 'approve' && option !== 'reject') throw new HttpError(400, 'No such option');
  const row = db.get('SELECT * FROM commands WHERE id = ?', id);
  if (!row) throw new HttpError(404, 'Nothing waiting with this id');
  if (row.status !== 'waiting') throw new HttpError(409, `Command is ${row.status}`);

  if (how !== 'typed') {
    if (!(row.risk === 'outward' && row.by === 'lina' && now - row.created_at <= SPOKEN_MS)) {
      if (row.risk === 'critical') throw new HttpError(403, 'A critical action needs a typed yes');
      throw new HttpError(409, 'Too late for a spoken yes. Decide it in Needs you.');
    }
  } else if (row.risk === 'critical' && option === 'approve') {
    if (!user || user.scope !== 'full' || user.deviceId === 'master' || text !== row.name) throw new HttpError(403, `Type ${row.name} to approve`);
  }

  const ok = option === 'approve' ? setReady(id, { by, how }, now) : setRejected(id, { by, how }, now);
  if (!ok) throw new HttpError(409, `Command is ${db.get('SELECT status FROM commands WHERE id = ?', id)?.status || 'gone'}`);
  if (option === 'approve' && row.target === 'hermes') await dispatch(id, now);

  try {
    writeAudit({ kind: 'decide', caller: 'kevin', how, app: row.app, name: row.name, risk: row.risk, device: row.device || null,
      outcome: option === 'approve' ? 'approved' : 'rejected', ref: id }, now);
  } catch (e) { console.error('zentrale: audit', e.message); }
  return getCommand(id, now);
}

const sourceAudit = (id, option, now, name) => {
  try {
    writeAudit({ kind: 'decide', caller: 'kevin', how: 'typed', name, outcome: option === 'reject' ? 'rejected' : 'approved', ref: id }, now);
  } catch (e) { console.error('zentrale: audit', e.message); }
};

/** Decide an item of the list by the way of its source (D23). */
export async function decideWaiting(id, { option, text } = {}, { by, how, user } = {}, now = Date.now()) {
  const sid = String(id ?? '');
  const yn = () => { if (option !== 'approve' && option !== 'reject') throw new HttpError(400, 'No such option'); };
  let source, result, name;
  if (sid.startsWith('apr_')) {
    yn();
    result = decideApproval(sid, option === 'approve', by);
    source = 'hub';
  } else if (sid.startsWith('act_')) {
    yn();
    result = await decideAction(sid, option === 'approve');
    if (result && result.error) throw new HttpError(409, result.error);
    source = 'lina';
  } else if (sid.startsWith('wbk_')) {
    result = decideItem(sid, option, { text, by });
    source = 'workbench';
    name = String(option);
  } else if (sid.startsWith('cmd_')) {
    yn();
    result = await decideCommand(sid, option, { by, how, text, user }, now);
    return { ok: true, id: sid, source: 'command', result };
  } else if (sid.startsWith('zli_')) {
    throw new HttpError(409, 'Decide this in the app itself');
  } else {
    throw new HttpError(404, 'Nothing waiting with this id');
  }
  sourceAudit(sid, option, now, name);
  return { ok: true, id: sid, source, result };
}
