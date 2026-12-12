import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join, resolve } from 'node:path';
import type { DoctorCheck } from '../../src/services/DoctorService';
import {
  checkSkillVersion,
  extractSkillMarkers,
  resolveHomeDir,
  resolveSkillFilePath,
} from '../../src/services/doctorSkillCheck';
import { TcoError } from '../../src/utils/tcoError';
import { MAX_TEXT_INPUT_BYTES } from '../../src/utils/textInput';
import { TCO_VERSION } from '../../src/utils/version';

const SYNC_SCRIPT = resolve(__dirname, '../../scripts/sync-skill-version.mjs');

describe('doctorSkillCheck', () => {
  let workDir: string;
  let tempHome: string;
  let savedHome: string | undefined;
  let savedUserProfile: string | undefined;

  beforeEach(async () => {
    workDir = await mkdtemp(join(os.tmpdir(), 'tco-skill-check-'));
    tempHome = join(workDir, 'home');
    await mkdir(tempHome, { recursive: true });
    savedHome = process.env.HOME;
    savedUserProfile = process.env.USERPROFILE;
    process.env.HOME = tempHome;
    process.env.USERPROFILE = tempHome;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = savedUserProfile;
    await rm(workDir, { recursive: true, force: true });
  });

  async function runCheck(skillFile?: string, version = TCO_VERSION): Promise<DoctorCheck[]> {
    const checks: DoctorCheck[] = [];
    await checkSkillVersion({
      skillFile,
      version,
      check: (id, ok, message) => {
        checks.push({ id, ok, message });
      },
    });
    return checks;
  }

  describe('extractSkillMarkers', () => {
    it('recognizes both SKILL.md and `tco skills get` marker forms', () => {
      const content = [
        '---',
        'name: tco',
        '---',
        `<!-- tco-skill ${TCO_VERSION} -->`,
        `  <!-- tco-skill tco ${TCO_VERSION} -->  `,
        `<!-- tco-skill goals 99.0.0 -->`,
      ].join('\r\n');

      expect(extractSkillMarkers(content)).toEqual([
        { name: null, version: TCO_VERSION },
        { name: 'tco', version: TCO_VERSION },
        { name: 'goals', version: '99.0.0' },
      ]);
    });

    it('ignores versionless markers and inline code mentions', () => {
      const content = [
        '<!-- tco-skill tco -->',
        '目印 `<!-- tco-skill 0.0.1 -->` を確認する',
        '`<!-- tco-skill tco 0.0.1 -->`',
      ].join('\n');

      expect(extractSkillMarkers(content)).toEqual([]);
    });
  });

  describe('checkSkillVersion with explicit --skill-file', () => {
    it('passes for SKILL.md marker matching current version', async () => {
      const file = join(workDir, 'SKILL.md');
      await writeFile(file, `---\nname: tco\n---\n<!-- tco-skill ${TCO_VERSION} -->\n`, 'utf-8');

      const checks = await runCheck(file);

      expect(checks).toEqual([{ id: 'skill-version', ok: true, message: `${file} matches tco ${TCO_VERSION}` }]);
    });

    it('passes for `tco skills get` marker matching current version', async () => {
      const file = join(workDir, 'guide.md');
      await writeFile(file, `<!-- tco-skill tco ${TCO_VERSION} -->\n# Guide\n`, 'utf-8');

      const checks = await runCheck(file);

      expect(checks).toEqual([{ id: 'skill-version', ok: true, message: `${file} matches tco ${TCO_VERSION}` }]);
    });

    it('passes when multiple markers (tco and goals) all match, and fails if any one is stale', async () => {
      const bothOk = join(workDir, 'both-ok.md');
      await writeFile(bothOk, `<!-- tco-skill tco ${TCO_VERSION} -->\n...\n<!-- tco-skill goals ${TCO_VERSION} -->\n`, 'utf-8');
      expect(await runCheck(bothOk)).toEqual([{ id: 'skill-version', ok: true, message: `${bothOk} matches tco ${TCO_VERSION}` }]);

      const oneStale = join(workDir, 'one-stale.md');
      await writeFile(oneStale, `<!-- tco-skill tco ${TCO_VERSION} -->\n...\n<!-- tco-skill goals 0.0.1 -->\n`, 'utf-8');
      const [result] = await runCheck(oneStale);
      expect(result.ok).toBe(false);
      expect(result.message).toContain('goals 0.0.1');
      expect(result.message).toContain(TCO_VERSION);
      expect(result.message).toContain('tco skills get tco');
    });

    it.each([
      ['older version', '<!-- tco-skill 0.0.1 -->\n'],
      ['newer/other version', '<!-- tco-skill tco 99.0.0 -->\n'],
      ['no marker', '# Plain instructions\nRun tco list\n'],
      ['versionless marker', '<!-- tco-skill tco -->\n# Broken marker\n'],
      ['inline code marker only', '目印 `<!-- tco-skill 0.0.1 -->` を書く\n'],
    ])('reports ok:false with `tco skills get tco` hint for %s', async (_label, content) => {
      const file = join(workDir, 'test.md');
      await writeFile(file, content, 'utf-8');

      const [result] = await runCheck(file);

      expect(result.id).toBe('skill-version');
      expect(result.ok).toBe(false);
      expect(result.message).toContain('tco skills get tco');
    });

    it('reports ok:false when explicit path does not exist, is a directory, is non-UTF-8, or exceeds size limit', async () => {
      const missing = join(workDir, 'missing.md');
      const [missingRes] = await runCheck(missing);
      expect(missingRes.ok).toBe(false);
      expect(missingRes.message).toContain('not found');
      expect(missingRes.message).toContain('tco skills get tco');

      const dir = join(workDir, 'subdir');
      await mkdir(dir);
      const [dirRes] = await runCheck(dir);
      expect(dirRes.ok).toBe(false);

      const nonUtf8 = join(workDir, 'binary.md');
      await writeFile(nonUtf8, Buffer.from([0xff, 0xfe, 0x00, 0x80]));
      const [nonUtf8Res] = await runCheck(nonUtf8);
      expect(nonUtf8Res.ok).toBe(false);
      expect(nonUtf8Res.message).toContain('not UTF-8');

      const tooBig = join(workDir, 'huge.md');
      await writeFile(tooBig, Buffer.alloc(MAX_TEXT_INPUT_BYTES + 1, 0x61));
      const [bigRes] = await runCheck(tooBig);
      expect(bigRes.ok).toBe(false);
      expect(bigRes.message).toContain(`larger than ${MAX_TEXT_INPUT_BYTES}`);
    });

    it('expands leading ~/ and ~\\ against HOME', async () => {
      const nested = join(tempHome, 'custom', 'SKILL.md');
      await mkdir(join(tempHome, 'custom'), { recursive: true });
      await writeFile(nested, `<!-- tco-skill ${TCO_VERSION} -->\n`, 'utf-8');

      expect(resolveSkillFilePath('~')).toBe(resolve(tempHome));
      expect(resolveSkillFilePath('~/custom/SKILL.md')).toBe(nested);
      expect(resolveSkillFilePath('~\\SKILL.md')).toBe(join(tempHome, 'SKILL.md'));
      expect(resolveSkillFilePath('~\\custom\\SKILL.md')).toBe(resolve(join(tempHome, 'custom\\SKILL.md')));

      const checks = await runCheck('~/custom/SKILL.md');
      expect(checks).toEqual([{ id: 'skill-version', ok: true, message: `${nested} matches tco ${TCO_VERSION}` }]);
    });

    it('rejects empty, whitespace-only, or control-character --skill-file values with invalid_argument', () => {
      for (const bad of ['', '   ', 'a\x00b', 'a\nb']) {
        expect(() => resolveSkillFilePath(bad)).toThrow(TcoError);
        try {
          resolveSkillFilePath(bad);
        } catch (err) {
          expect(err).toBeInstanceOf(TcoError);
          expect((err as TcoError).code).toBe('invalid_argument');
        }
      }
    });
  });

  describe('default skill locations when --skill-file is omitted', () => {
    it('emits no check when neither ~/.claude nor ~/.agents has a skill file', async () => {
      expect(await runCheck()).toEqual([]);
    });

    it('checks ~/.claude/skills/tco/SKILL.md and ~/.agents/skills/tco/SKILL.md when present', async () => {
      const claudeSkill = join(tempHome, '.claude', 'skills', 'tco', 'SKILL.md');
      const agentsSkill = join(tempHome, '.agents', 'skills', 'tco', 'SKILL.md');
      await mkdir(join(tempHome, '.claude', 'skills', 'tco'), { recursive: true });
      await writeFile(claudeSkill, `<!-- tco-skill ${TCO_VERSION} -->\n`, 'utf-8');

      expect(await runCheck()).toEqual([
        { id: 'skill-version', ok: true, message: `${claudeSkill} matches tco ${TCO_VERSION}` },
      ]);

      await mkdir(join(tempHome, '.agents', 'skills', 'tco'), { recursive: true });
      await writeFile(agentsSkill, `<!-- tco-skill ${TCO_VERSION} -->\n`, 'utf-8');
      expect(await runCheck()).toEqual([
        { id: 'skill-version', ok: true, message: `${claudeSkill}, ${agentsSkill} match tco ${TCO_VERSION}` },
      ]);

      await writeFile(agentsSkill, '<!-- tco-skill 0.0.1 -->\n', 'utf-8');
      const [combined] = await runCheck();
      expect(combined.ok).toBe(false);
      expect(combined.message).toContain(agentsSkill);
      expect(combined.message).toContain('0.0.1');
      expect(combined.message).toContain('tco skills get tco');
    });
  });

  describe('os.homedir() test guard propagation', () => {
    it('does not swallow exceptions thrown by os.homedir()', async () => {
      const guardMessage = 'A test reached the real home folder. Point process.env.HOME at a temp folder.';
      jest.spyOn(os, 'homedir').mockImplementation(() => {
        throw new Error(guardMessage);
      });

      expect(() => resolveHomeDir()).toThrow(guardMessage);
      expect(() => resolveSkillFilePath('~/SKILL.md')).toThrow(guardMessage);
      await expect(runCheck()).rejects.toThrow(guardMessage);
    });
  });

  describe('scripts/sync-skill-version.mjs', () => {
    it('updates skills/SKILL.md and README.md markers to package.json version', async () => {
      const fakeRoot = join(workDir, 'fake-repo');
      await mkdir(join(fakeRoot, 'skills'), { recursive: true });
      await writeFile(join(fakeRoot, 'package.json'), JSON.stringify({ name: 'test', version: '9.8.7' }), 'utf-8');
      await writeFile(
        join(fakeRoot, 'skills', 'SKILL.md'),
        '---\nname: tco\n---\n<!-- tco-skill 0.0.1 -->\n\nBody\n',
        'utf-8',
      );
      await writeFile(
        join(fakeRoot, 'README.md'),
        '# Title\n\n```markdown\n---\nname: tco\n---\n<!-- tco-skill 0.0.1 -->\n```\n',
        'utf-8',
      );

      const res = spawnSync(process.execPath, [SYNC_SCRIPT, fakeRoot], { encoding: 'utf-8' });

      expect(res.status).toBe(0);
      expect(await readFile(join(fakeRoot, 'skills', 'SKILL.md'), 'utf-8'))
        .toBe('---\nname: tco\n---\n<!-- tco-skill 9.8.7 -->\n\nBody\n');
      expect(await readFile(join(fakeRoot, 'README.md'), 'utf-8'))
        .toBe('# Title\n\n```markdown\n---\nname: tco\n---\n<!-- tco-skill 9.8.7 -->\n```\n');
    });

    it('fails non-zero when a target file has no standalone marker line', async () => {
      const fakeRoot = join(workDir, 'broken-repo');
      await mkdir(join(fakeRoot, 'skills'), { recursive: true });
      await writeFile(join(fakeRoot, 'package.json'), JSON.stringify({ name: 'test', version: '9.8.7' }), 'utf-8');
      await writeFile(join(fakeRoot, 'skills', 'SKILL.md'), '---\nname: tco\n---\nNo marker\n', 'utf-8');
      await writeFile(join(fakeRoot, 'README.md'), '<!-- tco-skill 0.0.1 -->\n', 'utf-8');

      const res = spawnSync(process.execPath, [SYNC_SCRIPT, fakeRoot], { encoding: 'utf-8' });

      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('skills/SKILL.md');
    });
  });
});
