import type { Command } from 'commander';
import { createProgram, type ServiceContainer } from '../../src/cli';
import { addCommand } from '../../src/commands/add';
import { aiCloseCommand } from '../../src/commands/aiClose';
import { aiStartCommand } from '../../src/commands/aiStart';
import { aiStopCommand } from '../../src/commands/aiStop';
import { editCommand } from '../../src/commands/edit';
import { titleCommands } from '../titleCommands';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';

const DAY = '2026-02-26';
const OTHER_MONTH = '2026-01-15';
const NOW = at(DAY, '12:00:00');
const DEVICE = 'tc-dev-tco-test';
const DONE = 'tc-task-same-done';
const DUE = 'tc-task-same-due';
const TITLE = 'title:Same';
const snapshotOf = (date: string): string => `${LOG}/${date.slice(0, 7)}-tasks.json`;
const inboxOf = (date: string): string => `${LOG}/inbox/${DEVICE}/${date.slice(0, 7)}.jsonl`;

/** The places of `command` and those under it whose help says they take `title:<name>`. */
function titlePlaces(command: Command, path: string[] = []): string[] {
  const takesTitle = (description: string): boolean => description.includes('"title:<name>"');
  return [
    ...command.registeredArguments.filter(argument => takesTitle(argument.description))
      .map(argument => [...path, argument.required ? `<${argument.name()}>` : `[${argument.name()}]`].join(' ')),
    ...command.options.filter(option => takesTitle(option.description)).map(option => [...path, option.long].join(' ')),
    ...command.commands.flatMap(sub => titlePlaces(sub, [...path, sub.name()])),
  ];
}

describe('title:<name> while the execution log is there but cannot be read (LEV-568)', () => {
  const box = new ExecutionSandbox();

  const note = (id: string, day: string): string =>
    `---\ntaskId: ${id}\ntitle: Same\ntarget_date: '${day}'\nai_task: true\nai_task_host: claude\n---\n\n## Prompt\n\nDo it.\n`;
  const done = (day: string): Record<string, unknown> => ({
    taskTitle: 'Same', taskPath: 'TaskChute/Task/Done.md', taskId: DONE, instanceId: `${DONE}::${day}`, slotKey: 'none',
    startTime: '09:00:00', stopTime: '09:30:00', durationSec: 1800, isCompleted: true, recordedAt: `${day}T00:30:00.000Z`,
  });
  const logged = (day: string): string => JSON.stringify({ taskExecutions: { [day]: [done(day)] } });
  const cut = (day: string): Promise<void> => box.write(snapshotOf(day), logged(day).slice(0, -1));

  /** Two tasks named Same: one on the board of `DAY` as it is due, the other only through the log. */
  beforeEach(async () => {
    await box.setUp();
    await box.writeTcorc({ deviceId: DEVICE });
    await box.write('TaskChute/Task/Done.md', note(DONE, '2020-01-01'));
    await box.write('TaskChute/Task/Due.md', note(DUE, DAY));
  });
  afterEach(() => box.tearDown());

  const refused = (path: string): CommandRun => ({
    exitCode: 1,
    body: { success: false, code: 'io_error', error: expect.stringMatching(new RegExp(`^Execution log .*: ${path} \\(`)) as string },
  });
  const shown = (taskId: string): unknown => ({ exitCode: undefined, body: { success: true, taskId } });

  it('is tested for every command and option that takes title:<name>', () => {
    expect(titleCommands(TITLE).map(([place]) => place).sort()).toEqual(titlePlaces(createProgram()).sort());
  });

  it('does not say that a task runs already when the log may have another of that name', async () => {
    await box.start(DUE, at(DAY, '10:00:00'), undefined, undefined, true);
    await cut(DAY);

    expect(await box.start(TITLE, NOW, undefined, undefined, true)).toEqual(refused(snapshotOf(DAY)));
    expect(await box.start(DUE, NOW, undefined, undefined, true)).toMatchObject({ body: { alreadyRunning: true } });
  });

  it.each<[string, (services: ServiceContainer, readStdin: () => Promise<string>) => Promise<void>]>([
    ['edit --body-file -', (services, readStdin) => editCommand(services, TITLE, { json: true, bodyFile: '-' }, readStdin, NOW)],
    ['edit --prompt-file - --parent', (services, readStdin) => editCommand(services, DUE, { json: true, promptFile: '-', parent: TITLE }, readStdin, NOW)],
    ['edit --prompt-file - --action-ai', (services, readStdin) => editCommand(services, DUE, { json: true, promptFile: '-', actionAi: [TITLE] }, readStdin, NOW)],
    ['add --prompt-file - --parent', (services, readStdin) => addCommand(services, 'New', { json: true, ai: true, promptFile: '-', parent: TITLE }, readStdin, NOW)],
    ['add --prompt-file - --action-ai', (services, readStdin) => addCommand(services, 'New', { json: true, ai: true, promptFile: '-', actionAi: [TITLE] }, readStdin, NOW)],
    ['ai start', services => aiStartCommand(services, TITLE, { json: true }, NOW)],
    ['ai stop', services => aiStopCommand(services, TITLE, { json: true, timer: true }, NOW)],
    ['ai close', services => aiCloseCommand(services, TITLE, { json: true }, NOW)],
  ])('stops tco %s before it reads stdin or asks the plugin', async (_name, command) => {
    await cut(DAY);
    const before = await box.files();
    const services = await box.services();
    const asked = jest.fn(() => Promise.reject(new Error('asked the plugin')));
    Object.assign(services.aiControlService, { start: asked, stop: asked, close: asked });
    const readStdin = jest.fn(() => Promise.resolve('from stdin'));

    await command(services, readStdin);

    expect(JSON.parse(jest.mocked(console.log).mock.calls.at(-1)![0] as string)).toEqual(refused(snapshotOf(DAY)).body);
    expect(process.exit).toHaveBeenCalledWith(1);
    expect([readStdin.mock.calls.length, asked.mock.calls.length]).toEqual([0, 0]);
    expect(await box.files()).toEqual(before);
  });

  it('stops too when no task of the day has the name and all the notes would be looked through', async () => {
    await box.write('TaskChute/Task/Later.md', note('tc-task-later-1', '2030-01-01').replace('title: Same\n', ''));
    await box.write(snapshotOf(DAY), logged(DAY));
    expect(await box.show('title:Later', NOW)).toMatchObject({ exitCode: undefined, body: { taskId: 'tc-task-later-1', instances: [] } });
    await cut(DAY);

    expect(await box.show('title:Later', NOW)).toEqual(refused(snapshotOf(DAY)));
  });

  it('goes by the log of the month of --date, not of today', async () => {
    await box.remove('TaskChute/Task/Due.md');
    await box.write(snapshotOf(DAY), logged(DAY));
    await cut(OTHER_MONTH);

    expect(await box.show(TITLE, NOW, OTHER_MONTH)).toEqual(refused(snapshotOf(OTHER_MONTH)));

    await cut(DAY);
    await box.write(snapshotOf(OTHER_MONTH), logged(OTHER_MONTH));

    expect(await box.show(TITLE, NOW, OTHER_MONTH)).toMatchObject(shown(DONE) as object);
  });

  it.each([
    ['the executions are not by day', JSON.stringify({ taskExecutions: [done(DAY)] })],
    ['the executions of the day are not a list', JSON.stringify({ taskExecutions: { [DAY]: { 0: done(DAY) } } })],
    ['the file is not an object', JSON.stringify([done(DAY)])],
  ])('stops when %s', async (_case, content) => {
    await box.write(snapshotOf(DAY), content);

    expect(await box.delete(TITLE, DAY, true)).toEqual(refused(snapshotOf(DAY)));
    expect(box.exists('TaskChute/Task/Due.md')).toBe(true);
  });

  it.each([
    ['there is no log of the month', undefined],
    ['the log has nothing on the day', JSON.stringify({ taskExecutions: { [OTHER_MONTH]: [done(OTHER_MONTH)] } })],
    ['only the executions of another day are not a list', JSON.stringify({ taskExecutions: { '2026-02-01': 'x' } })],
    ['an execution of the day is not an object', JSON.stringify({ taskExecutions: { [DAY]: ['x', null] } })],
  ])('chooses the one note of the name when %s', async (_case, content) => {
    await box.remove('TaskChute/Task/Done.md');
    if (content !== undefined) await box.write(snapshotOf(DAY), content);

    expect(await box.show(TITLE, NOW)).toMatchObject(shown(DUE) as object);
  });

  it('counts the line of its own inbox that can be read, passes over one that is not JSON, and stops when that is the last', async () => {
    await box.remove('TaskChute/Task/Done.md');
    await box.write(inboxOf(DAY), 'not JSON\n{}\n');
    expect(await box.show(TITLE, NOW)).toMatchObject(shown(DUE) as object);

    await box.write(inboxOf(DAY), 'not JSON\n');
    expect(await box.show(TITLE, NOW)).toEqual(refused(inboxOf(DAY)));

    await box.write(inboxOf(DAY), `not JSON\n${JSON.stringify({ op: 'upsert', dateKey: DAY, entryId: 'e', deviceId: DEVICE, recordedAt: `${DAY}T00:30:00.000Z`, payload: done(DAY) })}\n`);
    expect(await box.show(TITLE, NOW)).toMatchObject({ exitCode: 1, body: { code: 'ambiguous' } });
  });
});
