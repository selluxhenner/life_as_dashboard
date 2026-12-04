// The log of the Zentrale (D24): one line per call, decision, result and expiry. Only INSERT and SELECT ever touch
// the table. Never a token, a code, a hash or typed text: args are cleaned, the result text only for apps with data
// offen. Contract: docs/zentrale.md.
import { db, j } from '../db.js';
import { appOf } from './registry.js';
import { cleanText } from './clean.js';

const KINDS = ['act', 'open', 'decide', 'result', 'expire'];
const OUTCOMES = ['sent', 'waiting', 'refused', 'approved', 'rejected', 'done', 'failed', 'expired', 'unknown'];
const SECRET_KEY = /token|secret|passw|api_?key|auth|cookie|bearer/i;
const SECRET_PREFIXES = ['aos1.', 'sk-', 'ghp_', 'gho_', 'xox', 'Bearer '];
const LONG_RUN = /^[A-Za-z0-9+/_=-]{32,}$/;

const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const text = v => (typeof v === 'string' && v ? v : null);

/** True when the name or the value looks like a secret. */
export function looksSecret(key, value) {
  if (SECRET_KEY.test(String(key ?? ''))) return true;
  return typeof value === 'string' && (SECRET_PREFIXES.some(p => value.startsWith(p)) || LONG_RUN.test(value));
}

/** A new object: strings cut to 80 characters, numbers and booleans kept, secrets as '[redacted]'. */
export function cleanArgs(args) {
  const out = {};
  if (!isObject(args)) return out;
  for (const [k, v] of Object.entries(args)) {
    if (looksSecret(k, v)) out[k] = '[redacted]';
    else if (typeof v === 'string') out[k] = v.slice(0, 80);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return out;
}

/** Writes one line and returns its id. */
export function writeAudit({ kind, caller, how, app, name, risk, device, outcome, reason, args, ref, message } = {}, now = Date.now()) {
  if (!KINDS.includes(kind)) throw new Error('writeAudit: bad kind');
  if (!OUTCOMES.includes(outcome)) throw new Error('writeAudit: bad outcome');
  if (typeof caller !== 'string' || !caller) throw new Error('writeAudit: bad caller');
  const kept = message != null && text(app) && appOf(app) && appOf(app).data === 'offen' ? cleanText(message, 200) : null;
  const why = reason != null ? cleanText(reason, 200) : null;
  return Number(db.run(
    'INSERT INTO audit (at, kind, caller, how, app, name, risk, device, outcome, reason, args, ref, message) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    now, kind, caller, text(how), text(app), text(name), text(risk), text(device), outcome, why || null, j.str(cleanArgs(args)), text(ref), kept || null
  ).lastInsertRowid);
}

/** Newest first. Each line has exactly the 14 keys. */
export function listAudit({ limit = 50, before = null } = {}) {
  const n = Math.min(200, Math.max(1, Math.floor(Number(limit)) || 50));
  const rows = before != null && Number.isFinite(Number(before))
    ? db.all('SELECT * FROM audit WHERE id < ? ORDER BY id DESC LIMIT ?', Number(before), n)
    : db.all('SELECT * FROM audit ORDER BY id DESC LIMIT ?', n);
  return rows.map(r => ({ id: r.id, at: r.at, kind: r.kind, caller: r.caller, how: r.how, app: r.app, name: r.name, risk: r.risk,
    device: r.device, outcome: r.outcome, reason: r.reason, args: j.parse(r.args, null), ref: r.ref, message: r.message }));
}
