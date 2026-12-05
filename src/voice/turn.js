// One spoken exchange with Lina in one request: the recording goes up, the transcript, her answer and its audio come
// back (/api/voice/turn). Used by push-to-talk and the desktop's "Hey Lina".
import { apiConfig } from '../core/api.js';

const base = cfg => cfg.url.replace(/\/+$/, '');

/** Tell the server Kevin started talking, so Lina's model is ready by the time he stops. Fire and forget. */
export function warmLina() {
  const cfg = apiConfig();
  if (!cfg) return;
  fetch(base(cfg) + '/api/voice/warm', { method: 'POST', headers: { Authorization: 'Bearer ' + cfg.token } }).catch(() => {});
}

/**
 * voiceTurn(audio: Blob | Uint8Array, {type, conversationId, awaiting, wake, context})
 * -> {heard, reply, lang, conversationId, awaiting:[{id, summary}], tools, listen, audio (base64 mp3 | null), falseWake?}
 */
export async function voiceTurn(audio, { type = audio.type || 'audio/webm', conversationId = null, awaiting = '', wake = false, context = null, prepared = null, cut = false, computer = null } = {}) {
  const cfg = apiConfig();
  if (!cfg) throw new Error('Pair this device in Settings to talk to Lina.');
  const q = new URLSearchParams({ wake: wake ? '1' : '0' });
  if (conversationId) q.set('conversationId', conversationId);
  if (awaiting) q.set('awaiting', awaiting);
  if (context) q.set('context', context);
  if (computer) q.set('computer', computer);                    // which computer this is (push-to-talk)
  if (cut) q.set('cut', '1');                                   // he talked over her last answer
  // prepared: what he said was sent when he paused (prepareTurn), so only the id goes up; unknown to the server → the audio
  const send = id => fetch(base(cfg) + '/api/voice/turn?' + q + (id ? '&prepared=' + encodeURIComponent(id) : ''), {
    method: 'POST', headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': type }, body: id ? null : audio
  });
  let res;
  try {
    res = await send(prepared);
    if (prepared && res.status === 409) res = await send(null);
  } catch { throw new Error('Lina couldn’t reach your server.'); }
  const r = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(r.error || 'Lina couldn’t answer (' + res.status + ')');
  return r;
}

/**
 * The same turn, streamed (/api/voice/turn/stream): her answer comes sentence by sentence with its voice while she is
 * still writing. onHeard(text), onSay({seq, text, lang, audio}), onTool(name) as they come; resolves to the same
 * result as voiceTurn (without audio). An older server without the stream gets voiceTurn, its answer as one piece.
 */
export async function voiceTurnStream(audio, opts = {}, { onHeard, onSay, onTool } = {}) {
  const { type = audio.type || 'audio/webm', conversationId = null, awaiting = '', wake = false, context = null, prepared = null, cut = false } = opts;
  const cfg = apiConfig();
  if (!cfg) throw new Error('Pair this device in Settings to talk to Lina.');
  const q = new URLSearchParams({ wake: wake ? '1' : '0' });
  if (conversationId) q.set('conversationId', conversationId);
  if (awaiting) q.set('awaiting', awaiting);
  if (context) q.set('context', context);
  if (cut) q.set('cut', '1');
  const send = id => fetch(base(cfg) + '/api/voice/turn/stream?' + q + (id ? '&prepared=' + encodeURIComponent(id) : ''), {
    method: 'POST', headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': type }, body: id ? null : audio
  });
  let res;
  try {
    res = await send(prepared);
    if (prepared && res.status === 409) res = await send(null);
  } catch { throw new Error('Lina couldn’t reach your server.'); }
  if (res.status === 404) {
    const r = await voiceTurn(audio, opts);
    if (r.heard) onHeard?.(r.heard);
    if (r.reply) onSay?.({ seq: 0, text: r.reply, lang: r.lang, audio: r.audio });
    return { ...r, audio: null };
  }
  if (!res.ok) {
    const r = await res.json().catch(() => ({}));
    throw new Error(r.error || 'Lina couldn’t answer (' + res.status + ')');
  }
  let result = null;
  const take = line => {
    if (!line.trim()) return;
    let ev;
    try { ev = JSON.parse(line); } catch { return; }
    if (ev.type === 'heard') onHeard?.(ev.heard);
    else if (ev.type === 'say') onSay?.(ev);
    else if (ev.type === 'tool') onTool?.(ev.name);
    else if (ev.type === 'done') { const { type: _t, ...r } = ev; result = r; }
    else if (ev.type === 'error') throw new Error(ev.error || 'Lina couldn’t answer');
  };
  try {
    if (res.body && res.body.getReader) {
      const reader = res.body.getReader(), dec = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) { take(buf.slice(0, nl)); buf = buf.slice(nl + 1); }
        }
        take(buf + dec.decode());
      } catch (e) { reader.cancel().catch(() => {}); throw e; }   // an error line: no need to keep the connection
    } else (await res.text()).split('\n').forEach(take);
  } catch (e) {
    throw e instanceof Error && e.message && !/network|fetch|aborted/i.test(e.message) ? e : new Error('Lina couldn’t reach your server.');
  }
  if (!result) throw new Error('Lina’s answer broke off.');
  return result;
}

/**
 * Kevin paused: send what he said so far, so the server transcribes it and thinks the answer through while the app
 * waits to be sure he is done. Nothing is changed until voiceTurn(…, {prepared: id}). Resolves to the id, or null.
 */
export async function prepareTurn(audio, type = audio.type || 'audio/wav') {
  const cfg = apiConfig();
  if (!cfg) return null;
  try {
    const res = await fetch(base(cfg) + '/api/voice/prepare', { method: 'POST', headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': type }, body: audio });
    return res.ok ? (await res.json()).id || null : null;
  } catch { return null; }
}

/**
 * The same with the words instead of the audio (live transcription): the answer is immediate,
 * {id, heard, finished} or null. The server voices the likely answer ahead when the request is finished.
 */
export async function prepareText(text) {
  const cfg = apiConfig();
  if (!cfg) return null;
  try {
    const res = await fetch(base(cfg) + '/api/voice/prepare', { method: 'POST', headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

/** The voice of the answer the server expects for a prepared turn, as base64 mp3, or null. */
export async function preparedVoice(id) {
  const cfg = apiConfig();
  try {
    const res = await fetch(base(cfg) + '/api/voice/prepare/' + encodeURIComponent(id) + '/voice', { headers: { Authorization: 'Bearer ' + cfg.token } });
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  } catch { return null; }
}

/** Was the sentence up to that pause a finished request? false keeps the app listening; when unsure, true. */
export async function preparedFinished(id) {
  const cfg = apiConfig();
  try {
    const res = await fetch(base(cfg) + '/api/voice/prepare/' + encodeURIComponent(id), { headers: { Authorization: 'Bearer ' + cfg.token } });
    return res.ok ? (await res.json()).finished !== false : true;
  } catch { return true; }
}
