// Lina's prepared commands. The things Kevin says most (add something to the calendar, move or cancel it, add / change /
// finish a task, "give me an overview") are recognised here in a few milliseconds, with fixed patterns in English and
// German, and turned into the same tool calls the model would make. No model call, no thinking: the answer is a template.
// Anything that is not an unambiguous match returns null and goes to the model as before, so a wrong guess never
// replaces asking. Outward effects (cancelling an event, changing one other people are on) still wait for his yes.
import { db } from '../db.js';
import { listOpenTodos } from '../routes/todos.js';
import { localDate, localTime, addDays } from '../lib/time.js';
import { lageBrief } from '../zentrale/lage.js';
import { sayLage } from '../zentrale/say.js';
import { zentraleRegistry, labelOf } from '../zentrale/registry.js';
import { mayOpen } from '../zentrale/grants.js';
import { resolveLayout } from '../zentrale/layout.js';
import { waitingList } from '../zentrale/waiting.js';
import { deviceIn, whereName, targetFor, currentSpeaker } from '../zentrale/speaker.js';

/* ---------- small helpers ---------- */

// \b does not know ä/ö/ü; these do.
const B = '(?<![\\p{L}\\p{N}_])', E = '(?![\\p{L}\\p{N}_])';
const re = (src, flags = 'iu') => new RegExp(B + '(?:' + src + ')' + E, flags);
const full = src => new RegExp('^(?:' + src + ')$', 'iu');

const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  ein: 1, eins: 1, eine: 1, zwei: 2, drei: 3, vier: 4, 'fünf': 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, 'zwölf': 12 };
const NUMW = Object.keys(NUM).join('|');
const num = s => (/^\d+$/.test(s) ? +s : NUM[String(s).toLowerCase()]);
const DAYS = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
  sonntag: 0, montag: 1, dienstag: 2, mittwoch: 3, donnerstag: 4, freitag: 5, samstag: 6, sonnabend: 6 };
const MONTHS = { jan: 1, feb: 2, mar: 3, 'mär': 3, apr: 4, may: 5, mai: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, dez: 12 };
const MON = Object.keys(MONTHS).join('|');
const dow = date => new Date(date + 'T12:00:00Z').getUTCDay();
const pad = n => String(n).padStart(2, '0');
const ymd = (y, m, d) => (m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${pad(m)}-${pad(d)}` : null);
const mins = t => +t.slice(0, 2) * 60 + +t.slice(3);
const hhmm = n => `${pad(Math.floor(n / 60))}:${pad(n % 60)}`;

/* "at 3" for a meeting means 15:00; 7 and later stay as said; pm / am are taken literally. */
function clock(h, mi, x) {
  h = num(h);
  if (!(h >= 0 && h <= 23)) return null;
  x = (x || '').toLowerCase();
  if (x === 'pm' && h < 12) h += 12;
  else if (x === 'am' && h === 12) h = 0;
  else if (!x && h >= 1 && h <= 6) h += 12;
  return `${pad(h)}:${mi || '00'}`;
}

/**
 * Pulls the day, start / end time and length out of a phrase and returns what is left: {date, time, endTime, bad, rest}.
 * bareTo: also read "to 4" as a time (move the dentist to 4). bad = the phrase named two times it could not tell apart.
 */
export function extractWhen(input, today, { bareTo = false } = {}) {
  let s = ' ' + input + ' ';
  const out = { date: null, time: null, endTime: null, bad: false };
  const take = rx => { const m = rx.exec(s); if (m) s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length); return m; };
  let m;
  // part of the day: "tonight at 8" is 20:00, "tomorrow morning at 6" is 06:00
  const evening = re('tonight|evening|afternoon|abends?|nachmittags?|heute\\s+nacht').test(s);
  const morning = re('morning|früh|vormittags?|morgens|heute\\s+morgen').test(s);
  take(re('(?:in\\s+the|this|am)\\s+(?:morning|evening|afternoon|morgen|abend|nachmittag|vormittag)|abends|morgens|nachmittags|vormittags'));

  // --- the day
  if ((m = take(re('(\\d{4})-(\\d{2})-(\\d{2})')))) out.date = ymd(+m[1], +m[2], +m[3]);
  else if ((m = take(re('(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4})?')))) {
    out.date = ymd(m[3] ? +m[3] : +today.slice(0, 4), +m[2], +m[1]);
    if (out.date && !m[3] && out.date < today) out.date = ymd(+today.slice(0, 4) + 1, +m[2], +m[1]);
  } else if ((m = take(re(`(\\d{1,2})(?:st|nd|rd|th|\\.)?\\s+(?:of\\s+)?(${MON})[a-zäé]*\\.?`))) || (m = take(re(`(${MON})[a-zäé]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?`)))) {
    const [d, mo] = /^\d/.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]];
    out.date = ymd(+today.slice(0, 4), MONTHS[mo.toLowerCase().slice(0, 3)], +d);
    if (out.date && out.date < today) out.date = ymd(+today.slice(0, 4) + 1, MONTHS[mo.toLowerCase().slice(0, 3)], +d);
  } else if (take(re('day after tomorrow|übermorgen|uebermorgen'))) out.date = addDays(today, 2);
  else if (take(re('(?:heute|heut|hüt|today|this)\\s+(?:morgen|morning|abend|evening|nachmittag|afternoon)|heute|heut|hüt|today|tonight'))) out.date = today;
  else if (take(re('(?:tomorrow|morgen|morn)(?:\\s+(?:morning|evening|afternoon|night|früh|abend|vormittag|nachmittag))?'))) out.date = addDays(today, 1);
  else if ((m = take(re(`in\\s+(\\d+|${NUMW})\\s+(days?|tagen?|weeks?|wochen?)`)))) out.date = addDays(today, num(m[1]) * (/^w/i.test(m[2]) ? 7 : 1));
  else if ((m = take(re(`(?:(?:next|on|this|nächsten?|kommenden?|am|diesen)\\s+)?(${Object.keys(DAYS).join('|')})`)))) out.date = addDays(today, ((DAYS[m[1].toLowerCase()] - dow(today) + 7) % 7) || 7);

  // --- the time
  const TT = `(\\d{1,2}|${NUMW})(?:[:.]([0-5]\\d))?\\s*(am|pm|uhr)?`;
  const LEAD = '(?:(?:at|um|@|gegen|by|from|von)\\s+)?';
  if ((m = take(re(`(?:from|von|between|zwischen|at|um)\\s+${TT}\\s*(?:to|until|till|bis|und|and|-|–)\\s*${TT}`)))) {
    out.time = clock(m[1], m[2], m[3] || m[6]);
    out.endTime = clock(m[4], m[5], m[6] || m[3]);
  } else if ((m = take(re(`${LEAD}(\\d{1,2}):([0-5]\\d)\\s*(am|pm|uhr)?`)))) out.time = clock(m[1], m[2], m[3]);
  else if ((m = take(re(`${LEAD}(\\d{1,2}|${NUMW})(?:\\.([0-5]\\d))?\\s*(am|pm|uhr|o'?clock)`)))) out.time = clock(m[1], m[2], /clock/i.test(m[3]) ? '' : m[3]);
  else if ((m = take(re(`(?:at|um|@|gegen|by)\\s+(\\d{1,2}|${NUMW})(?![.:,]?\\d)`)))) out.time = clock(m[1]);
  else if ((m = take(re(`halb\\s+(\\d{1,2}|${NUMW})`)))) { const h = clock(m[1]); out.time = h && hhmm(mins(h) - 30); }
  else if (take(re('noon|midday|mittags?'))) out.time = '12:00';
  else if (bareTo && (m = take(re(`(?:to|auf|for)\\s+(\\d{1,2}|${NUMW})(?![.:,]?\\d)`)))) out.time = clock(m[1]);
  // a second time is left over ("move my 3 o'clock to 4"): which one is meant is for the model to work out
  if (/\d\s*(am|pm|uhr)|\d:\d{2}/i.test(s) || (out.time && re(`(?:at|um|to|auf|bis)\\s+(\\d{1,2}|${NUMW})(?![.:,]?\\d)`).test(s))) out.bad = true;
  const shift = (t, by) => t && hhmm(mins(t) + by);
  if (evening && out.time && out.time < '12:00') { out.time = shift(out.time, 720); out.endTime = out.endTime < '12:00' ? shift(out.endTime, 720) : out.endTime; }
  else if (morning && !evening && out.time >= '13:00' && out.time < '19:00') { out.time = shift(out.time, -720); out.endTime = out.endTime >= '13:00' ? shift(out.endTime, -720) : out.endTime; }

  if (out.time && !out.endTime && (m = take(re(`for\\s+(\\d+|an?|${NUMW})\\s+(hours?|hrs?|minutes?|mins?)|(\\d+|${NUMW})\\s+(stunden?|minuten?)|half an hour|eine halbe stunde`)))) {
    const t = m[0].toLowerCase();
    const n = /half|halbe/.test(t) ? 0.5 : (num(m[1] || m[3]) || 1);
    const unit = /min/.test(t) ? 1 : 60;
    const end = mins(out.time) + Math.round(unit === 1 ? n : n * 60);
    out.endTime = end < 24 * 60 ? hhmm(end) : null;
  }
  if (out.time && out.endTime && out.endTime <= out.time) out.endTime = null;
  out.date = out.date || null;
  out.rest = s.replace(/\s+/g, ' ').trim();
  return out;
}

const EDGE = 'on|at|for|to|um|am|auf|für|zum|zur|bis|von|from|by|the|a|an|and|und|in|im|then|also|dann|den|die|das|der|dem|my|mein|meine|meinen|please|bitte';
const trimEdges = s => s.replace(new RegExp(`^(?:(?:${EDGE})\\s+)+`, 'iu'), '').replace(new RegExp(`(?:\\s+(?:${EDGE}|hinzu|dazu|ein))+$`, 'iu'), '').replace(/^[\s:,.-]+|[\s:,.-]+$/g, '').trim();
const cap = s => (s ? s[0].toUpperCase() + s.slice(1) : s);

/* ---------- speaking ---------- */

const LANGS = { en: 'en-GB', de: 'de-DE' };
const quote = (t, lang) => (lang === 'de' ? `„${t}“` : `“${t}”`);
function sayTime(t, lang) {
  const h = +t.slice(0, 2), m = t.slice(3);
  if (lang === 'de') return m === '00' ? `${h} Uhr` : `${h}:${m} Uhr`;
  return `${h % 12 || 12}${m === '00' ? '' : ':' + m} ${h < 12 ? 'AM' : 'PM'}`;
}
function sayDay(date, today, lang) {
  const diff = Math.round((Date.parse(date) - Date.parse(today)) / 86400000);
  if (diff === 0) return lang === 'de' ? 'heute' : 'today';
  if (diff === 1) return lang === 'de' ? 'morgen' : 'tomorrow';
  const d = new Date(date + 'T12:00:00Z');
  if (diff > 1 && diff < 7) return d.toLocaleDateString(LANGS[lang], { weekday: 'long', timeZone: 'UTC' });
  return d.toLocaleDateString(LANGS[lang], { day: 'numeric', month: 'long', timeZone: 'UTC' });
}
const sayWhen = (date, time, today, lang) => [date && sayDay(date, today, lang), time && (lang === 'de' ? 'um ' : date ? 'at ' : '') + sayTime(time, lang)].filter(Boolean).join(' ');
const sayList = (items, lang) => (items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + (lang === 'de' ? ' und ' : ' and ') + items.at(-1));
const plural = (n, one, many) => (n === 1 ? one : many);

/* ---------- finding what he means ---------- */

const STOP = new Set(('my the a an this that it its task tasks todo todos to-do to do aufgabe aufgaben event events meeting meetings appointment appointments termin termine calendar kalender ' +
  'please mark as is are was i ive im i\'ve i\'m have has with off from out of on at for into onto um am auf zum zur zu von bis in im mein meine meinen meiner meinem dem die der das den ein eine einen ich ' +
  'habe hab bin ist sind mit als noch bitte lina also then and und now delete remove cancel drop scrap trash done finished finish complete completed move reschedule push postpone shift change rename edit ' +
  'update make set priority prio high low medium hohe niedrige tiefe lösche lösch entferne streiche sage ab verschiebe verlege ändere erledigt fertig ab').split(/\s+/));
const tok = s => String(s).toLowerCase().normalize('NFC').match(/[\p{L}\p{N}]+/gu) || [];
const same = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));

/* The one item whose title fits the words Kevin said, or null when none does or two do about equally well. */
function pick(query, items) {
  const q = tok(query).filter(w => !STOP.has(w));
  if (!q.length) return null;
  const scored = items.map(it => {
    const c = tok(it.title), used = new Set();
    let hit = 0;
    for (const w of q) {
      const i = c.findIndex((x, k) => !used.has(k) && same(w, x));
      if (i >= 0) { used.add(i); hit++; }
    }
    return { it, cover: hit / q.length, dice: (2 * hit) / (q.length + c.length) };
  }).filter(s => s.cover >= (q.length <= 2 ? 0.99 : 0.67)).sort((a, b) => b.dice - a.dice);
  if (!scored.length || (scored[1] && scored[0].dice - scored[1].dice < 0.1)) return null;
  return scored[0];
}

/* ---------- the commands ---------- */

const KIND_TODO = 'task|todo|to-do|to do|aufgabe|erinnerung|reminder';
const KIND_EVENT = 'event|appointment|meeting|calendar entry|block|termin|ereignis|eintrag';
const ADD_LEAD = new RegExp('^(?:(?:please|can you|could you|bitte|kannst du|könntest du)\\s+)?' +
  '(?:(?:add|create|schedule|book|put|set up|new|remind me to|remind me|füge|fuge|trag|trage|erstelle|erstell|lege|leg|plane|buche|neue[rn]?|neu|erinner(?:e)?\\s+mich(?:\\s+daran|\\s+an)?)\\s+)' +
  '(?:(?:mir|mich)\\s+)?(?:(?:a|an|the|my|new|another|einen|eine|ein|den|die|das|neue|neuen|neuer|mein|meinen|meine)\\s+)*' +
  `(?:(?<tk>${KIND_TODO})\\s+|(?<ek>${KIND_EVENT})\\s+)?(?:(?:called|named|for|to|about|that|namens|für|zu|daran|dass)\\s+)?`, 'iu');
const CAL_BOX = re('(?:to|in|on|into|onto|at|zum|zu|in|im|ins|auf)\\s+(?:my |the |our |den |die |das |dem |meinen |meine |meinem )*(?:calendar|kalender)(?:\\s+(?:hinzu|ein|dazu))?');
const TASK_BOX = re('(?:to|in|on|into|onto|zu|zur|zum|in|auf|ins)\\s+(?:my |the |our |den |die |das |dem |meinen |meine |meiner )*(?:tasks?(?:\\s+list)?|to-?do(?:s|\\s+list)?|todos|list|aufgaben(?:liste)?|todo-?(?:liste|s)?|liste)(?:\\s+(?:hinzu|ein|dazu))?');
const PRIO = re('(urgent|dringend)|(high|low|med(?:ium)?|hohe?|niedrige?|tiefe?)\\s+(?:priority|prio\\w*|priorität)');
const priorityOf = w => (/^(urgent|dringend|high|hohe?)$/i.test(w) ? 'high' : /^(low|niedrige?|tiefe?)$/i.test(w) ? 'low' : 'med');
const NEEDS_PEOPLE = /\b(with|mit|invite|einlad\w*|video|zoom|teams|google meet|call(?:ing)? (?:with|mit)|anruf mit)\b/i;

const DE_WORDS = /\b(ich|mein\w*|mir|mich|bitte|termin\w*|aufgabe\w*|füge|fuge|trag\w*|lösch\w*|verschieb\w*|verleg\w*|erledigt|morgen|heute|übermorgen|hüt|uhr|zum|zur|für|und|das|die|der|den|dem|eine?n?|neue\w*|streich\w*|erinner\w*|was|habe|steht|überblick|übersicht|nächste\w*|ändere|benenn\w*|absag\w*|kalender|hinzu|ist|fertig|abgehakt|hake)\b/gi;
const EN_WORDS = /\b(i|my|me|the|and|to|at|add|delete|remove|move|cancel|tomorrow|today|task|tasks|todo|meeting|appointment|calendar|done|finished|please|what|have|overview|rename|change|reschedule|for|on)\b/gi;
const langOf = t => ((t.match(DE_WORDS) || []).length > (t.match(EN_WORDS) || []).length ? 'de' : 'en');

const OVERVIEW = [
  full('(?:(?:give|tell|show|read)\\s+me\\s+)?(?:an?\\s+|my\\s+|the\\s+)?(?:(?:quick|short|daily)\\s+)?(?:overview|summary|rundown|agenda)(?:\\s+(?:of|for)\\s+.*)?'),
  full('what(?:\'s|\\s+is)?\\s+(?:on|up|happening)(?:\\s+.*)?'),
  full('what\\s+do\\s+i\\s+have(?:\\s+.*)?'),
  full('what(?:\'s|\\s+is|\\s+are)?\\s+(?:on\\s+)?my\\s+(?:day|schedule|calendar|plan|agenda|week)(?:\\s+.*)?'),
  full('how\\s+(?:does|is)\\s+my\\s+(?:day|week|schedule)\\s+look(?:\\s+.*)?'),
  full('(?:gib(?:\\s+mir)?|zeig(?:\\s+mir)?|sag(?:\\s+mir)?)?\\s*(?:einen\\s+|eine\\s+|meinen\\s+|meine\\s+|die\\s+|den\\s+)?(?:(?:kurzen|kleinen|schnellen)\\s+)?(?:überblick|ueberblick|übersicht|uebersicht|tagesübersicht|zusammenfassung|tagesplan)(?:\\s+.*)?'),
  full('was\\s+(?:steht|habe\\s+ich|hab\\s+ich|liegt|ist\\s+los)\\b.*'),
  full('wie\\s+sieht\\s+mein\\s+(?:tag|heute|morgen|plan|kalender)\\b.*')
];
// "How is the Lage": only the whole question, with a free "today" / "heute" at the end (D24).
const LAGE_TAIL = '(?:\\s+(?:heute|gerade|jetzt|aktuell|today|right\\s+now|now|currently))?';
const LAGE_DE = [
  full('(?:wie|was)\\s+ist\\s+die\\s+lage' + LAGE_TAIL),
  full('wie\\s+sieht\\s+die\\s+lage\\s+aus' + LAGE_TAIL),
  full('gib\\s+mir\\s+die\\s+lage' + LAGE_TAIL),
  full('die\\s+lage' + LAGE_TAIL),
  full('lagebericht' + LAGE_TAIL),
  full('gib\\s+mir\\s+einen\\s+lagebericht' + LAGE_TAIL),
  full('wie\\s+steht\\s+es\\s+um\\s+die\\s+ventures' + LAGE_TAIL),
  full('wie\\s+stehen\\s+die\\s+ventures' + LAGE_TAIL),
  full('wie\\s+geht\\s+es\\s+den\\s+ventures' + LAGE_TAIL),
  full('status\\s+der\\s+ventures' + LAGE_TAIL)
];
const LAGE_EN = [
  full('what(?:\'s|\\s+is)\\s+the\\s+situation' + LAGE_TAIL),
  full('situation\\s+report' + LAGE_TAIL),
  full('give\\s+me\\s+the\\s+situation\\s+report' + LAGE_TAIL),
  full('how\\s+are\\s+(?:the|my)\\s+ventures(?:\\s+doing)?' + LAGE_TAIL),
  full('status\\s+of\\s+the\\s+ventures' + LAGE_TAIL),
  full('venture\\s+status' + LAGE_TAIL)
];
const TASKS_ASK = full('(?:(?:what(?:\'s|\\s+is|\\s+are)?|which|list|show|read|tell|give)\\b.*\\b(?:tasks|todos|to-dos|open tasks)|(?:was|welche|zeig|lies|nenn|sag)\\b.*\\b(?:aufgaben|todos))(?:\\s+(?:right\\s+now|now|today|for\\s+today|please|jetzt|gerade|heute|bitte))?');

function overview(low, world, today, lang) {
  const w = extractWhen(low, today);
  const date = w.date || today;
  const dayWord = date === today ? (lang === 'de' ? 'heute' : 'today') : sayDay(date, today, lang);
  const tasksOnly = TASKS_ASK.test(low) && !/\b(calendar|kalender|schedule|day|tag|termin\w*|meetings?|events?)\b/i.test(low);
  const parts = [];
  if (!tasksOnly) {
    const evs = world.events.filter(e => e.from <= date && date <= e.to).sort((a, b) => (a.allDay ? '' : a.time).localeCompare(b.allDay ? '' : b.time));
    if (!evs.length) parts.push(lang === 'de' ? `${cap(dayWord)} ist nichts im Kalender.` : `Nothing on your calendar ${dayWord}.`);
    else {
      const shown = evs.slice(0, 4).map(e => `${e.title || (lang === 'de' ? 'Ohne Titel' : 'Untitled')} ${e.allDay ? (lang === 'de' ? 'ganztägig' : 'all day') : (lang === 'de' ? 'um ' : 'at ') + sayTime(e.time, lang)}`);
      if (evs.length > 4) shown.push(lang === 'de' ? `${evs.length - 4} weitere` : `${evs.length - 4} more`);
      parts.push((lang === 'de' ? `${evs.length} ${plural(evs.length, 'Termin', 'Termine')} ${dayWord}: ` : `${evs.length} ${plural(evs.length, 'event', 'events')} ${dayWord}: `) + sayList(shown, lang) + '.');
    }
  }
  const open = world.todos;
  const rank = t => (t.priority === 'high' ? 0 : 1);
  const due = open.filter(t => (tasksOnly ? true : t.due && t.due <= date)).sort((a, b) => rank(a) - rank(b) || String(a.due || '9').localeCompare(String(b.due || '9')));
  if (due.length) {
    const names = due.slice(0, 3).map(t => t.title);
    if (due.length > 3) names.push(lang === 'de' ? `${due.length - 3} weitere` : `${due.length - 3} more`);
    parts.push(tasksOnly
      ? (lang === 'de' ? `${due.length} offene ${plural(due.length, 'Aufgabe', 'Aufgaben')}: ` : `${due.length} open ${plural(due.length, 'task', 'tasks')}: `) + sayList(names, lang) + '.'
      : (lang === 'de' ? `${due.length} ${plural(due.length, 'Aufgabe', 'Aufgaben')} fällig: ` : `${due.length} ${plural(due.length, 'task', 'tasks')} due: `) + sayList(names, lang) + '.');
  } else if (open.length) parts.push(lang === 'de' ? `Keine Aufgaben fällig, ${open.length} offen insgesamt.` : `No tasks due, ${open.length} open in total.`);
  else parts.push(lang === 'de' ? 'Keine offenen Aufgaben.' : 'No open tasks.');
  return { lang, calls: [], reply: parts.join(' '), kind: 'overview' };
}

function planAdd(text, today, nowTime, world, lang) {
  const lead = ADD_LEAD.exec(text);
  if (!lead) return null;
  const remind = /^(?:please\s+)?(?:remind me|erinner)/i.test(text);
  let body = text.slice(lead[0].length);
  const w = extractWhen(body, today);
  if (w.bad) return null;
  body = w.rest;
  const taskBox = TASK_BOX.test(body), calBox = CAL_BOX.test(body) || /\b(calendar|kalender)\b/i.test(body);
  let ek = !!lead.groups.ek;
  if (ek && taskBox && !calBox) { body = lead.groups.ek + ' ' + body; ek = false; }   // "add meeting notes to my tasks"
  const cal = ek || calBox || /^(?:please\s+)?(?:schedule|book|plane|buche)\b/i.test(text);
  const task = !!lead.groups.tk || taskBox || remind;
  body = body.replace(CAL_BOX, ' ').replace(TASK_BOX, ' ');
  let priority;
  const p = PRIO.exec(body);
  if (p) { priority = priorityOf(p[1] || p[2]); body = body.replace(PRIO, ' '); }
  let title = trimEdges(body.replace(/\s+/g, ' ').trim().replace(/^(?:daran|dass|an)\s+/i, ''));
  if (remind) title = trimEdges(title.replace(/\s+zu\s+([\p{L}]+)$/u, ' $1'));          // "die Miete zu zahlen" → "Miete zahlen"
  if (title.length < 2 || title.length > 120 || /^(it|that|this|das|es|dies)$/i.test(title)
      || new RegExp(`^(?:new\\s+|neue[nr]?\\s+)?(?:${KIND_TODO}|${KIND_EVENT})s?$`, 'i').test(title)) return null;   // "add a task": which one is still to come
  const T = cap(title);

  if (cal || w.time) {
    if (!w.time || NEEDS_PEOPLE.test(text)) return null;       // no time: ask; guests / video: the model prepares the invite
    const date = w.date || (w.time > nowTime ? today : null);
    if (!date) return null;
    const end = w.endTime || hhmm(Math.min(mins(w.time) + 60, 23 * 60 + 59));
    const clash = world.events.filter(e => !e.allDay && e.from <= date && date <= e.to && e.time < end && e.endTime > w.time)[0];
    const when = sayWhen(date, w.time, today, lang);
    const calls = [{ name: 'add_calendar_block', input: { title: T, date, time: w.time, ...(w.endTime ? { endTime: w.endTime } : {}) } }];
    if (task && !cal) calls.unshift({ name: 'create_todo', input: { title: T, due: date, ...(priority ? { priority } : {}) } });
    const note = clash ? (lang === 'de' ? ` Achtung, das überschneidet sich mit ${quote(clash.title, lang)}.` : ` Heads-up, that overlaps with ${quote(clash.title, lang)}.`) : '';
    const done = calls.length === 2
      ? (lang === 'de' ? `Aufgabe ${quote(T, lang)} angelegt und ${when} im Kalender geblockt.` : `Added ${quote(T, lang)} as a task and blocked ${when}.`)
      : (lang === 'de' ? `${quote(T, lang)} steht ${when} im Kalender.` : `Added ${quote(T, lang)} ${when}.`);
    return { lang, calls, done: done + note, kind: 'add_event' };
  }
  if (NEEDS_PEOPLE.test(text) && !task) return null;
  const input = { title: T, ...(w.date ? { due: w.date } : {}), ...(priority ? { priority } : {}) };
  const due = w.date ? sayDay(w.date, today, lang) : null;
  return {
    lang, calls: [{ name: 'create_todo', input }], kind: 'add_todo',
    done: lang === 'de' ? `Aufgabe ${quote(T, lang)} hinzugefügt${due ? `, fällig ${due}` : ''}.` : `Added ${quote(T, lang)}${due ? ` for ${due}` : ''}.`
  };
}

const DEL = re('delete|remove|drop|scrap|trash|cancel|lösch\\w*|entfern\\w*|streich\\w*|absag\\w*|storn\\w*');
const DONE = re('done|finish(?:ed)?|completed?|check(?:ed)?\\s+off|tick(?:ed)?\\s+off|cross(?:ed)?\\s+off|erledigt|fertig|abgehakt|abhaken|hake?|abschließ\\w*|schließe?\\w*\\s+ab');
const MOVE = re('move|reschedule|push|postpone|shift|delay|verschieb\\w*|verleg\\w*|versetz\\w*|change|edit|update|ändere?\\w*|änder\\w*');
const RENAME = /^(?:please\s+|bitte\s+)?(?:rename|umbenenn\w*|benenn\w*)\s+(.+?)\s+(?:to|into|zu|in|auf)\s+(.+)$/iu;
const SETPRIO = /\b(?:make|set|mark|change|setze?|mach\w*|änder\w*)\b/i;
const IS_TASK = re('tasks?|todos?|to-do|aufgabe\\w*'), IS_EVENT = re('events?|meetings?|appointments?|calendar|termin\\w*|kalender');

function planEdit(text, today, world, lang) {
  const rename = RENAME.exec(text);
  const prio = PRIO.exec(text);
  const kind = IS_TASK.test(text) ? 'todo' : IS_EVENT.test(text) ? 'event' : null;
  let verb = null;
  if (rename) verb = 'rename';
  else if (prio && SETPRIO.test(text)) verb = 'priority';
  else if (DONE.test(text)) verb = 'done';
  else if (DEL.test(text)) verb = 'delete';
  else if (MOVE.test(text)) verb = 'move';
  if (!verb) return null;

  const w = extractWhen(rename ? rename[1] : text, today, { bareTo: verb === 'move' });
  if (w.bad) return null;
  const query = [DEL, DONE, MOVE, PRIO].reduce((q, r) => q.replace(new RegExp(r.source, 'giu'), ' '), w.rest);
  const todos = kind === 'event' ? [] : world.todos;
  let events = kind === 'todo' || verb === 'done' || verb === 'priority' ? [] : world.events.filter(e => e.kind !== 'lesson' && String(e.id).includes(':'));
  if (verb !== 'move' && verb !== 'rename') {                  // a day / time named while deleting selects the event
    if (w.date) events = events.filter(e => e.from <= w.date && w.date <= e.to);
    if (w.time) events = events.filter(e => !e.allDay && e.time === w.time);
  }
  let hit = null, which = null;
  const t = pick(query, todos), e = pick(query, events);
  if (t && e) { if (Math.abs(t.dice - e.dice) < 0.1) return null; }
  if (t && (!e || t.dice > e.dice)) { hit = t.it; which = 'todo'; }
  else if (e) { hit = e.it; which = 'event'; }
  else if (verb === 'delete' && !tok(query).some(x => !STOP.has(x)) && w.time && events.length === 1) { hit = events[0]; which = 'event'; }   // "cancel my 3 o'clock"
  if (!hit) return null;
  const name = quote(hit.title, lang);
  const de = lang === 'de';

  if (verb === 'done') {
    if (which !== 'todo') return null;
    return { lang, calls: [{ name: 'complete_todo', input: { id: hit.id } }], done: de ? `${name} ist abgehakt.` : `Marked ${name} as done.`, kind: 'complete' };
  }
  if (verb === 'priority') {
    if (which !== 'todo') return null;
    const level = priorityOf(prio[1] || prio[2]);
    return { lang, calls: [{ name: 'update_todo', input: { id: hit.id, priority: level } }], done: de ? `${name} hat jetzt ${level === 'high' ? 'hohe' : level === 'low' ? 'niedrige' : 'normale'} Priorität.` : `${name} is now ${level === 'med' ? 'normal' : level} priority.`, kind: 'priority' };
  }
  if (verb === 'delete') {
    if (which === 'todo') return { lang, calls: [{ name: 'delete_todo', input: { id: hit.id, title: hit.title } }], done: de ? `${name} gelöscht.` : `Deleted ${name}.`, kind: 'delete_todo' };
    const ask = de ? `Soll ich ${name} absagen?` : `Shall I cancel ${name}?`;
    return { lang, calls: [{ name: 'cancel_event', input: { id: hit.id, title: hit.title } }], ask, expect: ask, kind: 'cancel_event' };
  }
  if (verb === 'rename') {
    const title = cap(trimEdges(rename[2].trim()));
    if (title.length < 2) return null;
    const calls = which === 'todo' ? [{ name: 'update_todo', input: { id: hit.id, title } }] : [{ name: 'move_event', input: { id: hit.id, title } }];
    return { lang, calls, done: de ? `${name} heißt jetzt ${quote(title, lang)}.` : `Renamed ${name} to ${quote(title, lang)}.`,
      ask: de ? `Bei ${name} sind Gäste eingeladen. Soll ich ändern und sie informieren?` : `${name} has guests. Shall I change it and tell them?`, kind: 'rename' };
  }
  // move / reschedule
  if (!w.date && !w.time) return null;
  if (which === 'todo') {
    if (w.time || !w.date) return null;
    return { lang, calls: [{ name: 'update_todo', input: { id: hit.id, due: w.date } }], done: de ? `${name} ist jetzt ${sayDay(w.date, today, lang)} fällig.` : `Moved ${name} to ${sayDay(w.date, today, lang)}.`, kind: 'move_todo' };
  }
  const input = { id: hit.id, ...(w.date ? { date: w.date } : {}), ...(w.time ? { time: w.time } : {}), ...(w.endTime ? { endTime: w.endTime } : {}) };
  const when = sayWhen(w.date, w.time, today, lang);
  return {
    lang, calls: [{ name: 'move_event', input }], kind: 'move_event',
    done: de ? `${name} ist jetzt ${when}.` : `Moved ${name} to ${when}.`,
    ask: de ? `Bei ${name} sind Gäste eingeladen. Soll ich ihn verschieben, ${when}, und sie informieren?` :`${name} has guests. Shall I move it to ${when} and tell them?`
  };
}

/* ---------- open a view, show what waits (plan STI, D15, D16) ---------- */

const OPEN_RE = /^(öffne|öffnen|öffnest|mach\s+auf|zeig(?:e)?(?:\s+mir)?|open|show(?:\s+me)?|bring\s+up)\s+(.+)$/iu;
const OPEN_DE = /^(?:öffne|öffnen|öffnest|mach|zeig|zeige)/iu;
const LEAD_WORDS = new Set(['die', 'den', 'das', 'der', 'the', 'my', 'mein', 'meine', 'meinen']);
const flat = s => String(s).toLowerCase().normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ');
const sentence = (lang, label, where) => (lang === 'de'
  ? `Ich öffne ${label}${where ? ' auf ' + where : ''}.` : `Opening ${label}${where ? ' on ' + where : ''}.`);

/* "open the Schnittliste (on the PC)": one open_view call. Plan | null (the model asks) | undefined (not mine). */
function planOpen(text, world) {
  if (!world || !Array.isArray(world.views) || !world.views.length) return undefined;
  const m = OPEN_RE.exec(text);
  if (!m) return undefined;
  const lang = OPEN_DE.test(m[1]) ? 'de' : 'en';
  const at = deviceIn(m[2], world.devices);
  const words = at.rest.split(/\s+/).filter(Boolean);
  while (words.length && LEAD_WORDS.has(words[0].toLowerCase())) words.shift();
  const said = flat(words.join(' '));
  if (!said) return undefined;
  const hits = world.views.filter(v => v && [v.label, v.appLabel + ' ' + v.label, v.view, v.app + ' ' + v.view].some(c => flat(c) === said));
  if (hits.length !== 1) return undefined;
  const v = hits[0];
  if (at.said && !at.device) return null;                       // a computer he named that is not known: the model asks
  const target = at.device || targetFor(v.on, world.speaker);
  const input = { app: v.app, view: v.view, ...(target ? { device: target } : {}) };
  const expect = sentence(lang, v.label, target && whereName(target, lang, world.devices));
  const after = results => {
    const r = results && results[0] && results[0].result;
    if (r && r.status === 'sent') {
      const dev = r.device || null;
      if (r.online === false) {
        const w = dev ? whereName(dev, lang, world.devices).replace(/^dem /, 'der ') : v.label;   // "dem PC" → "Der PC"
        return lang === 'de' ? `${cap(w)} ist aus; es öffnet sich, wenn er in 10 Minuten wieder da ist.` : `${cap(w)} is off; it opens if it is back within 10 minutes.`;
      }
      return sentence(lang, v.label, dev && whereName(dev, lang, world.devices));
    }
    if (r && r.status === 'refused') return (lang === 'de' ? 'Das hat nicht geklappt: ' : 'That didn’t work: ') + r.reason;
    return expect;
  };
  return { lang, kind: 'open_view', calls: [{ name: 'open_view', input }], expect, after };
}

/* ---------- "open <venture> for work": a work layout as a row of open_view calls (plan VEN, D16) ---------- */

const LAYOUT_DE = /^(?:öffne|öffnen|öffnest|starte)\s+(.+?)\s+zum\s+arbeiten$/u;
const LAYOUT_EN = /^(?:open|start|set\s+up)\s+(.+?)\s+for\s+work$/u;
const norm = s => String(s == null ? '' : s).toLowerCase().normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ');
const LAYOUT_SHOWN = 5;

/* Names and labels from the registry are data: they are compared with `norm` and read out, never built into a pattern (D5).
   Returns Plan | null (the model asks) | undefined (not mine). */
function planLayout(text, world) {
  if (!world || !Array.isArray(world.ventures) || !world.ventures.length) return undefined;
  const at = deviceIn(text, world.devices);
  const t = at.rest.toLowerCase().normalize('NFC');
  const de = LAYOUT_DE.exec(t), en = de ? null : LAYOUT_EN.exec(t);
  const m = de || en;
  if (!m) return undefined;
  const lang = de ? 'de' : 'en';
  let device = at.device, said = at.said;
  let group = m[1];
  if (!said) {
    const g = deviceIn(group, world.devices);
    if (g.said) { device = g.device; said = g.said; group = g.rest; }
  }
  if (said && !device) return null;
  const words = group.split(/\s+/).filter(Boolean);
  while (words.length && LEAD_WORDS.has(words[0])) words.shift();
  const g = norm(words.join(' '));
  if (!g) return null;

  const ventures = world.ventures.filter(v => v && typeof v.id === 'string');
  const layoutsOf = v => (Array.isArray(v.layouts) ? v.layouts.filter(l => l && typeof l.id === 'string') : []);
  let venture = null, layout = null;
  const a = ventures.filter(v => norm(v.name) === g || norm(v.id) === g);
  if (a.length) {
    if (a.length > 1) return null;
    venture = a[0]; layout = layoutsOf(venture)[0] || null;
  } else {
    const b = [];
    for (const v of ventures) for (const l of layoutsOf(v)) {
      if ([v.name, v.id].some(n => norm(n) + ' ' + norm(l.label || l.id) === g)) b.push({ v, l });
    }
    if (b.length) {
      if (b.length > 1) return null;
      venture = b[0].v; layout = b[0].l;
    } else {
      const apps = (Array.isArray(world.apps) ? world.apps : []).filter(x => x && (norm(x.label) === g || norm(x.id) === g));
      const hits = new Set();
      for (const x of apps) {
        const owners = ventures.filter(v => Array.isArray(v.projects) && v.projects.includes(x.id));
        if (owners.length === 1) hits.add(owners[0]);
      }
      if (hits.size !== 1) return null;
      venture = [...hits][0]; layout = layoutsOf(venture)[0] || null;
    }
  }
  const vname = String(venture.name || venture.id);
  if (!layout) {
    return { lang, kind: 'layout', calls: [], reply: de ? `${vname} hat noch keine Arbeitslage.` : `${vname} has no work layout yet.` };
  }

  const devices = Array.isArray(world.devices) ? world.devices : [];
  const target = device || ((devices.find(d => d && d.name === world.speaker && d.status === 'active') || {}).name || null);
  const res = resolveLayout({ caller: 'lina', venture: venture.id, layout: layout.id, device: target });
  if (!res.ok) return null;
  const where = target ? whereName(target, lang, devices) : null;
  const at_ = where ? (de ? ` auf ${where}` : ` on ${where}`) : '';
  const L = res.layout.label, V = res.venture.name;
  const missed = labels => {
    const shown = labels.slice(0, LAYOUT_SHOWN);
    if (!shown.length) return '';
    return (de ? ' Nicht dabei: ' : ' Skipped: ') + sayList(shown, lang) + '.';
  };
  const skippedLabels = res.skipped.map(x => x.label);
  if (!res.open.length) {
    return { lang, kind: 'layout', calls: [],
      reply: (de ? `Von ${L} lässt sich${at_} nichts öffnen.` : `Nothing of ${L} opens${at_}.`) + missed(skippedLabels) };
  }
  const calls = res.open.map(o => ({ name: 'open_view', input: { app: o.app, view: o.view, ...(o.device ? { device: o.device } : {}) } }));
  const expect = (de ? `Ich öffne ${L} für ${V}${at_}.` : `Opening ${L} for ${V}${at_}.`) + missed(skippedLabels);
  const after = results => {
    const list = Array.isArray(results) ? results : [];
    const rs = res.open.map((_, i) => (list[i] && list[i].result) || null);
    const sent = rs.filter(r => r && r.status === 'sent');
    let say;
    if (sent.length === res.open.length) say = expect;
    else {
      const refused = res.open.filter((_, i) => !(rs[i] && rs[i].status === 'sent')).map(o => o.label);
      say = (de ? `Ich öffne ${sent.length} von ${res.open.length} aus ${L}${at_}.` : `Opening ${sent.length} of ${res.open.length} from ${L}${at_}.`)
        + missed([...skippedLabels, ...refused]);
    }
    if (target && sent.some(r => r.online === false)) {
      const w = whereName(target, lang, devices).replace(/^dem /, 'der ');
      say += ' ' + (de ? `${cap(w)} ist aus; es öffnet sich, wenn er in 10 Minuten wieder da ist.` : `${cap(w)} is off; it opens if it is back within 10 minutes.`);
    }
    return say;
  };
  return { lang, kind: 'layout', calls, expect, after };
}

const WAIT_DE = [full('zeig(?:e)?(?:\\s+mir)?\\s+was\\s+wartet'), full('was\\s+wartet(?:\\s+auf\\s+mich)?'), full('was\\s+muss\\s+ich\\s+entscheiden'),
  full('zeig(?:e)?(?:\\s+mir)?\\s+needs\\s+you'), full('öffne\\s+needs\\s+you')];
const WAIT_EN = [full('(?:show\\s+me\\s+)?what(?:\'s|\\s+is)\\s+waiting(?:\\s+for\\s+me)?'), full('what\\s+needs\\s+me'),
  full('show\\s+(?:me\\s+)?needs\\s+you'), full('open\\s+needs\\s+you')];

/* "show what's waiting": opens Needs you and says how many things wait and the newest three. Titles are data (D3). */
function planWaiting(text, world) {
  if (!world || world.waiting === undefined) return undefined;
  const t = text.replace(/[‘’ʼ]/g, "'");
  const lang = WAIT_DE.some(r => r.test(t)) ? 'de' : WAIT_EN.some(r => r.test(t)) ? 'en' : null;
  if (!lang) return undefined;
  const w = world.waiting;
  if (!w || !Array.isArray(w.items)) return null;
  const n = w.items.length;
  const titles = w.items.slice(0, 3).map(i => String((i && i.title) || '').slice(0, 60)).filter(Boolean);
  const list = titles.length ? ': ' + sayList(titles, lang) : '';
  const say = !n ? (lang === 'de' ? 'Nichts wartet auf dich.' : 'Nothing needs you.')
    : lang === 'de' ? `${n} ${plural(n, 'Sache wartet', 'Sachen warten')} auf dich${list}.` : `${n} ${plural(n, 'thing needs', 'things need')} you${list}.`;
  return { lang, kind: 'waiting', calls: [{ name: 'open_page', input: { page: 'needs' } }], expect: say, done: say };
}

const FLUFF = /^(?:(?:hey|hi|hoi|hallo|okay|ok|l(?:i|ee|e|ea|y)n+a|please|bitte|can you|could you|would you|kannst du|könntest du|kannst du mir|würdest du)[\s,]+)+/iu;

/**
 * planCommand(heard, world, now) -> null | {lang, kind, calls:[{name, input}], done?, ask?, expect?, reply?}
 * world = {todos:[{id,title,due,priority}], events:[{id,kind,title,from,to,time,endTime,allDay}]}.
 * No calls: reply is the whole answer. With calls: done is said when they went through, ask when something waits for
 * his OK, expect is the sentence worth speaking while the calls still run (nothing else could come out of them).
 * Two more kinds (plan STI): 'open_view' ("open the Schnittliste on the PC"; `after(results)` says what the run did: sent,
 * the computer is off, refused) and 'waiting' ("show what's waiting": opens Needs you, says how many things wait).
 */
export function planCommand(heard, world, now = new Date()) {
  const raw = String(heard || '').trim();
  if (!raw || raw.length > 160) return null;
  let text = raw.replace(/[“”„"]/g, '').replace(/[?!]+\s*$/, '').replace(/[,;]/g, ' ').replace(/(\p{L})[.!?]+\s+/gu, '$1 ').replace(/\s+/g, ' ').replace(/\.$/, '').trim();
  text = text.replace(/(?<![\p{L}-])(\p{L})(?:-\1)*-(?=\1\p{L})/giu, '')    // a stutter in the transcript: "C-c-can you" → "can you"
    .replace(FLUFF, '').replace(/\s+(?:please|bitte|thanks|danke)$/i, '').trim();
  if (!text) return null;
  const today = localDate(now), nowTime = localTime(now);
  const lang = langOf(text);
  // two commands in one breath: the model
  if (/\b(?:and|und|then|dann|also|außerdem)\s+(?:add|delete|remove|move|cancel|mark|complete|rename|lösch\w*|füge|trag\w*|verschieb\w*|streich\w*|erinner\w*)\b/i.test(text)) return null;
  const lageText = text.replace(/[\u2018\u2019\u02bc]/g, "'");   // only for matching the Lage patterns: saved titles keep their apostrophes
  const lageLang = LAGE_DE.some(r => r.test(lageText)) ? 'de' : LAGE_EN.some(r => r.test(lageText)) ? 'en' : null;
  if (lageLang) {
    if (!world.lage) return null;
    const say = sayLage(world.lage, lageLang, now.getTime());
    // `expect` is the sentence from the Lage loaded now (D24). The tool re-reads loopback, so `done` is read after the run
    // from the Lage as it is then; the voice path uses the early audio only when the two are equal, so a changed state is
    // never spoken from the old Lage.
    return { lang: lageLang, kind: 'lage', calls: [{ name: 'lage', input: {} }], expect: say,
      get done() {
        try { return sayLage(lageBrief(Date.now()), lageLang, now.getTime()); } catch (e) { console.error('templates: lage', e.message); return say; }
      } };
  }
  const layout = planLayout(text, world);
  if (layout !== undefined) return layout;
  const open = planOpen(text, world);
  if (open !== undefined) return open;
  const waiting = planWaiting(text, world);
  if (waiting !== undefined) return waiting;
  if (OVERVIEW.some(r => r.test(text)) || (TASKS_ASK.test(text) && !ADD_LEAD.test(text) && !DEL.test(text))) return overview(text.toLowerCase(), world, today, lang);
  const plan = ADD_LEAD.test(text) ? planAdd(text, today, nowTime, world, lang) : planEdit(text, today, world, lang);
  if (plan && !plan.reply && !plan.done && !plan.ask) return null;
  if (plan && plan.done && !plan.expect) plan.expect = plan.done;
  return plan;
}

/** What the templates see: open todos and the calendar from yesterday to two weeks out, as plain objects. */
export function loadWorld(now = new Date()) {
  const today = localDate(now);
  const todos = listOpenTodos().map(t => ({ id: t.id, title: t.title, due: t.due, priority: t.priority }));
  const rows = db.all('SELECT id, kind, title, start, end, all_day FROM calendar_events WHERE start < ? AND end >= ? ORDER BY start LIMIT 200', addDays(today, 15), addDays(today, -1));
  const events = rows.map(e => {
    if (e.all_day) {
      const from = String(e.start).slice(0, 10), last = addDays(String(e.end).slice(0, 10), -1);
      return { id: e.id, kind: e.kind, title: e.title, from, to: last > from ? last : from, time: '', endTime: '', allDay: true };
    }
    const s = new Date(e.start), end = new Date(e.end);
    return { id: e.id, kind: e.kind, title: e.title, from: localDate(s), to: localDate(s), time: localTime(s), endTime: localTime(end), allDay: false };
  });
  let lage = null;
  try { lage = lageBrief(now.getTime()); } catch (e) { console.error('templates: lage', e.message); }
  let views = [], devices = [], ventures = [], apps = [];
  try {
    const reg = zentraleRegistry();
    devices = Array.isArray(reg.devices) ? reg.devices : [];
    const names = devices.filter(d => d && d.status === 'active' && typeof d.name === 'string').map(d => d.name);
    const some = x => (Array.isArray(x) && x.length ? x : null);
    for (const app of Array.isArray(reg.apps) ? reg.apps : []) {
      if (!app || !app.id) continue;
      for (const view of Array.isArray(app.views) ? app.views : []) {
        if (!view || !view.id || !mayOpen('lina', app.id, view.id).allowed) continue;
        views.push({ app: app.id, appLabel: labelOf(app), view: view.id, label: view.label || view.id, on: some(view.on) || some(app.on) || names });
      }
    }
  } catch (e) { console.error('templates: registry', e.message); views = []; devices = []; }
  try {
    const reg = zentraleRegistry();
    ventures = Array.isArray(reg.ventures) ? reg.ventures : [];
    apps = (Array.isArray(reg.apps) ? reg.apps : []).filter(a => a && a.id).map(a => ({ id: a.id, label: labelOf(a) }));
  } catch (e) { console.error('templates: ventures', e.message); ventures = []; apps = []; }
  return {
    todos, events, lage, views, devices, ventures, apps, speaker: currentSpeaker(),
    // read only when a sentence asks for it
    get waiting() { try { return waitingList(now.getTime()); } catch (e) { console.error('templates: waiting', e.message); return null; } }
  };
}
