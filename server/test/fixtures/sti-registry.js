// The invented registry every STI test shares (plan STI, D22): the BEF one plus hostnames for two computers and an
// app with a view on both. No real names, addresses or tokens.
import { befRegistry, fakeLink, pairLink } from './bef-registry.js';

/** A fresh registry object on every call. */
export function stiRegistry() {
  const reg = befRegistry();
  reg.rev = 'stitest00001';
  for (const d of reg.devices) {
    if (d.name === 'box-one') { d.hostnames = ['desk-one']; d.tailnet_name = 'box-one'; }
    if (d.name === 'box-two') { d.hostnames = ['TOWER-01']; d.tailnet_name = 'box-two'; }
  }
  reg.apps.push({
    id: 'cut-app', name: 'Cut Room', repo: null, role: 'Cut Room', ventures: ['home'], venture: 'home', data: 'privat', health: null,
    runs_on: [], on: ['box-one', 'box-two'], excluded_from_remote: false, lage: null, actions: [],
    views: [{ id: 'liste', label: 'Schnittliste', open: 'https://cut-app.invalid/liste', on: ['box-one', 'box-two'] }],
    provides: [], consumes: [], rev: 'cutapp000001'
  });
  const home = reg.ventures.find(v => v.id === 'home');
  if (home) home.projects.push('cut-app');
  return reg;
}

/** Pair a device with the master token (POST /api/devices/pair); returns { id, token }. */
export async function pairDevice(app, name) {
  const res = await app.request('/api/devices/pair', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.API_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, platform: 'test' })
  });
  const body = await res.json().catch(() => null);
  if (res.status !== 201) throw new Error(`pairDevice ${res.status}: ${body && body.error}`);
  return { id: body.id, token: body.token };
}

/** PUT /api/devices/self with a device token (the route comes with STI-S1); returns { status, body }. */
export async function reportComputer(app, token, hostname, os) {
  const res = await app.request('/api/devices/self', {
    method: 'PUT',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ hostname, os })
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

export { fakeLink, pairLink };
