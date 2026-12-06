// Zentrale links: an app or a node (one service per computer) connects out with its own link token and sends its
// picture. This file pairs and revokes the links and takes the pictures; it never calls an address or a computer
// (D2). Everything a picture says is text from another machine: cleaned, stored, shown, never followed (D4).
// Contract: docs/zentrale.md.
import { createHash } from 'node:crypto';
import { db, j } from '../db.js';
import { HttpError } from '../http.js';
import { config } from '../config.js';
import { pairDevice } from '../auth.js';
import { notify } from '../notify/index.js';
import { addFeed } from '../lina/feed.js';
import { zentraleRegistry, appOf, labelOf } from './registry.js';
import { cleanLage, cleanText } from './clean.js';
import { endPolls } from './commands.js';

const ONLINE_MS = 3 * 60000;
const EVENT_MAX_AGE_MS = 6 * 3600000;
const MAX_APPS = 100;
const MAX_PUSHES = 3;
const REF_MAX = 200;
const REV_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const NODE_FROM = ['http', 'file', 'cmd'];

const bad = reason => new HttpError(400, reason);
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);

/* ---------- pairing ---------- */

/** Pairs a declared source. The token is only in the returned code (and, hashed, in devices). */
export function pairLink({ name, kind, id } = {}) {
  const label = typeof name === 'string' ? name.trim() : '';
  if (label.length < 1 || label.length > 40) throw bad('name must be 1 to 40 characters');
  if (kind !== 'app' && kind !== 'node') throw bad('kind must be app or node');
  if (kind === 'app') {
    const app = typeof id === 'string' ? appOf(id) : null;
    if (!app) throw bad('id is not an app of the registry');
    if (app.data === 'lokal') throw bad(`${app.id} is lokal and never leaves its machine`);
  } else if (typeof id !== 'string' || !zentraleRegistry().devices.some(d => d && d.name === id)) {
    throw bad('id is not a device of the registry');
  }
  const made = db.tx(() => {
    const d = pairDevice({ name: label, platform: 'link', scope: 'link' });
    db.run('INSERT INTO links (id, name, kind, source_id, created_at) VALUES (?, ?, ?, ?, ?)', d.id, label, kind, id, Date.now());
    return d;
  });
  return { id: made.id, name: label, kind, source: id, code: 'aos1.' + Buffer.from(JSON.stringify({ u: config.publicUrl, t: made.token })).toString('base64url') };
}

/** Revokes exactly this one link, forgets the pictures it sent and ends its waiting polls at once (no command). */
export function unpairLink(id) {
  db.tx(() => {
    if (!db.get('SELECT 1 FROM links WHERE id = ?', id)) throw new HttpError(404, 'No such link');
    db.run("UPDATE devices SET revoked = 1 WHERE id = ? AND scope = 'link'", id);
    db.run('DELETE FROM links WHERE id = ?', id);
    db.run('DELETE FROM app_lage WHERE link_id = ?', id);
  });
  endPolls(id);
}

/** The live links, oldest first. No token, no hash, no code. */
export function listLinks(now = Date.now()) {
  return db.all(`SELECT l.id, l.name, l.kind, l.source_id, l.seen_at, l.snapshot_at, l.created_at FROM links l
    JOIN devices d ON d.id = l.id WHERE d.revoked = 0 ORDER BY l.created_at, l.rowid`)
    .map(r => ({ id: r.id, name: r.name, kind: r.kind, source: r.source_id, seenAt: r.seen_at, snapshotAt: r.snapshot_at, createdAt: r.created_at,
      online: r.seen_at != null && now - r.seen_at < ONLINE_MS }));
}

/* ---------- pictures ---------- */

/** Why this app of the picture is refused for this link, or null. The first rule that applies is the reason. */
function refusal(link, entry, app, now) {
  if (!app) return { reason: 'unknown app' };
  if (link.kind === 'app') {
    if (app.id !== link.source_id) return { reason: "not this source's app" };
    if (!app.lage || app.lage.from !== 'push') return { reason: 'lage.from is not push' };
  } else if (!app.lage || !NODE_FROM.includes(app.lage.from) || !(Array.isArray(app.on) && app.on.includes(link.source_id))) {
    return { reason: 'not read on this device' };
  }
  const r = cleanLage(entry.lage, now);
  return r.ok ? { lage: r.lage } : { reason: 'lage: ' + r.reason };
}

/** Takes one picture (app-link 1.0.0). Returns { ok, apps, rejected }. */
export async function putLinkSnapshot(deviceId, raw, now = Date.now()) {
  const link = db.get('SELECT id, kind, source_id FROM links WHERE id = ?', deviceId);
  if (!link) throw new HttpError(404, 'Not a paired source');
  if (!isObject(raw)) throw bad('snapshot: not a JSON object');
  if (raw.v !== 1) throw bad('snapshot: v must be 1');
  if (!Array.isArray(raw.apps)) throw bad('snapshot: apps must be a list');
  if (raw.apps.length > MAX_APPS) throw bad('snapshot: more than 100 apps');
  const source = isObject(raw.source) ? raw.source : {};
  if (source.kind !== link.kind || source.id !== link.source_id) throw new HttpError(403, 'snapshot: source does not match this token');
  for (const e of raw.apps) {
    const app = isObject(e) && typeof e.id === 'string' ? appOf(e.id) : null;
    if (app && app.data === 'lokal') throw new HttpError(422, `snapshot: ${app.id} is lokal and never leaves its machine`);
  }

  const accepted = [], rejected = [], undo = [];
  const prevLink = db.get('SELECT seen_at, snapshot_at FROM links WHERE id = ?', link.id);
  db.tx(() => {
    for (const e of raw.apps) {
      const entry = isObject(e) ? e : {};
      const app = typeof entry.id === 'string' ? appOf(entry.id) : null;
      const res = refusal(link, entry, app, now);
      if (!res.lage) { rejected.push({ id: typeof entry.id === 'string' ? cleanText(entry.id, 80) : '(no id)', reason: res.reason }); continue; }
      const device = link.kind === 'node' ? link.source_id : '';
      const prev = db.get('SELECT * FROM app_lage WHERE user_id = 1 AND app_id = ? AND device = ?', app.id, device);
      undo.push({ app_id: app.id, device, prev });
      const rev = typeof entry.rev === 'string' && REV_RE.test(entry.rev) ? entry.rev : null;
      db.run(`INSERT INTO app_lage (app_id, device, source, link_id, rev, lage, at) VALUES (?, ?, 'link', ?, ?, ?, ?)
        ON CONFLICT (user_id, app_id, device) DO UPDATE SET source = 'link', link_id = excluded.link_id, rev = excluded.rev, lage = excluded.lage, at = excluded.at`,
        app.id, device, link.id, rev, j.str(res.lage), now);
      accepted.push({ app, lage: res.lage, prev: prev ? parsePrev(prev.lage) : [] });
    }
    db.run('UPDATE links SET seen_at = ?, snapshot_at = ? WHERE id = ?', now, now, link.id);
  });

  try { await tell(accepted, now); }
  catch (e) {
    if (!(e instanceof PushFailed)) console.error('zentrale: feed and push', e.message);
    else {
      // The notification could not be stored: put the picture back as it was, so the source's retry finds the items new again.
      db.tx(() => {
        for (const u of undo) {
          if (u.prev) db.run('UPDATE app_lage SET source = ?, link_id = ?, rev = ?, lage = ?, at = ? WHERE user_id = 1 AND app_id = ? AND device = ?', u.prev.source, u.prev.link_id, u.prev.rev, u.prev.lage, u.prev.at, u.app_id, u.device);
          else db.run('DELETE FROM app_lage WHERE user_id = 1 AND app_id = ? AND device = ?', u.app_id, u.device);
        }
        db.run('UPDATE links SET seen_at = ?, snapshot_at = ? WHERE id = ?', prevLink.seen_at, prevLink.snapshot_at, link.id);
        for (const ref of e.refs) db.run('DELETE FROM lina_feed WHERE ref = ?', ref);
      });
      console.error('zentrale: notification not stored, picture undone', e.cause && e.cause.message);
      throw new HttpError(503, 'Could not store the notification, send the picture again');
    }
  }
  return { ok: true, apps: accepted.length, rejected };
}

/* ---------- feed and push (D23) ---------- */

const itemId = (app, key, rev) => 'zli_' + createHash('sha256').update(`${app}\n${key}\n${rev}`).digest('hex').slice(0, 16);
const known = ref => !!db.get('SELECT 1 FROM lina_feed WHERE ref = ?', ref);
const toldBefore = id => !!db.get('SELECT 1 FROM notifications WHERE ref = ?', 'zl:' + id);
/** The ref exactly as addFeed stores it (blanks collapsed, 200 characters). */
const clipRef = r => r.replace(/\s+/g, ' ').trim().slice(0, REF_MAX);
/** The event ref of D23. A key that addFeed would alter (odd blanks, too long) gets a hash instead, so no two keys share a ref. */
function eventRef(app, key) {
  const ref = 'zle:' + app + ':' + key;
  return clipRef(ref) === ref ? ref : 'zle:' + app + ':h' + createHash('sha256').update(key).digest('hex').slice(0, 32);
}
const parsePrev = text => { try { const l = JSON.parse(text); return Array.isArray(l.items) ? l.items : []; } catch { return []; } };
class PushFailed extends Error { constructor(cause, refs) { super('push not stored'); this.cause = cause; this.refs = refs; } }
const EVENT_LEVEL = { good: 'good', warn: 'warn', bad: 'alert', info: 'info' };

/** New asks and young events go into Lina's feed once; new asks with push go to the phone. Never throws out of a picture. */
async function tell(accepted, now) {
  const fresh = [];
  for (const { app, lage, prev } of accepted) {
    const label = labelOf(app);
    for (const it of lage.items) {
      if (it.level !== 'ask') continue;
      const id = itemId(app.id, it.key, it.rev);
      const ref = 'zli:' + id;
      if (known(ref)) continue;
      // an item the last stored picture already had was told before, even when the feed has been cleaned since
      if (prev.some(p => p && p.key === it.key && p.rev === it.rev)) continue;
      try { addFeed({ source: 'zentrale', kind: 'ask', title: `${label} · ${it.title}`, body: it.detail.slice(0, 300), level: 'warn', url: '#/ventures', ref, at: now }); }
      catch (e) { console.error('zentrale: feed', e.message); continue; }
      if (it.push && !toldBefore(id)) fresh.push({ id, ref, label, item: it, data: app.data });
    }
    for (const ev of lage.events) {
      if (now - ev.at >= EVENT_MAX_AGE_MS) continue;
      const ref = eventRef(app.id, ev.key);
      if (known(ref)) continue;
      try { addFeed({ source: 'zentrale', kind: 'event', title: `${label} · ${ev.title}`, level: EVENT_LEVEL[ev.level] || 'info', url: '#/ventures', ref, at: ev.at }); }
      catch (e) { console.error('zentrale: feed', e.message); }
    }
  }
  if (!fresh.length) return;
  const calls = fresh.length > MAX_PUSHES
    ? [{ id: fresh[0].id, refs: fresh.map(f => f.ref), title: `${fresh.length} things need you`, body: 'Open Ventures to see them.' }]
    : fresh.map(f => f.data === 'offen'
      ? { id: f.id, refs: [f.ref], title: `${f.label}: ${f.item.title.slice(0, 110)}`, body: f.item.detail.slice(0, 300) || f.item.title }
      : { id: f.id, refs: [f.ref], title: `${f.label}: something needs you`, body: 'Open Ventures to see it.' });
  for (let i = 0; i < calls.length; i++) {
    const c = calls[i];
    try { await notify({ title: c.title, body: c.body, url: '#/ventures', priority: 4, kind: 'agent', ref: 'zl:' + c.id, feed: false }); }
    catch (e) { throw new PushFailed(e, calls.slice(i).flatMap(x => x.refs)); }
  }
}
