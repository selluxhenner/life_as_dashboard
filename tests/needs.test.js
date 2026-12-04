import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { needsRows, optionRequest, needsCount } from '../src/core/needs.js';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const yes = { id: 'approve', label: 'Approve', style: 'primary', yes: true, text: 'none' };
const no = { id: 'reject', label: 'Reject', style: 'danger', text: 'none' };
const base = { app: null, title: null, detail: null, risk: null, by: null, at: 1000, expiresAt: null, href: null, options: [] };
const item = (o) => ({ ...base, ...o });
const LIST = {
  at: 1000, counts: { hub: 1, lina: 1, workbench: 1, command: 2, app: 1 },
  items: [
    item({ id: 'cmd_test0001', source: 'command', app: 'desk-tool', title: 'Desk Tool: Send note', detail: 'Send this note? note=hello', risk: 'outward', by: 'lina', expiresAt: 2000, options: [yes, no] }),
    item({ id: 'cmd_test0002', source: 'command', app: 'loop-app', title: 'Loop App: Purge', risk: 'critical', by: 'kevin',
      options: [{ ...yes, text: 'required', yes: false, confirm: 'Type purge to approve' }, no] }),
    item({ id: 'apr_test0003', source: 'hub', title: 'Approve: restart-container web', risk: 'outward', options: [yes, no] }),
    item({ id: 'act_test0004', source: 'lina', title: 'Send the invite', detail: 'Friday 10:00, 30 minutes', options: [yes, no] }),
    item({ id: 'wbk_test0005', source: 'workbench', options: [{ id: 'reply', label: 'Answer', text: 'required' }] }),
    item({ id: 'zli_test0006', source: 'app', app: 'shop-app', options: [], href: 'https://shop-app.invalid/orders/17' })
  ]
};
const KEYS = ['id', 'source', 'app', 'title', 'detail', 'risk', 'by', 'at', 'expiresAt', 'href', 'options'];

describe('needs', () => {
  it('BEF N1 B1: needsRows keeps every item and option as it comes, and an unknown source or risk breaks nothing', () => {
    const rows = needsRows(LIST);
    expect(rows.map(r => r.id)).toEqual(LIST.items.map(i => i.id));
    for (const r of rows) expect(Object.keys(r).sort()).toEqual([...KEYS].sort());
    rows.forEach((r, i) => expect(r.options).toEqual(LIST.items[i].options));
    expect(rows[5].options).toEqual([]);
    expect(rows[5].href).toBe('https://shop-app.invalid/orders/17');

    const odd = needsRows({ items: [{ id: 'x_1', source: 'robot', risk: 'purple', title: 'New kind', extra: 1 }, { id: 'x_2' }, { id: 'x_3', options: 'nope' }, null, 7] });
    expect(odd).toHaveLength(3);
    expect(odd[0].source).toBe('robot');
    expect(odd[0].risk).toBe('purple');
    expect(odd[1].source).toBeNull();
    expect(odd[1].title).toBeNull();
    expect(odd[1].options).toEqual([]);
    expect(odd[2].options).toEqual([]);
    for (const r of odd) expect('extra' in r).toBe(false);

    for (const d of [null, [], {}, { items: 'x' }, { at: 1, items: [], counts: {} }]) expect(needsRows(d)).toEqual([]);
    expect(needsCount(LIST)).toBe(6);
    expect(needsCount(null)).toBe(0);
  });

  it('BEF N1 B2: the route needs is registered, and an option that needs text is only sent with text', () => {
    const main = read('src/main.js');
    const routeLine = main.split('\n').find(l => l.includes("id: 'needs'"));
    expect(routeLine).toContain("label: 'Needs you'");
    expect(routeLine).toContain("icon: 'check'");
    expect(routeLine).toContain("key: 'G Y'");
    expect(main).toContain("'./views/needs.js'");
    expect(main).toContain("'./styles/needs.css'");
    expect(main.split('G Y').length - 1).toBe(1);

    const view = read('src/views/needs.js');
    expect(view).toContain('export default');
    expect(view).toContain("id: 'needs'");
    expect(view).toMatch(/import .* from '\.\.\/core\/needs\.js'/);
    expect(view).toContain('optionRequest(');
    expect(view).toContain("'zentrale-waiting'");
    expect(view).toContain('Nothing needs you.');
    for (const bad of ['innerHTML', '/decide', '/api/zentrale/act', '/api/zentrale/open']) expect(view).not.toContain(bad);
    for (const f of [view, read('src/core/needs.js')]) expect(f).not.toMatch(/\b(privat|lokal)\b/);

    const [c1, c2, , , w5] = LIST.items;
    expect(optionRequest(c1, c1.options[0])).toEqual({ path: '/api/zentrale/waiting/cmd_test0001/decide', body: { option: 'approve' } });
    expect('text' in optionRequest(c1, c1.options[0]).body).toBe(false);
    expect(optionRequest(c1, c1.options[1]).body).toEqual({ option: 'reject' });

    const [ap, rj] = c2.options;
    for (const t of [undefined, '', '   ', null]) expect(optionRequest(c2, ap, t)).toBeNull();
    expect(optionRequest(c2, ap, ' purge ').body).toEqual({ option: 'approve', text: 'purge' });
    expect(optionRequest(c2, rj)).not.toBeNull();
    expect(optionRequest(c2, rj).body).toEqual({ option: 'reject' });

    expect(optionRequest(w5, w5.options[0])).toBeNull();
    expect(optionRequest(w5, w5.options[0], 'Use the second API')).toEqual({ path: '/api/zentrale/waiting/wbk_test0005/decide', body: { option: 'reply', text: 'Use the second API' } });
  });
});
