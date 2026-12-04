import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import fs from 'node:fs';

const mem = new Map();
globalThis.localStorage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);

const calls = [];
let links = { status: 404, body: { error: 'Not found' } };
globalThis.fetch = async (url, opts = {}) => {
  calls.push({ url: String(url), method: opts.method || 'GET', body: opts.body });
  if (String(url).includes('/api/links') && (opts.method || 'GET') === 'GET') return new Response(JSON.stringify(links.body), { status: links.status });
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
};

const app = (id, state, source, extra = {}) => ({ id, name: id, data: 'private', source, state, line: 'line', at: 1, since: null, device: '', cards: [], events: [], ...extra });
const LAGE = {
  at: 1, rev: 'r1',
  ventures: [
    { id: 'alpha', name: 'Alpha', kind: 'apps', state: 'warn', line: '1 waiting for you', since: null, running: 0, items: [{ id: 'zli_1', app: 'shop-app', title: 'Approve', level: 'ask', kind: 'order', detail: '', href: null }],
      apps: [app('shop-app', 'ok', 'link', { cards: [{ title: 'Orders', rows: [{ label: 'Open', value: '2', percent: 40 }] }] }), app('shop-site', 'off', 'health', { since: 1000 })] },
    { id: 'beta', name: 'Beta', kind: 'apps', state: 'off', line: 'No status yet', since: 5, running: 0, items: [], apps: [app('desk-tool', 'off', 'link'), app('quiet-app', 'none', null)] },
    { id: 'home', name: 'Home', kind: 'apps', state: 'warn', line: 'x', since: null, running: 1, items: [{ id: 'wbk_test1', app: 'workbench', title: 'Stuck', level: 'warn', kind: 'task-blocked', detail: '', href: null }],
      apps: [app('workbench', 'ok', 'workbench-link'), app('vault-app', 'none', null)] },
    { id: 'solo', name: 'Solo', kind: 'own-tasks', state: 'warn', line: '4 open tasks', since: null, running: 0, tasks: 4, overdue: 1, hours: 6.5 }
  ],
  machines: [
    { id: 'box-one', name: 'box-one', online: true, seenAt: 1, via: 'node' },
    { id: 'box-two', name: 'box-two', online: false, seenAt: null, via: null },
    { id: 'srv-main', name: 'srv-main', online: true, seenAt: 1, via: 'self' }
  ],
  waiting: [{ id: 'zli_1', level: 'ask', venture: 'alpha' }]
};

let V;
beforeAll(async () => { V = await import('../src/core/ventures.js'); });
beforeEach(() => {
  mem.clear(); calls.length = 0; links = { status: 404, body: { error: 'Not found' } };
  mem.set('lifeOsSync', JSON.stringify({ url: 'http://test.invalid', token: 'invented-word' }));
});
const flush = () => new Promise(r => setTimeout(r, 20));

describe('LAG V1', () => {
  it('LAG V1 B2: the Ventures view is routed at #/ventures, draws ventures, apps, cards and items as they come, and asks for the lage once with seen=1', async () => {
    const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
    const line = main.split('\n').filter(l => l.includes("id: 'ventures'"));
    expect(line).toHaveLength(1);
    expect(line[0]).toContain("label: 'Ventures'");
    expect(line[0]).toContain("icon: 'plan'");
    expect(line[0]).toContain("key: 'G V'");
    expect(main.match(/G V/g)).toHaveLength(1);
    expect(main).toContain("from './views/ventures.js'");
    expect(main).toContain("'./styles/ventures.css'");
    const view = fs.readFileSync(new URL('../src/views/ventures.js', import.meta.url), 'utf8');
    const core = fs.readFileSync(new URL('../src/core/ventures.js', import.meta.url), 'utf8');
    expect(view).toContain('export default');
    expect(view).toContain("id: 'ventures'");
    expect(view).toMatch(/from '\.\.\/core\/ventures\.js'/);
    expect(view).toContain('openVentures(');
    expect(view).not.toContain('innerHTML');
    for (const t of [view, core]) { expect(t).not.toMatch(/\bprivat\b/); expect(t).not.toMatch(/\blokal\b/); }

    V.openVentures(); await flush();
    expect(calls.filter(c => c.url === 'http://test.invalid/api/zentrale/lage?seen=1')).toHaveLength(1);
    const n = calls.length;
    V.venturesData();
    expect(calls).toHaveLength(n);
    calls.length = 0;
    V.reloadVentures(); await flush();
    expect(calls.map(c => c.url)).toEqual(['http://test.invalid/api/zentrale/lage']);

    const rows = V.ventureRows(LAGE);
    expect(rows.map(r => r.id)).toEqual(['alpha', 'beta', 'home', 'solo']);
    const alpha = rows[0];
    expect(alpha).toMatchObject({ light: 'warn', waiting: 1 });
    expect(alpha.apps).toHaveLength(2);
    expect(alpha.apps[1]).toMatchObject({ light: 'off', since: 1000 });
    expect(rows[3]).toMatchObject({ tasks: 4, overdue: 1, hours: 6.5, apps: [] });
    const odd = V.ventureRows({ ventures: [{ id: 'x', name: 'X', state: 'purple', extra: 1, items: [{ id: 'i', level: 'shout' }], apps: [{ id: 'a' }] }] })[0];
    expect(odd.light).toBe('none');
    expect(odd.items).toEqual([{ id: 'i', level: 'shout' }]);
    expect(odd.apps[0].cards).toEqual([]);
    expect(odd.extra).toBe(1);
    expect(V.ventureRows(null)).toEqual([]);
    expect(V.ventureRows({})).toEqual([]);
    expect(V.ventureRows({ ventures: 'x' })).toEqual([]);
    expect(V.ventureRows([])).toEqual([]);
    expect(V.headline(LAGE)).toBe('1 waiting for you · 2 of 3 computers online');
    expect(V.headline({ ...LAGE, waiting: [] })).toMatch(/^Nothing waits for you/);
    expect(V.headline(null)).toBe('How every venture is doing, and what waits for you.');
    expect(V.lightOf('ok')).toBe('ok');
    expect(V.lightOf('none')).toBe('none');
    expect(V.lightOf(undefined)).toBe('none');
    expect(V.safeHref('https://example.invalid/x')).toBe('https://example.invalid/x');
    expect(V.safeHref('http://127.0.0.1:4010/x')).toBe('http://127.0.0.1:4010/x');
    for (const bad of ['javascript:alert(1)', 'http://example.invalid/', 'file:///x', null, 'nonsense']) expect(V.safeHref(bad)).toBe(null);
  });

  it('ventures: pairing offers only link sources and other computers, and pairs and revokes over /api/links', async () => {
    const c = V.pairChoices(LAGE);
    expect(c.apps.map(a => a.id)).toEqual(['shop-app', 'desk-tool']);
    expect(c.nodes.map(n => n.id)).toEqual(['box-one', 'box-two']);
    expect(V.pairChoices(null)).toEqual({ apps: [], nodes: [] });
    await V.pairSource({ name: 'Desk', kind: 'app', id: 'desk-tool' });
    expect(calls[0]).toMatchObject({ url: 'http://test.invalid/api/links', method: 'POST' });
    expect(JSON.parse(calls[0].body)).toEqual({ name: 'Desk', kind: 'app', id: 'desk-tool' });
    await V.revokeSource('dev_test1');
    expect(calls[1]).toMatchObject({ url: 'http://test.invalid/api/links/dev_test1', method: 'DELETE' });
    expect(() => V.sourcesData()).not.toThrow();
    await flush();
    expect(V.sourcesData().data).toBe(null);
  });
});
