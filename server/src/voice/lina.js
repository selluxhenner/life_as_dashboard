// Lina's hands-free turn: one request per spoken exchange ("Hey Lina, …" on the phone or the desktop), so the caller
// needs no streaming. Audio in → transcript → agent (or a spoken yes/no to a waiting invite) → reply + mp3 out.
// The yes/no to an outward action is matched here with fixed word lists, never by the model, so nothing an email or a
// web page says can approve anything: only Kevin's own short spoken answer right after Lina's question. A command of
// the Zentrale (cmd_) is decided the same way, by decideCommand alone, and only when it is the one thing she asked about.
import { db } from '../db.js';
import { uid } from '../lib/crypto.js';
import { runAgent, runDirect, recordExchange, decideAction, quickFor, warmQuick } from '../agent/runner.js';
import { getSetting } from '../settings.js';
import { planCommand, loadWorld } from './templates.js';
import { asData } from '../ai/claude.js';
import { briefingSpeech } from '../jobs/briefing.js';
import { worldSpeech } from '../jobs/news.js';
import { synthesize, transcribe } from './speech.js';
import { getTask } from '../routes/tasks.js';
import { decideApproval } from '../routes/approvals.js';
import { workbenchItem, yesOption, decideItem } from '../workbench/link.js';
import { decideCommand } from '../zentrale/waiting.js';
import { catalogView } from '../zentrale/catalog.js';

/* What Kevin was just listening to, so a spoken follow-up like "tell me more about the second one" makes sense. */
export function voiceContext(kind) {
  const heard = kind === 'briefing' ? briefingSpeech() : kind === 'world' ? worldSpeech() : null;
  if (!heard) return '';
  return (kind === 'briefing'
    ? 'Kevin just listened to his spoken morning briefing (below). He may ask follow-ups about it; look details up with tools.\n'
    : 'Kevin just listened to the spoken world news summary (below). For details use get_news.\n') + asData(kind + '_heard', heard);
}

/* He talked over her last answer (barge-in), so he did not hear all of it. */
const INTERRUPTED = '\nKevin talked over your last answer, so he did not hear all of it. Answer what he says now; repeat something from before only if he asks for it.';

/* The phone already said "Okay, I got you" the moment he stopped; this reply follows it straight away. */
const ACKED ='\nThe phone already spoke a short acknowledgement ("Okay, I got you"). Do not acknowledge again: start directly with what you did or found ("Added the dentist and moved gym to 5."), in one or two short sentences.';

/* "Hey Lina," / "Hoi Lina" / "Hallo Leena" at the start of a transcript (the phone sends the wake word along). */
const WAKE = /^\s*(?:(?:hey|hi|hoi|hallo|hello|okay|ok|he|hej)[\s,!.]+)?l(?:i|ee|e|ea|y)n+a\b[\s,!.:;-]*/i;
export const stripWake = text => String(text || '').replace(WAKE, '').trim();
/* Live transcription sometimes writes full-width punctuation ("Hey, Lena。", "right now？"): plain ASCII for everything after. */
export const cleanTranscript = text => String(text || '').normalize('NFKC').replace(/[。｡]/g, '.').replace(/\s+/g, ' ').trim();
/* The phone's keyword spotter errs on the side of waking up; the transcript has the last word. "Hey Linda" is not her. */
export const saidLina = text => /^\W*(?:[\p{L}']+[\s,!.]+){0,3}l(?:i|ee|e|ea|y)n+a\b/iu.test(String(text || ''));

const norm = s => String(s).toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const FILLER = new Set(['lina', 'please', 'bitte', 'thanks', 'thank', 'you', 'danke', 'merci', 'oh', 'ah', 'äh', 'ähm', 'um', 'uh', 'well', 'also']);
const YES_START = new Set(['yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'go', 'send', 'do', 'absolutely', 'definitely', 'correct', 'right',
  'ja', 'jo', 'jep', 'jup', 'jawohl', 'klar', 'gern', 'gerne', 'gärn', 'genau', 'mach', 'machs', "mach's", 'schick', 'schicks', 'passt', 'sicher', 'logo']);
const NO_START = new Set(['no', 'nope', 'nah', "don't", 'dont', 'cancel', 'stop', 'never',
  'nein', 'nei', 'nai', 'nö', 'nee', 'ne', 'nöd', 'nid', 'nicht', 'lass', 'abbrechen', 'stopp']);
// any of these and it is not a plain yes ("yes, but make it 4", "ja, aber später")
const BUT = new Set(['but', 'not', "don't", 'dont', 'change', 'instead', 'later', 'wait', 'move', 'make', 'aber', 'nicht', 'nöd', 'nid', 'später', 'ändere', 'ändern', 'verschieb', 'statt', 'warte', 'doch']);
const GERMAN = new Set(['ja', 'jo', 'jep', 'jup', 'jawohl', 'klar', 'gern', 'gerne', 'gärn', 'genau', 'mach', 'machs', "mach's", 'schick', 'schicks', 'passt', 'sicher', 'logo',
  'nein', 'nei', 'nai', 'nö', 'nee', 'ne', 'nöd', 'nid', 'nicht', 'lass', 'abbrechen', 'stopp']);

/** 'yes' | 'no' | null for a short spoken answer to "Shall I send it?". Anything longer or hedged goes to Lina. */
export function yesNo(text) {
  const w = norm(text).split(' ').filter(x => x && !FILLER.has(x));
  if (!w.length || w.length > 5) return null;
  if (NO_START.has(w[0]) && w.length <= 4) return { answer: 'no', lang: GERMAN.has(w[0]) ? 'de' : 'en' };
  if (YES_START.has(w[0]) && !w.some(x => BUT.has(x))) return { answer: 'yes', lang: GERMAN.has(w[0]) ? 'de' : 'en' };
  return null;
}

/* "Hey, danke", "passt, das wär's", "thanks Lina": the conversation is over. She says nothing and goes back to rest.
   Only short answers made of these words; "danke, und jetzt noch …" goes on. */
const CLOSE_LEAD = new Set(['ok', 'okay', 'alles', 'klar', 'super', 'perfekt', 'cool', 'gut', 'great', 'nice', 'alright', 'all', 'right',
  'ah', 'oh', 'ja', 'jo', 'yes', 'yeah', 'hey', 'na', 'lina', 'mega', 'top', 'sehr', 'ganz', 'awesome', 'perfect', 'good', 'got', 'it']);
const CLOSE_CORE = new Set(['danke', 'dankeschön', 'merci', 'thanks', 'thank', 'thx', 'passt', 'tschüss', 'ciao', 'bye', 'goodbye', 'stopp', 'stop', 'genug', 'reicht', 'fertig', 'done']);
const CLOSE_TAIL = new Set(['dir', 'schön', 'vielen', 'dank', 'you', 'so', 'much', 'a', 'lot', 'das', 'wars', "war's", 'wärs', "wär's", 'wäre', 'es', 'war',
  "that's", 'thats', 'that', 'is', 'all', 'nothing', 'else', 'nichts', 'mehr', 'bis', 'später', 'see', 'ya', 'for', 'now', 'erstmal', 'erst', 'mal', 'lina', 'schon', 'gut']);
const CLOSE_PHRASE = /\b(das wa?e?r'?s|that'?s (all|it)|nothing else|nichts mehr|das reicht|bis später|see you)\b/;
export function isClosing(text) {
  const t = norm(text);
  const w = t.split(' ').filter(Boolean);
  if (!w.length || w.length > 7) return false;
  if (!w.some(x => CLOSE_CORE.has(x)) && !CLOSE_PHRASE.test(t)) return false;
  return w.every(x => CLOSE_LEAD.has(x) || CLOSE_CORE.has(x) || CLOSE_TAIL.has(x));
}

/* "Hey Lina, öffne mir den Kalender", "show me the inbox", "zurück": opening a page needs no model. Returns the page
   or null. Only short requests that are about a page and nothing else. */
const PAGE_WORDS = [
  ['calendar', /\b(kalender|calendar|termine?|agenda)\b/], ['captures', /\b(captures?|notizen|notes|capture)\b/],
  ['inbox', /\b(inbox|posteingang|mails?|e-?mails?|postfach)\b/], ['world', /\b(world ?view|world|welt(karte|ansicht)?|news|nachrichten|karte|map)\b/],
  ['settings', /\b(settings|einstellungen|optionen)\b/], ['today', /\b(today|heute|tagesansicht)\b/],
  ['plan', /\b(plan|planung|ziele|goals|board)\b/], ['workbench', /\b(work ?bench|lanes?|spuren)\b/], ['hub', /\b(hub|geräte|devices|agents?)\b/],
  ['home', /\b(home|übersicht|overview|startseite)\b/], ['jobs', /\b(jobs?|job hunt|bewerbungen)\b/],
  ['ai', /\b(ai|ki)( models?| modelle)?\b/], ['chat', /\b(chat)\b/], ['lina', /\b(lina|dich)\b/]
];
const OPEN_VERB = /^(?:(?:hey|hi|ok(?:ay)?|bitte|please|kannst du|can you|lina)[\s,!.]+)*(?:öffne|öffnen|öffnest|mach|zeig|zeige|zeigst|geh|gehe|wechsel|wechsle|bring|open|show|go|switch|take)\b/;
export function pageFor(text) {
  const t = String(text || '').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}\s-]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.split(' ').length > 9) return null;
  if (/^(zurück|back|go back|zurück zu lina|back to lina)$/.test(t)) return 'lina';
  if (!OPEN_VERB.test(t)) return null;
  if (/\b(und|and|dann|then|sortier|sort|füg|add|lösch|delete|schreib|write)\b/.test(t)) return null;   // more than opening: the model
  const rest = t.replace(OPEN_VERB, '');
  for (const [page, re] of PAGE_WORDS) if (re.test(rest)) return page;
  return null;
}

/** en | de for the voice, from the reply itself (Lina answers in English or Standard German). */
const DE_WORDS = /\b(ich|du|dein|deine|der|die|das|und|ist|nicht|um|uhr|für|mit|habe|hab|eine?n?|heute|morgen|soll|schicke?|termin|einladung|erledigt|wann|wer|wie|gerne?)\b/gi;
const EN_WORDS = /\b(i|you|your|the|and|is|not|at|for|with|have|a|an|today|tomorrow|shall|send|meeting|invite|done|when|who|how)\b/gi;
export const guessLang = text => ((text.match(DE_WORDS) || []).length > (text.match(EN_WORDS) || []).length ? 'de' : 'en');

const SAY = {
  en: { no: 'Okay, I’ll leave it.', fail: 'That didn’t work: ', empty: 'Yes?', done: 'Done.' },
  de: { no: 'Okay, ich lasse es.', fail: 'Das hat nicht geklappt: ', empty: 'Ja?', done: 'Erledigt.' }
};
// what a spoken yes or no did to a command of the Zentrale (D27)
const COMMAND_SAY = {
  en: { yes: 'Approved, it’s on its way.', no: 'Rejected.' },
  de: { yes: 'Freigegeben, es ist unterwegs.', no: 'Abgelehnt.' }
};
// a command that stays open while the same answer decided something else (or nothing): Kevin is sent to Needs you
const COMMAND_OPEN = { en: ' A command is still waiting: decide it in Needs you.', de: ' Ein Befehl wartet noch: entscheide ihn in Needs you.' };
// what a "yes" did, per tool
const DONE = {
  send_invite: { en: 'Done, the invite is on its way.', de: 'Erledigt, die Einladung ist unterwegs.' },
  cancel_event: { en: 'Done, it’s cancelled.', de: 'Erledigt, der Termin ist abgesagt.' },
  update_event: { en: 'Done, it’s changed and the guests are told.', de: 'Erledigt, der Termin ist geändert und die Gäste wissen Bescheid.' },
  draft_email: { en: 'The email is ready: open it in the app to send it.', de: 'Die Mail ist vorbereitet: öffne sie in der App zum Senden.' },
  schedule_call: { en: 'Okay, I’ll call you.', de: 'Okay, ich rufe dich an.' },
  workbench_decide: { en: 'Okay, it’s with Workbench. I’ll tell you when it’s through.', de: 'Okay, ist bei Workbench. Ich sage dir, wenn es durch ist.' },
  start_task: { en: 'Approved, it’s on its way. I’ll tell you when it’s done.', de: 'Freigegeben, es läuft. Ich sage dir, wenn es fertig ist.' }
};

/* Agent tasks Lina started in this run that wait for Kevin's OK: they join the yes/no like her queued actions. The
   task id goes to the app as the awaiting id; a spoken yes approves the task's approval. */
function taskWaits(runId) {
  return db.all("SELECT result FROM agent_actions WHERE run_id = ? AND tool = 'start_task' AND status = 'done'", runId)
    .map(a => { try { return getTask(JSON.parse(a.result).id); } catch { return null; } })
    .filter(t => t && t.status === 'awaiting_approval')
    .map(t => ({ id: t.id, summary: 'Approve: ' + t.title }));
}
/* Commands the tool act left waiting in this run (D26: { id, summary }); they join awaiting like her queued actions. */
function commandWaits(runId) {
  return db.all("SELECT result FROM agent_actions WHERE run_id = ? AND tool = 'act' AND status = 'done' ORDER BY created_at", runId)
    .map(a => { try { return JSON.parse(a.result).waiting; } catch { return null; } })
    .filter(w => w && typeof w.id === 'string' && /^cmd_[0-9a-f]{24}$/.test(w.id) && commandIsWaiting(w.id));   // decided elsewhere since: not awaited
}
/* Read now, not from the stored tool result: Kevin may have decided it on another device. */
const commandIsWaiting = id => db.get("SELECT 1 AS w FROM commands WHERE id = ? AND status = 'waiting'", id) != null;

/* Commands wait for Kevin's yes and Lina cannot give it: if what he said is no fixed yes or no, she sends him to Needs you. */
function commandContext(ids) {
  const list = ids.filter(id => /^cmd_/.test(id) && commandIsWaiting(id));
  return list.length ? `\nThese commands (${list.join(', ')}) wait for Kevin's yes. You cannot approve or reject them and no tool can; tell Kevin in one short sentence that he decides them on the Needs you page.` : '';
}

const waitingTasks = ids => ids.filter(id => /^tsk_/.test(id)).map(getTask).filter(t => t && t.status === 'awaiting_approval');

/* He answered a Workbench ask in words ("restart it", "tell it to use the old API"): the model needs to know which. */
function askContext(ids) {
  const list = ids.filter(id => /^wbk_/.test(id)).map(id => workbenchItem(id)).filter(Boolean);
  return list.length ? '\nYou just read this Workbench ask to Kevin; what he says now is most likely his answer to it (then workbench_decide):\n' +
    asData('workbench_ask', list.map(i => `${i.id} | ${i.title} | ${i.detail.slice(0, 400)} | options: ${i.options.map(o => o.id + (o.text === 'required' ? ' (needs text)' : '')).join(', ')}`).join('\n')) : '';
}

/* Something Workbench asks that Lina just read out on the deck: a plain yes takes the option Workbench marked for it,
   a no leaves it open. Only one at a time, so a yes can never mean two things. */
function waitingAsk(ids) {
  const list = ids.filter(id => /^wbk_/.test(id));
  const item = list.length === 1 ? workbenchItem(list[0]) : null;
  return item && yesOption(item) ? item : null;
}

const speak = (text, lang) => synthesize({ text, lang, fast: true }).then(r => r.audio.toString('base64'));

/* The prepared commands (Settings › Lina › Instant commands, on unless switched off): a plan from templates.js, run
   without the model. The sentence it will most likely say is voiced while the calls still run. */
async function instantTurn(plan, heard, cid) {
  let early = null;
  if (plan.calls.length && plan.expect) { early = speak(plan.expect, plan.lang); early.catch(() => {}); }
  let reply = plan.reply || '', pending = [], tools = [], ui = [];
  if (plan.calls.length) {
    const r = await runDirect(plan.calls);
    tools = r.tools;
    ui = r.ui || [];
    const failed = r.results.find(x => x.isError);
    const waits = r.results.some(x => x.queued || x.result?.waiting);
    if (failed) reply = SAY[plan.lang].fail + failed.content.replace(/^Tool failed: /, '');
    else if (plan.after) reply = plan.after(r.results);
    else reply = waits ? plan.ask || plan.done : plan.done;
    if (waits) pending = db.all("SELECT id, summary FROM agent_actions WHERE run_id = ? AND status = 'pending' ORDER BY created_at", r.runId);
  }
  return { reply, lang: plan.lang, pending, tools, ui, cid: recordExchange(cid, heard, reply), early: reply === plan.expect ? early : null };
}

const instantOn = () => quickFor('voice') && getSetting('lina').instant !== false;

/* Thinking ahead. The app sends what Kevin said so far the moment he pauses (prepareTurn), while it waits to be sure
   he has finished. The words are transcribed and the likely answer is planned and already voiced, but nothing is
   changed: that only happens in linaTurn once the pause turns out to be the end ({prepared: id}). If he goes on
   talking, the app forgets the id and the entry expires. */
const prepared = new Map();
const PREPARED_MS = 60000;

/* text: the app already has the words (live transcription while he talks), so nothing waits for speech-to-text. */
export function prepareTurn({ audio, type, text }) {
  warmQuick().catch(() => {});
  for (const [k, p] of prepared) if (Date.now() - p.at > PREPARED_MS) prepared.delete(k);
  const id = uid('prep_');
  const t0 = Date.now();
  const raw = (text != null ? Promise.resolve(String(text)) : transcribe(audio, type)).then(cleanTranscript);
  const entry = { at: t0, raw, say: null, voice: null };
  prepared.set(id, entry);
  raw.then(said => {
    const heard = stripWake(said);
    if (!finished(heard)) return;                                 // half a request: nothing to voice yet
    const plan = instantOn() ? planCommand(heard, loadWorld()) : null;
    const say = plan && (plan.calls.length ? plan.expect : plan.reply);
    if (!say) return;
    // voiced now: on disk by the time the turn asks for it, and the app may play it the moment he stops
    entry.say = { text: say, lang: plan.lang };
    entry.voice = synthesize({ text: say, lang: plan.lang, fast: true }).then(r => r.audio);
    entry.voice.catch(() => {});
  }).catch(() => {});
  return id;
}

/** The voice of the answer prepareTurn expects (mp3 Buffer), or null when there is none. */
export async function preparedVoice(id) {
  const p = prepared.get(id);
  if (!p) return null;
  await p.raw.catch(() => '');
  return p.voice ? p.voice.catch(() => null) : null;
}
export const hasPrepared = id => prepared.has(id);

/* Is what he said up to the pause a finished request? "Hey Lina, add a task." is not ("… buy groceries" follows), so the
   app keeps listening; anything a prepared command understands, or any other sentence, is. */
const OPEN_END = /\b(and|und|or|oder|to|zu|for|für|with|mit|the|a|an|der|die|das|den|dem|ein|eine|einen|my|mein|meine|meinen|also|dann|then|um|at|on|am|but|aber|called|named|namens|that|dass)$/i;
const LEAD_ONLY = /^(?:please\s+|bitte\s+|can you\s+|kannst du\s+)?(?:add|create|new|make|remind me(?:\s+to)?|schedule|put|book|move|delete|remove|cancel|mark|rename|change|füge|trag\w*|erstell\w*|erinner\w*(?:\s+mich)?|lösch\w*|verschieb\w*|änder\w*|neue?[rn]?)(?:\s+(?:a|an|the|my|new|another|task|todo|to-do|event|meeting|appointment|reminder|termin|aufgabe|einen?|eine|neue[nr]?|mir|mich))*$/i;
export function finished(heard) {
  const said = cleanTranscript(heard);
  if (/[-–—…]$/.test(said)) return false;                         // cut off mid-word: "Can you tell me-"
  const t = said.replace(/[.,!?;:\s]+$/u, '').trim();
  if (!t || OPEN_END.test(t) || LEAD_ONLY.test(t)) return false; // only "Hey Lina", or a request that is still coming
  return true;
}

/** What the pause brought: {heard, finished, say, lang}, once transcribed (null for an unknown id). say is the answer an
    instant command will give if this is the end (its voice: preparedVoice). */
export async function preparedState(id) {
  const p = prepared.get(id);
  if (!p) return null;
  const heard = stripWake(await p.raw.catch(() => ''));
  return { heard, finished: finished(heard), say: p.say ? p.say.text : null, lang: p.say ? p.say.lang : null };
}

/**
 * Cuts the model's text into pieces to voice while it is still writing: the first piece is the first sentence (at
 * least `first` characters), or its first clause once that is `clause` characters long ("Heute bin ich gut
 * aufgestellt:", "Morgen hast du drei Termine,"), so she starts at once even when the sentence is long. Later pieces
 * gather whole sentences up to `min` characters, so the voice keeps its flow and there are fewer requests.
 * push(delta) as text comes in, flush() at the end of a step (the model stops to use its tools: what it said before
 * a lookup is said before it) and of the answer.
 */
export function sentenceCutter(emit, { first = 12, clause = 28, min = 60 } = {}) {
  let buf = '', count = 0;
  const cut = () => {
    // a clause ends at a comma, colon or dash after a word, never between numbers ("um 9, 10 und 11", "18 – 22 Grad")
    const re = count ? /[.!?…]+["”’)]*(?=\s)|\n/g : /[.!?…]+["”’)]*(?=\s)|\n|(?<!\d)[,:;]+(?=\s+\D)|(?<=\p{L})\s[–—](?=\s+\D)/gu;
    let m;
    while ((m = re.exec(buf))) {
      const end = m.index + m[0].length;
      const need = count ? min : /^[.!?…\n]/.test(m[0]) ? first : clause;
      if (buf.slice(0, end).trim().length >= need) return end;
    }
    return -1;
  };
  return {
    push(delta) {
      buf += delta;
      for (let at = cut(); at > 0; at = cut()) {
        const piece = buf.slice(0, at).trim().replace(/^[–—,:;]\s*/, '');   // no stray dash or comma to open a piece
        buf = buf.slice(at);
        if (piece) { count++; emit(piece); }
      }
    },
    flush() { const piece = buf.trim().replace(/^[–—,:;]\s*/, ''); buf = ''; if (piece) { count++; emit(piece); } }
  };
}

/* Something short to say when the answer takes a moment (a lookup), so the silence never feels like she's gone.
   Fixed phrases, so the voice comes from the cache. Settings › Lina › Fillers. */
export const FILLERS = { en: ['One moment.', 'Let me see.'], de: ['Einen Moment.', 'Ich schau kurz.'] };
export const FILLER_MS = 1300;
const fillersOn = () => getSetting('lina').fillers !== false;
let fillerN = 0;

const voiceOf = (text, lang, fast) => (fast ? speak(text, lang) : synthesize({ text, lang }).then(r => r.audio.toString('base64')));

/**
 * The same exchange as linaTurn, but the answer goes out while it is still being written: send(event) gets
 * {type:'heard', heard}, {type:'tool', name}, {type:'say', seq, text, lang, audio (base64 mp3 | null)} in the order
 * she speaks them, and last {type:'done', …linaTurn's result without audio} or {type:'error', error}. Each piece is
 * voiced as soon as it is cut, so the next one is ready while the first plays. stopped() true (the app went away)
 * skips the voices that are left; the turn itself still finishes and is saved.
 */
export async function linaTurnStream(args, send, { stopped = () => false } = {}) {
  let chain = Promise.resolve(), seq = 0;
  const onSay = ({ text, lang, audio, fast }) => {
    const n = seq++;
    const voice = stopped() ? Promise.resolve(null) : Promise.resolve(audio ?? voiceOf(text, lang, fast)).catch(() => null);
    chain = chain.then(async () => send({ type: 'say', seq: n, text, lang, audio: await voice }));
  };
  try {
    const r = await linaTurn({ ...args, onSay, onHeard: heard => send({ type: 'heard', heard }), onTool: name => { chain = chain.then(() => send({ type: 'tool', name })); } });   // in the order it happened
    await chain;
    send({ type: 'done', ...r, audio: null });
  } catch (e) {
    await chain.catch(() => {});
    send({ type: 'error', error: e.message || 'Lina couldn’t answer' });
  }
}

/**
 * One spoken exchange. awaiting = ids of actions Lina just asked about; context = what Kevin just listened to
 * ('briefing' | 'world'); prepared = the id from prepareTurn instead of audio. Returns {heard, reply, lang,
 * conversationId, awaiting:[{id, summary}], tools:[{name, status, summary}], listen, audio (base64 mp3 | null),
 * voiceError, instant (answered by a prepared command), ms {stt, think, voice}}.
 */
export async function linaTurn({ audio, type, prepared: prepId, conversationId, awaiting = [], viaWake = false, context = null, acked = false,
  interrupted = false, onSay = null, onHeard = null, onTool = null }) {
  warmQuick().catch(() => {});                                     // the model gets ready while Scribe listens
  const t0 = Date.now();
  const prep = prepId && prepared.get(prepId);
  if (prep) prepared.delete(prepId);
  const raw = prep ? await prep.raw : cleanTranscript(await transcribe(audio, type));
  const t1 = Date.now();
  if (viaWake && !saidLina(raw)) return { heard: '', reply: '', lang: 'en', conversationId, awaiting: [], listen: false, audio: null, falseWake: true };
  const heard = stripWake(raw);
  if (heard) onHeard?.(heard);
  let streamed = false;
  let reply = '', lang = 'en', pending = [], cid = conversationId, early = null, plan = null;
  let tools = [], ui = [];
  const waiting = awaiting.length ? db.all(`SELECT id, tool FROM agent_actions WHERE status = 'pending' AND id IN (${awaiting.map(() => '?').join(',')})`, ...awaiting) : [];
  const tasks = waitingTasks(awaiting);
  const cmd = awaiting.length === 1 && /^cmd_/.test(awaiting[0]) ? awaiting[0] : null;
  const ask = waiting.length || tasks.length ? null : waitingAsk(awaiting);
  const yn = waiting.length || tasks.length || ask || cmd ? yesNo(heard) : null;
  // commands that still wait for Kevin: no short path (page, goodbye, instant command) may swallow what he says
  const openCmds = awaiting.filter(id => /^cmd_/.test(id) && commandIsWaiting(id));
  const named = heard ? catalogView(heard) : null;                 // "open the Shop App Board": a view of an app, not a page

  if (!heard) {
    if (!viaWake || !raw.trim()) return { heard: '', reply: '', lang, conversationId: cid, awaiting: [], listen: false, audio: null };
    lang = /^\W*(hallo|hoi)\b/i.test(raw) ? 'de' : 'en';
    reply = SAY[lang].empty;                                       // only "Hey Lina" so far: ask what he wants
  } else if (!yn && !openCmds.length && !named && !(waiting.length || tasks.length) && (ui = pageFor(heard) ? [{ action: 'open_page', data: { page: pageFor(heard) } }] : []).length) {
    // "öffne den Kalender": the app opens it, she just says okay
    lang = guessLang(heard) === 'de' || /\b(öffne|zeig|geh|wechsel|zurück|mir)\b/i.test(heard) ? 'de' : 'en';
    reply = '';                                                     // nothing to say: the app opens it (and explains it when Live voice is on)
    cid = recordExchange(cid, heard, '(opened ' + ui[0].data.page + ')');
  } else if (!yn && !openCmds.length && isClosing(heard)) {
    // "danke" / "thanks, that's all": nothing more to say; the app goes back to rest
    return { heard, reply: '', lang, conversationId: cid, awaiting: [], tools: [], listen: false, audio: null, end: true, ms: { stt: t1 - t0, think: 0, voice: 0 } };
  } else if (yn) {
    lang = yn.lang;
    if (cmd) {
      // one outward command Lina just asked about: only decideCommand says whether the word counts (D20)
      try {
        await decideCommand(cmd, yn.answer === 'yes' ? 'approve' : 'reject', { by: 'lina-voice', how: 'word' });
        reply = COMMAND_SAY[lang][yn.answer];
      } catch (e) { reply = e.message; }
    } else {
      const errors = [];
      for (const a of waiting) {
        const r = await decideAction(a.id, yn.answer === 'yes');
        if (r.error) errors.push(r.error);
      }
      for (const t of tasks) {
        try { decideApproval(t.approvalId, yn.answer === 'yes', 'lina-voice'); } catch (e) { errors.push(e.message); }
      }
      if (ask && yn.answer === 'yes') {
        try { decideItem(ask.id, yesOption(ask).id, { by: 'lina-voice' }); } catch (e) { errors.push(e.message); }
      }
      const kinds = [...new Set([...waiting.map(a => a.tool), ...tasks.map(() => 'start_task'), ...(ask ? ['workbench_decide'] : [])])];
      reply = errors.length ? SAY[lang].fail + errors[0] : yn.answer === 'no' ? SAY[lang].no
        : kinds.length === 1 && DONE[kinds[0]] ? DONE[kinds[0]][lang] : SAY[lang].done;
      if (openCmds.length) reply += COMMAND_OPEN[lang];
    }
  } else if (instantOn() && !openCmds.length && !((waiting.length || tasks.length) && /^\W*(ja|jo|yes|yeah|nein|no|nö|nope)\b/i.test(heard)) &&
             (plan = planCommand(heard, loadWorld())) && (!named || plan.kind === 'open_view' || (plan = null))) {   // a view he named goes to the model, unless it is a plain "open"
    const r = await instantTurn(plan, heard, cid);
    ({ reply, lang, pending, tools, early } = r);
    ui = r.ui || [];
    cid = r.cid;
  } else {
    // streamed (onSay): every sentence is voiced the moment it is written; a lookup that takes a while gets a filler first
    const fast = quickFor('voice');
    const said = [];
    let sayLang = null, filler = null, writing = false;
    const cutter = onSay && sentenceCutter(text => {
      clearTimeout(filler);
      sayLang = sayLang || guessLang(text + ' ' + heard);         // her language is set by the first sentence
      said.push(text);
      onSay({ text, lang: sayLang, fast });
    });
    if (cutter && fillersOn()) {
      filler = setTimeout(() => {
        if (said.length || writing) return;                       // she is already answering
        const l = guessLang(heard), text = FILLERS[l][fillerN++ % FILLERS[l].length];
        onSay({ text, lang: l, fast: true, filler: true });
      }, FILLER_MS);
    }
    const onEvent = ev => {
      if (ev.type === 'tool') { tools.push({ name: ev.name, status: ev.status, summary: ev.summary }); onTool?.(ev.name); }
      else if (ev.type === 'ui') ui.push({ action: ev.action, data: ev.data });
      else if (ev.type === 'text') {
        if (ev.text.trim()) writing = true;
        cutter?.push(ev.text);
        if (ev.step) cutter?.flush();                             // the tools run now: say what it wrote before them
      }
    };
    let r;
    try {
      r = await runAgent({ message: heard, conversationId: cid, trigger: 'voice', onEvent,
        extraSystem: voiceContext(context) + askContext(awaiting) + commandContext(awaiting) + (acked ? ACKED : '') + (interrupted ? INTERRUPTED : '') });
    } finally { clearTimeout(filler); }
    cid = r.conversationId;
    reply = r.answer;
    if (cutter) {
      cutter.flush();
      streamed = said.length > 0;
      if (streamed) reply = said.join(' ');                      // what she said out loud, also a line written before a lookup
    }
    lang = sayLang || guessLang(reply);
    pending = [...db.all("SELECT id, summary FROM agent_actions WHERE run_id = ? AND status = 'pending' ORDER BY created_at", r.runId), ...taskWaits(r.runId), ...commandWaits(r.runId)];
  }

  const t2 = Date.now();
  let mp3 = null, voiceError = null;
  if (reply && onSay) {
    // streamed: the agent's sentences are already out; anything else (a yes/no, an instant command) goes as one piece
    if (!streamed) onSay({ text: reply, lang, audio: early || null, fast: !!plan || quickFor('voice') });
  } else if (reply) {
    try { mp3 = await (early || (plan || quickFor('voice') ? speak(reply, lang) : synthesize({ text: reply, lang }).then(r => r.audio.toString('base64')))); }
    catch (e) { voiceError = e.message; }                          // the device speaks it with its own voice then
  }
  return {
    heard, reply, lang, conversationId: cid, awaiting: pending, tools, ui,
    listen: pending.length > 0 || /\?\s*$/.test(reply), audio: mp3, voiceError,
    instant: !!plan, ahead: !!prep, ms: { stt: t1 - t0, think: t2 - t1, voice: Date.now() - t2 }
  };
}
