import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { buildSync } from 'esbuild';

const home = homedir();
assert.notEqual(home, userInfo().homedir);
assert.equal(process.env.TCO_VAULT_PATH, join(home, 'vault'));
assert.equal(process.env.TCO_READONLY, '1');
export const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
export function archive(repo, commit) {
  const dir = mkdtempSync(join(home, 'source-'));
  const tar = join(dir, 'source.tar');
  git(repo, 'archive', '--output', tar, commit, 'src', ...(repo === '.' ? ['package.json', 'skills'] : []));
  execFileSync('tar', ['-xf', tar, '-C', dir]);
  return dir;
}

export function bundle(dir, contents, alias = {}) {
  const outfile = join(dir, 'product.cjs');
  buildSync({ stdin: { contents, resolveDir: dir, loader: 'ts' }, outfile,
    platform: 'node', loader: { '.md': 'text' }, bundle: true, alias, nodePaths: [resolve('node_modules')] });
  return createRequire(import.meta.url)(outfile);
}

export function product(fault) {
  const dir = archive('.', 'HEAD');
  if (fault) {
    // `before` lists the forms the site can have: as it is now, and as it was before the fix.
    const [file, before, after] = fault;
    const path = join(dir, 'src/services', file + '.ts');
    const source = readFileSync(path, 'utf8');
    const sites = [before].flat().flatMap(form => Array(source.split(form).length - 1).fill(form));
    assert.equal(sites.length, 1, 'fault site drift');
    writeFileSync(path, source.replace(sites[0], after));
  }
  return bundle(dir, `
    export { createServices } from './src/cli'
    export { diagnose } from './src/services/DoctorService'
    export { TCO_VERSION } from './src/utils/version'
    export { CliExit, runInExitBoundary } from './src/utils/tcoError'
    export { startCommand } from './src/commands/start'
    export { stopCommand } from './src/commands/stop'
    export { moveCommand } from './src/commands/move'
    export { VaultService } from './src/services/VaultService'
    export { DayStateService } from './src/services/DayStateService'
    export { PathService } from './src/services/PathService'
  `);
}

export const log = 'TaskChute/Log/';
export async function sandbox(tco) {
  const root = mkdtempSync(join(home, 'vault-'));
  cpSync('tests/fixtures/vault', root, { recursive: true });
  process.env.TCO_VAULT_PATH = root;
  const doctor = await tco.diagnose({ vault: root, version: tco.TCO_VERSION,
    readonlyEnv: process.env.TCO_READONLY, now: new Date('2026-02-26T00:00:00Z') });
  assert.equal(doctor.vault.source, '--vault');
  assert.equal(doctor.vault.path, root);
  assert.equal(doctor.vault.configPath, join(home, '.tcorc'));
  assert.deepEqual(doctor.checks.filter(check => !check.ok), []);
  const path = key => join(root, key);
  const read = key => readFileSync(path(key), 'utf8');
  const json = key => JSON.parse(read(key));
  function write(key, data, flag = 'w') {
    mkdirSync(dirname(path(key)), { recursive: true });
    writeFileSync(path(key), typeof data === 'string' ? data : JSON.stringify(data), { flag });
  }
  const vault = new tco.VaultService(root);
  const days = new tco.DayStateService(vault, new tco.PathService({ useOrderBasedSort: true, slotKeys: {} }, vault));
  async function command(name, id, options, now, setup) {
    const services = await tco.createServices(root);
    setup?.(services);
    const print = console.log;
    const output = [];
    console.log = value => output.push(JSON.parse(value));
    let exit = 0;
    try {
      await tco.runInExitBoundary(() => tco[name + 'Command'](services, id, { ...options, json: true }, now));
    } catch (error) {
      if (!(error instanceof tco.CliExit)) throw error;
      exit = error.exitCode;
    } finally {
      console.log = print;
    }
    assert.equal(output.length, 1);
    return { exit, ...output[0] };
  }
  return { root, path, read, json, write, vault, days, command };
}
