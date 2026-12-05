// Voice: speech-to-text for push-to-talk, text-to-speech for read-aloud and spoken replies, and the voice picker.
import { Hono } from 'hono';
import { config } from '../config.js';
import { HttpError, body } from '../http.js';
import { getSetting } from '../settings.js';
import { synthesize, transcribe, ttsEngine, sttEngine, elevenChoice } from '../voice/speech.js';
import { elevenVoices, elevenAccount, elevenRealtimeToken, REALTIME_STT_URL, ELEVEN_MODELS } from '../voice/eleven.js';
import { briefingScript } from '../jobs/briefing.js';
import { worldScript } from '../jobs/news.js';
import { linaTurn, linaTurnStream, prepareTurn, hasPrepared, preparedState, preparedVoice } from '../voice/lina.js';
import { withSpeaker, speakerOf } from '../zentrale/speaker.js';
import { warmQuick, quickFor } from '../agent/runner.js';
import { accessSync, constants as fsConstants } from 'node:fs';
import { vaultConnected, vaultRoot, vaultOverview, readNote } from '../connectors/obsidian.js';

export const voice = new Hono();

// c.body (not a bare Response) keeps the CORS headers set by the middleware; without them the apps can't play it.
// The server keeps its own audio cache; browsers must not, or a regenerated briefing would replay the old one.
const mp3 = (c, { audio, engine, cached }) => c.body(audio, 200, {
  'Content-Type': 'audio/mpeg', 'X-Voice-Engine': engine, 'X-Voice-Cached': cached ? '1' : '0', 'Cache-Control': 'no-store'
});

voice.post('/voice/stt', async c => {
  const type = c.req.header('Content-Type') || 'audio/webm';
  const buf = Buffer.from(await c.req.arrayBuffer());
  if (!buf.length) throw new HttpError(400, 'Empty recording');
  if (buf.length > 12 * 1024 * 1024) throw new HttpError(413, 'Recording too long');
  return c.json({ text: await transcribe(buf, type) });
});

voice.post('/voice/tts', async c => {
  const b = await body(c);
  const text = String(b.text || '').slice(0, 4000);
  if (!text.trim()) throw new HttpError(400, 'No text');
  const out = await synthesize({
    text, lang: b.lang === 'de' ? 'de' : 'en', openaiVoice: b.voice,
    elevenVoice: typeof b.elevenVoice === 'string' ? b.elevenVoice : undefined,
    fast: b.fast === true && quickFor('voice')                       // Lina's spoken replies in quick mode
  });
  return mp3(c, out);
});

async function recording(c) {
  const buf = Buffer.from(await c.req.arrayBuffer());
  if (buf.length < 1000) throw new HttpError(400, 'Empty recording');
  if (buf.length > 12 * 1024 * 1024) throw new HttpError(413, 'Recording too long');
  return buf;
}

/* One spoken exchange in one request (speech in, answer + voice out), for "Hey Lina" on the phone and the desktop and
   for push-to-talk. Query: conversationId (follow-ups), awaiting (comma-separated ids of actions, tasks, asks and commands (act_, tsk_, wbk_, cmd_) Lina just asked yes/no
   about), wake=1, computer=<device> (the computer the push-to-talk key sits on), context=briefing|world (what Kevin just listened to).
   prepared=<id from /voice/prepare>: no audio, the words were sent when Kevin paused. 409 when the id is unknown
   (expired, server restarted): the app then sends the recording itself. */
async function turnArgs(c) {
  const type = c.req.header('Content-Type') || 'audio/wav';
  const q = c.req.query();
  const prepared = /^prep_\w+$/.test(q.prepared || '') ? q.prepared : null;
  if (q.prepared && !(prepared && hasPrepared(prepared))) throw new HttpError(409, 'Unknown prepared turn');
  const buf = prepared ? null : await recording(c);
  const conversationId = /^conv_\w+$/.test(q.conversationId || '') ? q.conversationId : null;
  const awaiting = String(q.awaiting || '').split(',').filter(id => /^(act|tsk|wbk|cmd)_\w+$/.test(id)).slice(0, 5);
  const context = ['briefing', 'world'].includes(q.context) ? q.context : null;
  // cut=1: he talked over her last answer, so he didn't hear all of it
  return { audio: buf, type, prepared, conversationId, awaiting, viaWake: q.wake === '1', context, acked: q.acked === '1', interrupted: q.cut === '1', computer: typeof q.computer === 'string' ? q.computer : undefined };
}
voice.post('/voice/turn', async c => {
  const args = await turnArgs(c);
  return c.json(await withSpeaker(speakerOf(c.get('user'), args.computer), () => linaTurn(args)));
});

/* The same turn, streamed: one JSON line per event (linaTurnStream), so the app plays her first sentence while she is
   still writing the rest. A bad request still fails with its status before anything is streamed. */
voice.post('/voice/turn/stream', async c => {
  const args = await turnArgs(c);
  const enc = new TextEncoder();
  let out, gone = false;
  const body = new ReadableStream({ start(ctrl) { out = ctrl; }, cancel() { gone = true; } });
  const send = ev => { if (gone) return; try { out.enqueue(enc.encode(JSON.stringify(ev) + '\n')); } catch { gone = true; } };
  withSpeaker(speakerOf(c.get('user'), args.computer), () => linaTurnStream(args, send, { stopped: () => gone })).finally(() => { if (!gone) try { out.close(); } catch { /* closed */ } });
  return c.body(body, 200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
});

/* Kevin paused (or the live transcript looks like a whole request): what he said so far, thought through ahead;
   nothing is changed. Audio: transcribed here, returns {id} at once (GET /voice/prepare/:id tells if he was done).
   JSON {text}: the app's live transcript, so the answer is immediate: {id, heard, finished}. */
voice.post('/voice/prepare', async c => {
  const type = c.req.header('Content-Type') || 'audio/wav';
  const speaker = speakerOf(c.get('user'), c.req.query('computer'));
  if (type.includes('json')) {
    const text = String((await body(c)).text || '').slice(0, 2000);
    if (!text.trim()) throw new HttpError(400, 'No text');
    const id = withSpeaker(speaker, () => prepareTurn({ text }));
    return c.json({ id, ...(await preparedState(id)) });
  }
  const audio = await recording(c);
  return c.json({ id: withSpeaker(speaker, () => prepareTurn({ audio, type })) });
});

/* A single-use token for the app to stream its microphone to ElevenLabs' live transcription (Scribe v2 Realtime).
   404 without an ElevenLabs key: the app then sends recordings as before. */
voice.post('/voice/live-token', async c => {
  if (!config.elevenKey) throw new HttpError(404, 'Live transcription needs ELEVENLABS_API_KEY on the server');
  try { return c.json({ token: await elevenRealtimeToken(), url: REALTIME_STT_URL }); }
  catch (e) { throw new HttpError(502, e.message); }
});

/* Was the paused sentence finished? Waits for the transcript: {heard, finished}. The app keeps listening when not. */
voice.get('/voice/prepare/:id', async c => {
  const id = c.req.param('id');
  const st = /^prep_\w+$/.test(id) ? await preparedState(id) : null;
  if (!st) throw new HttpError(404, 'Unknown prepared turn');
  return c.json(st);
});

/* The expected answer's voice (mp3), so the app can speak the moment Kevin stops while the turn saves the change. */
voice.get('/voice/prepare/:id/voice', async c => {
  const id = c.req.param('id');
  const audio = /^prep_\w+$/.test(id) ? await preparedVoice(id) : null;
  if (!audio) throw new HttpError(404, 'No voice for this turn');
  return mp3(c, { audio, engine: 'ahead', cached: true });
});

/* The short acknowledgement the phone plays the moment Kevin stops talking after a long stretch ("Okay, got it.") while the
   real answer is still being worked out. A few fixed phrases per language, so the audio cache makes it instant. */
const ACKS = { en: ['Okay, I got you.', 'Alright, I got you.'], de: ['Okay, ich hab dich.', 'Alles klar, ich hab dich.'] };
voice.get('/voice/ack', async c => {
  const lang = c.req.query('lang') === 'de' ? 'de' : 'en';
  const text = ACKS[lang][Number(c.req.query('n')) % ACKS[lang].length || 0];
  return mp3(c, await synthesize({ text, lang, fast: quickFor('voice') }));
});

/* Kevin started talking to Lina: get the model ready (prompt cache, connection) while he speaks. Returns at once. */
voice.post('/voice/warm', c => {
  warmQuick().catch(() => {});
  return c.json({ ok: true });
});

/* The 30-second spoken briefing and world summary, rendered from the server's own script (with delivery directions)
   so the audio cache hits on every device. */
voice.get('/voice/briefing', async c => {
  const text = briefingScript();
  if (!text) throw new HttpError(404, 'No spoken briefing for today yet');
  return mp3(c, await synthesize({ text, lang: 'en' }));
});
voice.get('/voice/world', async c => {
  const text = worldScript();
  if (!text) throw new HttpError(404, 'No world digest yet');
  return mp3(c, await synthesize({ text, lang: 'en' }));
});

/* What the server can do, for Settings › Voice. */
voice.get('/voice/info', async c => {
  const pref = getSetting('voice');
  const tts = ttsEngine(pref);
  return c.json({
    tts, stt: sttEngine(),
    keys: { elevenlabs: !!config.elevenKey, openai: !!config.openaiKey },
    eleven: config.elevenKey ? { ...elevenChoice(pref), models: ELEVEN_MODELS, account: await elevenAccount() } : null
  });
});

voice.get('/voice/voices', async c => {
  if (!config.elevenKey) throw new HttpError(503, 'Set ELEVENLABS_API_KEY on the server to choose an ElevenLabs voice');
  try { return c.json({ voices: await elevenVoices() }); }
  catch (e) { throw new HttpError(502, e.message); }
});

/* Is the Obsidian vault connected? For Settings › Lina › Obsidian: a real check (folder found, a note read, writable). */
voice.get('/vault/status', c => {
  if (!config.obsidian.vault) return c.json({ connected: false, reason: 'OBSIDIAN_VAULT is not set in the server’s .env' });
  if (!vaultConnected()) return c.json({ connected: false, reason: 'Folder not found on the server: ' + vaultRoot() });
  try {
    const o = vaultOverview();
    const first = o.recent[0] ? readNote(o.recent[0]) : null;
    let writable = true;
    try { accessSync(vaultRoot(), fsConstants.W_OK); } catch { writable = false; }
    return c.json({ connected: true, path: vaultRoot(), notes: o.notes, folders: o.folders, sample: first?.path || null, readable: !!first, writable });
  } catch (e) { return c.json({ connected: false, reason: e.message }); }
});
