import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const skill = readFileSync('.agents/skills/marked-add/SKILL.md', 'utf8');
const sync = skill.match(/^sync: ([a-f0-9]{40})$/m)?.[1];
assert.ok(sync, 'marked-add needs a sync commit');
const covered = [
  'src/commands/add.ts', 'src/services/markedTask.ts', 'src/services/externalMarker.ts',
  'src/services/TaskLoaderService.ts', 'src/services/VaultService.ts', 'src/utils/fileLock.ts',
];
const source = file => readFileSync(file, 'utf8');
function checkSync(file, contents) {
  const baseline = execFileSync('git', ['show', sync + ':' + file], { encoding: 'utf8' });
  if (baseline !== contents) throw new Error(file + ' changed. Reconcile marked-add before advancing sync.');
}

const keys = [];
for (const source of ['gcal', 'mail']) {
  for (const id of ['010', '10']) {
    for (const dateKey of ['2026-12-14', '2026-12-15']) keys.push({ marker: { source, id }, dateKey });
  }
}

async function decisions(variant, mutation) {
  const outfile = join(process.argv[2], variant + '.cjs');
  const plugins = [];
  if (mutation) {
    const [file, from, to] = mutation;
    const broken = source(file).replace(from, to);
    assert.notEqual(broken, source(file), 'Update the mutation for ' + file);
    assert.throws(() => checkSync(file, broken), /changed/);
    console.error('Sync guard rejected isolated change to ' + file);
    plugins.push({
      name: 'isolated-control',
      setup(builder) {
        builder.onLoad({ filter: /\.ts$/ }, ({ path }) =>
          path === resolve(file) ? { contents: broken, loader: 'ts' } : undefined);
      },
    });
  }
  await build({
    stdin: {
      contents: "export * from './src/services/markedTask.ts'; export { TaskLoaderService } from './src/services/TaskLoaderService.ts';",
      resolveDir: process.cwd(),
    },
    bundle: true, platform: 'node', outfile, plugins,
  });
  const { findMarkedTask, lookAgainAndWrite, TaskLoaderService } = require(outfile);
  const now = new Date('2026-12-14T12:00:00Z');
  const rows = [];
  for (const request of keys) {
    const decisions = [];
    for (const prior of [...keys, null]) {
      const trace = [];
      const loader = {
        isDueOn: TaskLoaderService.prototype.isDueOn,
        async readTaskNotes({ strict }) {
          assert.equal(strict, true);
          trace.push('read');
          if (!prior) return [];
          const frontmatter = { target_date: prior.dateKey, external_source: prior.marker.source, external_id: prior.marker.id };
          const keys = Object.keys(frontmatter);
          const task = { filePath: 'one.md', externalMarker: prior.marker, frontmatter };
          return [{ kind: 'task', keys, marker: { kind: 'marker', marker: prior.marker, keys }, task }];
        },
      };
      const found = await findMarkedTask(loader, request.marker, request.dateKey, now);
      assert.deepEqual(trace.splice(0), ['read']);
      const vault = {
        async withLockIn(folder, lock, fn) {
          assert.equal(folder, 'TaskChute/Task');
          assert.equal(lock, '.tco-add.lock');
          trace.push('acquire');
          const result = await fn();
          trace.push('release');
          return result;
        },
      };
      const result = await lookAgainAndWrite({ vault, taskLoaderService: loader }, 'TaskChute/Task',
        { ...request, now }, async () => {
          trace.push('write');
          return { filePath: 'two.md' };
        });
      const write = 'written' in result;
      assert.deepEqual(trace, ['acquire', ...(variant === 'noRecheck' ? [] : ['read']), ...(write ? ['write'] : []), 'release']);
      if (!write) assert.equal(result.found.task.filePath, 'one.md');
      decisions.push({ hit: found !== null, write });
    }
    rows.push(decisions);
  }
  return rows;
}

const noRecheck = ['src/services/markedTask.ts', 'const found = await look();', 'const found = null;'];
const noDay = ['src/services/TaskLoaderService.ts', 'if (targetDate) return targetDate === dateKey;', 'if (targetDate) return true;'];
for (const file of covered) checkSync(file, source(file));
const noRecheckRows = await decisions('noRecheck', noRecheck);
const noDayRows = await decisions('noDay', noDay);
const current = await decisions('current');
console.log(JSON.stringify({ sync, keys, noRecheck: noRecheckRows, noDay: noDayRows, current }));
