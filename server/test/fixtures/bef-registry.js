// The invented registry every BEF test shares (plan BEF, D29, D30): the LAG one plus actions of all four stages,
// views and grants, and a small stand-in for a node or an app link. No real names, addresses or tokens.
import { createHash } from 'node:crypto';
import { testRegistry } from './lag-registry.js';

const action = (id, risk, args, run, on, confirm = null) => ({
  id, label: id === 'send' ? 'Send note' : id[0].toUpperCase() + id.slice(1), risk, args, run, on, confirm
});
const view = (id, label, open, on) => ({ id, label, open, on });

const ACTIONS = {
  'desk-tool': [
    action('ping', 'read', {}, ['desk-cli', 'ping'], ['box-one']),
    action('sync', 'internal', { mode: { enum: ['fast', 'full'] } }, ['desk-cli', 'sync', '{mode}'], ['box-one']),
    action('send', 'outward', { note: 'string' }, ['desk-cli', 'send', '{note}'], ['box-one'], 'Send this note?'),
    action('wipe', 'critical', {}, ['desk-cli', 'wipe'], ['box-one'])
  ],
  'shop-app': [action('publish', 'outward', {}, ['shop-cli', 'publish'], [], 'Publish the shop page?')],
  'loop-app': [
    action('status', 'read', {}, ['agent-ops', 'status'], ['srv-main']),
    action('restart', 'outward', { name: 'string' }, ['agent-ops', 'restart-container', '{name}'], ['srv-main']),
    action('purge', 'critical', {}, ['agent-ops', 'prune-docker'], ['srv-main'], 'Remove unused images?')
  ],
  'vault-app': [action('peek', 'read', {}, ['vault-cli', 'peek'], ['box-one'])]
};
const VIEWS = {
  'desk-tool': [view('panel', 'Panel', 'http://127.0.0.1:4010/panel', ['box-one'])],
  'shop-app': [view('board', 'Board', 'https://shop-app.invalid/board', ['box-one', 'box-two'])],
  'vault-app': [view('vault', 'Vault', { app: 'Vault' }, ['box-one'])]
};

const grant = (to, app, actions, max_risk) => ({ to, app, actions, max_risk });

/** A fresh registry object on every call. */
export function befRegistry() {
  const reg = testRegistry();
  reg.rev = 'beftest00001';
  reg.apps = reg.apps.map(a => ({ ...a, actions: ACTIONS[a.id] || [], views: VIEWS[a.id] || [] }));
  reg.grants = [
    grant('lina', '*', ['*'], 'read'),
    grant('lina', 'desk-tool', ['sync', 'send'], 'outward'),
    grant('lina', 'loop-app', ['restart'], 'outward'),
    grant('hermes', 'desk-tool', ['ping', 'send'], 'outward'),
    grant('hermes', 'shop-app', ['publish'], 'outward'),
    grant('shop-app', 'desk-tool', ['sync'], 'internal'),
    grant('orch', 'desk-tool', ['ping'], 'read')
  ];
  return JSON.parse(JSON.stringify(reg));
}

/** Pair a link through POST /api/links with the master token; returns { id, token }. */
export async function pairLink(app, { name, kind, id }) {
  const res = await app.request('/api/links', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.API_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, kind, id })
  });
  const body = await res.json().catch(() => null);
  if (res.status !== 201) throw new Error(`pairLink ${res.status}: ${body && body.error}`);
  const { t } = JSON.parse(Buffer.from(String(body.code).replace(/^aos1\./, ''), 'base64url').toString('utf8'));
  return { id: body.id, token: t };
}

/** A small stand-in for a node or an app: three calls with its token. Never throws because of a status code. */
export function fakeLink(app, token) {
  const call = async (method, path, payload) => {
    const res = await app.request(path, {
      method,
      headers: { Authorization: 'Bearer ' + token, ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: payload === undefined ? undefined : JSON.stringify(payload)
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return {
    poll: (wait = 0) => call('GET', `/api/link/commands?wait=${wait}`),
    result: (id, ok, message) => call('POST', `/api/link/commands/${id}`, { ok, message }),
    snapshot: body => call('PUT', '/api/link/snapshot', body)
  };
}

export const sha256 = t => createHash('sha256').update(t).digest('hex');
