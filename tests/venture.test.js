import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';

const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

const bench = (app, extra = {}) => ({ app, name: app, data: 'private', source: 'link', state: 'ok', line: 'fine', at: 1, since: null, device: 'box-one', cards: [], events: [], items: [], actions: [], views: [], ...extra });
const PAGE = {
  at: 5, rev: 'r1', here: 'box-one',
  venture: { id: 'gamma', name: 'Gamma', kind: 'apps', state: 'warn', line: '1 waiting for you', since: 3, running: 1, tasks: null, overdue: null, hours: null },
  benches: [
    bench('note-app', { views: [{ id: 'board', label: 'Board', on: ['box-one', 'box-two'], here: true }] }),
    bench('dock-app', { state: 'weird', actions: [
      { id: 'publish', label: 'Publish', risk: 'outward', args: { note: 'string' }, confirm: 'Publish now?' },
      { id: 'purge', label: '', risk: 'critical', args: {}, confirm: null },
      { id: 'sync', label: 'Sync', risk: 'read', args: { mode: { enum: ['fast', 'full'] } }, confirm: null }] }),
    bench('mill-app', { data: 'lokal', actions: [{ id: 'x', risk: 'read' }], views: [{ id: 'panel', label: 'Panel', on: ['box-one'], here: true }] })
  ],
  product: {
    plans: [{ id: 'p1', title: 'Plan one', state: 'running', done: 1, total: 4, step: 'A1', haupt: false }],
    hauptplaene: [{ id: 'h1', title: 'Main', state: 'running', done: 2, total: 5, phases: [{ id: 'f1', title: 'Phase', status: 'done', done: 1, total: 1 }] }],
    health: [{ app: 'dock-app', name: 'Dock', state: 'ok', line: 'up', at: 2 }],
    events: [{ app: 'dock-app', name: 'Dock', key: 'k', title: 'Deployed', level: 'info', at: 4 }]
  },
  layouts: [
    { id: 'work', label: 'Work', open: [{ app: 'note-app', view: 'board', label: 'Board', appLabel: 'Notes' }], skipped: [{ app: 'mill-app', view: 'panel', label: 'Mill Panel', reason: 'not on box-two' }] }
  ]
};

let V;
beforeAll(async () => { V = await import('../src/core/venture.js'); });

describe('VEN A1 B1', () => {
  it('VEN A1 B1: pageModel turns a venture page into benches with light, stage and fields, a product part and layouts', () => {
    const m = V.pageModel(PAGE);
    expect(m.venture).toMatchObject({ id: 'gamma', name: 'Gamma', light: 'warn', running: 1 });
    expect(m.here).toBe('box-one');
    expect(m.benches.map(b => b.app)).toEqual(['note-app', 'dock-app', 'mill-app']);
    const dock = m.benches[1];
    expect(dock.light).toBe('none');
    const [publish, purge, sync] = dock.actions;
    expect(publish).toMatchObject({ id: 'publish', riskText: 'Asks you first', tone: 'warn', confirm: 'Publish now?' });
    expect(publish.fields).toEqual([{ name: 'note', kind: 'text' }]);
    expect(purge).toMatchObject({ label: 'purge', riskText: 'Needs your typed yes', tone: 'alert', confirm: null });
    expect(sync.fields).toEqual([{ name: 'mode', kind: 'choice', options: ['fast', 'full'] }]);
    expect(sync).toMatchObject({ riskText: 'Runs at once', tone: 'plain' });
    expect(m.benches[2].actions).toEqual([]);
    expect(m.benches[2].views).toHaveLength(1);
    expect(m.benches[0].views[0]).toMatchObject({ id: 'board', on: ['box-one', 'box-two'], here: true });
    expect(m.product.plans).toHaveLength(1);
    expect(m.product.hauptplaene[0].phases).toHaveLength(1);
    expect(m.product.health[0]).toMatchObject({ app: 'dock-app', light: 'ok' });
    expect(m.product.events[0].title).toBe('Deployed');
    expect(m.layouts[0].id).toBe('work');
    expect(m.layouts[0].open).toHaveLength(1);
    expect(m.layouts[0].skipped[0]).toMatchObject({ label: 'Mill Panel', reason: 'not on box-two' });
  });

  it('VEN A1 B1: pageModel never throws and gives empty lists for missing or broken parts', () => {
    for (const bad of [null, undefined, {}, [], 'x', 7, { benches: 7 }, { benches: [null, 3, 'x'], product: 'x', layouts: {} }, { benches: [{}] }, { benches: [{ app: 'a', actions: 'x', views: [null] }] }]) {
      expect(() => V.pageModel(bad)).not.toThrow();
      const m = V.pageModel(bad);
      expect(Array.isArray(m.benches) && Array.isArray(m.layouts)).toBe(true);
      expect(m.product).toMatchObject({ plans: [], hauptplaene: [], health: [], events: [] });
    }
    expect(V.pageModel(null).benches).toEqual([]);
    expect(V.pageModel({ benches: [{ app: 'a' }] }).benches[0]).toMatchObject({ actions: [], views: [], cards: [], events: [], items: [] });
    expect(V.argFields(null)).toEqual([]);
    expect(V.argFields({ n: 'number', t: 'boolean', s: 'string', o: 5 }).map(f => f.kind)).toEqual(['number', 'toggle', 'text', 'text']);
  });

  it('VEN A1 B1: an unknown stage reads Unknown stage in alert, an unknown state has the light none', () => {
    expect(V.riskText('shout')).toBe('Unknown stage');
    expect(V.riskText(undefined)).toBe('Unknown stage');
    expect(V.riskText('toString')).toBe('Unknown stage');
    const m = V.pageModel({ benches: [{ app: 'a', state: 'purple', actions: [{ id: 'z', risk: 'shout' }] }] });
    expect(m.benches[0].light).toBe('none');
    expect(m.benches[0].actions[0]).toMatchObject({ riskText: 'Unknown stage', tone: 'alert' });
    expect(Object.keys(V.RISK)).toEqual(['read', 'internal', 'outward', 'critical']);
  });

  it('VEN A1 B1: ventureIdOf reads the id only from #/venture/<id>, pagePath makes the call', () => {
    expect(V.ventureIdOf('#/venture/gamma')).toBe('gamma');
    expect(V.ventureIdOf('#/venture/gamma/')).toBe('gamma');
    for (const bad of ['#/ventures', '#/venture/', '#/venture/Gamma!', '#/venture/a/b', null, undefined, 5]) expect(V.ventureIdOf(bad)).toBe(null);
    expect(V.pagePath('gamma')).toBe('/api/zentrale/venture/gamma');
  });
});

describe('VEN A1 B2', () => {
  const model = () => V.pageModel(PAGE);

  it('VEN A1 B2: requests and answer texts: actRequest checks the fields and builds the act call', () => {
    const [, dock, mill] = model().benches;
    const [publish, , sync] = dock.actions;
    expect(V.actRequest('dock-app', sync, { mode: 'fast' })).toEqual({ path: '/api/zentrale/act', body: { app: 'dock-app', action: 'sync', args: { mode: 'fast' } } });
    expect(V.actRequest('dock-app', sync, { mode: '' })).toEqual({ error: 'Fill in mode.' });
    expect(V.actRequest('dock-app', sync, { mode: 'other' })).toEqual({ error: 'Fill in mode.' });
    expect(V.actRequest('dock-app', publish, { note: '  hi ' }).body.args).toEqual({ note: 'hi' });
    expect(V.actRequest('dock-app', publish, { note: ' ' })).toEqual({ error: 'Fill in note.' });
    const num = { id: 'n', fields: [{ name: 'count', kind: 'number' }] };
    expect(V.actRequest('a', num, { count: 'abc' })).toEqual({ error: 'Fill in count.' });
    expect(V.actRequest('a', num, { count: '' })).toEqual({ error: 'Fill in count.' });
    expect(V.actRequest('a', num, { count: '3' }).body.args).toEqual({ count: 3 });
    expect(V.actRequest('a', { id: 'flip', fields: [{ name: 'on', kind: 'toggle' }] }, { on: true }).body.args).toEqual({ on: true });
    expect(V.actRequest('a', { id: 'plain', fields: [] }, null).body).toEqual({ app: 'a', action: 'plain', args: {} });
    expect(() => V.actRequest(null, null, null)).not.toThrow();
    expect(mill).toBeTruthy();
  });

  it('VEN A1 B2: openRequest sends device only when the view runs on this computer, layoutRequest names venture and layout', () => {
    const board = { id: 'board', on: ['box-one', 'box-two'] }, panel = { id: 'panel', on: ['box-one'] };
    expect(V.openRequest('note-app', board, 'box-two')).toEqual({ path: '/api/zentrale/open', body: { app: 'note-app', view: 'board', device: 'box-two' } });
    expect(V.openRequest('mill-app', panel, 'box-two').body).toEqual({ app: 'mill-app', view: 'panel' });
    expect(V.openRequest('note-app', board, null).body).toEqual({ app: 'note-app', view: 'board' });
    expect(V.openRequest('note-app', board).body.device).toBeUndefined();
    expect(V.layoutRequest('gamma', 'work')).toEqual({ path: '/api/zentrale/layout', body: { venture: 'gamma', layout: 'work' } });
  });

  it('VEN A1 B2: answerText and layoutText say the agreed sentences', () => {
    expect(V.answerText({ status: 'sent', device: 'box-one', online: true })).toBe('Sent to box-one.');
    expect(V.answerText({ status: 'sent', device: null })).toBe('Sent.');
    expect(V.answerText({ status: 'sent', device: 'box-two', online: false })).toBe('box-two is off; it runs if it is back within 10 minutes.');
    expect(V.answerText({ status: 'waiting' })).toBe('Waits for your yes in Needs you.');
    expect(V.answerText({ status: 'refused', reason: 'not allowed' })).toBe('Not done: not allowed');
    expect(V.answerText({ status: 'odd' })).toBe('Something went wrong.');
    expect(V.answerText(null)).toBe('Something went wrong.');
    const three = [{}, {}, {}];
    expect(V.layoutText({ device: 'box-one', opened: three, skipped: [] })).toBe('Opened 3 on box-one.');
    expect(V.layoutText({ opened: three, skipped: [] })).toBe('Opened 3.');
    expect(V.layoutText({ device: 'box-one', opened: [], skipped: [] })).toBe('Nothing opened.');
    expect(V.layoutText({ device: 'box-two', opened: [{}, {}], skipped: [{ label: 'Mill Panel', reason: 'not on box-two' }] })).toBe('Opened 2 on box-two. Skipped: Mill Panel (not on box-two)');
    expect(V.layoutText({ opened: [], skipped: [{ label: 'A', reason: 'x' }, { label: 'B', reason: 'y' }] })).toBe('Nothing opened. Skipped: A (x), B (y)');
    expect(V.layoutText(null)).toBe('Nothing opened.');
  });
});

describe('VEN A1 B3', () => {
  it('VEN A1 B3: route, link and a page that knows no app', () => {
    const main = read('src/main.js');
    const line = main.split('\n').filter(l => l.includes("id: 'venture'"));
    expect(line).toHaveLength(1);
    expect(line[0]).toContain('nav: false');
    expect(line[0]).toContain("view: venture");
    expect(main).toContain("'./styles/venture.css'");
    expect(main).toContain("from './views/venture.js'");
    const list = read('src/views/ventures.js');
    expect(list).toContain('#/venture/');
    expect(list).toContain('Open page');
    const core = read('src/core/venture.js'), view = read('src/views/venture.js');
    expect(core).not.toMatch(/\bimport\b/);
    for (const name of ['note-app', 'dock-app', 'mill-app', 'gamma']) { expect(core).not.toContain(name); expect(view).not.toContain(name); }
    expect(view).not.toContain('innerHTML');
    expect(view).toContain('safeHref');
  });
});
