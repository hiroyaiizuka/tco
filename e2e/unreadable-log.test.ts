import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { itWithPosixPermissions } from '../tests/permissions';
import { Sandbox, type RunResult } from './tco';

type Json = Record<string, unknown>;

const NEW = 'NEW-FROM-OBSIDIAN';

/** Ways a log file can be there and not be read, on any OS. */
const UNREADABLE: Array<[name: string, spoil: (path: string, content: string) => void]> = [
  ['cut short', (path, content) => writeFileSync(path, content.slice(0, content.length / 2))],
  ['empty', path => writeFileSync(path, '')],
  ['a folder', path => {
    rmSync(path);
    mkdirSync(path);
  }],
];

/** Every command that reads the log to choose what it writes. The run is done, so start and a second run are refused when the log is read. */
const COMMANDS: Array<[name: string, args: (taskId: string) => string[]]> = [
  ['review --focus', id => ['review', id, '--focus', '3']],
  ['review --comment', id => ['review', id, '--comment', 'mine']],
  ['reset', id => ['reset', id]],
  ['start', id => ['start', id]],
];

/** Each test runs up to 16 tcos one after another. */
jest.setTimeout(60_000);

describe('the month\'s execution log is there but cannot be read (CLI E2E, LEV-559)', () => {
  let box: Sandbox;
  let taskId: string;
  let notePath: string;
  /** The vault path of the snapshot, as the error names it. */
  let snapshot: string;
  let inbox: string;

  beforeEach(() => {
    box = new Sandbox();
    ({ taskId, filePath: notePath } = box.json<{ taskId: string; filePath: string }>('add', 'Writing').body);
    expect(box.json('start', taskId).status).toBe(0);
    expect(box.json('stop', taskId, '--comment', 'OLD').status).toBe(0);
    const { deviceId } = JSON.parse(readFileSync(join(box.home, '.tcorc'), 'utf8')) as { deviceId: string };
    const device = `TaskChute/Log/inbox/${deviceId}`;
    const [monthFile] = readdirSync(box.path(device));
    inbox = `${device}/${monthFile}`;
    snapshot = `TaskChute/Log/${monthFile.replace('.jsonl', '')}-tasks.json`;
    // As the plugin leaves it: tco's line folded, and then the comment changed in Obsidian.
    const line = JSON.parse(readFileSync(box.path(inbox), 'utf8')) as { dateKey: string; entryId: string; recordedAt: string; payload: Json };
    const entry = { ...line.payload, entryId: line.entryId, recordedAt: line.recordedAt, executionComment: NEW };
    writeFileSync(box.path(snapshot), JSON.stringify({
      taskExecutions: { [line.dateKey]: [entry] }, dailySummary: {}, meta: { revision: 2, processedCursor: { [deviceId]: 1 } },
    }));
  });
  afterEach(() => box.dispose());

  const parsed = ({ status, stdout }: RunResult): { status: number | null; body: Json } => ({ status, body: JSON.parse(stdout) as Json });
  const files = (): Record<string, string> => Object.fromEntries((readdirSync(box.root, { recursive: true }) as string[])
    .filter(name => statSync(join(box.root, name)).isFile())
    .map(name => [name, readFileSync(join(box.root, name), 'latin1')]));
  const logged = (): Json[] => box.json<{ executions: Json[] }>('log').body.executions;
  /** Each way to run a command: for real, and the two that write nothing. */
  const runs = (args: string[]): Array<{ status: number | null; body: Json }> => [
    parsed(box.run(...args, '--json')),
    parsed(box.run(...args, '--json', '--dry-run')),
    parsed(box.runWithEnv({ TCO_READONLY: '1' }, ...args, '--json')),
  ];
  const refusal = (path: string): unknown => ({ status: 1, body: { success: false, code: 'io_error', error: expect.stringContaining(path) } });

  describe.each(UNREADABLE)('a snapshot that is %s', (_how, spoil) => {
    it.each(COMMANDS)('stops tco %s with nothing written', (_name, args) => {
      spoil(box.path(snapshot), readFileSync(box.path(snapshot), 'utf8'));
      const before = files();

      for (const run of runs(args(taskId))) expect(run).toEqual(refusal(snapshot));

      expect(files()).toEqual(before);
    });
  });

  describe('the commands that show what is done (LEV-532, show given the taskId from LEV-625)', () => {
    const READS: Array<[name: string, args: (taskId: string) => string[]]> = [['list', () => ['list']], ['today', () => ['today']], ['show', id => ['show', id]]];

    it('shows the run as done in tco list while the snapshot reads', () => {
      expect(box.json<{ tasks: Json[] }>('list').body.tasks).toContainEqual(expect.objectContaining({ taskId, state: 'done' }));
    });

    describe.each(UNREADABLE)('a snapshot that is %s', (_how, spoil) => {
      it.each(READS)('stops tco %s instead of showing the done run as not done', (_name, args) => {
        spoil(box.path(snapshot), readFileSync(box.path(snapshot), 'utf8'));
        const before = files();

        expect(parsed(box.run(...args(taskId), '--json'))).toEqual(refusal(snapshot));

        expect(files()).toEqual(before);
      });
    });
  });

  describe('tco ai schedule of an AI task done today (LEV-625)', () => {
    const SCHEDULE = (): string[] => ['ai', 'schedule', taskId, '--at', '23:59'];
    beforeEach(() => {
      const note = readFileSync(box.path(notePath), 'utf8');
      writeFileSync(box.path(notePath), note.replace(/^---\n/, '---\nai_task: true\nai_task_host: claude\n'));
    });

    it('refuses it while the snapshot reads', () => {
      const before = files();

      for (const run of runs(SCHEDULE())) {
        expect(run).toEqual({
          status: 1,
          body: { success: false, code: 'conflict', error: 'Writing already has a run today; the plugin starts a scheduled AI task once a day.' },
        });
      }
      expect(files()).toEqual(before);
    });

    it.each(UNREADABLE)('stops it with nothing written when the snapshot is %s', (_how, spoil) => {
      spoil(box.path(snapshot), readFileSync(box.path(snapshot), 'utf8'));
      const before = files();

      for (const run of runs(SCHEDULE())) expect(run).toEqual(refusal(snapshot));

      expect(files()).toEqual(before);
    });
  });

  it('keeps the comment changed in Obsidian when tco review is run again with the snapshot readable', () => {
    const content = readFileSync(box.path(snapshot), 'utf8');
    writeFileSync(box.path(snapshot), content.slice(0, content.length / 2));
    expect(box.json('review', taskId, '--focus', '3').status).toBe(1);
    writeFileSync(box.path(snapshot), content);

    const { status, body } = box.json('review', taskId, '--focus', '3');

    expect({ status, body }).toMatchObject({ status: 0, body: { success: true, executionComment: NEW, focusLevel: 3 } });
    expect(logged()).toMatchObject([{ executionComment: NEW, focusLevel: 3 }]);
  });

  it('stops tco review when its own inbox is there but is a folder', () => {
    rmSync(box.path(inbox));
    mkdirSync(box.path(inbox));
    const before = files();

    for (const run of runs(['review', taskId, '--focus', '3'])) expect(run).toEqual(refusal(inbox));

    expect(files()).toEqual(before);
  });

  itWithPosixPermissions.each([
    ['the snapshot may not be read', (): string => snapshot, (): string => snapshot],
    ['the inbox may not be read', (): string => inbox, (): string => inbox],
    // existsSync says "not there" of a file in a folder that may not be searched.
    ['the log folder may not be searched', (): string => 'TaskChute/Log', (): string => snapshot],
    ['the inbox folder may not be searched', (): string => 'TaskChute/Log/inbox', (): string => inbox],
  ])('stops tco review, reset and start when %s', (_case, locked, named) => {
    const before = files();
    const path = box.path(locked());
    const { mode } = statSync(path);
    chmodSync(path, 0);
    let results;
    try {
      results = COMMANDS.flatMap(([, args]) => runs(args(taskId)));
    } finally {
      chmodSync(path, mode);
    }

    for (const result of results) expect(result).toEqual(refusal(named()));
    expect(files()).toEqual(before);
  });
});
