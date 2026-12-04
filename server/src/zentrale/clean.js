// Cleans the state ("Lage") an app, node or source sends into a Lage 1.0.0, or says why it can't. Everything here is
// text from another machine: clipped, typed, links only https or loopback. Never throws, imports nothing from the
// database. Contract: docs/zentrale.md.
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const KEY_RE = /^[\x21-\x7e][\x20-\x7e]{0,159}$/;
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];

/** Control characters out, white space to one space, at most n characters. */
export function cleanText(v, n) {
  return String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
}

const time = v => { const n = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(n) ? n : null; };
const id = v => (typeof v === 'string' && ID_RE.test(v) ? v : null);
const percent = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Math.min(100, Math.max(0, Math.round(Number(v)))));
const of = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
const list = (v, n, fn) => (Array.isArray(v) ? v.slice(0, n).map(x => (x && typeof x === 'object' && !Array.isArray(x) ? fn(x) : null)).filter(Boolean) : []);

/** https://… or http on loopback, at most 500 characters; else null. */
export function cleanHref(v) {
  if (typeof v !== 'string' || v.length > 500 || /[\s"'<>]/.test(v)) return null;
  let u;
  try { u = new URL(v); } catch { return null; }
  if (u.username || u.password) return null;
  if (u.protocol === 'https:') return u.hostname ? v : null;
  return u.protocol === 'http:' && LOOPBACK.includes(u.hostname) ? v : null;
}

/** Cards as D16 wants them (at most 12, rows at most 20). */
export function cleanCards(v) {
  return list(v, 12, c => {
    const cid = id(c.id), title = cleanText(c.title, 60);
    if (!cid || !title) return null;
    return { id: cid, title, rows: list(c.rows, 20, r => {
      const label = cleanText(r.label, 80);
      return label ? { label, value: cleanText(r.value, 80), percent: percent(r.percent), tone: of(r.tone, ['ok', 'warn', 'alert'], null) } : null;
    }) };
  });
}

/** One item of a Lage (an ask or a note); null when key, rev, title or level are missing. */
export function cleanItem(i) {
  const key = typeof i.key === 'string' && KEY_RE.test(i.key) ? i.key : null;
  const rev = id(i.rev), title = cleanText(i.title, 200), level = of(i.level, ['ask', 'warn', 'info'], null);
  if (!key || !rev || !title || !level) return null;
  return { key, rev, title, level, kind: id(i.kind), detail: cleanText(i.detail, 2000), push: i.push === true, href: cleanHref(i.href) };
}

/** { ok: true, lage } or { ok: false, reason }. The lage has exactly { state, line, at, cards, items, events }. */
export function cleanLage(raw, now = Date.now()) {
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'lage is not an object' };
    if (raw.state === 'off') return { ok: false, reason: 'state off is set by the Zentrale' };
    if (!['ok', 'warn', 'bad'].includes(raw.state)) return { ok: false, reason: 'state is missing or unknown' };
    const line = cleanText(raw.line, 140);
    if (!line) return { ok: false, reason: 'line is missing' };
    const at = time(raw.at);
    return { ok: true, lage: {
      state: raw.state, line, at: at == null || at > now ? now : at,
      cards: cleanCards(raw.cards),
      items: list(raw.items, 50, cleanItem),
      events: list(raw.events, 50, e => {
        const key = typeof e.key === 'string' && KEY_RE.test(e.key) ? e.key : null, title = cleanText(e.title, 200);
        if (!key || !title) return null;
        const t = time(e.at);
        return { key, at: t == null || t > now ? now : t, title, level: of(e.level, ['good', 'warn', 'bad', 'info'], 'info') };
      })
    } };
  } catch (e) {
    return { ok: false, reason: 'lage could not be read' };
  }
}
