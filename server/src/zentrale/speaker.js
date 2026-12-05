// Speaker's computer (plan STI): which computer a sentence of Kevin's comes from, which computer a sentence names
// ("... on the PC"), and the context that carries the speaker through one voice or chat turn. Pure reads: no fetch,
// no writes. The rule applies only to sentences from Kevin (voice and chat); nothing else has a speaker.
// Every function here never throws. Docs: docs/zentrale.md, "Speaker's computer".
import { AsyncLocalStorage } from 'node:async_hooks';
import { db } from '../db.js';
import { zentraleRegistry } from './registry.js';

const store = new AsyncLocalStorage();
const OSES = ['macos', 'windows', 'linux'];
const osOf = x => (x === 'windows' || x === 'macos' ? x : 'linux');
const low = x => String(x).toLowerCase();
const active = devices => (Array.isArray(devices) ? devices : []).filter(d => d && typeof d.name === 'string' && d.status === 'active');

/** The registry name of the device a node reports (os, hostname); null when none matches. */
export function matchHost(hostname, os, registry = zentraleRegistry()) {
  try {
    if (!OSES.includes(os) || typeof hostname !== 'string') return null;
    const host = low(hostname), short = host.split('.')[0];
    const hit = v => typeof v === 'string' && (low(v) === host || low(v) === short);
    const found = ((registry && registry.devices) || []).find(d => d && osOf(d.os) === os
      && ((Array.isArray(d.hostnames) && d.hostnames.some(hit)) || hit(d.tailnet_name) || hit(d.name)));
    return found && typeof found.name === 'string' ? found.name : null;
  } catch { return null; }
}

const TAIL = /\s+(?:auf|am|an|im|on|at)\s+(?:(?:dem|den|der|meinem|meinen|the|my)\s+)?([\p{L}\p{N}-]+)$/iu;

/** The computer a sentence ends with: { device, said, rest }. device is null when unknown or ambiguous. */
export function deviceIn(text, devices = zentraleRegistry().devices) {
  const t = typeof text === 'string' ? text : '';
  try {
    const m = TAIL.exec(t);
    if (!m) return { device: null, said: null, rest: t };
    const said = low(m[1]), rest = t.slice(0, m.index).trim();
    const list = active(devices);
    const one = arr => (arr.length === 1 ? arr[0].name : null);
    const exact = list.filter(d => low(d.name) === said);
    if (exact.length) return { device: one(exact), said, rest };
    const part = list.filter(d => low(d.name).split('-').includes(said));
    if (part.length) return { device: one(part), said, rest };
    const os = said === 'mac' || said === 'macbook' ? 'macos' : said === 'pc' || said === 'windows' ? 'windows' : null;
    return { device: os ? one(list.filter(d => d.os === os)) : null, said, rest };
  } catch { return { device: null, said: null, rest: t }; }
}

/** How an answer names a computer: "the Mac" / "dem Mac"; an unknown device gives its name. */
export function whereName(device, lang = 'en', devices = zentraleRegistry().devices) {
  try {
    const de = lang === 'de';
    const d = (Array.isArray(devices) ? devices : []).find(x => x && x.name === device);
    if (d && d.os === 'macos') return de ? 'dem Mac' : 'the Mac';
    if (d && d.os === 'windows') {
      if (low(d.name).split('-').includes('laptop')) return de ? 'dem Laptop' : 'the laptop';
      return de ? 'dem PC' : 'the PC';
    }
    return device;
  } catch { return device; }
}

/** The speaker when it is one of the candidates, else null. */
export function targetFor(cands, speaker) {
  try { return Array.isArray(cands) && typeof speaker === 'string' && cands.includes(speaker) ? speaker : null; } catch { return null; }
}

/** The computer a sentence comes from: a valid hint, else hub_device of the paired device, else null. */
export function speakerOf(user, computer) {
  try {
    if (typeof computer === 'string' && /^[a-z0-9][a-z0-9-]{0,59}$/.test(computer)
      && active(zentraleRegistry().devices).some(d => d.name === computer)) return computer;
    const id = user && user.deviceId;
    if (!id || id === 'master') return null;
    const row = db.get('SELECT hub_device FROM devices WHERE id = ? AND user_id = ?', id, user.userId);
    return row && typeof row.hub_device === 'string' && row.hub_device ? row.hub_device : null;
  } catch { return null; }
}

/** Run fn with this speaker (null means no speaker); returns fn's result. */
export const withSpeaker = (device, fn) => store.run({ device: device == null ? null : device }, fn);

/** The speaker of the running turn, or null. */
export const currentSpeaker = () => { try { const s = store.getStore(); return s && s.device != null ? s.device : null; } catch { return null; } };
