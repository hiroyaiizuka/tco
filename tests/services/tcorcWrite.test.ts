import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { ConfigService } from '../../src/services/ConfigService';
import { WritePlan } from '../../src/utils/writePlan';
import { afterPutting, AGAIN, IF_THERE, ISSUED_ID, LOOK_FIRST, toPutBack } from '../brokenTcorc';
import { itUnlessRoot, itWithPosixPermissions } from '../permissions';

const OLD = { vaultPath: '/old', deviceId: ISSUED_ID, other: 1 };
const NEW = { ...OLD, vaultPath: '/new' };
const init = (plan?: WritePlan): Promise<unknown> => new ConfigService(plan).saveConfig({ vaultPath: '/new' });

/** An error as Node makes it: EOPNOTSUPP is a number of its own on macOS (not ENOTSUP's), which Node gives no name. */
function errno(name: string): NodeJS.ErrnoException {
  const number = -constants.errno.EOPNOTSUPP;
  const known = name === 'EOPNOTSUPP' ? { code: `Unknown system error ${number}`, errno: number } : { code: name };
  return Object.assign(new Error(`${known.code}: made by the test`), known);
}

/** Errors after which a write in place may well fail too, once it has emptied the file. */
const DISK_TROUBLE = ['ENOSPC', 'EDQUOT', 'EIO'];
/** What chown and chmod answer on a file system without owners or modes. */
const NO_OWNER_OR_MODE = ['EINVAL', 'ENOTSUP', 'ENOSYS', 'EOPNOTSUPP'];

/** A group of this user that a new file in the temp folder does not get by itself, if there is one. */
function otherGroup(): number | undefined {
  const probe = fs.mkdtempSync(join(tmpdir(), 'tco-tcorc-group-'));
  const { gid } = fs.statSync(probe);
  fs.rmdirSync(probe);
  return process.getgroups?.().find(group => group !== gid);
}
const OTHER_GROUP = otherGroup();

// Windows keeps neither the mode nor the owning group of a file. The tests of a write that fails halfway and of a read-only file run there too.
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

  /** Node's writeFile, except that a write to a path `fails` picks gets ten characters down and then fails. */
  const failHalfway = (failure: Error, fails: (path: unknown) => boolean = () => true): void => {
    const { writeFile } = fsp;
    jest.spyOn(fsp, 'writeFile').mockImplementation(async (path, data, options) => {
      if (!fails(path)) return writeFile(path, data, options);
      const flag = (options as { flag?: string } | undefined)?.flag ?? 'w';
      fs.writeFileSync(path as string, String(data).slice(0, 10), { flag });
      throw failure;
    });
  };

  /** tco init stops, says that ~/.tcorc is as it was and what to do, and it is: the old text, with no other file beside it. */
  const expectStoppedWithTheOldFile = async (failure: Error): Promise<void> => {
    const err = await init().then(() => undefined, (error: unknown) => error as Error);

    expect(err).toMatchObject({
      code: 'io_error', exitCode: 1,
      message: `${rc} could not be written (${failure.message}). It is unchanged. ${IF_THERE} ${AGAIN}`,
    });
    expect(err?.cause).toBe(failure);
    expect(fs.readFileSync(rc, 'utf-8')).toBe(JSON.stringify(OLD));
    expect(fs.readdirSync(home)).toEqual(['.tcorc']);
  };

  it.each([...DISK_TROUBLE, ...NO_OWNER_OR_MODE])('leaves the old file, and no other, when the write fails halfway (%s)', async code => {
    put();
    const failure = errno(code);
    failHalfway(failure);

    await expectStoppedWithTheOldFile(failure);
  });

  /** tco init, and what the first tco stop, tco review or tco reset asks for: what each says to do next. */
  const WRITERS: Array<[string, () => Promise<unknown>, string]> = [
    ['tco init', () => init(), AGAIN],
    ['the first deviceId', () => new ConfigService().getOrCreateDeviceId(), LOOK_FIRST],
  ];

  describe.each(WRITERS)('%s', (_name, write, next) => {
    /** The error of a write that failed halfway, and the text it says to put in the file. */
    const cutShort = async (failure: Error): Promise<unknown> => {
      const err = await write().then(() => undefined, (error: unknown) => error as Error);
      const json = toPutBack(err?.message ?? '') ?? 'nothing';
      expect(err).toMatchObject({
        code: 'io_error', cause: failure,
        message: `${rc} could not be written (${failure.message}). It may be empty or cut short now. ${IF_THERE} ${afterPutting(json, next)}`,
      });
      return JSON.parse(json);
    };
    const written = (old: object): object => next === AGAIN ? { ...old, vaultPath: '/new' } : { ...old, deviceId: expect.stringMatching(/^tc-dev-tco-/) as unknown };

    it('says that the file may be cut short, and what to put in it, when a write in place fails halfway', async () => {
      fs.writeFileSync(rc, JSON.stringify({ vaultPath: '/old', other: 1 }));
      const failure = errno('ENOSPC');
      jest.spyOn(fsp, 'rename').mockRejectedValue(errno('EPERM'));
      failHalfway(failure, path => path === rc);

      expect(await cutShort(failure)).toEqual(written({ vaultPath: '/old', other: 1 }));

      expect(fs.readFileSync(rc, 'utf-8')).toHaveLength(10);
    });

    it('says the same when there was no file', async () => {
      const failure = errno('ENOSPC');
      failHalfway(failure);

      expect(await cutShort(failure)).toEqual(written({}));
    });

    /** Windows says it in other words (EEXIST), as it does the rest: the file is not there. */
    it('does not say that there is a file where the home folder is under a file', async () => {
      fs.writeFileSync(join(home, 'file'), '');
      process.env.HOME = join(home, 'file', 'home');

      const message = await write().then(() => 'written', (error: Error) => error.message);

      expect(message).toMatch(/ could not be written \(.+\)\. (?:It is unchanged|Nothing was written)\. If it is there, do not remove it: /);
      expect(message.endsWith(`${IF_THERE} ${next}`)).toBe(true);
    });

    itWithPosixPermissions('says that nothing was written where it may not make the home folder', async () => {
      process.env.HOME = join(home, 'missing');
      fs.chmodSync(home, 0o555);

      await expect(write()).rejects.toMatchObject({
        code: 'io_error',
        message: `${join(home, 'missing', '.tcorc')} could not be written (EACCES: permission denied, mkdir '${join(home, 'missing')}'). Nothing was written. ${IF_THERE} ${next}`,
      });
    });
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

  /** What the user is told where tco may not write, but for the system's own words. */
  const DENIED = expect.stringMatching(/\.tcorc could not be written \((?:EACCES|EPERM): [^)]+\)\. Nothing was written\. If it is there, .* then run the command again\.$/) as unknown;

  /** What --dry-run and the real write make of the same place: written, or the error. */
  const both = async (): Promise<{ dryRun: unknown; real: unknown }> => {
    const outcome = (run: Promise<unknown>): Promise<unknown> => run.then(() => 'written', (err: Error) => err.message);
    const dryRun = await outcome(init(new WritePlan(true)));
    return { dryRun, real: await outcome(init()) };
  };

  /** As where the home folder is on a read-only file system and ~/.tcorc alone, mounted by itself, is not. */
  it('is written where it is when no file can be made beside it (EROFS), as --dry-run says', async () => {
    put();
    const { writeFile } = fsp;
    jest.spyOn(fsp, 'writeFile').mockImplementation(async (path, ...rest) => {
      if (path !== rc) throw errno('EROFS');
      return writeFile(path, ...rest);
    });

    expect(await both()).toEqual({ dryRun: 'written', real: 'written' });

    expect(read()).toEqual(NEW);
    expect(fs.readdirSync(home)).toEqual(['.tcorc']);
  });

  describe.each(['chown', 'chmod'] as const)('when %s fails on the file beside it', call => {
    it.each([...NO_OWNER_OR_MODE, 'EPERM'])('is written where it is (%s)', async code => {
      put();
      jest.spyOn(fsp, call).mockRejectedValue(errno(code));

      await init();

      expect(read()).toEqual(NEW);
      expect(fs.readdirSync(home)).toEqual(['.tcorc']);
    });
  });

  it.each((['chown', 'chmod', 'rename'] as const).flatMap(call => [...DISK_TROUBLE, 'ENOEXEC', ...(call === 'rename' ? NO_OWNER_OR_MODE : [])].map(code => [call, code] as const)))(
    'leaves the old file, and no other, when %s fails on the file beside it (%s)', async (call, code) => {
      put();
      const failure = errno(code);
      jest.spyOn(fsp, call).mockRejectedValue(failure);

      await expectStoppedWithTheOldFile(failure);
    });

  itWithPosixPermissions('lets nobody else read the file beside it before it has the owner and the mode of the old one', async () => {
    put();
    fs.chmodSync(rc, 0o644);
    const modes: number[] = [];
    const { chown } = fsp;
    jest.spyOn(fsp, 'chown').mockImplementation(async (path, ...ids) => {
      modes.push(fs.statSync(path).mode & 0o7777);
      return chown(path, ...ids);
    });

    await init();

    expect([modes, fs.statSync(rc).mode & 0o7777]).toEqual([[0o600], 0o644]);
  });

  /** The program at the other end gives tco the old text, then takes the new one. */
  (process.platform === 'win32' ? it.skip : it)('is written where it is when it is no regular file (a named pipe)', async () => {
    execFileSync('mkfifo', [rc]);
    const other = spawn('/bin/sh', ['-c', 'printf %s "$OLD" > "$RC"; exec cat "$RC"'], {
      env: { PATH: process.env.PATH, OLD: JSON.stringify(OLD), RC: rc }, stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      const got = text(other.stdout);

      await init();

      expect(fs.lstatSync(rc).isFIFO()).toBe(true);
      expect(JSON.parse(await got)).toEqual(NEW);
    } finally {
      other.kill('SIGKILL');
    }
  });

  itUnlessRoot('refuses a read-only file, as --dry-run says', async () => {
    put();
    fs.chmodSync(rc, 0o444);

    expect(await both()).toEqual({ dryRun: DENIED, real: DENIED });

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

    expect(await both()).toEqual({ dryRun: DENIED, real: DENIED });
  });
});
