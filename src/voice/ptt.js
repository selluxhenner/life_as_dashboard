// The push-to-talk strip, shown in the small `ptt` window (ptt.html) while the global key is held: it records while the
// key is down, sends the sentence to Lina when it is let go (with the open conversation and the name of this computer),
// shows her answer in one line, speaks it and hides itself. It never brings the main window forward, except to open a
// page when Lina's answer asks for one (ptt_show_main). initPttMain() is the main window's side of that.
import { platform } from '../core/platform.js';
import { apiConfig, apiFetch } from '../core/api.js';
import { openMic, holdRecord, level } from './mic.js';
import { voiceTurn } from './turn.js';

export const PTT_TEXT = {
  listening: 'Listening…', thinking: 'Thinking…', nothing: 'Nothing heard.',
  offline: 'Not connected.', error: 'Something went wrong.'
};
const CONVERSATION_MS = 2 * 60000, SHOW_MS = 2500, SHORT_MS = 1500, MAX_CHARS = 140;

/** This computer's name and system, told to the server; resolves to its hub_device name, or null on any error. */
export async function reportComputer({ invoke, apiFetch: fetchApi }) {
  try {
    const { hostname, os } = await invoke('this_computer');
    const r = await fetchApi(null, '/api/devices/self', { hostname, os }, 'PUT');
    return (r && r.hub_device) || null;
  } catch { return null; }
}

export function createPtt(deps) {
  const { invoke, openMic: open, holdRecord: hold, turn, speak: say, stopSpeaking: hush, render, report, wait, connected } = deps;
  let state = 'idle', conversationId = null, awaiting = '', computer = null, at = 0;
  let run = 0, mic = null, rec = null, starting = null;
  const set = (s, text = '') => { state = s; render({ state: s, text }); };

  Promise.resolve().then(report).then(c => { computer = c || null; }, () => {});

  // shows a closing line (or nothing), waits, then hides, unless a newer press began meanwhile
  async function finish(my, s, text, ms = SHOW_MS) {
    if (my !== run) return;
    set(s, text);
    state = 'idle';
    await wait(ms);
    if (my === run) await invoke('ptt_hide');
  }
  const release = () => { const r = rec, m = mic; rec = mic = null; let w = null; try { w = r ? r.stop() : null; } catch { /* gone */ } try { m && m.close(); } catch { /* gone */ } return w; };

  async function down() {
    if (state === 'listening') return;
    const my = ++run;
    hush();
    if (conversationId && Date.now() - at > CONVERSATION_MS) { conversationId = null; awaiting = ''; }
    set('listening', PTT_TEXT.listening);
    starting = (async () => {
      try {
        const m = await open();
        if (my !== run) { m.close(); return; }
        mic = m; rec = hold(m);
      } catch { await finish(my, 'idle', PTT_TEXT.error); }
    })();
    await starting;
  }

  async function up() {
    if (state !== 'listening') return;
    await starting;
    if (state !== 'listening') return;
    const my = run;
    const wav = release();
    if (!wav) return finish(my, 'idle', PTT_TEXT.nothing, SHORT_MS);
    if (!connected()) return finish(my, 'idle', PTT_TEXT.offline);
    set('thinking', PTT_TEXT.thinking);
    let r;
    try { r = await turn(wav, { conversationId, awaiting, computer }); }
    catch (e) { return finish(my, 'idle', e && e.kind === 'offline' ? PTT_TEXT.offline : PTT_TEXT.error); }
    if (my !== run) return;                                           // a newer press began: this answer is not shown
    conversationId = r.conversationId || null; at = Date.now();
    awaiting = (r.awaiting || []).map(a => a.id).join(',');
    const text = r.reply || r.heard;
    if (!text) return finish(my, 'idle', PTT_TEXT.nothing);
    set('speaking', text);
    if (r.reply) await say(r.reply, { lang: r.lang, audio: r.audio || undefined });
    if (my !== run) return;
    for (const u of r.ui || []) if (u && u.action === 'open_page' && u.data && u.data.page) await invoke('ptt_show_main', { page: u.data.page }).catch(() => {});
    state = 'idle';
    await wait(SHOW_MS);
    if (my === run) await invoke('ptt_hide');
  }

  async function cancel() {
    run++;
    await starting;
    hush();
    release();
    state = 'idle';
    await invoke('ptt_hide');
  }

  return { down, up, cancel, get state() { return state; }, get computer() { return computer; }, get conversationId() { return conversationId; }, get awaiting() { return awaiting; } };
}

const clip = t => { t = String(t || ''); return t.length > MAX_CHARS ? t.slice(0, MAX_CHARS - 1) + '…' : t; };

export async function startPtt() {
  if (!platform.isTauri) return;
  // tts.js reads the app state from localStorage when loaded, so it is loaded here and not at the top
  const [{ listen }, { invoke }, { speak, stopSpeaking }] = await Promise.all([import('@tauri-apps/api/event'), import('@tauri-apps/api/core'), import('./tts.js')]);
  const root = document.getElementById('ptt');
  if (!root) return;
  root.innerHTML = '<div class="line"><span class="dot"></span><span class="text"></span></div><div class="bar"><i></i></div>';
  const text = root.querySelector('.text'), fill = root.querySelector('.bar i');
  let current = 'idle', frame = 0;
  const draw = () => {
    fill.style.transform = 'scaleX(' + (current === 'listening' ? Math.min(1, level.mic) : 0) + ')';
    frame = current === 'listening' ? requestAnimationFrame(draw) : 0;
  };
  const render = ({ state, text: t }) => {
    current = state;
    root.className = state === 'idle' ? '' : state;
    text.textContent = clip(t);
    if (state === 'listening' && !frame) frame = requestAnimationFrame(draw);
    if (state !== 'listening') fill.style.transform = 'scaleX(0)';
  };
  const ptt = createPtt({
    invoke,
    openMic,
    holdRecord: m => holdRecord(m),
    turn: voiceTurn,
    speak: (t, { lang, audio }) => new Promise(done => speak(t, done, { lang, what: 'talk', audioData: audio })),
    stopSpeaking,
    render,
    report: () => reportComputer({ invoke, apiFetch }),
    wait: ms => new Promise(r => setTimeout(r, ms)),
    connected: () => !!apiConfig()
  });
  listen('ptt://down', () => ptt.down());
  listen('ptt://up', () => ptt.up());
  listen('ptt://cancel', () => ptt.cancel());
}

/** Main window: a page Lina opened from the strip (ptt_show_main shows the window and sends the page name). */
export async function initPttMain() {
  if (!platform.isTauri) return;
  const { listen } = await import('@tauri-apps/api/event');
  listen('ptt://page', e => { location.hash = '#/' + e.payload; });
}
