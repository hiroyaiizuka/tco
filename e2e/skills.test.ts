import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CLI, Sandbox, TCO_TZ, assertBuilt, type RunResult } from './tco';

const VERSION = (JSON.parse(readFileSync(resolve(__dirname, '..', 'package.json'), 'utf8')) as { version: string }).version;

function printedGuide(name: string): string {
  const text = readFileSync(resolve(__dirname, '..', 'skills', `${name}.md`), 'utf8');
  return `<!-- tco-skill ${name} ${VERSION} -->\n${text.trimEnd()}\n`;
}

describe('tco skills（LEV-469。Vault を使わない）', () => {
  let root: string;
  let home: string;

  beforeAll(() => {
    assertBuilt();
  });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'tco-e2e-skills-'));
    home = join(root, 'home');
    mkdirSync(home);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    expect(existsSync(root)).toBe(false);
  });

  /**
   * Run a tco with HOME in the temp folder (no ~/.tcorc there), no --vault, and
   * TCO_VAULT_PATH at a folder that is not a vault, so no vault can be resolved.
   */
  function run(cli: string, args: string[], env: Record<string, string> = {}, cwd = home): RunResult {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        USERPROFILE: home,
        TCO_VAULT_PATH: join(root, 'no-vault'),
        TZ: TCO_TZ,
        ...env,
      },
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  it('has no vault to use in this setup: list fails, and nothing is written to HOME', () => {
    const listed = run(CLI, ['list', '--json']);

    expect(listed.status).toBe(1);
    expect(JSON.parse(listed.stdout)).toMatchObject({ success: false });
    expect(readdirSync(home)).toEqual([]);
  });

  it('skills list --json lists tco, goals, calendar and import with a description each', () => {
    const result = run(CLI, ['skills', 'list', '--json']);

    expect(result.status).toBe(0);
    const body = JSON.parse(result.stdout) as { success: boolean; skills: { name: string; description: string }[] };
    expect(body.success).toBe(true);
    expect(body.skills.map(skill => skill.name)).toEqual(['tco', 'goals', 'calendar', 'import']);
    for (const skill of body.skills) expect(skill.description).not.toBe('');
  });

  it('skills get goals prints the bundled guide as is', () => {
    const result = run(CLI, ['skills', 'get', 'goals']);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toBe(printedGuide('goals'));
  });

  it('skills get --json gives the version and the same text', () => {
    const result = run(CLI, ['skills', 'get', 'tco', '--json']);

    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ success: true, name: 'tco', version: VERSION, body: printedGuide('tco').slice(0, -1) });
  });

  it('skills get nope fails with exit 1 and the names it has', () => {
    const human = run(CLI, ['skills', 'get', 'nope']);
    expect(human.status).toBe(1);
    expect(human.stdout).toBe('');
    expect(human.stderr).toMatch(/^Error: unknown skill: nope\n/);

    const json = run(CLI, ['skills', 'get', 'nope', '--json']);
    expect(json.status).toBe(1);
    expect(JSON.parse(json.stdout)).toEqual({ success: false, error: 'unknown skill: nope', code: 'not_found', skills: ['tco', 'goals', 'calendar', 'import'] });
  });

  it('ignores --dry-run and TCO_READONLY=1: it only reads', () => {
    const result = run(CLI, ['skills', 'get', 'tco', '--dry-run'], { TCO_READONLY: '1' });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(printedGuide('tco'));
    expect(readdirSync(home)).toEqual([]);
  });

  it('runs from dist/tco.js copied alone to another folder: the guides are inside the file', () => {
    const alone = join(root, 'alone');
    mkdirSync(alone);
    copyFileSync(CLI, join(alone, 'tco.js'));

    const result = run(join(alone, 'tco.js'), ['skills', 'get', 'tco'], {}, alone);

    expect(readdirSync(alone)).toEqual(['tco.js']);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(printedGuide('tco'));
  });
});

describe('tco doctor skill-version（LEV-476）', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(() => {
    sandbox.dispose();
  });

  function findCheck(body: Record<string, unknown>, id: string): { id: string; ok: boolean; message: string } | undefined {
    return (body.checks as { id: string; ok: boolean; message: string }[]).find(c => c.id === id);
  }

  it('checks --skill-file for match, stale, missing marker, missing path, and invalid empty argument', () => {
    const guide = sandbox.run('skills', 'get', 'tco');
    expect(guide.status).toBe(0);

    const saved = join(sandbox.root, 'tco-guide.md');
    writeFileSync(saved, guide.stdout, 'utf8');
    const okRes = sandbox.json('doctor', '--skill-file', saved);
    expect(okRes.status).toBe(0);
    expect(okRes.body.success).toBe(true);
    expect(findCheck(okRes.body, 'skill-version')).toEqual({
      id: 'skill-version',
      ok: true,
      message: `${saved} matches tco ${VERSION}`,
    });

    const stale = join(sandbox.root, 'stale.md');
    writeFileSync(stale, '---\nname: tco\n---\n<!-- tco-skill 0.0.1 -->\n', 'utf8');
    const staleRes = sandbox.json('doctor', '--skill-file', stale);
    expect(staleRes.status).toBe(0);
    expect(staleRes.body.success).toBe(true);
    expect(findCheck(staleRes.body, 'skill-version')).toEqual({
      id: 'skill-version',
      ok: false,
      message: expect.stringContaining('tco skills get tco'),
    });

    const noMarker = join(sandbox.root, 'plain.md');
    writeFileSync(noMarker, '# No marker\n', 'utf8');
    const noMarkerRes = sandbox.json('doctor', '--skill-file', noMarker);
    expect(noMarkerRes.status).toBe(0);
    expect(findCheck(noMarkerRes.body, 'skill-version')?.ok).toBe(false);

    const missing = join(sandbox.root, 'missing.md');
    const missingRes = sandbox.json('doctor', '--skill-file', missing);
    expect(missingRes.status).toBe(0);
    expect(findCheck(missingRes.body, 'skill-version')).toEqual({
      id: 'skill-version',
      ok: false,
      message: expect.stringContaining('not found'),
    });

    const invalid = sandbox.json('doctor', '--skill-file', '');
    expect(invalid.status).toBe(1);
    expect(invalid.body).toEqual(expect.objectContaining({ success: false, code: 'invalid_argument' }));
  });

  it('auto-detects HOME/.claude/skills/tco/SKILL.md when --skill-file is omitted', () => {
    const initial = sandbox.json('doctor');
    expect(initial.status).toBe(0);
    expect(findCheck(initial.body, 'skill-version')).toBeUndefined();

    const skillDir = join(sandbox.home, '.claude', 'skills', 'tco');
    const skillPath = join(skillDir, 'SKILL.md');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(skillPath, readFileSync(resolve(__dirname, '..', 'skills', 'SKILL.md'), 'utf8'), 'utf8');

    const okRes = sandbox.json('doctor');
    expect(okRes.status).toBe(0);
    expect(findCheck(okRes.body, 'skill-version')).toEqual({
      id: 'skill-version',
      ok: true,
      message: `${skillPath} matches tco ${VERSION}`,
    });

    writeFileSync(skillPath, '---\nname: tco\n---\n<!-- tco-skill 0.0.1 -->\n', 'utf8');
    const staleRes = sandbox.json('doctor');
    expect(staleRes.status).toBe(0);
    expect(findCheck(staleRes.body, 'skill-version')?.ok).toBe(false);
  });
});
