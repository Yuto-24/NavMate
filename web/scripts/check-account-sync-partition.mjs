import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function identities(report, visitTest = () => {}) {
  assert.deepEqual(report.errors ?? [], [], 'Playwright collection errors');
  const found = [];
  const visit = suite => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests) {
        const id = JSON.stringify([spec.file, spec.line, spec.column, spec.title, test.projectName]);
        visitTest(spec, id);
        found.push(id);
      }
    }
    for (const child of suite.suites ?? []) visit(child);
  };
  for (const suite of report.suites) visit(suite);
  assert.ok(found.length, 'empty collection');
  return found.sort();
}

export function localAssignments(report) {
  const groups = {
    'local-main': [], 'local-smoke': [], 'sea-detail': [], 'map-detail': [],
    'local-clipboard': [], 'local-manual': [],
  };
  identities(report, (spec, id) => {
    const tags = spec.tags.filter(tag => Object.hasOwn(groups, tag));
    assert.equal(tags.length, 1, id);
    groups[tags[0]].push(id);
  });
  return groups;
}

export function verify(full, shards) {
  assert.deepEqual(shards.flat().sort(), full, 'project partition omitted or duplicated tests');
}

function collect(config, ...options) {
  return collectWeighted('', config, ...options);
}

function collectWeighted(weights, config, ...options) {
  const args = [resolve(web, 'node_modules/@playwright/test/cli.js'), 'test',
    '--config', `playwright.${config}.config.ts`, '--list', '--reporter=json'];
  args.push(...options);
  return identities(JSON.parse(execFileSync(process.execPath, args,
    { cwd: web, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, PWTEST_SHARD_WEIGHTS: weights } })));
}

export function verifyMatrix(block, expected) {
  const matrix = block?.match(/      matrix:\n([\s\S]*?)\n    steps:/)?.[1];
  assert.equal(matrix?.split('\n').map(line => line.trim()).join('\n'), expected.join('\n'),
    'workflow matrix must run every collected shard exactly once');
}

export function check() {
  const workflow = readFileSync(resolve(web, '../.github/workflows/test.yml'), 'utf8');
  const block = workflow.split('  account-sync-tests:\n')[1]?.split('\n  account-sync:\n')[0];
  verifyMatrix(block, [
    'suite: [chromium]', 'shard: [1, 2, 3, 4, 5]', 'include:',
    '- {suite: webkit, shard: 1}', '- {suite: contracts, shard: 1}',
    '- {suite: migration-chromium, shard: 1}', '- {suite: migration-ipad-webkit, shard: 1}',
    '- {suite: dev-shared, shard: 1}', '- {suite: dev-shared, shard: 2}',
  ]);
  verify(collect('dev-shared'), ['--grep-invert', '--grep'].map(flag =>
    collect('dev-shared', flag, '@dev-account-switch')));
  const full = collect('sync');
  const webkit = collect('sync', '--project', 'webkit');
  assert.equal(webkit.length, 1, 'WebKit runs the representative sync flow');
  const parallel = (shard, count) => ['--fully-parallel', '--workers=1', `--shard=${shard}/${count}`];
  const chromium = [1, 2, 3, 4, 5].map(shard =>
    collectWeighted('1:2:3:2:3', 'sync', '--project', 'chromium', ...parallel(shard, 5)));
  verify(full, [...chromium, webkit]);
  const components = collect('sync-component');
  verify(components, [collect('sync-component', '--project', 'chromium')]);
  const notifications = collect('notification');
  const unreleased = collect('unreleased').map(id => {
    const [, , , title, scenario] = JSON.parse(id);
    return [scenario, title.match(/(\d+)px$/)?.[1]];
  });
  assert.deepEqual(unreleased.sort(), [
    ['ready', '390'], ['ready', '1100'], ['ready', '1440'],
    ['empty', '1100'], ['unavailable', '1100'], ['production', '390'], ['production', '1440'],
  ].sort(), 'unexpected unreleased scenario and viewport coverage');
  const localBlock = workflow.split('  local-browser-tests:\n')[1]?.split('\n  local-browser:\n')[0];
  verifyMatrix(localBlock, [
    "suite: >-",
    "${{ fromJSON(github.event_name == 'pull_request' && '[\"smoke\"]'",
    `|| '["local","acceptance","clipboard","notification"]') }}`,
    "shard: [1]",
    "include: >-",
    "${{ fromJSON(github.event_name == 'pull_request'",
    "&& (needs.release-sources.result == 'success' && needs.release-sources.outputs.skip_local_auth == 'true'",
    "&& '[]' || '[{\"suite\":\"auth\",\"shard\":1},{\"suite\":\"auth\",\"shard\":2},{\"suite\":\"auth\",\"shard\":3}]')",
    `|| '[{"suite":"auth","shard":1},{"suite":"auth","shard":2},{"suite":"auth","shard":3},{"suite":"local","shard":2},{"suite":"local","shard":3},{"suite":"local","shard":4},{"suite":"local","shard":5},{"suite":"local","shard":6},{"suite":"local","shard":7},{"suite":"local","shard":8},{"suite":"local","shard":9},{"suite":"local","shard":10},{"suite":"local","shard":11}]') }}`,
  ]);
  const regression = readFileSync(resolve(web, '../.github/workflows/browser-regression.yml'), 'utf8');
  verifyMatrix(regression, ['suite: [focused-ux, sea-detail, navlog, map-detail]']);
  assert.ok(regression.includes('playwright.focused-ux.config.ts --workers=2'));
  assert.ok(regression.includes("npm --prefix web run test:local:full -- --grep '@sea-detail' --workers=2"));
  assert.ok(localBlock.includes("npm --prefix web run test:local -- --grep-invert '@sea-detail|@map-detail' --workers=2"));
  const navlog = 'playwright.navlog-scroll.config.ts --workers=2';
  assert.ok(regression.includes(navlog) && !localBlock.includes(navlog));
  assert.ok(regression.includes('/tmp/autonavlog-navlog-scroll-browser'));
  assert.ok(!workflow.includes('browser-regression'), 'regressions must not affect required CI');

  assert.ok(localBlock.includes("npm --prefix web run test:local:full -- --grep '@local-smoke'"));
  assert.ok(localBlock.includes("npm --prefix web run test:static -- --grep '@local-static'"));
  const listLocal = (script, args = [], weights = '') => JSON.parse(execFileSync('npm', [
    '--silent', 'run', script, '--', '--list', '--reporter=json', ...args,
  ], { cwd: web, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, PWTEST_SHARD_WEIGHTS: weights } }));
  const auth = args => identities(listLocal('test:auth', args, args ? '6:3:5' : ''));
  verify(auth(), [1, 2, 3].map(shard => auth(parallel(shard, 3))));
  const groups = localAssignments(listLocal('test:local:full'));
  const smoke = identities(listLocal('test:local:full', ['--grep', '@local-smoke']));
  verify(smoke, [groups['local-smoke']]);
  const clipboard = groups['local-clipboard'].flatMap(id => {
    const fields = JSON.parse(id);
    return ['chromium', 'webkit'].map(project => JSON.stringify([...fields.slice(0, -1), project]));
  });
  verify(collect('clipboard'), [clipboard]);
  const staticLocal = [];
  identities(listLocal('test:static'), (spec, id) => {
    if (spec.tags.includes('local-static')) staticLocal.push(id);
  });
  assert.equal(staticLocal.length, 2);
  verify(identities(listLocal('test:static', ['--grep', '@local-static'])), [staticLocal]);
  const local = shard => listLocal('test:local', [
    '--grep-invert', '@sea-detail|@map-detail',
    ...(shard ? ['--workers=2', '--fully-parallel', `--shard=${shard}/11`] : []),
  ], shard ? '13:12:12:10:6:9:8:10:5:10:10' : '');
  let savedRunRefresh = 0;
  const localFull = identities(local(), spec => {
    if (spec.tags.includes('saved-run-refresh')) savedRunRefresh++;
  });
  assert.equal(savedRunRefresh, 2);
  verify(localFull, [groups['local-main'], smoke]);
  const localShards = Array.from({ length: 11 }, (_, i) => identities(local(i + 1)));
  verify(localFull, localShards);
  const seaDetail = identities(listLocal('test:local:full', ['--grep', '@sea-detail']));
  verify(seaDetail, [groups['sea-detail']]);
  assert.equal(seaDetail.length, 4, 'all four SEA detail cases must run in regression');
  assert.ok(seaDetail.every(id => JSON.parse(id)[0].endsWith('sea.spec.ts')),
    'only SEA specs belong in the SEA detail selection');
  const mapDetail = identities(listLocal('test:local:full', ['--grep', '@map-detail']));
  verify(mapDetail, [groups['map-detail']]);
  assert.ok(regression.includes("npm --prefix web run test:local:full -- --grep '@map-detail' --workers=2"));
  verify(identities(listLocal('test:local')), [localFull, seaDetail, mapDetail]);
  const migration = collect('migration');
  const migrationShards = [
    collect('migration', '--project', 'chromium'),
    collect('migration', '--project', 'ipad-webkit', '--grep-invert', '@migration-errors'),
    collect('migration', '--project', 'ipad-webkit', '--grep', '@migration-errors'),
  ];
  verify(migration, migrationShards);
  const storage = collect('storage-upgrade');
  const schema4 = 'schema4-transition[.]spec[.]ts';
  const storageShards = [
    collect('storage-upgrade', '--workers=2', '--grep-invert', `^webkit .*${schema4}`),
    collect('storage-upgrade', '--project', 'webkit', '--grep', schema4),
  ];
  verify(storage, storageShards);
  const contracts = { firestore: collect('firestore').length,
    'storage-upgrade': storage.length, migration: migration.length };
  console.log(JSON.stringify({ localShards: localShards.map(s => s.length),
    chromiumShards: chromium.map(s => s.length), migrationShards: migrationShards.map(s => s.length),
    storageShards: storageShards.map(s => s.length) }));
  console.log(JSON.stringify({ local: localFull.length, sync: full.length, syncComponents: components.length, notifications: notifications.length, unreleased: unreleased.length, contracts }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) check();
