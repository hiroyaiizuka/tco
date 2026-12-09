import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { TCO_TZ, assertBuilt, type RunResult } from './tco';

const ROOT = resolve(__dirname, '..');
const VERSION = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;
const WINDOWS = process.platform === 'win32';
const PACKAGE_FILES = ['LICENSE', 'README.md', 'dist/tco.js', 'package.json'];

/**
 * What a run may see of the runner: the command path and what Windows needs to start
 * cmd.exe and node. Nothing of npm's or tco's own. The node running this test and the
 * npm beside it come first on PATH: a version manager's shim would look for its
 * settings under the real HOME.
 */
function baseEnv(): Record<string, string> {
  const keep = ['PATHEXT', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR'];
  return {
    ...Object.fromEntries(keep.flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]!]])),
    PATH: [dirname(process.execPath), process.env.PATH ?? ''].join(delimiter),
  };
}

/**
 * Windows starts npm.cmd and the tco.cmd shim only through cmd.exe, so there the
 * command line is quoted by hand. Every argument here is a fixed word or a temp path.
 * A bare name stays unquoted: cmd.exe hands a batch file found through PATH under a
 * quoted name the current folder as %~dp0, and npm.cmd then looks for npm there.
 */
function run(file: string, args: string[], env: Record<string, string>, cwd: string): RunResult {
  const quote = (value: string): string => `"${value}"`;
  const result = WINDOWS
    ? spawnSync(isAbsolute(file) ? quote(file) : file, args.map(quote), { cwd, env, encoding: 'utf8', shell: true })
    : spawnSync(file, args, { cwd, env, encoding: 'utf8' });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function succeeded(result: RunResult, what: string): RunResult {
  if (result.status !== 0) throw new Error(`${what} exited ${result.status}\n${result.stdout}\n${result.stderr}`);
  return result;
}

function filesUnder(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter(path => statSync(join(dir, path)).isFile())
    .map(path => path.split(sep).join('/'))
    .sort();
}

/**
 * The package as a person gets it: `npm pack` of this checkout, then `npm install -g`
 * of the tarball into a temp prefix, with HOME, the npm cache and config all in a
 * temp folder. `npm pack` runs no build (there is no prepack or prepare script), so
 * it packs the dist/tco.js that `npm run test:e2e` has just built.
 */
describe('the npm package (LEV-480)', () => {
  let root: string;
  let home: string;
  let prefix: string;
  let vault: string;
  let packed: { filename: string; files: { path: string }[] };
  let npmEnv: Record<string, string>;

  const npm = WINDOWS ? 'npm.cmd' : 'npm';
  const packageDir = (): string => WINDOWS
    ? join(prefix, 'node_modules', '@hiroyaiizuka', 'tco')
    : join(prefix, 'lib', 'node_modules', '@hiroyaiizuka', 'tco');
  // No --vault and no TCO_VAULT_PATH, on purpose: doctor has to find the vault through the
  // ~/.tcorc that init wrote, as a person's would. HOME and USERPROFILE are the temp folder
  // (beforeAll proves Node takes it as the home folder) and baseEnv() carries nothing else of
  // the runner, so the real ~/.tcorc is out of reach.
  const tcoEnv = (): Record<string, string> => ({ ...baseEnv(), HOME: home, USERPROFILE: home, TZ: TCO_TZ });
  const tco = (...args: string[]): RunResult => run(
    WINDOWS ? join(prefix, 'tco.cmd') : join(prefix, 'bin', 'tco'),
    args,
    tcoEnv(),
    home,
  );

  beforeAll(() => {
    assertBuilt();
    root = mkdtempSync(join(tmpdir(), 'tco-e2e-package-'));
    home = join(root, 'home');
    prefix = join(root, 'prefix');
    vault = join(root, 'vault');
    mkdirSync(home);
    mkdirSync(join(root, 'pack'));
    cpSync(join(ROOT, 'tests', 'fixtures', 'vault'), vault, { recursive: true });
    const homedir = spawnSync(process.execPath, ['-e', 'process.stdout.write(require("os").homedir())'], { env: tcoEnv(), encoding: 'utf8' }).stdout;
    if (homedir !== home) throw new Error(`Node takes ${homedir} as the home folder, not ${home}; tco init would write the real ~/.tcorc`);
    npmEnv = {
      ...baseEnv(),
      HOME: home,
      USERPROFILE: home,
      npm_config_cache: join(root, 'npm-cache'),
      npm_config_prefix: prefix,
      npm_config_update_notifier: 'false',
    };

    const pack = succeeded(run(npm, ['pack', '--json', '--pack-destination', join(root, 'pack')], npmEnv, ROOT), 'npm pack');
    [packed] = JSON.parse(pack.stdout) as [typeof packed];
    succeeded(
      run(npm, ['install', '--global', join(root, 'pack', packed.filename), '--offline', '--no-audit', '--no-fund'], npmEnv, home),
      'npm install --global',
    );
  }, 120_000);

  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('packs dist/tco.js, README.md, LICENSE and package.json and nothing else', () => {
    expect(packed.filename).toBe(`hiroyaiizuka-tco-${VERSION}.tgz`);
    expect(packed.files.map(file => file.path).sort()).toEqual(PACKAGE_FILES);
  });

  it('installs into the temp prefix with no dependency of its own', () => {
    expect(filesUnder(packageDir())).toEqual(PACKAGE_FILES);
  });

  it('carries the license notice of every package bundled into dist/tco.js', () => {
    const bundle = readFileSync(join(packageDir(), 'dist', 'tco.js'), 'utf8');
    const bundled = [...new Set([...bundle.matchAll(/^\/\/ (.*node_modules\/(?:@[^/]+\/)?[^/]+)\//gm)].map(match => match[1]))];
    const names: string[] = [];

    for (const packagePath of bundled) {
      const dir = join(ROOT, packagePath);
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string; version: string; license: string };
      const license = readFileSync(join(dir, readdirSync(dir).find(name => /^licen[cs]e/i.test(name))!), 'utf8').trim();

      names.push(pkg.name);
      expect(bundle).toContain(`${pkg.name}@${pkg.version} (${pkg.license})\n\n${license.replaceAll('*/', '*\\/')}`);
    }
    expect(names).toEqual(expect.arrayContaining(['commander', 'gray-matter', 'js-yaml']));
  });

  it('ships the name, bin, engines, publishConfig and prepublishOnly the release relies on', () => {
    const manifest = JSON.parse(readFileSync(join(packageDir(), 'package.json'), 'utf8')) as Record<string, unknown>;

    expect(manifest).toMatchObject({
      name: '@hiroyaiizuka/tco',
      version: VERSION,
      bin: { tco: 'dist/tco.js' },
      engines: { node: '>=18' },
      publishConfig: { access: 'public' },
      license: 'MIT',
    });
    expect((manifest.scripts as Record<string, string>).prepublishOnly).toBe('npm run check');
    expect(manifest.dependencies).toBeUndefined();
  });

  it('tco --help and tco --version run from the installed bin', () => {
    const help = tco('--help');
    const version = tco('--version');

    expect(help.status).toBe(0);
    expect(help.stdout).toContain('Usage: tco');
    expect(version.status).toBe(0);
    expect(version.stdout).toBe(`${VERSION}\n`);
  });

  it('tco init writes ~/.tcorc in HOME, and tco doctor finds the vault through it', () => {
    const init = tco('init', vault, '--json');

    expect(init.status).toBe(0);
    expect(JSON.parse(init.stdout)).toEqual({ success: true, vaultPath: vault });
    expect(JSON.parse(readFileSync(join(home, '.tcorc'), 'utf8'))).toEqual({ vaultPath: vault });

    const doctor = tco('doctor', '--json');

    expect(doctor.status).toBe(0);
    expect(JSON.parse(doctor.stdout)).toMatchObject({
      success: true,
      vault: { path: vault, source: '~/.tcorc', configPath: join(home, '.tcorc') },
    });
  });

  it('tco skills get tco prints the guide of this version', () => {
    const guide = tco('skills', 'get', 'tco');

    expect(guide.status).toBe(0);
    expect(guide.stdout.split('\n')[0]).toBe(`<!-- tco-skill tco ${VERSION} -->`);
    expect(existsSync(join(packageDir(), 'skills'))).toBe(false);
  });
});
