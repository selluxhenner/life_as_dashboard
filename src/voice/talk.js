// Talk to Lina (the agent) from anywhere, hands-free like the phone: tap once, then just talk. She notices when you
// stop (voice/mic.js), answers in the same natural voice and listens again, until you say nothing for a few seconds or
// close the bar. Each turn is one streamed request (/api/voice/turn/stream: speech-to-text, Claude with all of the
// agent's tools, the voice): she speaks her first sentence while she is still writing the rest, and when you talk over
// her she stops at once and listens (barge-in); if that was only a cough, she goes on where she was. She starts before you're done: your words are transcribed live while you talk (voice/live.js), and at your
// first short pause they go up (prepareText; without live transcription the recording, prepareTurn), so the server
// already plans and voices the likely answer while the app waits to be sure you stopped.
// context = what Kevin just heard ('briefing' | 'world'), so "tell me more about the second one" makes sense to the agent.
import { notify } from '../core/store.js';
import { apiConfig } from '../core/api.js';
import { toast, tick } from '../core/fx.js';
import { runSync } from '../core/sync.js';
import { speak, stopSpeaking, speakingWhat } from './tts.js';
import { canRecord } from './stt.js';
import { openMic, record, watchBarge } from './mic.js';
import { voiceTurnStream, prepareTurn, prepareText, preparedFinished, preparedVoice, warmLina } from './turn.js';
import { openLive } from './live.js';
import { chatConversationId, logVoiceExchange, sendToAgent } from '../views/assistant.js';
import { state } from '../core/store.js';
import { runUiActions } from './ui-actions.js';

const MAX_TURNS = 8;
const FIRST_WAIT = 8000, NEXT_WAIT = 6000;      // how long she waits for you to start talking
// source 'wake': the desktop's "Hey Lina" (voice/wake.js) records and ends by itself in its own helper.
// tools: what she used for the current answer (Lina's deck lights up the line to Obsidian, Workbench, Up next …)
export const talk = { state: 'idle', context: null, heard: '', reply: '', source: null, at: 0, tools: [] };
let run = 0, mic = null, endSpeech = null;
let barged = null;
let cuts = 0;                          // taps that stopped her mid-answer                     // what he said over her (watchBarge): the next turn starts with it
const bargeOn = () => ((state.settings.voice || {}).bargeIn !== false);
let awaiting = { ids: '', at: 0 };     // what Lina just asked yes/no about ("Shall I send Max the invite?")
const set = patch => { Object.assign(talk, patch, { at: Date.now() }); notify(); };
export const setTalk = set;
const cancelHooks = new Set();
export const onTalkCancel = fn => cancelHooks.add(fn);

export const canTalk = () => !!apiConfig() && canRecord() && !!(window.AudioContext || window.webkitAudioContext);

/** Tap to start talking. While she listens a tap sends right away; while she speaks it stops her and she listens. */
export async function toggleTalk(context = null) {
  if (talk.source === 'wake' && talk.state !== 'idle') return cancelTalk();
  if (talk.state === 'listening') { if (mic && mic.stop) mic.stop(); return; }
  if (talk.state === 'thinking') return;
  if (talk.state === 'speaking') { cuts++; stopSpeaking(); if (endSpeech) endSpeech(); return; }
  if (!apiConfig()) { toast('Pair this device in Settings to talk to Lina.', 'amber'); return; }
  if (!canTalk()) { toast('This device can’t record audio here.', 'amber'); return; }
  converse(context);
}

/**
 * A typed or tapped request ("Morning briefing", "What's new?"): Lina answers out loud, the words appear as they
 * stream, and then she listens a few seconds for a follow-up, like a spoken turn.
 */
export async function askLina(text, { context = null, listenAfter = true } = {}) {
  if (!text || !text.trim()) return;
  if (!apiConfig()) { toast('Pair this device in Settings to talk to Lina.', 'amber'); return; }
  if (talk.state !== 'idle') await cancelTalk();
  const my = ++run;
  set({ state: 'thinking', heard: text, reply: '', source: 'text', context, tools: [] });
  barged = null;
  const c0 = cuts;
  // the microphone opens now, so he can talk over her answer (barge-in) and simply go on
  if (canTalk() && bargeOn() && !mic) { try { mic = await openMic(); } catch { mic = null; } if (my !== run) { closeMic(); return; } }
  // She starts speaking the first sentence while the rest is still being written: a long answer (the briefing)
  // starts as fast as a short one. The rest follows when the first part ends, unless he talked over her.
  let shown = 0, first = null, firstSaid = null;
  const reply = await sendToAgent(text, { viaVoice: true, context, speakReply: false,
    onTool: name => { if (my === run) set({ tools: [...talk.tools, name] }); },
    onText: t => {
      if (my !== run) return;
      if (!first) {
        const m = /^[\s\S]{25,}?[.!?](?=\s)/.exec(t);
        if (m && t.length > m[0].length + 20) {           // more is coming: speak this part now
          first = m[0];
          set({ state: 'speaking', reply: t });
          firstSaid = say(first.trim());
        }
      }
      if (Date.now() - shown > 120) { shown = Date.now(); set({ reply: t }); }
    } });
  if (my !== run) return;
  if (!reply) { closeMic(); set({ state: 'idle' }); return; }
  runSync();
  set({ state: 'speaking', reply: reply.trim() });
  if (firstSaid) {
    await firstSaid;
    if (my !== run) return;
    const rest = reply.slice(first.length).trim();
    if (rest && !barged && cuts === c0) await say(rest);
  } else await say(reply.trim());
  if (my !== run) return;
  set({ state: 'idle', reply: reply.trim() });
  if ((listenAfter || barged) && canTalk()) converse(context, { followUp: true });
  else closeMic();
}

/** Start listening now, as a follow-up (no "didn't catch that" if he says nothing). Her greeting ends with it. */
export function listenNow() { if (talk.state === 'idle' && canTalk()) converse(null, { followUp: true }); }

/**
 * Lina asks something herself (a new ask of Workbench) and listens. awaitId: what a plain yes is about; only the
 * server's fixed words count as one, anything longer goes to her as an answer.
 */
export async function askYesNo(line, awaitId) {
  if (talk.state !== 'idle' || !canTalk()) return;
  const my = ++run;
  set({ state: 'speaking', heard: '', reply: line, source: null, tools: ['workbench_status'] });
  const heard = await say(line, 'de');
  if (my !== run) return;
  set({ state: 'idle', reply: line });
  if (!heard) return;                                  // a question he didn't hear must not be answered by a yes in the room
  awaiting = { ids: awaitId, at: Date.now() };
  converse(null, { followUp: true });
}

/** Drop whatever is happening: close the microphone, stop the voice, ignore a late answer. */
export async function cancelTalk() {
  run++;
  closeMic();
  stopSpeaking();
  if (endSpeech) endSpeech();
  if (talk.source === 'wake') cancelHooks.forEach(fn => fn());
  set({ state: 'idle', heard: '', reply: '', source: null });
}

/* Speaks a reply (base64 mp3 from the server when there is one) and resolves when it ends or is stopped: false when the
   system didn't let it play, so Kevin heard nothing. */
function say(text, lang, audio) {
  return new Promise(done => {
    let unwatch = null;
    let heard = true;
    endSpeech = () => { endSpeech = null; unwatch?.(); done(heard); };
    // barge-in: he starts talking while she speaks → she stops and listens, his first words kept
    if (mic && bargeOn()) unwatch = watchBarge(mic, pre => { barged = pre; tick('open'); stopSpeaking(); endSpeech && endSpeech(); });
    speak(text, () => endSpeech && endSpeech(), { what: 'talk', lang, audioData: audio || undefined, onBlocked: () => { heard = false; endSpeech && endSpeech(); } });
  });
}

/* Her answer as it comes in: pieces with their voice ({text, lang, audio}), played one after the other. One barge-in
   watch for the whole answer, armed when her voice starts (it learns her echo from her first syllable), so there is
   no blind moment between sentences (or during a lookup between two of them). His voice or a tap ends it; what she
   had not said yet is kept in `left`, and pieces that still come in follow it, or go to `forward` (the answer that
   picks up where she was, when his cut-in was only a cough). asked: she said a question in full, so he heard it;
   whole: he heard all of it (no cut-in, no tap, nothing blocked). */
function answer(my) {
  const queue = [], c0 = cuts;
  let wake = null, ended = false, current = null, unwatch = null;
  const kick = () => { const w = wake; wake = null; w?.(); };
  const a = {
    said: [], left: [], cut: false, heard: true, forward: null, prior: null,
    get asked() { return a.said.some(t => /\?["”’)]*$/.test(t)) || !!(a.prior && a.prior.asked); },
    get whole() { return !a.cut && cuts === c0 && a.heard && ended && !queue.length; },
    add(piece) {
      if (!piece || !piece.text) return;
      if (!a.cut) { queue.push(piece); kick(); } else if (a.forward) a.forward.add(piece); else a.left.push(piece);
    },
    end() { ended = true; kick(); },
    async play() {
      try {
        while (my === run && !a.cut && cuts === c0) {
          if (!queue.length) {
            if (ended) break;
            if (a.said.length && talk.state === 'speaking') set({ state: 'thinking' });   // a lookup between two sentences
            await new Promise(r => { wake = r; });
            continue;
          }
          current = queue.shift();
          if (!unwatch && mic && bargeOn()) unwatch = watchBarge(mic, pre => {
            barged = pre; a.cut = true; a.left = [current, ...queue.splice(0)].filter(Boolean);
            tick('open'); stopSpeaking(); endSpeech && endSpeech();
            kick();                                                   // also when he talks during a lookup: listen now
          });
          set({ state: 'speaking', reply: [...a.said, current.text].join(' ') });
          const piece = current;
          const ok = await new Promise(done => {
            // something else took the voice (a Listen button): her piece is over, never wait for it forever
            const watch = setInterval(() => { if (speakingWhat() !== 'talk' && endSpeech) endSpeech(); }, 250);
            const over = v => { clearInterval(watch); endSpeech = null; done(v); };
            endSpeech = () => over(true);
            speak(piece.text, () => endSpeech && endSpeech(), { what: 'talk', lang: piece.lang, audioData: piece.audio || undefined,
              onBlocked: () => over(false) });
          });
          if (!ok) { a.heard = false; break; }
          if (!a.cut && cuts === c0) a.said.push(piece.text);     // a tap stopped it: not heard in full
          current = null;
        }
      } finally { unwatch?.(); }
      return a;
    }
  };
  return a;
}

function closeMic() {
  if (!mic) return;
  if (mic.stop) mic.stop();
  mic.close();
  mic = null;
}

async function converse(context, { followUp = false } = {}) {
  stopSpeaking();
  const my = ++run;
  if (!followUp) barged = null;
  set(followUp ? { source: null, context } : { source: null, context, heard: '', reply: '' });   // a follow-up keeps her answer on screen
  try { mic = mic || await openMic(); } catch { if (!followUp) toast('Microphone permission denied.', 'flare'); set({ state: 'idle' }); return; }
  if (my !== run) { closeMic(); return; }
  warmLina();
  // Live transcription (voice/live.js): his words are written down while he talks. Audio from before it is connected
  // waits in `early` and goes up once it is; without it (no ElevenLabs key, no connection) recordings go up as before.
  let live = null, early = [], peeked = { text: '', at: 0 };
  openLive({
    onPartial: text => {
      // thinking while he talks: a partial that may already be the whole request gets its answer voiced ahead
      if (talk.state !== 'listening' || text === peeked.text || Date.now() - peeked.at < 400 || text.split(/\s+/).length < 3) return;
      peeked = { text, at: Date.now() };
      prepareText(text);
    }
  }).then(l => {
    if (my !== run || !l) { l?.close(); early = null; return; }
    live = l; early.forEach(a => l.send(a)); early = null;
  });
  let last = {};                                                  // shown after the conversation ends
  let cutOff = null, prevDone = null;                             // the answer he cut into, and when its turn is saved
  // What she asks yes/no about counts only once he heard the question: the answer he cut off before it doesn't.
  const settle = (handled, a) => handled.then(r => {
    if (my === run && r) awaiting = { ids: a.asked || a.whole ? (r.awaiting || []).map(x => x.id).join(',') : '', at: Date.now() };
    return r;
  }, () => null);
  try {
    for (let turn = 0; turn < MAX_TURNS && my === run; turn++) {
      tick('open');
      set(turn || !followUp ? { state: 'listening', heard: '', reply: '' } : { state: 'listening' });
      live?.reset();
      // think ahead while we make sure he's done; the server also says whether the sentence was finished, and
      // ahead is the answer it expects if this pause is the end, with its voice (spoken the moment he stops)
      let prep = null, done = null, ahead = null, pauses = 0;
      const preroll = barged; barged = null;
      const wav = await record(mic, {
        waitMs: turn || followUp ? NEXT_WAIT : FIRST_WAIT,
        preroll,
        onAudio: pcm => { if (live && live.ok) live.send(pcm); else if (early) early.push(pcm); },
        onPause: soFar => {
          done = null;
          if (live && live.ok) {                                  // the words are already there: send them, not audio
            const pz = ++pauses;
            const go = words => {
              const p = Promise.resolve(words).then(text => (text ? prepareText(text) : null));
              const mine = prep = p.then(x => x && x.id);
              p.then(x => {
                if (prep !== mine) return;
                done = x ? x.finished : true;
                if (x && x.finished && x.say) ahead = { id: x.id, text: x.say, lang: x.lang, heard: x.heard, audio: preparedVoice(x.id) };
              });
            };
            // the words so far go up at once, so the verdict "he's done" doesn't wait for the transcription to settle;
            // the settled words follow when they differ, and the turn goes up with those
            const quick = live.text();
            if (!quick) { go(live.commit()); return; }
            go(quick);
            live.commit().then(text => { if (pz === pauses && prep && (text || '') !== quick) go(text); });
            return;
          }
          const p = prep = prepareTurn(soFar);
          p.then(id => (id ? preparedFinished(id) : true)).then(f => { if (prep === p) done = f; });
        },
        onResume: () => { pauses++; prep = null; done = null; ahead = null; },   // he went on: what was sent is out of date
        finished: () => (prep ? done : true)
      });
      if (my !== run) return;
      if (!wav) { if (!turn && !followUp) toast('Didn’t catch that. Tap and try again.', 'amber'); break; }
      // he cut in, but it was only noise (a cough, a door): no words came, so she goes on where she was
      if (preroll && cutOff && live && live.ok && !live.text().trim() && !(await live.commit()).trim()) {
        if (my !== run) return;
        const a = answer(my);
        cutOff.a.left.splice(0).forEach(piece => a.add(piece));
        cutOff.a.forward = a;                                     // what the turn still sends goes on in this answer
        a.prior = cutOff.a;                                       // a question he heard before the cough still counts
        cutOff.handled.catch(() => {}).finally(() => a.end());
        const { handled } = cutOff;
        await a.play();
        if (my !== run) return;
        cutOff = a.cut ? { a, handled } : null;
        if (a.cut) prevDone = settle(handled, a);                 // a question heard in this part still counts
        else await settle(handled, a);
        continue;
      }
      cutOff = null;
      if (prevDone) { await prevDone; prevDone = null; if (my !== run) return; }   // the answer he talked over is saved first
      set({ state: 'thinking', tools: [] });
      const opts = { type: 'audio/wav', conversationId: chatConversationId(), context, awaiting: Date.now() - awaiting.at < 10 * 60000 ? awaiting.ids : '', cut: !!preroll };
      const id = prep ? await prep : null;
      // "Zack, zack": the expected answer is already voiced, so she says it now while the turn saves the change
      const said = ahead && ahead.id === id ? await Promise.race([ahead.audio, new Promise(r => setTimeout(() => r(null), 1500))]) : null;   // never later than the turn, which waits for the same voice
      const a = answer(my);
      if (said) { last = { heard: ahead.heard, reply: ahead.text }; set({ heard: ahead.heard }); a.add({ text: ahead.text, lang: ahead.lang, audio: said }); }
      const playing = a.play();
      const pending = voiceTurnStream(wav, { ...opts, prepared: id }, {
        onHeard: heard => { if (my === run) set({ heard }); },
        onTool: name => { if (my === run && !talk.tools.includes(name)) set({ tools: [...talk.tools, name] }); },
        onSay: piece => { if (!(said && piece.text === ahead.text)) a.add(piece); }   // what she said ahead is not said twice
      });
      const handled = pending.then(r => {
        if (my !== run) return r;
        logVoiceExchange(r);
        if (r.tools && r.tools.length) set({ tools: r.tools.map(t => t.name) });
        if (r.ui && r.ui.length) runUiActions(r.ui, { explain: !r.reply });   // she opens a page or sorts captures; with no answer of her own she explains the page
        if (r.tools && r.tools.length) runSync();                    // what she changed shows up right away
        return r;
      });
      handled.catch(() => {}).finally(() => a.end());
      await playing;
      if (my !== run) return;
      // he talks over her: listen to him right away; the rest of this turn (what she changed) lands meanwhile
      if (a.cut) { cutOff = { a, handled }; prevDone = settle(handled, a); continue; }
      let r;
      try { r = await handled; }
      catch (e) { if (my === run) toast(e.message, 'flare'); break; }
      if (my !== run) return;
      await settle(handled, a);
      if (r.end) break;                                         // a closing "thanks" (the server decides): back to rest, nothing said
      if (!r.heard) {
        if (preroll) continue;                                  // his cut-in had no words after all: keep listening
        if (!turn && !followUp) toast('Didn’t catch that. Tap and try again.', 'amber');
        break;
      }
      if (!r.reply) { set({ heard: r.heard }); continue; }
      last = { heard: r.heard, reply: a.said.join(' ') || r.reply };
      set(last);
    }
  } finally {
    live?.close(); early = null;
    if (my === run) { closeMic(); set({ state: 'idle', ...last }); }
  }
}
