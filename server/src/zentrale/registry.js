// Zentrale registry: registry.json from the hub repo (pulled by hub/registry.js), kept in memory and in
// DATA_DIR/zentrale-registry.json. A broken pull keeps the last good one. Reads only. Docs: docs/zentrale.md.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from '../config.js';

const FILE = () => resolve(config.dataDir, 'zentrale-registry.json');
const empty = () => ({ v: 1, rev: null, apps: [], ventures: [], grants: [], devices: [], pulledAt: null, error: null });
let current = null;

function load() {
  if (current) return current;
  try { current = existsSync(FILE()) ? { ...empty(), ...JSON.parse(readFileSync(FILE(), 'utf8')) } : null; } catch { current = null; }
  return current || (current = empty());
}

function save() {
  try { writeFileSync(FILE(), JSON.stringify(current)); } catch (e) { console.error('zentrale registry: save', e.message); }
}

/** { v, rev, apps, ventures, grants, devices, pulledAt, error }; empty lists and rev null before the first pull. */
export const zentraleRegistry = () => load();

export const appOf = id => load().apps.find(a => a && a.id === id) || null;

/** The app's name without a trailing bracket: "Hermes (ops agent)" becomes "Hermes". */
export const labelOf = app => String((app && (app.name || app.id)) || '').replace(/\s*\([^)]*\)\s*$/, '').trim() || String((app && app.id) || '');

/** The device the Zentrale itself runs on. */
export const ownDevice = () => process.env.ZENTRALE_DEVICE || 'hetzner-main';

/** Take a parsed registry.json. Invalid: the old one stays and error says why. */
export function setRegistry(raw, now = Date.now()) {
  const prev = load();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.v !== 1 || !Array.isArray(raw.apps)) {
    const error = 'registry.json: ' + (!raw || typeof raw !== 'object' || Array.isArray(raw) ? 'not an object' : raw.v !== 1 ? 'v is not 1' : 'apps is not a list');
    current = { ...prev, error };
    save();
    return { ok: false, error };
  }
  const list = x => (Array.isArray(x) ? x : []);
  current = { v: 1, rev: raw.rev == null ? null : String(raw.rev), apps: raw.apps, ventures: list(raw.ventures), grants: list(raw.grants), devices: list(raw.devices), pulledAt: now, error: null };
  save();
  return { ok: true, rev: current.rev };
}

/** A pull that failed: keep the last good registry and say why. */
export function setRegistryError(message) {
  current = { ...load(), error: String(message).slice(0, 200) };
  save();
}

/** Forget the memory; the next read comes from disk. */
export const resetZentraleRegistry = () => { current = null; };
