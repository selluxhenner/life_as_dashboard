// How often the Zentrale's Lage was asked for or shown, acted on and opened, per local day (D22). Docs: docs/zentrale.md.
import { db } from '../db.js';
import { localDate, addDays } from '../lib/time.js';

// the column name always comes from this list, never from the input
const COLUMNS = { lage: '"lage"', act: '"act"', open: '"open"' };

/** Count one more of `kind` (lage, act or open) for the local day of `now`. */
export function countUsage(kind, now = Date.now()) {
  if (typeof kind !== 'string' || !Object.hasOwn(COLUMNS, kind)) throw new Error('usage: unknown kind');
  const col = COLUMNS[kind];
  db.run(`INSERT INTO zentrale_usage (user_id, date, ${col}) VALUES (1, ?, 1)
    ON CONFLICT (user_id, date) DO UPDATE SET ${col} = ${col} + 1`, localDate(new Date(now)));
}

/** The last `days` days, oldest first, today last; days without a row are zeros. */
export function usageDays(days = 7, now = Date.now()) {
  const today = localDate(new Date(now));
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = addDays(today, -i);
    const r = db.get('SELECT "lage", "act", "open" FROM zentrale_usage WHERE user_id = 1 AND date = ?', date);
    out.push({ date, lage: r ? r.lage : 0, act: r ? r.act : 0, open: r ? r.open : 0 });
  }
  return out;
}
