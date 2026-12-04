// The Lage as one spoken sentence per venture (D24). Pure: no database, no clock unless asked. Names, titles and lines
// come from apps and other machines, so they are data (D4): cleaned and put in, never interpreted.
import { localTime } from '../lib/time.js';

const DAY_MS = 24 * 3600000;

/** Plain text: no control characters, one space between words, inner sentence ends become commas (one sentence per
 *  venture), cut to `max`, no closing . ! or ?. */
function clean(v, max) {
  let s = String(v == null ? '' : v).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/\s*[.!?]+[\s"'“”„‘’»«›‹)\]]*\s(?=\S)/gu, ', ').replace(/["“”„«»]/gu, '');
  if (max && s.length > max) s = s.slice(0, max).trim();
  return s.replace(/[.!?,\s]+$/u, '');
}

const count = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
const names = (list, de) => (list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + (de ? ' und ' : ' and ') + list.at(-1));
const num = (n, de) => String(n).replace('.', de ? ',' : '.');

function ownTasks(v, de) {
  const tasks = count(v.tasks), overdue = count(v.overdue), hours = count(v.hours);
  const parts = [de ? (tasks === 1 ? '1 offene Aufgabe' : `${num(tasks, de)} offene Aufgaben`) : (tasks === 1 ? '1 open task' : `${num(tasks, de)} open tasks`)];
  if (overdue > 0) parts.push(de ? `${num(overdue, de)} überfällig` : `${num(overdue, de)} overdue`);
  parts.push(de ? (hours === 1 ? '1 Stunde im Kalender diese Woche' : `${num(hours, de)} Stunden im Kalender diese Woche`)
    : (hours === 1 ? '1 hour on the calendar this week' : `${num(hours, de)} hours on the calendar this week`));
  return parts;
}

function otherVenture(v, de, now) {
  const parts = [];
  const waiting = count(v.waiting), running = count(v.running);
  if (waiting > 0) {
    parts.push(de ? (waiting === 1 ? '1 Punkt wartet auf dich' : `${waiting} Punkte warten auf dich`) : (waiting === 1 ? '1 thing is waiting for you' : `${waiting} things are waiting for you`));
    const first = clean(Array.isArray(v.asks) ? v.asks[0] : '', 80);
    if (first) parts.push(de ? `zuerst: ${first}` : `first: ${first}`);
  }
  if (v.worst && typeof v.worst === 'object') {
    const app = clean(v.worst.name, 60), line = clean(v.worst.line, 100);
    if (app && line) parts.push(de ? `${app} meldet: ${line}` : `${app} reports: ${line}`);
  }
  if (running > 0) parts.push(de ? (running === 1 ? '1 Plan läuft' : `${running} Pläne laufen`) : (running === 1 ? '1 plan is running' : `${running} plans are running`));
  if (parts.length) return parts;
  if (v.state === 'ok') return [de ? 'alles ruhig' : 'all quiet'];
  if (v.state === 'off') {
    const since = Number(v.since);
    if (!Number.isFinite(since) || !v.since) return [de ? 'noch keine Meldung' : 'no report yet'];
    if (now - since >= DAY_MS) return [de ? 'seit über einem Tag keine Meldung' : 'no report for more than a day'];
    const t = localTime(new Date(since));
    return [de ? `keine Meldung seit ${t}` : `no report since ${t}`];
  }
  // lage.js words a warning without any app as "No source yet": that is not what the venture is saying
  const line = clean(v.line, 100);
  const fallback = /^no (?:source|status) yet$/i.test(line);
  return [line && !(fallback && (v.state === 'warn' || v.state === 'bad')) ? line : v.state === 'bad' ? (de ? 'Problem' : 'problem') : (de ? 'Warnung' : 'warning')];
}

/** brief = lageBrief(); lang 'de' or 'en' (anything else is 'en'). Returns the whole answer as text; never throws. */
export function sayLage(brief, lang, now = Date.now()) {
  const de = lang === 'de';
  try {
    const ventures = (brief && Array.isArray(brief.ventures) ? brief.ventures : []).filter(v => v && typeof v === 'object' && clean(v.name));
    if (!ventures.length) return de ? 'Ich sehe noch keine Ventures.' : 'I see no ventures yet.';
    const sentences = [], without = [];
    for (const v of ventures) {
      const name = clean(v.name, 60);
      if (v.state === 'none') { without.push(name); continue; }
      sentences.push(`${name}: ${(v.kind === 'own-tasks' ? ownTasks(v, de) : otherVenture(v, de, now)).join(', ')}.`);
    }
    if (without.length) sentences.push(de ? `Noch ohne Quelle: ${names(without, de)}.` : `No source yet: ${names(without, de)}.`);
    return sentences.join(' ');
  } catch (e) {
    console.error('say: lage', e.message);
    return de ? 'Ich sehe noch keine Ventures.' : 'I see no ventures yet.';
  }
}
