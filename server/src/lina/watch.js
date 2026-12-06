// Watches the linked Workbenches while the server runs: a session that starts, finishes, fails or waits for Kevin
// becomes an entry in Lina's feed, so she can say "the nextup session is done" without being asked. Every 90 seconds,
// from the pictures the computers send over the Workbench link (workbench/link.js); it never calls a computer. The
// first look at a computer only remembers what is there.
import { workbenchControl } from '../workbench/link.js';
import { addFeed } from './feed.js';

const EVERY_MS = 90000;
const LEVEL = { done: 'good', completed: 'good', idle: 'info', failed: 'alert', error: 'alert', waiting: 'warn', 'needs-input': 'warn', blocked: 'warn' };
let seen = null, timer = null;

const label = s => s.title || s.project || s.id;
const keyOf = s => s.machine + '\n' + s.id;

/** One look. Returns the entries it added (for tests). */
export async function watchWorkbench(now = Date.now()) {
  const w = workbenchControl(now);
  const sessions = w.linked ? w.sessions : [];
  const added = [];
  const next = new Map(sessions.map(s => [keyOf(s), s.status || 'unknown']));
  const machines = new Set(sessions.map(s => s.machine));
  if (seen) {
    for (const s of sessions) {
      // a computer that just appeared is remembered first, not reported session by session
      if (!seen.machines.has(s.machine)) continue;
      const was = seen.status.get(keyOf(s)), is = s.status || 'unknown';
      if (was === is) continue;
      const title = was == null ? `Workbench · started: ${label(s)}` : `Workbench · ${label(s)}: ${is}`;
      const body = [s.project, s.branch, s.machineName].filter(Boolean).join(' · ');
      const e = addFeed({ source: 'workbench', kind: 'session', title, body, level: LEVEL[is] || 'info', ref: `wb:${s.id}:${is}`, at: now });
      if (e) added.push(e);
    }
  }
  seen = { status: next, machines };
  return added;
}

export function startWorkbenchWatch() {
  if (timer) return;
  const run = () => watchWorkbench().catch(e => console.error('workbench watch', e.message));
  run();
  timer = setInterval(run, EVERY_MS);
  timer.unref?.();
}
export const resetWatch = () => { seen = null; };
