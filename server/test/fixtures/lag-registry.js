// The invented registry every LAG test shares (plan LAG, D26). Format: registry.json from the hub (v 1).
// No real names, addresses or tokens.
export const OWN_DEVICE = 'srv-main';

const app = (id, name, repo, venture, data, health, on, lage, extra = {}) => ({
  id, name, repo, role: name, ventures: [venture], venture, data, health, runs_on: [...on], on, excluded_from_remote: false,
  lage, actions: [], views: [], provides: [], consumes: [], rev: (id + '0123456789ab').slice(0, 12), ...extra
});

export function testRegistry() {
  return {
    v: 1,
    rev: 'lagtest00001',
    apps: [
      app('shop-app', 'Shop App', 'example-org/shop-app', 'alpha', 'offen', null, [], { from: 'push' }),
      app('shop-site', 'Shop Site (client site)', 'example-org/shop_site', 'alpha', 'privat', 'https://shop-site.invalid/health', [], { from: 'health' }),
      app('desk-tool', 'Desk Tool', null, 'beta', 'privat', null, ['box-one'], { from: 'http', url: 'http://127.0.0.1:4010/lage' }),
      app('quiet-app', 'Quiet App', 'example-org/quiet-app', 'beta', 'privat', null, [], null),
      app('workbench', 'Workbench (cockpit)', 'example-org/workbench', 'home', 'privat', null, ['box-one', 'box-two'], { from: 'workbench-link' }),
      app('plans', 'Plans and orch', 'example-org/plans', 'home', 'privat', null, ['box-one', 'box-two'], { from: 'workbench-link' }),
      app('ops-bot', 'Ops Bot (ops agent)', 'example-org/ops-bot', 'home', 'privat', null, [], { from: 'ops-reports' }),
      app('loop-app', 'Loop App', 'example-org/loop-app', 'home', 'privat', null, ['srv-main'], { from: 'http', url: 'http://127.0.0.1:4020/lage' }),
      app('vault-app', 'Vault App', 'example-org/vault-app', 'home', 'lokal', null, [], null, { excluded_from_remote: true })
    ],
    ventures: [
      { id: 'alpha', name: 'Alpha', lage: 'apps', projects: ['shop-app', 'shop-site'], layouts: [] },
      { id: 'beta', name: 'Beta', lage: 'apps', projects: ['desk-tool', 'quiet-app'], layouts: [] },
      { id: 'home', name: 'Home', lage: 'apps', projects: ['workbench', 'plans', 'ops-bot', 'loop-app', 'vault-app'], layouts: [] },
      { id: 'solo', name: 'Solo', lage: 'own-tasks', projects: [], layouts: [] }
    ],
    grants: [],
    devices: [
      { name: 'box-one', os: 'macos', role: 'laptop', status: 'active' },
      { name: 'box-two', os: 'windows', role: 'desktop', status: 'active' },
      { name: 'srv-main', os: 'ubuntu', role: 'server', status: 'active' },
      { name: 'box-old', os: 'windows', role: 'laptop', status: 'planned' }
    ]
  };
}
