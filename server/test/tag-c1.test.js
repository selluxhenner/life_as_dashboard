// TAG C1: contract zentrale 1.2.0, the working-day docs, and the guard for the old Workbench fetch.
// Run: node --experimental-sqlite --test server/test/tag-c1.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const rootDir = fileURLToPath(new URL('../../', import.meta.url));
const read = p => readFileSync(join(rootDir, p), 'utf8');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (st.isFile()) out.push(p);
  }
  return out;
}
const rel = p => relative(rootDir, p).split('\\').join('/');

test('TAG C1 B1: hub.yaml offers zentrale 1.2.0 and docs/zentrale.md describes a working day', () => {
  const hub = parse(read('hub.yaml'));
  assert.equal(hub.provides.length, 7);
  const z = hub.provides.find(x => x.name === 'zentrale');
  assert.equal(String(z.version), '1.2.0');
  assert.equal(z.spec, 'docs/zentrale.md');
  assert.equal(String(hub.provides.find(x => x.name === 'app-link').version), '1.1.0');

  const doc = read('docs/zentrale.md');
  assert.match(doc, /^# Zentrale 1\.2\.0/);
  assert.ok(doc.includes('These two routes are zentrale 1.2.0.'));
  assert.equal(doc.includes('once SCH has merged'), false);
  const at = doc.indexOf('## A working day');
  assert.ok(at > doc.indexOf('## Venture page and work layouts'));
  const day = doc.slice(at);
  for (const s of ['GET /api/zentrale/lage?seen=1', 'POST /api/zentrale/layout', 'POST /api/zentrale/act',
    'POST /api/zentrale/waiting/:id/decide', 'POST /api/zentrale/open', 'DELETE /api/links/:id', '401', '10 minutes',
    '25 seconds', 'expired', 'GET /api/zentrale/usage?days=7', '### A computer that is off', '### Revoking a link',
    '### What stays from before']) assert.ok(day.includes(s), s);
  assert.ok(read('README.md').includes('docs/zentrale.md#a-working-day'));
});

test('TAG C1 B2: HUB_PROJECTS is gone and the docs name every reader of the old Workbench fetch', () => {
  const files = [
    ...walk(join(rootDir, 'server/src')), ...walk(join(rootDir, 'src')), ...walk(join(rootDir, 'server/deploy')),
    ...walk(rootDir).filter(p => p.endsWith('.example')),
  ];
  for (const f of files) assert.equal(readFileSync(f, 'utf8').includes('HUB_PROJECTS'), false, rel(f));

  const old = 'server/src/routes/workbench.js';
  assert.ok(statSync(join(rootDir, old)).isFile());
  const readers = [...walk(join(rootDir, 'server/src')), ...walk(join(rootDir, 'src'))].map(rel)
    .filter(p => p !== old)
    .filter(p => /workbenchSessions\(|workbenchPlans\(|\/api\/workbench\/sessions/.test(read(p)))
    .sort();
  assert.ok(readers.length > 0, 'no readers left: the old fetch can be removed (needs files outside owns)');

  const doc = read('docs/zentrale.md');
  const from = doc.indexOf('### What stays from before');
  assert.ok(from >= 0);
  const next = doc.indexOf('\n## ', from);
  const section = doc.slice(from, next < 0 ? undefined : next);
  for (const p of readers) assert.ok(section.includes(p), p);
  for (const s of ['WORKBENCH_URL', 'WORKBENCH_TOKEN']) assert.ok(section.includes(s), s);
  const named = section.match(/\b(?:server\/src|src)\/[A-Za-z0-9_./-]+\.js/g) || [];
  for (const p of named) assert.ok(p === old || readers.includes(p), 'not a reader: ' + p);
});
