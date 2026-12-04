import { describe, it, expect, beforeAll, beforeEach } from 'vitest';

// the board works on the app store, which lives in localStorage
const mem = new Map();
globalThis.localStorage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);

let state, board, model, captures, remoteMod;
beforeAll(async () => {
  ({ state } = await import('../src/core/store.js'));
  model = await import('../src/core/model.js');
  board = await import('../src/core/board.js');
  captures = await import('../src/features/capture/captures.js');
  remoteMod = await import('../src/core/remote.js');
});

function setList(projects) {
  remoteMod.invalidate('zentrale-projects');
  if (projects) mem.set('agenticCache:zentrale-projects', JSON.stringify({ data: { rev: 'r1', projects, ventures: [] }, at: Date.now() }));
}
const LIST = [
  { id: 'life-os', name: 'LIFE OS', venture: 'home', folder: 'life_as_dashboard' },
  { id: 'nextup', name: 'nextup', venture: 'nextup', folder: 'nextup' },
  { id: 'workbench', name: 'Workbench', venture: 'home', folder: 'workbench' },
  { id: 'hermes', name: 'Hermes', venture: 'home', folder: 'hermes' }
];
beforeEach(() => {
  state.tasks = [];
  state.captures = [];
  state.board = { projects: [] };
  setList(LIST);
});

describe('status', () => {
  it('reads tasks from before the board as To do or Done', () => {
    expect(board.statusOf({ done: false })).toBe('todo');
    expect(board.statusOf({ done: true, status: 'doing' })).toBe('done');
    // reopened on an older app: done went false, status still says done
    expect(board.statusOf({ done: false, status: 'done' })).toBe('todo');
    expect(board.statusOf({ done: false, status: 'backlog' })).toBe('backlog');
  });
  it('moving to Done ticks the task off, moving back reopens it', () => {
    const t = model.addTask('Ship board', 'high', { project: 'life-os' });
    board.moveTask(t, 'doing');
    expect(t.status).toBe('doing');
    expect(t.done).toBe(false);
    board.moveTask(t, 'done');
    expect(t.done).toBe(true);
    expect(t.completedAt).toBeTruthy();
    board.moveTask(t, 'todo');
    expect(t.done).toBe(false);
    expect(t.completedAt).toBe(null);
    expect(state.sync.dirty[t.id]).toBe(true);
  });
});

describe('projects and filters', () => {
  it('lists registry projects, added ones and ones only found on tasks', () => {
    board.addProject('Uni CODE', 'private');
    model.addTask('x', 'med', { project: 'mystery' });
    const ids = board.projects().map(p => p.id);
    expect(ids).toEqual(expect.arrayContaining(['life-os', 'private', 'nextup', 'uni-code', 'mystery']));
    expect(board.addProject('Uni CODE').id).toBe('uni-code');
    expect(state.board.projects).toHaveLength(1);
  });
  it('filters by kind and by project, and groups into columns', () => {
    model.addTask('gym plan', 'med', { project: 'private' });
    model.addTask('pitch deck', 'med', { project: 'nextup', status: 'doing' });
    model.addTask('hub tab', 'high', { project: 'life-os', status: 'backlog' });
    model.addTask('loose', 'low');
    expect(board.boardTasks({ kind: 'private' }).map(t => t.title)).toEqual(['gym plan']);
    expect(board.boardTasks({ kind: 'next' }).map(t => t.title)).toEqual(['pitch deck']);
    expect(board.boardTasks({ kind: 'project' }).map(t => t.title)).toEqual(['hub tab']);
    expect(board.boardTasks({ kind: 'unplaced' }).map(t => t.title)).toEqual(['loose']);
    expect(board.boardTasks({ project: 'life-os' })).toHaveLength(1);
    const cols = board.columns(board.boardTasks());
    expect(cols.backlog.map(t => t.title)).toEqual(['hub tab']);
    expect(cols.doing.map(t => t.title)).toEqual(['pitch deck']);
    expect(cols.todo).toHaveLength(2);
  });
  it('summarises a project', () => {
    model.addTask('a', 'med', { project: 'workbench', status: 'doing' });
    model.addTask('b', 'med', { project: 'workbench' });
    const c = model.addTask('c', 'med', { project: 'workbench' });
    board.moveTask(c, 'done');
    expect(board.projectSummary('workbench')).toMatchObject({ open: 2, doing: 1, todo: 1, done: 1, doneWeek: 1 });
  });
  it('maps Workbench sessions to projects by folder name', () => {
    expect(board.projectForSession({ project: 'life_as_dashboard' })).toBe('life-os');
    expect(board.projectForSession({ project: 'open_claw' })).toBe('hermes');
    expect(board.projectForSession({ project: 'something-else' })).toBe(null);
  });
});

describe('captures to the board', () => {
  it('unsorted captures wait in the inbox and move onto the board with a project', () => {
    const [c] = captures.captureText('Fix sync bug in Lina');
    expect(board.captureInbox()).toContain(c);
    const t = board.forwardCapture(c, 'life-os', 'todo');
    expect(c.type).toBe('task');
    expect(t.title).toBe('Fix sync bug in Lina');
    expect(t.project).toBe('life-os');
    expect(board.statusOf(t)).toBe('todo');
    expect(board.captureInbox()).not.toContain(c);
  });
  it('a task capture without a project stays in the inbox until it gets one', () => {
    const [c] = captures.captureText('Call the landlord');
    captures.setType(c, 'task');
    expect(board.captureInbox()).toContain(c);
    board.forwardCapture(c, 'private');
    expect(board.captureInbox()).not.toContain(c);
    expect(state.tasks.filter(t => !t.deleted)).toHaveLength(1);
  });
});

describe('archive', () => {
  it('tasks done before today leave the board; today\'s and open ones stay', () => {
    const now = new Date();
    const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
    const old = model.addTask('done yesterday'); model.updateTask(old, { done: true }); old.completedAt = yesterday.getTime();
    const legacy = model.addTask('done long ago, no time'); legacy.done = true; legacy.completedAt = null;
    const fresh = model.addTask('done today'); model.updateTask(fresh, { done: true });
    model.addTask('still open');
    expect(model.archivedTask(old)).toBe(true);
    expect(model.archivedTask(legacy)).toBe(true);
    expect(model.archivedTask(fresh)).toBe(false);
    expect(board.boardTasks().map(t => t.title).sort()).toEqual(['done today', 'still open']);
    // archived is hidden, not gone: it still syncs and still counts as done this week
    expect(model.liveTasks()).toHaveLength(4);
  });
});

describe('LAG V1', () => {
  it('LAG V1 B1: the board builds its projects from GET /api/zentrale/projects, keeps Private first, and takes only open_claw and bank_berlin from its own table', async () => {
    setList([
      { id: 'shop-app', name: 'Shop App', venture: 'alpha', folder: 'shop-app' },
      { id: 'shop-site', name: 'Shop Site', venture: 'alpha', folder: 'shop_site' },
      { id: 'desk-tool', name: 'Desk Tool', venture: 'beta', folder: null },
      { id: 'next-app', name: 'Next App', venture: 'nextup', folder: 'next-app' },
      { id: 'hermes', name: 'Hermes', venture: 'home', folder: 'hermes' },
      { id: 'bank_berlin', name: 'Bank', venture: 'home', folder: 'bank_berlin' },
      { id: 'private', name: 'Other', venture: 'home', folder: null }
    ]);
    const list = board.projects(), ids = list.map(p => p.id);
    expect(list[0]).toEqual({ id: 'private', name: 'Private', kind: 'private' });
    expect(ids.filter(i => i === 'private')).toHaveLength(1);
    expect(ids).toEqual(['private', 'shop-app', 'shop-site', 'desk-tool', 'next-app', 'hermes', 'bank_berlin']);
    const by = id => list.find(p => p.id === id);
    expect(by('next-app').kind).toBe('next');
    expect(by('shop-app')).toMatchObject({ kind: 'project', repo: 'shop-app' });
    expect(by('hermes').repo).toBe('open_claw');
    expect(by('bank_berlin').kind).toBe('private');
    expect(board.projectForSession({ project: 'open_claw' })).toBe('hermes');
    expect(board.projectForSession({ project: 'shop_site' })).toBe('shop-site');
    expect(ids).not.toContain('life-os');
    expect(ids).not.toContain('nextup');
    board.addProject('Uni CODE');
    model.addTask('x', 'med', { project: 'mystery' });
    expect(board.projects().map(p => p.id).slice(-2)).toEqual(['uni-code', 'mystery']);
    setList(null);
    expect(board.projects().map(p => p.id)).toEqual(['private', 'uni-code', 'mystery']);
    const only = [{ id: 'private', name: 'Private', kind: 'private' }];
    expect(board.registryProjects(null)).toEqual(only);
    expect(board.registryProjects([])).toEqual(only);
    expect(board.registryProjects({ projects: 'x' })).toEqual(only);
    const fs = await import('node:fs');
    expect(fs.readFileSync(new URL('../src/core/board.js', import.meta.url), 'utf8')).not.toContain('HUB_PROJECTS');
  });
});
