import { homedir } from 'node:os';
import { join } from 'node:path';
import { chmod, writeFile } from 'node:fs/promises';
import { ConfigService } from '../../src/services/ConfigService';
import { VaultService } from '../../src/services/VaultService';
import { itWithPosixPermissions } from '../permissions';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';

const DAILY = 'tc-task-daily-001';
const OTHER = 'tc-task-reminder-001';
const DAY = '2026-02-26';
const NOW = at(DAY, '12:00:00');
const DEVICE = 'tc-dev-tco-test';
const INBOX = `${LOG}/inbox/${DEVICE}/2026-02.jsonl`;

const rows = (tasks: unknown): Array<[unknown, unknown]> =>
  (tasks as Array<{ taskId: unknown; state: unknown }>).map(task => [task.taskId, task.state]);

/** Why JSON.parse refuses `line`, in the words of the Node that runs the test. */
function parseError(line: string): string {
  try {
    JSON.parse(line);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error(`parses: ${line}`);
}

const failed = (error: string): CommandRun => ({ exitCode: 1, body: { success: false, code: 'io_error', error } });

describe('a run stopped by tco and not folded yet, when tco cannot read its inbox (LEV-626)', () => {
  const box = new ExecutionSandbox();
  let whole = '';
  let cutLine = '';

  beforeEach(async () => {
    await box.setUp();
    if (homedir() !== box.home) throw new Error(`HOME is not the sandbox: ${homedir()}`);
    await box.writeTcorc({ vaultPath: '/v', deviceId: DEVICE });
    expect((await box.start(DAILY, at(DAY, '09:00:00'))).exitCode).toBeUndefined();
    expect((await box.stop(DAILY, at(DAY, '09:30:00'))).exitCode).toBeUndefined();
    whole = await box.readText(INBOX);
    cutLine = whole.slice(0, -10);
  });
  afterEach(() => box.tearDown());

  /** `tco list --json` through the CLI's error path: a thrown error is printed as `{ success: false, ... }` with exit 1. */
  async function list(date: string): Promise<CommandRun> {
    try {
      return { exitCode: undefined, body: await box.listBody(date) };
    } catch (err) {
      const { code, message } = err as { code?: string; message: string };
      return { exitCode: 1, body: { success: false, code, error: message } };
    }
  }

  const cutShort = (): string => `Execution log inbox cannot be read: ${INBOX} (the last line is cut short or broken: ${parseError(cutLine)})`;

  it('shows the run as done while the inbox reads', async () => {
    expect(rows((await list(DAY)).body.tasks)).toContainEqual([DAILY, 'done']);
  });

  describe('when the last line of the inbox is cut short', () => {
    beforeEach(() => box.write(INBOX, cutLine));

    it('stops tco list, today, show and log instead of showing the run as not done, and writes nothing', async () => {
      const before = await box.files();

      expect(await list(DAY)).toEqual(failed(cutShort()));
      expect(await box.today(NOW)).toEqual(failed(cutShort()));
      expect(await box.show(DAILY, NOW)).toEqual(failed(cutShort()));
      expect(await box.log(DAY, NOW)).toEqual(failed(cutShort()));
      expect(await box.files()).toEqual(before);
    });

    it('stops tco start, review and reset before they write', async () => {
      const before = await box.files();

      expect(await box.start(OTHER, NOW)).toEqual(failed(cutShort()));
      expect(await box.review(DAILY, NOW, { comment: 'NEW' })).toEqual(failed(cutShort()));
      expect(await box.reset(DAILY, NOW)).toEqual(failed(cutShort()));
      expect(await box.files()).toEqual(before);
    });

    it('reads again a line caught while a tco adds it', async () => {
      await box.write(INBOX, whole);
      const readFile = VaultService.prototype.readFile;
      let cut = 1;
      jest.spyOn(VaultService.prototype, 'readFile').mockImplementation(async function (this: VaultService, path: string) {
        const text = await readFile.call(this, path);
        return path === INBOX && cut-- > 0 ? cutLine : text;
      });

      expect(rows((await list(DAY)).body.tasks)).toContainEqual([DAILY, 'done']);
    });

    it('stops when the inbox is gone when read again', async () => {
      const readFile = VaultService.prototype.readFile;
      jest.spyOn(VaultService.prototype, 'readFile').mockImplementation(async function (this: VaultService, path: string) {
        const text = await readFile.call(this, path);
        if (path === INBOX) await box.remove(INBOX);
        return text;
      });

      expect(await list(DAY)).toEqual(failed(
        `Execution log inbox cannot be read: ${INBOX} (the last line is cut short or broken: ${parseError(cutLine)}; then it was gone)`,
      ));
    });

    it('lets tco stop add its line, after which the cut line is skipped as before', async () => {
      await box.write(INBOX, whole);
      expect((await box.start(OTHER, at(DAY, '10:00:00'))).exitCode).toBeUndefined();
      await box.write(INBOX, cutLine);

      expect((await box.stop(OTHER, at(DAY, '10:30:00'))).exitCode).toBeUndefined();
      const tasks = rows((await list(DAY)).body.tasks);
      expect(tasks).toContainEqual([OTHER, 'done']);
      expect(tasks).toContainEqual([DAILY, 'idle']);
    });

    it('lets the same tco stop run again after it was cut short while adding its line, and loses nothing', async () => {
      await box.write(INBOX, whole);
      expect((await box.start(OTHER, at(DAY, '10:00:00'))).exitCode).toBeUndefined();
      const appendFile = VaultService.prototype.appendFile;
      let added = '';
      jest.spyOn(VaultService.prototype, 'appendFile').mockImplementationOnce(async function (this: VaultService, path: string, content: string) {
        added = content.slice(0, 100);
        await appendFile.call(this, path, added);
        throw new Error('tco stopped while it added the line');
      });

      expect((await box.stop(OTHER, at(DAY, '10:30:00'))).exitCode).toBe(1);
      expect(await list(DAY)).toEqual(failed(
        `Execution log inbox cannot be read: ${INBOX} (the last line is cut short or broken: ${parseError(added)})`,
      ));
      expect((await box.stop(OTHER, at(DAY, '10:30:00'))).exitCode).toBeUndefined();
      const tasks = rows((await list(DAY)).body.tasks);
      expect(tasks).toContainEqual([OTHER, 'done']);
      expect(tasks).toContainEqual([DAILY, 'done']);
    });

    it('still duplicates, a read that passes over the cut line', async () => {
      const run = await box.duplicate(DAILY, NOW);

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toEqual(expect.objectContaining({ success: true, action: 'duplicate', taskId: DAILY, date: DAY }));
    });
  });

  describe('when the last line that is not blank is broken, whatever ends it (LEV-646)', () => {
    it.each([
      ['cut short, with a newline', (): string => `${whole}${cutLine}\n`],
      ['cut short, with a newline and blank lines', (): string => `${whole}${cutLine}\r\n\n  \n`],
      ['cut short after its inner brace', (): string => `${whole}${whole.trimEnd().slice(0, -1)}\n`],
      ['not JSON', (): string => `${whole}<<<<<<< conflict\n`],
      ['NULs', (): string => whole + '\0'.repeat(40)],
      ['NULs, with a newline', (): string => `${whole}${'\0'.repeat(40)}\n`],
      ['whole, with NULs after it', (): string => whole.trimEnd() + '\0'.repeat(40)],
      ['whole, with NULs and a newline after it', (): string => `${whole.trimEnd()}${'\0'.repeat(40)}\n`],
    ])('stops tco list, and reads the run again once fixed as docs/commands.md says: %s', async (_name, broken) => {
      await box.write(INBOX, broken());

      expect(await list(DAY)).toEqual(failed(expect.stringContaining(`${INBOX} (the last line is cut short or broken: `) as unknown as string));

      const lines = (await box.readText(INBOX)).split(/\r?\n/).filter(line => line.trim() !== '');
      // What follows a last line that ends in `}}` goes; any other last line goes as a whole.
      const readable = lines.pop()?.match(/^(\{.*\}\})\0+$/)?.[1];
      await box.write(INBOX, `${[...lines, ...(readable ? [readable] : [])].join('\n')}\n`);
      expect(rows((await list(DAY)).body.tasks)).toContainEqual([DAILY, 'done']);
    });
  });

  describe('when ~/.tcorc does not say which inbox is tco\'s', () => {
    const tcorc = (): string => join(box.home, '.tcorc');
    const keepIt = 'It may hold the deviceId of tco\'s inbox: fix it rather than removing it or running tco init. ' +
      'The deviceId is the name of its tc-dev-tco-... folder under inbox/ in the vault\'s TaskChute log folder.';

    it('stops tco list, today and start instead of showing the run as not done, and writes nothing', async () => {
      await writeFile(tcorc(), '{', 'utf-8');
      const error = `Execution log inbox cannot be read: ${tcorc()} (${tcorc()} is not valid JSON. ${keepIt})`;
      const before = await box.files();

      expect(await list(DAY)).toEqual(failed(error));
      expect(await box.today(NOW)).toEqual(failed(error));
      expect(await box.start(OTHER, NOW)).toEqual(failed(error));
      expect(await box.files()).toEqual(before);
    });

    it('stops tco list when the device id is not one tco issues', async () => {
      await box.writeTcorc({ vaultPath: '/v', deviceId: '../x' });

      expect(await list(DAY)).toEqual(failed(
        `Execution log inbox cannot be read: ${tcorc()} (Invalid deviceId in ${tcorc()}: expected letters, digits, "-" or "_" (max 64). ${keepIt})`,
      ));
    });

    itWithPosixPermissions('stops tco list and today when tco may not enter the home folder, instead of passing over the inbox', async () => {
      await chmod(box.home, 0o000);
      try {
        const error = expect.stringMatching(/^Execution log inbox cannot be read: .*\.tcorc cannot be read \(EACCES/) as unknown as string;
        expect(await list(DAY)).toEqual(failed(error));
        expect(await box.today(NOW)).toEqual(failed(error));
      } finally {
        await chmod(box.home, 0o700);
      }
    });

    it('reads ~/.tcorc again when it was caught while tco wrote it over', async () => {
      await writeFile(tcorc(), '', 'utf-8');
      const loadDeviceId = ConfigService.prototype.loadDeviceId;
      jest.spyOn(ConfigService.prototype, 'loadDeviceId').mockImplementationOnce(async function (this: ConfigService) {
        try {
          return await loadDeviceId.call(this);
        } finally {
          await box.writeTcorc({ vaultPath: '/v', deviceId: DEVICE });
        }
      });

      expect(rows((await list(DAY)).body.tasks)).toContainEqual([DAILY, 'done']);
    });

    it('stops when ~/.tcorc is still empty when read again', async () => {
      await writeFile(tcorc(), '', 'utf-8');

      expect(await list(DAY)).toEqual(failed(
        `Execution log inbox cannot be read: ${tcorc()} (${tcorc()} is not valid JSON. ${keepIt})`,
      ));
    });

    it('still duplicates, a read that keeps going without the inbox', async () => {
      await writeFile(tcorc(), '{', 'utf-8');

      expect((await box.duplicate(DAILY, NOW)).exitCode).toBeUndefined();
    });
  });
});
