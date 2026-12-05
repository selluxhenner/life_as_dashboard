// Lina's streamed turn: her answer arrives as JSON lines while she is still writing, so the app can play the first
// sentence at once. Lines may be split anywhere by the network; an older server without the stream still works.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/core/api.js', () => ({ apiConfig: () => ({ url: 'https://srv.test', token: 'dev-token' }) }));

const lines = evs => evs.map(e => JSON.stringify(e) + '\n').join('');
function chunked(text, sizes) {
  const bytes = new TextEncoder().encode(text);
  let at = 0, i = 0;
  return new ReadableStream({
    pull(ctrl) {
      if (at >= bytes.length) return ctrl.close();
      const n = sizes[i++ % sizes.length];
      ctrl.enqueue(bytes.slice(at, at + n)); at += n;
    }
  });
}
const wav = new Blob([new Uint8Array(100)], { type: 'audio/wav' });

beforeEach(() => { vi.resetModules(); });

describe('voiceTurnStream', () => {
  it('hands over each piece as it comes, in order, and resolves to the result', async () => {
    const evs = [
      { type: 'heard', heard: 'what do I have tomorrow' },
      { type: 'say', seq: 0, text: 'Tomorrow you have three meetings.', lang: 'en', audio: 'QQ==' },
      { type: 'tool', name: 'get_calendar' },
      { type: 'say', seq: 1, text: 'The first is at nine with Anna.', lang: 'en', audio: 'Qg==' },
      { type: 'done', heard: 'what do I have tomorrow', reply: 'Tomorrow you have three meetings. The first is at nine with Anna.', conversationId: 'conv_1', awaiting: [], tools: [], audio: null }
    ];
    const calls = [];
    globalThis.fetch = vi.fn(async (url, opts) => { calls.push([url, opts]); return new Response(chunked(lines(evs), [7, 31, 3])); });
    const { voiceTurnStream } = await import('../src/voice/turn.js');
    const got = [];
    const r = await voiceTurnStream(wav, { conversationId: 'conv_1', awaiting: 'act_1', cut: true }, {
      onHeard: h => got.push(['heard', h]), onSay: p => got.push(['say', p.seq, p.text, p.audio]), onTool: n => got.push(['tool', n])
    });
    expect(got).toEqual([
      ['heard', 'what do I have tomorrow'], ['say', 0, 'Tomorrow you have three meetings.', 'QQ=='],
      ['tool', 'get_calendar'], ['say', 1, 'The first is at nine with Anna.', 'Qg==']
    ]);
    expect(r).toMatchObject({ reply: 'Tomorrow you have three meetings. The first is at nine with Anna.', conversationId: 'conv_1' });
    expect(r.type).toBeUndefined();
    const u = new URL(calls[0][0]);
    expect(u.pathname).toBe('/api/voice/turn/stream');
    expect(Object.fromEntries(u.searchParams)).toEqual({ wake: '0', conversationId: 'conv_1', awaiting: 'act_1', cut: '1' });
    expect(calls[0][1].headers.Authorization).toBe('Bearer dev-token');
  });

  it('a prepared turn the server forgot sends the recording; an error line is thrown', async () => {
    const seen = [];
    globalThis.fetch = vi.fn(async url => {
      seen.push(url);
      if (url.includes('prepared=')) return new Response('{"error":"Unknown prepared turn"}', { status: 409 });
      return new Response(lines([{ type: 'heard', heard: 'hi' }, { type: 'error', error: 'Monthly AI budget reached' }]));
    });
    const { voiceTurnStream } = await import('../src/voice/turn.js');
    await expect(voiceTurnStream(wav, { prepared: 'prep_1' })).rejects.toThrow('Monthly AI budget reached');
    expect(seen.length).toBe(2);
    expect(seen[1]).not.toContain('prepared=');
  });

  it('an older server without the stream: the whole answer comes as one piece', async () => {
    globalThis.fetch = vi.fn(async url => (url.includes('/turn/stream')
      ? new Response('Not found', { status: 404 })
      : new Response(JSON.stringify({ heard: 'hi', reply: 'Hi Kevin.', lang: 'en', audio: 'QQ==', conversationId: 'conv_2' }))));
    const { voiceTurnStream } = await import('../src/voice/turn.js');
    const says = [];
    const r = await voiceTurnStream(wav, {}, { onSay: p => says.push(p) });
    expect(says).toEqual([{ seq: 0, text: 'Hi Kevin.', lang: 'en', audio: 'QQ==' }]);
    expect(r).toMatchObject({ reply: 'Hi Kevin.', audio: null, conversationId: 'conv_2' });
  });

  it('an answer that breaks off before its result is an error, not a silent turn', async () => {
    globalThis.fetch = vi.fn(async () => new Response(lines([{ type: 'say', seq: 0, text: 'Tomorrow', lang: 'en', audio: null }])));
    const { voiceTurnStream } = await import('../src/voice/turn.js');
    await expect(voiceTurnStream(wav)).rejects.toThrow(/broke off/);
  });
});
