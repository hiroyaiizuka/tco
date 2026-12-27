import { chmod } from 'node:fs/promises';
import { homedir } from 'node:os';
import { VaultService } from '../../src/services/VaultService';
import { itWithPosixPermissions } from '../permissions';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';

const DAILY = 'tc-task-daily-001';
const DAILY_PATH = 'TaskChute/Task/daily-task.md';
const DAY = '2026-02-26';
const NOW = at(DAY, '12:00:00');
const snapshotOf = (date: string): string => `${LOG}/${date.slice(0, 7)}-tasks.json`;

const run = (date: string, taskId = DAILY, taskPath = DAILY_PATH): Record<string, unknown> => ({
  taskTitle: taskPath.slice(taskPath.lastIndexOf('/') + 1, -3), taskPath, taskId, instanceId: `${taskId}::${date}`, slotKey: '8:00-12:00',
  startTime: '09:00:00', stopTime: '09:30:00', durationSec: 1800, isCompleted: true, recordedAt: `${date}T00:30:00.000Z`,
});
const logOf = (date: string, ...runs: Array<Record<string, unknown>>): string =>
  JSON.stringify({ taskExecutions: { [date]: runs.length > 0 ? runs : [run(date)] } });
/** The rows of `tco list --json`, as [taskId, state]. */
const rows = (tasks: unknown): Array<[unknown, unknown]> =>
  (tasks as Array<{ taskId: unknown; state: unknown }>).map(task => [task.taskId, task.state]);
/** The tasks of `tco today --json` with their states, goal and project groups flattened. */
const todayRows = (body: Record<string, unknown>): Array<[unknown, unknown]> =>
  (body.groups as Array<{ projects: Array<{ tasks: Array<{ taskId: unknown; state: unknown }> }> }>)
    .flatMap(group => group.projects.flatMap(project => project.tasks.map(task => [task.taskId, task.state] as [unknown, unknown])));

const broken = (date: string): CommandRun => ({
  exitCode: 1,
  body: { success: false, code: 'io_error', error: expect.stringContaining(`Execution log snapshot is broken: ${snapshotOf(date)}`) as string },
});

describe('tco today and tco list when the month of done runs cannot be read (LEV-532)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    if (homedir() !== box.home) throw new Error(`HOME is not the sandbox: ${homedir()}`);
    await box.write(snapshotOf(DAY), logOf(DAY));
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

  it('shows the run as done while the log reads', async () => {
    expect(rows((await list(DAY)).body.tasks)).toContainEqual([DAILY, 'done']);
    const today = await box.today(NOW);
    expect(today.exitCode).toBeUndefined();
    expect(todayRows(today.body)).toContainEqual([DAILY, 'done']);
  });

  it.each([
    ['is cut short', (): string => logOf(DAY).slice(0, -1)],
    ['is not a JSON object', (): string => JSON.stringify([run(DAY)])],
    ['keeps the executions not by day', (): string => JSON.stringify({ taskExecutions: [run(DAY)] })],
    ['keeps the executions of the day not as a list', (): string => JSON.stringify({ taskExecutions: { [DAY]: { 0: run(DAY) } } })],
  ])('does not show a done run as not done when the log %s', async (_case, content) => {
    await box.write(snapshotOf(DAY), content());
    const before = await box.files();

    expect(await list(DAY)).toEqual(broken(DAY));
    expect(await box.today(NOW)).toEqual(broken(DAY));
    expect(await box.files()).toEqual(before);
  });

  // On Windows, the tests above of broken content run in place of this one.
  itWithPosixPermissions('does not show a done run as not done when the log cannot be opened', async () => {
    await chmod(box.path(snapshotOf(DAY)), 0o000);
    try {
      expect(await list(DAY)).toEqual(broken(DAY));
      expect(await box.today(NOW)).toEqual(broken(DAY));
    } finally {
      await chmod(box.path(snapshotOf(DAY)), 0o644);
    }
  });

  it('does not carry over a task done yesterday when the month of yesterday cannot be read', async () => {
    const yesterday = '2026-02-28';
    const lastDay = { id: 'tc-task-last-day', path: 'TaskChute/Task/last-day.md' };
    const today = at('2026-03-01', '08:00:00');
    await box.write(lastDay.path, `---\ntarget_date: "${yesterday}"\ntaskId: "${lastDay.id}"\ntags:\n  - task\n---\n`);
    await box.write(snapshotOf(yesterday), logOf(yesterday, run(yesterday, lastDay.id, lastDay.path)));
    expect((await box.today(today)).body).toMatchObject({ success: true, yesterdayUnfinished: [] });

    await box.write(snapshotOf(yesterday), logOf(yesterday, run(yesterday, lastDay.id, lastDay.path)).slice(0, -1));
    expect(await box.today(today)).toEqual(broken(yesterday));
  });

  it('shows today on the first of a month when the month of yesterday cannot be read but no one-off task was due yesterday', async () => {
    const today = '2026-03-01';
    await box.write(snapshotOf(DAY), logOf(DAY).slice(0, -1));
    const before = await box.files();

    expect(await box.today(at(today, '08:00:00'))).toMatchObject({ exitCode: undefined, body: { success: true, yesterdayUnfinished: [] } });
    expect(await box.files()).toEqual(before);
  });

  it('shows today on the first of a month when the month of yesterday cannot be read but the task of yesterday was done today', async () => {
    const [yesterday, today] = ['2026-02-28', '2026-03-01'];
    const lastDay = { id: 'tc-task-last-day', path: 'TaskChute/Task/last-day.md' };
    await box.write(lastDay.path, `---\ntarget_date: "${yesterday}"\ntaskId: "${lastDay.id}"\ntags:\n  - task\n---\n`);
    await box.write(snapshotOf(today), logOf(today, run(today, lastDay.id, lastDay.path)));
    await box.write(snapshotOf(DAY), logOf(DAY).slice(0, -1));

    expect(await box.today(at(today, '12:00:00'))).toMatchObject({ exitCode: undefined, body: { success: true, yesterdayUnfinished: [] } });
  });

  it('does not show a done run of today as not done on the first of a month when only this month cannot be read', async () => {
    const today = '2026-03-01';
    await box.write(snapshotOf(today), logOf(today).slice(0, -1));
    const before = await box.files();

    expect(await box.today(at(today, '08:00:00'))).toEqual(broken(today));
    expect(await box.files()).toEqual(before);
  });

  it('reads the log again when it was caught half written', async () => {
    const readFile = VaultService.prototype.readFile;
    let cut = 1;
    jest.spyOn(VaultService.prototype, 'readFile').mockImplementation(async function (this: VaultService, path: string) {
      const text = await readFile.call(this, path);
      return path === snapshotOf(DAY) && cut-- > 0 ? text.slice(0, -1) : text;
    });

    expect(rows((await list(DAY)).body.tasks)).toContainEqual([DAILY, 'done']);
  });

  it('does not read again a log that is whole JSON but not an object', async () => {
    const readFile = VaultService.prototype.readFile;
    let notAnObject = 1;
    jest.spyOn(VaultService.prototype, 'readFile').mockImplementation(async function (this: VaultService, path: string) {
      const text = await readFile.call(this, path);
      return path === snapshotOf(DAY) && notAnObject-- > 0 ? JSON.stringify([run(DAY)]) : text;
    });

    expect(await list(DAY)).toEqual({
      exitCode: 1,
      body: { success: false, code: 'io_error', error: `Execution log snapshot is broken: ${snapshotOf(DAY)} (not a JSON object)` },
    });
  });

  it('does not take a log that is gone when read again for no log', async () => {
    const readFile = VaultService.prototype.readFile;
    jest.spyOn(VaultService.prototype, 'readFile').mockImplementation(async function (this: VaultService, path: string) {
      const text = await readFile.call(this, path);
      if (path !== snapshotOf(DAY)) return text;
      await box.remove(snapshotOf(DAY));
      return text.slice(0, -1);
    });

    expect(await list(DAY)).toEqual(broken(DAY));
  });

  it('shows the day as having no runs when the month has no log yet', async () => {
    await box.remove(snapshotOf(DAY));

    expect(rows((await list(DAY)).body.tasks)).toContainEqual([DAILY, 'idle']);
    expect((await box.today(NOW)).exitCode).toBeUndefined();
  });
});

describe('tco show and tco ai schedule when the month of done runs cannot be read (LEV-625)', () => {
  const box = new ExecutionSandbox();
  const AI = { id: 'tc-task-ai-625', path: 'TaskChute/Task/ai-625.md' };
  const aiNote = `---\ntaskId: "${AI.id}"\ntarget_date: "${DAY}"\ntitle: Digest\nai_task: true\nai_task_host: claude\ntags:\n  - task\n---\n`;
  const states = (body: Record<string, unknown>): unknown[] => (body.instances as Array<{ state: unknown }>).map(row => row.state);
  const cutShort = async (): Promise<void> => box.write(snapshotOf(DAY), (await box.readText(snapshotOf(DAY))).slice(0, -1));

  beforeEach(async () => {
    await box.setUp();
    if (homedir() !== box.home) throw new Error(`HOME is not the sandbox: ${homedir()}`);
    await box.write(AI.path, aiNote);
    await box.write(snapshotOf(DAY), logOf(DAY, run(DAY), run(DAY, AI.id, AI.path)));
  });
  afterEach(() => box.tearDown());

  it('does not show a done run as not done when the task is given by its taskId', async () => {
    expect(states((await box.show(DAILY, NOW)).body)).toEqual(['done']);
    await cutShort();
    const before = await box.files();

    expect(await box.show(DAILY, NOW)).toEqual(broken(DAY));
    expect(await box.files()).toEqual(before);
  });

  it('does not show the running task without its done runs when it is given as running', async () => {
    await box.write(snapshotOf(DAY), logOf(DAY));
    expect((await box.start(AI.id, NOW, undefined, undefined, true)).exitCode).toBeUndefined();
    expect(states((await box.show('running', NOW)).body)).toEqual(['running']);
    await cutShort();
    const before = await box.files();

    expect(await box.show('running', NOW)).toEqual(broken(DAY));
    expect(await box.files()).toEqual(before);
  });

  it('does not schedule an AI task that has run today', async () => {
    const refused = { exitCode: 1, body: { success: false, code: 'conflict', error: 'Digest already has a run today; the plugin starts a scheduled AI task once a day.' } };
    expect(await box.aiSchedule(AI.id, NOW, '18:00')).toEqual(refused);
    await cutShort();
    const before = await box.files();

    expect(await box.aiSchedule(AI.id, NOW, '18:00')).toEqual(broken(DAY));
    expect(await box.files()).toEqual(before);
  });

  it('reads only the month of the day it shows or schedules for', async () => {
    await cutShort();

    expect(await box.show(DAILY, NOW, '2026-01-15')).toMatchObject({ exitCode: undefined, body: { success: true, date: '2026-01-15', instances: [] } });
    expect(await box.aiSchedule(AI.id, at('2026-03-01', '08:00:00'), '18:00')).toMatchObject({
      exitCode: undefined, body: { success: true, date: '2026-03-01', scheduledTime: '18:00', changed: true },
    });
  });
});
