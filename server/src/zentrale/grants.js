// Who may call what (D16): the caller behind a token, and the rights of a caller from `grants` in the registry.
// Reads only: it never writes a right (D9); rights change through a PR in the hub. Contract: docs/zentrale.md.
import { resolveToken } from '../auth.js';
import { HttpError } from '../http.js';
import { zentraleRegistry, appOf } from './registry.js';

const RISKS = ['read', 'internal', 'outward', 'critical'];

/** kevin for a full token (also the master token), hermes for ops, otherwise null. lina, orch and apps are never a token. */
export function callerOf(user) {
  if (!user) return null;
  if (user.scope === 'full') return 'kevin';
  if (user.scope === 'ops') return 'hermes';
  return null;
}

/** Hono middleware: 401 without a valid token, 403 when the token is no caller; sets c.var.user and c.var.caller. */
export async function requireCaller(c, next) {
  const user = resolveToken((c.req.header('Authorization') || '').replace(/^Bearer\s+/i, ''));
  if (!user) throw new HttpError(401, 'Unauthorized');
  const caller = callerOf(user);
  if (!caller) throw new HttpError(403, 'This token cannot call actions');
  c.set('user', user);
  c.set('caller', caller);
  await next();
}

function decide(caller, appId, name, kind) {
  const app = appOf(appId);
  if (!app) return { allowed: false, risk: null, reason: 'unknown app' };
  const list = kind === 'view' ? app.views : app.actions;
  const entry = Array.isArray(list) ? list.find(x => x && x.id === name) : null;
  if (!entry) return { allowed: false, risk: null, reason: kind === 'view' ? 'unknown view' : 'unknown action' };
  const risk = kind === 'view' ? 'read' : entry.risk;
  if (caller === 'kevin') return { allowed: true, risk, reason: null };
  if (risk === 'critical') return { allowed: false, risk, reason: 'critical is never granted' };
  const grants = Array.isArray(zentraleRegistry().grants) ? zentraleRegistry().grants : [];
  const ok = grants.some(g => g && g.to === caller && (g.app === appId || g.app === '*')
    && (kind === 'view' || (Array.isArray(g.actions) && (g.actions.includes(name) || g.actions.includes('*'))
      && RISKS.indexOf(risk) !== -1 && RISKS.indexOf(risk) <= RISKS.indexOf(g.max_risk))));
  return ok ? { allowed: true, risk, reason: null } : { allowed: false, risk, reason: 'no grant' };
}

/** { allowed, risk, reason } for an action. Never throws. */
export function mayCall(caller, app, action) {
  try { return decide(caller, app, action, 'action'); } catch { return { allowed: false, risk: null, reason: 'no grant' }; }
}

/** { allowed, risk, reason } for a view (risk read). Never throws. */
export function mayOpen(caller, app, view) {
  try { return decide(caller, app, view, 'view'); } catch { return { allowed: false, risk: null, reason: 'no grant' }; }
}
