// The invented registry every VEN test shares (plan VEN, D19): the STI one plus a venture gamma with three apps and
// two work layouts, and an empty venture delta. No real names, addresses or tokens.
import { stiRegistry, fakeLink, pairLink, pairDevice, reportComputer } from './sti-registry.js';

const action = (id, label, risk, args, run, on, confirm = null) => ({ id, label, risk, args, run, on, confirm });
const app = (id, name, data, health, on, lage, actions, views) => ({
  id, name, repo: null, role: name, ventures: ['gamma'], venture: 'gamma', data, health, runs_on: [], on,
  excluded_from_remote: false, lage, actions, views, provides: [], consumes: [], rev: (id + '0123456789ab').slice(0, 12)
});

/** A fresh registry object on every call. */
export function venRegistry() {
  const reg = stiRegistry();
  reg.rev = 'ventest00001';
  // The review layout names shop-app/board as an unknown view, so the shop app has no view in this registry.
  for (const a of reg.apps) if (a.id === 'shop-app') a.views = [];
  reg.apps.push(
    app('note-app', 'Note App', 'privat', null, [], { from: 'push' }, [
      action('refresh', 'Refresh', 'internal', {}, ['note-cli', 'refresh'], []),
      action('publish', 'Publish', 'outward', { note: 'string' }, ['note-cli', 'publish', '{note}'], [], 'Publish this note?')
    ], [{ id: 'board', label: 'Board', open: 'https://note-app.invalid/board', on: ['box-one', 'box-two'] }]),
    app('dock-app', 'Dock App', 'offen', null, ['box-one'], { from: 'file', path: '/tmp/dock-app.json' }, [
      action('sync', 'Sync', 'internal', { mode: { enum: ['fast', 'full'] } }, ['dock-cli', 'sync', '{mode}'], ['box-one'])
    ], [{ id: 'deck', label: 'Deck', open: 'http://127.0.0.1:4030/deck', on: ['box-one', 'box-two'] }]),
    app('mill-app', 'Mill App', 'privat', 'https://mill-app.invalid/health', ['box-one'], { from: 'health' }, [
      action('purge', 'Purge', 'critical', {}, ['mill-cli', 'purge'], ['box-one'])
    ], [{ id: 'panel', label: 'Mill Panel', open: 'http://127.0.0.1:4040/panel', on: ['box-one'] }])
  );
  reg.ventures.push(
    {
      id: 'gamma', name: 'Gamma', lage: 'apps', projects: ['note-app', 'dock-app', 'mill-app'],
      layouts: [
        { id: 'work', label: 'Work', views: ['note-app/board', 'dock-app/deck', 'mill-app/panel'] },
        { id: 'review', label: 'Review', views: ['note-app/board', 'note-app/board', 'shop-app/board', 'ghost-app/none', 'Bad Entry'] }
      ]
    },
    { id: 'delta', name: 'Delta', lage: 'apps', projects: [], layouts: [] }
  );
  return reg;
}

export { pairLink, fakeLink, pairDevice, reportComputer };
