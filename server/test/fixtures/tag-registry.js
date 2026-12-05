// The invented registry every TAG test shares (plan TAG, D16): the VEN one plus render and post at the cut room, a
// room app with a loopback lage, a venture nest with a day layout, and a grant for lina. TAG uses it for one working
// day: render, post, a room and a work lage. No real names, addresses or tokens.
import { venRegistry, pairLink, fakeLink, pairDevice, reportComputer } from './ven-registry.js';

/** A fresh registry object on every call. */
export function tagRegistry() {
  const reg = JSON.parse(JSON.stringify(venRegistry()));
  reg.rev = 'tagtest00001';
  const cut = reg.apps.find(a => a.id === 'cut-app');
  cut.actions.push(
    { id: 'render', label: 'Render a piece', risk: 'internal', args: { stueck: 'string' }, run: ['cut-cli', 'render', '{stueck}'], on: ['box-one'], confirm: null },
    { id: 'post', label: 'Schedule a video', risk: 'outward', args: { projekt: 'string', video: 'string' }, run: ['cut-cli', 'post', '{projekt}', '{video}'], on: ['box-one'], confirm: 'Schedule this video?' }
  );
  cut.views.push({ id: 'stueck', label: 'Piece to review', open: 'https://cut-app.invalid/stueck', on: ['box-one'] });
  reg.apps.push({
    id: 'room-app', name: 'Room Finder', repo: null, role: 'Room Finder', ventures: ['nest'], venture: 'nest', data: 'privat',
    health: null, runs_on: ['srv-main'], on: ['srv-main'], excluded_from_remote: false,
    lage: { from: 'http', url: 'http://127.0.0.1:4370/lage/room-app' }, actions: [],
    views: [{ id: 'board', label: 'Board', open: 'https://room-app.invalid/', on: ['box-one', 'box-two'] }],
    provides: [], consumes: [], rev: 'roomapp00001'
  });
  reg.ventures.push({
    id: 'nest', name: 'Nest', lage: 'apps', projects: ['room-app'],
    layouts: [{ id: 'day', label: 'Day', views: ['cut-app/liste', 'room-app/board', 'cut-app/stueck'] }]
  });
  reg.grants.push({ to: 'lina', app: 'cut-app', actions: ['render', 'post'], max_risk: 'outward' });
  return reg;
}

/** The room app's lage, a fresh object on every call. */
export const roomLage = now => ({
  state: 'ok', line: '2 new today, 1 liked', at: now,
  cards: [{ id: 'today', title: 'Today', rows: [{ label: 'New', value: '2' }, { label: 'Liked', value: '1' }] }],
  items: [
    { key: 'room:r-101', rev: 'r1', title: 'Room near the park', level: 'info', push: false },
    { key: 'room:r-102', rev: 'r1', title: 'Room by the river', level: 'info', push: false }
  ],
  events: []
});

export { pairLink, fakeLink, pairDevice, reportComputer };
