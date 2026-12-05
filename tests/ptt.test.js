// The push-to-talk strip, with faked deps: no Tauri, no network.
import { describe, it, expect, vi } from 'vitest';
import { createPtt, reportComputer, PTT_TEXT } from '../src/voice/ptt.js';
import { holdRecord } from '../src/voice/mic.js';
import { readFileSync } from 'node:fs';

const WAV = { size: 1000 };
function setup(over = {}) {
  const calls = [], renders = [], invokes = [];
  const rec = { stop: vi.fn(() => WAV) };
  const mic = { close: vi.fn() };
  const deps = {
    invoke: async (cmd, args) => { invokes.push(args ? [cmd, args] : [cmd]); },
    openMic: vi.fn(async () => mic),
    holdRecord: vi.fn(() => rec),
    turn: vi.fn(async (w, o) => { calls.push([w, { ...o }]); return { heard: 'hi', reply: 'Hello', lang: 'en', audio: 'AAA', conversationId: null, awaiting: [], ui: [] }; }),
    speak: vi.fn(async () => {}),
    stopSpeaking: vi.fn(),
    render: s => renders.push(s),
    report: async () => 'box-one',
    wait: vi.fn(async () => {}),
    connected: () => true,
    ...over
  };
  return { ptt: createPtt(deps), deps, calls, renders, invokes, rec, mic };
}

describe('push-to-talk strip', () => {
  it('STI P1 B1: holding records, letting go sends with conversation, awaiting and computer, and only open_page calls the main window', async () => {
    const t = setup();
    await t.ptt.down();
    expect(t.deps.openMic).toHaveBeenCalledTimes(1);
    expect(t.deps.holdRecord).toHaveBeenCalledTimes(1);
    expect(t.renders).toContainEqual({ state: 'listening', text: 'Listening…' });
    await t.ptt.up();
    expect(t.calls).toEqual([[WAV, { conversationId: null, awaiting: '', computer: 'box-one' }]]);
    expect(t.renders.map(r => r.state)).toEqual(['listening', 'thinking', 'speaking']);
    expect(t.renders.at(-1).text).toBe('Hello');
    expect(t.deps.speak).toHaveBeenCalledWith('Hello', { lang: 'en', audio: 'AAA' });
    expect(t.deps.wait).toHaveBeenCalledWith(2500);
    expect(t.invokes).toEqual([['ptt_hide']]);

    // conversation and open ids carry over
    const u = setup({ turn: vi.fn(async () => ({ heard: 'x', reply: 'ok', conversationId: 'conv_a', awaiting: [{ id: 'cmd_1' }, { id: 'act_2' }] })) });
    await u.ptt.down(); await u.ptt.up();
    await u.ptt.down(); await u.ptt.up();
    expect(u.deps.turn.mock.calls[1][1]).toMatchObject({ conversationId: 'conv_a', awaiting: 'cmd_1,act_2' });

    // only open_page reaches the main window
    const v = setup({ turn: vi.fn(async () => ({ heard: 'x', reply: 'ok', ui: [{ action: 'open_page', data: { page: 'needs' } }, { action: 'add_task', data: {} }] })) });
    await v.ptt.down(); await v.ptt.up();
    expect(v.invokes.filter(i => i[0] !== 'ptt_hide')).toEqual([['ptt_show_main', { page: 'needs' }]]);

    // a tap discards the recording
    const w = setup();
    await w.ptt.down(); await w.ptt.cancel();
    expect(w.deps.turn).not.toHaveBeenCalled();
    expect(w.invokes).toEqual([['ptt_hide']]);
    expect(w.rec.stop).toHaveBeenCalled();

    // a second down while listening does nothing
    const x = setup();
    await x.ptt.down(); await x.ptt.down();
    expect(x.deps.openMic).toHaveBeenCalledTimes(1);
  });

  it('STI P1 B2: holdRecord returns 16 kHz WAV or null, the strip reports its computer, and errors read in English', async () => {
    const RATE = 48000, FRAME = 2048, MS = (FRAME / RATE) * 1000;
    const feed = (mic, ms) => { for (let t = 0; t < ms; t += MS) mic.sink(Float32Array.from({ length: FRAME }, (_, i) => 0.3 * Math.sin(i / 8)), RATE); };
    const m1 = {}, h1 = holdRecord(m1);
    feed(m1, 600);
    const w = h1.stop();
    expect(w.type).toBe('audio/wav');
    expect(Math.abs((w.size - 44) / 32 - 600)).toBeLessThanOrEqual(50);
    expect(m1.sink).toBe(null);
    const m2 = {}, h2 = holdRecord(m2);
    feed(m2, 200);
    expect(h2.stop()).toBe(null);

    const body = { hostname: 'desk-one.local', os: 'macos' };
    const apiFetch = vi.fn(async () => ({ ok: true, hub_device: 'box-one' }));
    expect(await reportComputer({ invoke: async () => body, apiFetch })).toBe('box-one');
    expect(apiFetch).toHaveBeenCalledWith(null, '/api/devices/self', body, 'PUT');
    expect(await reportComputer({ invoke: async () => { throw new Error('x'); }, apiFetch })).toBe(null);
    expect(await reportComputer({ invoke: async () => body, apiFetch: async () => { throw { kind: 'offline' }; } })).toBe(null);

    const last = async over => { const t = setup(over); await t.ptt.down(); await t.ptt.up(); return t; };
    let t = await last({ connected: () => false });
    expect(t.deps.turn).not.toHaveBeenCalled();
    expect(t.renders.at(-1).text).toBe('Not connected.');
    expect(t.invokes).toEqual([['ptt_hide']]);
    t = await last({ turn: async () => { throw { kind: 'offline' }; } });
    expect(t.renders.at(-1).text).toBe('Not connected.');
    expect(t.invokes).toEqual([['ptt_hide']]);
    t = await last({ turn: async () => { throw new Error('boom'); } });
    expect(t.renders.at(-1).text).toBe('Something went wrong.');
    expect(t.invokes).toEqual([['ptt_hide']]);
    t = await last({ turn: async () => ({}) });
    expect(t.renders.at(-1).text).toBe('Nothing heard.');
    expect(t.invokes).toEqual([['ptt_hide']]);

    expect(PTT_TEXT).toEqual({ listening: 'Listening…', thinking: 'Thinking…', nothing: 'Nothing heard.', offline: 'Not connected.', error: 'Something went wrong.' });
    expect(readFileSync('src/voice/ptt.js', 'utf8')).not.toMatch(/[äöüÄÖÜß]/);
  });
});
