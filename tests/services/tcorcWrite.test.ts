import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../../src/services/ConfigService';
import { WritePlan } from '../../src/utils/writePlan';
import { ISSUED_ID } from '../brokenTcorc';
import { itUnlessRoot, itWithPosixPermissions } from '../permissions';

const OLD = { vaultPath: '/old', deviceId: ISSUED_ID, other: 1 };
const NEW = { ...OLD, vaultPath: '/new' };
const init = (plan?: WritePlan): Promise<unknown> => new ConfigService(plan).saveConfig({ vaultPath: '/new' });

const errno = (code: string): NodeJS.ErrnoException => Object.assign(new Error(`${code}: made by the test`), { code });

/** A group of this user that a new file in the temp folder does not get by itself, if there is one. */
function otherGroup(): number | undefined {
  const probe = fs.mkdtempSync(join(tmpdir(), 'tco-tcorc-group-'));
  const { gid } = fs.statSync(probe);
  fs.rmdirSync(probe);
  return process.getgroups?.().find(group => group !== gid);
}
const OTHER_GROUP = otherGroup();

describe('writing ~/.tcorc (LEV-688)', () => {
  let root: string;
  let home: string;
  let rc: string;
  let originalHome: string | undefined;

  beforeEach(() => {
    root = fs.mkdtempSync(join(tmpdir(), 'tco-tcorc-write-'));
    home = join(root, 'home');
    fs.mkdirSync(home);
    rc = join(home, '.tcorc');
    originalHome = process.env.HOME;
    process.env.HOME = home;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env.HOME = originalHome;
    fs.chmodSync(home, 0o755);
    fs.rmSync(root, { recursive: true, force: true });
  });

  const put = (path = rc): void => fs.writeFileSync(path, JSON.stringify(OLD));
  const read = (path = rc): unknown => JSON.parse(fs.readFileSync(path, 'utf-8'));

  it.each(['ENOSPC', 'EDQUOT', 'EIO'])('leaves the old file, and no other, when the write fails halfway (%s)', async code => {
    put();
    jest.spyOn(fsp, 'writeFile').mockImplementation(async (path, data, options) => {
      const flag = (options as { flag?: string } | undefined)?.flag ?? 'w';
      fs.writeFileSync(path as string, String(data).slice(0, 10), { flag });
      throw errno(code);
    });

    await expect(init()).rejects.toMatchObject({ code });

    expect(fs.readFileSync(rc, 'utf-8')).toBe(JSON.stringify(OLD));
    expect(fs.readdirSync(home)).toEqual(['.tcorc']);
  });

  it('makes the file when there is none', async () => {
    await init();

    expect(read()).toEqual({ vaultPath: '/new' });
    expect(fs.readdirSync(home)).toEqual(['.tcorc']);
  });

  describe('through a symlink', () => {
    let dotfiles: string;

    beforeEach(() => {
      dotfiles = join(root, 'dotfiles');
      fs.mkdirSync(dotfiles);
      fs.symlinkSync(join('..', 'dotfiles', 'tcorc'), rc);
    });

    it('keeps the link and changes the file it points at', async () => {
      put(join(dotfiles, 'tcorc'));

      await init();

      expect(fs.readlinkSync(rc)).toBe(join('..', 'dotfiles', 'tcorc'));
      expect(read(join(dotfiles, 'tcorc'))).toEqual(NEW);
      expect([fs.readdirSync(home), fs.readdirSync(dotfiles)]).toEqual([['.tcorc'], ['tcorc']]);
    });

    it('makes the file that a link to nothing points at', async () => {
      await init();

      expect(fs.lstatSync(rc).isSymbolicLink()).toBe(true);
      expect(read(join(dotfiles, 'tcorc'))).toEqual({ vaultPath: '/new' });
    });
  });

  it('stays one file with its other name (a hard link)', async () => {
    put(join(home, 'other-name'));
    fs.linkSync(join(home, 'other-name'), rc);

    await init();

    expect([read(), read(join(home, 'other-name'))]).toEqual([NEW, NEW]);
  });

  itWithPosixPermissions.each([0o600, 0o640, 0o666])('keeps the mode (%i)', async mode => {
    put();
    fs.chmodSync(rc, mode);

    await init();

    expect([read(), fs.statSync(rc).mode & 0o7777]).toEqual([NEW, mode]);
  });

  (OTHER_GROUP === undefined ? it.skip : itWithPosixPermissions)('keeps the group', async () => {
    put();
    fs.chownSync(rc, fs.statSync(rc).uid, OTHER_GROUP!);

    await init();

    expect([read(), fs.statSync(rc).gid]).toEqual([NEW, OTHER_GROUP]);
  });

  /** As Windows answers while another process has the file open and does not share its deletion, or Linux for a file mounted by itself. */
  it.each(['EPERM', 'EACCES', 'EBUSY'])('is written where it is when no other file may take its place (%s)', async code => {
    put();
    jest.spyOn(fsp, 'rename').mockRejectedValue(errno(code));

    await init();

    expect(read()).toEqual(NEW);
    expect(fs.readdirSync(home)).toEqual(['.tcorc']);
  });

  /** What --dry-run and the real write make of the same place: written, or the code of the error. */
  const both = async (): Promise<{ dryRun: unknown; real: unknown }> => {
    const outcome = (run: Promise<unknown>): Promise<unknown> => run.then(() => 'written', (err: NodeJS.ErrnoException) => err.code);
    const dryRun = await outcome(init(new WritePlan(true)));
    return { dryRun, real: await outcome(init()) };
  };

  itUnlessRoot('refuses a read-only file, as --dry-run says', async () => {
    put();
    fs.chmodSync(rc, 0o444);

    expect(await both()).toEqual({ dryRun: 'EACCES', real: process.platform === 'win32' ? 'EPERM' : 'EACCES' });

    expect(read()).toEqual(OLD);
    expect(fs.readdirSync(home)).toEqual(['.tcorc']);
    fs.chmodSync(rc, 0o644);
  });

  itWithPosixPermissions('writes a file it may write in a home folder it may not, as --dry-run says', async () => {
    put();
    fs.chmodSync(home, 0o555);

    expect(await both()).toEqual({ dryRun: 'written', real: 'written' });

    expect(read()).toEqual(NEW);
  });

  itWithPosixPermissions('makes no file in a home folder it may not write to, as --dry-run says', async () => {
    fs.chmodSync(home, 0o555);

    expect(await both()).toEqual({ dryRun: 'EACCES', real: 'EACCES' });
  });
});
