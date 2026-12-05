// The spoken conversation loop: Lina plays her answer piece by piece as it streams in. When Kevin talks over her she
// stops at once and listens, and his turn goes up marked as an interruption; when the cut-in was only noise (no words)
// she goes on where she was.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ spoken: [], onSpeak: null, barge: null, records: [], turns: [], liveText: '', stopped: 0 }));

vi.mock('../src/core/store.js', () => ({ notify: () => {}, state: { settings: { voice: {} } } }));
vi.mock('../src/core/api.js', () => ({ apiConfig: () => ({ url: 'https://srv.test', token: 't' }) }));
vi.mock('../src/core/fx.js', () => ({ toast: vi.fn(), tick: () => {} }));
vi.mock('../src/core/sync.js', () => ({ runSync: () => {} }));
vi.mock('../src/voice/stt.js', () => ({ canRecord: () => true }));
vi.mock('../src/voice/ui-actions.js', () => ({ runUiActions: () => {} }));
vi.mock('../src/views/assistant.js', () => ({ chatConversationId: () => 'conv_1', logVoiceExchange: () => {}, sendToAgent: async () => '' }));
vi.mock('../src/voice/tts.js', () => ({
  stopSpeaking: () => { h.stopped++; },
  speakingWhat: () => 'talk',
  speak: (text, onEnd) => { h.spoken.push(text); if (h.onSpeak && h.onSpeak(text) === 'hold') return; setTimeout(() => onEnd(), 1); }
}));
vi.mock('../src/voice/mic.js', () => ({
  openMic: async () => ({ close() {}, stop: null }),
  // each call takes the next scripted recording; the preroll it got (what he said over her) is noted
  record: async (mic, { preroll }) => { const next = h.records.shift(); h.prerolls.push(preroll); return next ? next() : null; },
  watchBarge: (mic, fire) => { h.barge = fire; return () => { if (h.barge === fire) h.barge = null; }; }
}));
vi.mock('../src/voice/live.js', () => ({
  openLive: async () => ({ ok: true, send() {}, reset() {}, close() {}, text: () => h.liveText, commit: async () => h.liveText })
}));
vi.mock('../src/voice/turn.js', () => ({
  warmLina: () => {}, prepareTurn: async () => null, prepareText: async () => null, preparedFinished: async () => true, preparedVoice: async () => null,
  voiceTurnStream: async (wav, opts, cb) => { const t = h.turns.shift(); return t(opts, cb); }
}));

const wav = () => new Blob([new Uint8Array(10)]);
const tick = ms => new Promise(r => setTimeout(r, ms));
const piece = (seq, text) => ({ seq, text, lang: 'en', audio: 'QQ==' });

beforeEach(() => {
  Object.assign(h, { spoken: [], onSpeak: null, barge: null, records: [], turns: [], liveText: '', stopped: 0, prerolls: [] });
  globalThis.window = { AudioContext: function () {} };
  vi.resetModules();
});

async function talkUntilIdle() {
  const { toggleTalk, talk } = await import('../src/voice/talk.js');
  toggleTalk();
  for (let i = 0; i < 200 && (talk.state !== 'idle' || i < 2); i++) await tick(5);
  return talk;
}

describe('Lina talks while she writes', () => {
  it('plays each piece as it arrives, before the turn is done', async () => {
    let finish;
    h.records = [wav];
    h.turns = [async (opts, cb) => {
      cb.onHeard('what do I have tomorrow');
      cb.onSay(piece(0, 'Tomorrow you have three meetings.'));
      await tick(30);
      expect(h.spoken).toEqual(['Tomorrow you have three meetings.']);   // already said while the rest is written
      cb.onSay(piece(1, 'The first is at nine with Anna.'));
      return new Promise(r => { finish = r; setTimeout(() => r({ heard: 'what do I have tomorrow', reply: 'x', awaiting: [], tools: [] }), 20); });
    }];
    const talk = await talkUntilIdle();
    expect(finish).toBeTypeOf('function');
    expect(h.spoken).toEqual(['Tomorrow you have three meetings.', 'The first is at nine with Anna.']);
    expect(talk.reply).toBe('Tomorrow you have three meetings. The first is at nine with Anna.');
  });

  it('his voice over hers stops the whole answer, and his words go up marked as an interruption', async () => {
    h.onSpeak = text => {
      if (text !== 'Tomorrow you have three meetings.') return;
      setTimeout(() => h.barge({ chunks: [new Int16Array(10)], floor: 300 }), 3);   // he starts talking during her first sentence
      return 'hold';
    };
    h.records = [wav, () => { h.liveText = 'no, the day after'; return wav(); }];
    const sent = [];
    h.turns = [
      async (opts, cb) => {
        sent.push(opts);
        cb.onSay(piece(0, 'Tomorrow you have three meetings.'));
        cb.onSay(piece(1, 'The first is at nine with Anna.'));
        await tick(40);
        return { heard: 'what do I have tomorrow', reply: 'x', awaiting: [{ id: 'act_9' }], tools: [] };
      },
      async (opts, cb) => { sent.push(opts); cb.onSay(piece(0, 'On Friday you are free.')); return { heard: 'no, the day after', reply: 'On Friday you are free.', awaiting: [], tools: [] }; }
    ];
    await talkUntilIdle();
    expect(h.spoken).toEqual(['Tomorrow you have three meetings.', 'On Friday you are free.']);   // the second piece was never played
    expect(h.prerolls[0]).toBe(null);
    expect(h.prerolls[1]).toBeTruthy();                                   // his first words start the next turn
    expect(sent[0].cut).toBe(false);
    expect(sent[1].cut).toBe(true);
    expect(sent[1].awaiting).toBe('');                                    // she never got to ask: a "yes" now approves nothing
  });

  it('a cut-in without words (a cough) lets her go on where she was', async () => {
    let first = true;
    h.onSpeak = text => {
      if (!(first && text === 'Tomorrow you have three meetings.')) return;
      first = false;
      setTimeout(() => h.barge({ chunks: [new Int16Array(10)], floor: 300 }), 3);
      return 'hold';
    };
    h.records = [wav, wav];                                               // the second recording is only the cough
    h.turns = [async (opts, cb) => {
      cb.onSay(piece(0, 'Tomorrow you have three meetings.'));
      cb.onSay(piece(1, 'The first is at nine with Anna.'));
      return { heard: 'what do I have tomorrow', reply: 'x', awaiting: [], tools: [] };
    }];
    await talkUntilIdle();
    expect(h.spoken).toEqual(['Tomorrow you have three meetings.', 'Tomorrow you have three meetings.', 'The first is at nine with Anna.']);
    expect(h.turns.length).toBe(0);                                       // nothing extra went to the server
  });

  it('a question she said in full stays open when he talks over what follows it', async () => {
    h.onSpeak = text => {
      if (text !== 'Then it goes out at once.') return;
      setTimeout(() => h.barge({ chunks: [new Int16Array(10)], floor: 300 }), 3);
      return 'hold';
    };
    h.records = [wav, () => { h.liveText = 'ja'; return wav(); }];
    const sent = [];
    h.turns = [
      async (opts, cb) => {
        cb.onSay(piece(0, 'Shall I send Max the invite?'));
        cb.onSay(piece(1, 'Then it goes out at once.'));
        await tick(20);
        return { heard: 'invite Max', reply: 'x', awaiting: [{ id: 'act_7' }], tools: [] };
      },
      async opts => { sent.push(opts); return { heard: 'ja', reply: '', awaiting: [], tools: [] }; }
    ];
    await talkUntilIdle();
    expect(sent[0].awaiting).toBe('act_7');
    expect(sent[0].cut).toBe(true);
  });

  it('he can talk during a lookup between two sentences: she listens at once, not after the lookup', async () => {
    let lookupOver = false;
    h.records = [wav, () => { expect(lookupOver).toBe(false); h.liveText = 'stop, something else'; return wav(); }];
    h.turns = [
      async (opts, cb) => {
        cb.onSay(piece(0, 'Let me look at your mails.'));
        await tick(20);
        h.barge({ chunks: [new Int16Array(10)], floor: 300 });             // during the lookup, nothing is playing
        await tick(60);
        lookupOver = true;
        cb.onSay(piece(1, 'Anna wrote twice.'));
        return { heard: 'mails', reply: 'x', awaiting: [], tools: [] };
      },
      async opts => { expect(opts.cut).toBe(true); return { heard: 'stop, something else', reply: '', awaiting: [], tools: [] }; }
    ];
    await talkUntilIdle();
    expect(h.spoken).toEqual(['Let me look at your mails.']);
    expect(h.turns.length).toBe(0);
  });

  it('after a cough she also says what was still being written when he cut in', async () => {
    let first = true;
    h.onSpeak = text => {
      if (!(first && text === 'Tomorrow you have three meetings.')) return;
      first = false;
      setTimeout(() => h.barge({ chunks: [new Int16Array(10)], floor: 300 }), 3);
      return 'hold';
    };
    h.records = [wav, wav];
    h.turns = [async (opts, cb) => {
      cb.onSay(piece(0, 'Tomorrow you have three meetings.'));
      await tick(40);                                                     // the rest comes after the cough
      cb.onSay(piece(1, 'The first is at nine with Anna.'));
      return { heard: 'what do I have tomorrow', reply: 'x', awaiting: [], tools: [] };
    }];
    await talkUntilIdle();
    expect(h.spoken).toEqual(['Tomorrow you have three meetings.', 'Tomorrow you have three meetings.', 'The first is at nine with Anna.']);
  });

  it('a tap that stops her before the question leaves nothing for a "yes" to approve', async () => {
    const mod = await import('../src/voice/talk.js');
    h.onSpeak = text => {
      if (text !== 'I found Max’s address.') return;
      setTimeout(() => mod.toggleTalk(), 3);                              // he taps while she speaks
      return 'hold';
    };
    h.records = [wav, () => { h.liveText = 'ja'; return wav(); }];
    const sent = [];
    h.turns = [
      async (opts, cb) => {
        cb.onSay(piece(0, 'I found Max’s address.'));
        cb.onSay(piece(1, 'Shall I send him the invite?'));
        await tick(20);
        return { heard: 'invite Max', reply: 'x', awaiting: [{ id: 'act_5' }], tools: [] };
      },
      async opts => { sent.push(opts); return { heard: 'ja', reply: '', awaiting: [], tools: [] }; }
    ];
    mod.toggleTalk();
    for (let i = 0; i < 200 && (mod.talk.state !== 'idle' || i < 2); i++) await tick(5);
    expect(h.spoken).toEqual(['I found Max’s address.']);
    expect(sent[0].awaiting).toBe('');
  });
});
