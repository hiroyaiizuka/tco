import fsp from 'node:fs/promises';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { aiReportCommand } from '../../src/commands/aiReport';
import { createServices } from '../../src/cli';
import { VaultService } from '../../src/services/VaultService';
import { FolderChangedError } from '../../src/utils/fileLock';
import { WritePlan } from '../../src/utils/writePlan';
import { ended, exitedPid, sleeper } from '../processes';
import { ExecutionSandbox, at, type CommandRun } from './execution-sandbox';

const NOW = at('2026-02-26', '10:00:00');
const LATER = at('2026-02-26', '11:00:00');
const LOGS = 'TaskChute/AI/Logs';
const MONTH = `${LOGS}/2026-02`;
const TASK = 'tc-task-digest';
const TASK_PATH = 'TaskChute/Task/digest.md';
const OTHER = 'tc-task-other';
const OTHER_PATH = 'TaskChute/Task/other.md';
const RUN = 'ai-run-1772067600000-1';
const NEWER = 'ai-run-1772067600000-0';
const REPORT = `${LOGS}/${RUN}.report.json`;
const LOCK = `${LOGS}/.tco-ai-report.lock`;
const DONE = { outcome: 'succeeded', summary: '3 件を要約した' };
const UNTOLD = 'tco took this report without being able to tell whether ' +
  `${RUN} is the newest run of digest: `;

const note = (taskId: string, ai = true): string => `---\ntaskId: ${taskId}\ntarget_date: "2026-02-26"\n${ai ? 'ai_task: true\n' : ''}---\n\n#task\n`;

describe('tco ai report', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write(TASK_PATH, note(TASK));
    await box.write(OTHER_PATH, note(OTHER));
  });
  afterEach(() => box.tearDown());

  const report = (options: Partial<Parameters<ExecutionSandbox['aiReport']>[2]> = {}, now = NOW): Promise<CommandRun> =>
    box.aiReport(TASK, now, { run: RUN, ...DONE, ...options });

  /**
   * A run log as the plugin writes it, with the `run_id` it is to write (none when null). `start` is a time of the day,
   * or a whole `started_at` to write as it is. Without a `path` the log has a `task_name` only.
   */
  async function log(file: string, fields: { run?: string | null; path?: string | null; name?: string; status?: string; start?: string }): Promise<string> {
    const { run = null, path = TASK_PATH, name = basename(path ?? '', '.md'), status = 'succeeded', start } = fields;
    const logPath = `${MONTH}/${file}.md`;
    await box.write(logPath, ['---', ...(path === null ? [] : [`task_path: ${JSON.stringify(path)}`]), `task_name: ${JSON.stringify(name)}`,
      'host: claude', `status: ${status}`, ...(run === null ? [] : [`run_id: ${JSON.stringify(run)}`]),
      ...(start === undefined ? [] : [`started_at: "${/^\d\d:/.test(start) ? `2026-02-26T${start}.000Z` : start}"`]), '---', '', '## Transcript', ''].join('\n'));
    return logPath;
  }

  const onDisk = (): unknown => JSON.parse(readFileSync(box.path(REPORT), 'utf-8'));
  const hidden = (): string[] => readdirSync(box.path(LOGS)).filter(name => name.startsWith('.'));
  async function nothingWritten(run: () => Promise<CommandRun>): Promise<CommandRun> {
    const before = await box.files();
    const result = await run();
    expect(result.exitCode).toBe(1);
    expect(await box.files()).toEqual(before);
    return result;
  }

  describe('what it writes', () => {
    it('answers with every field, and keeps the report beside the run logs', async () => {
      const run = await report({ artifact: ['b.md', 'https://example.com/a', 'b.md'] });

      expect(run).toEqual({
        exitCode: undefined,
        body: {
          success: true, action: 'ai-report', taskId: TASK, runId: RUN, outcome: 'succeeded', summary: '3 件を要約した',
          artifacts: ['b.md', 'https://example.com/a', 'b.md'], changed: true, reportPath: REPORT, reportedAt: NOW.toISOString(),
          warning: `${UNTOLD}no AI run log has run_id ${RUN}.`,
        },
      });
      expect(onDisk()).toEqual({
        schemaVersion: 1, runId: RUN, taskId: TASK, outcome: 'succeeded', summary: '3 件を要約した',
        artifacts: ['b.md', 'https://example.com/a', 'b.md'], reportedAt: NOW.toISOString(),
      });
      expect(hidden()).toEqual([]);
    });

    it('keeps no artifacts key without one, and a failed run is still a report made', async () => {
      const run = await report({ outcome: 'failed', summary: '権限が無い' });

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toMatchObject({ success: true, outcome: 'failed', artifacts: [], changed: true });
      expect(onDisk()).toEqual({ schemaVersion: 1, runId: RUN, taskId: TASK, outcome: 'failed', summary: '権限が無い', reportedAt: NOW.toISOString() });
    });

    it('keeps it under the folder chosen for TaskChute, where the run logs are', async () => {
      await box.writeJson('.obsidian/plugins/taskchute-plus/data.json', { locationMode: 'specifiedFolder', specifiedFolder: 'Work' });
      await box.write('Work/TaskChute/Task/digest.md', note(TASK));

      expect((await report()).body.reportPath).toBe(`Work/TaskChute/AI/Logs/${RUN}.report.json`);
      expect(box.exists(`Work/TaskChute/AI/Logs/${RUN}.report.json`)).toBe(true);
      expect(box.exists('TaskChute/AI')).toBe(false);
    });

    it('says in words what it did, and the warning', async () => {
      const text = () => box.text(services => aiReportCommand(services, TASK, { json: false, run: RUN, ...DONE }, NOW, {}));

      expect((await text()).stdout).toBe(`Reported succeeded for digest (${RUN}) in ${REPORT}.\nWarning: ${UNTOLD}no AI run log has run_id ${RUN}.`);
      expect((await text()).stdout).toBe(`digest (${RUN}) had already reported this in ${REPORT}; nothing was written.`);
    });
  });

  describe('what it is told', () => {
    const env = { TCO_TASK_ID: TASK, TCO_RUN_ID: RUN };

    it('takes the task and run from the environment, and an argument before either', async () => {
      expect((await box.aiReport(undefined, NOW, DONE, env)).body).toMatchObject({ taskId: TASK, runId: RUN });
      expect((await box.aiReport(undefined, NOW, { ...DONE, run: 'ai-run-arg' }, env)).body).toMatchObject({ taskId: TASK, runId: 'ai-run-arg' });
      expect((await box.aiReport(OTHER, NOW, { ...DONE, run: 'ai-run-other' }, env)).body).toMatchObject({ taskId: OTHER, runId: 'ai-run-other' });
    });

    it('takes TCO_RUN_ID for a task given only when that is the task of TCO_TASK_ID, once its name is resolved', async () => {
      expect((await box.aiReport('title:digest', NOW, DONE, env)).body).toMatchObject({ taskId: TASK, runId: RUN });

      const refused = (error: string) => ({ success: false, code: 'invalid_argument', error });
      expect((await nothingWritten(() => box.aiReport(OTHER, NOW, DONE, env))).body)
        .toEqual(refused(`TCO_RUN_ID is a run of the task in TCO_TASK_ID, which is not ${OTHER}: give --run <runId>.`));
      for (const taskless of [{ TCO_RUN_ID: RUN }, { TCO_RUN_ID: RUN, TCO_TASK_ID: '  ' }]) {
        expect((await nothingWritten(() => box.aiReport(OTHER, NOW, DONE, taskless))).body)
          .toEqual(refused('TCO_TASK_ID is not set, so tco cannot tell whose run TCO_RUN_ID is: give --run <runId> too.'));
      }
    });

    const NO_TASK = 'No task to report on: TCO_TASK_ID is not set. Give the task and its run both as arguments, ' +
      'tco ai report <taskId> --run <runId>: TCO_RUN_ID counts only together with TCO_TASK_ID.';

    it.each([
      ['no task', {}, NO_TASK],
      ['a run without its task', { TCO_RUN_ID: RUN }, NO_TASK],
      ['a blank task', { TCO_TASK_ID: ' ', TCO_RUN_ID: RUN }, NO_TASK],
      ['no run', { TCO_TASK_ID: TASK }, 'No run to report for: give --run <runId>, or run this where TCO_RUN_ID is set.'],
      ['a blank run', { TCO_TASK_ID: TASK, TCO_RUN_ID: '' }, 'No run to report for: give --run <runId>, or run this where TCO_RUN_ID is set.'],
      ['a task that is no id', { TCO_TASK_ID: 'title:digest', TCO_RUN_ID: RUN }, 'Invalid TCO_TASK_ID: "title:digest". Expected tc-task-<id>.'],
    ])('refuses %s in the environment rather than guess', async (_name, given, error) => {
      const run = await nothingWritten(() => box.aiReport(undefined, NOW, DONE, given));

      expect(run.body).toEqual({ success: false, error, code: 'invalid_argument' });
    });

    it.each(['', 'run-1', 'ai-run-', 'ai-run-A', 'ai-run-a.b', 'ai-run-a/../b', 'ai-run-a:b', ' ai-run-a', 'ai-run-a\n', `ai-run-${'a'.repeat(122)}`])(
      'refuses the run id %j, given or from the environment', async runId => {
        expect((await nothingWritten(() => report({ run: runId }))).body).toMatchObject({ code: 'invalid_argument' });
        if (runId !== '') {
          expect((await nothingWritten(() => box.aiReport(undefined, NOW, DONE, { ...env, TCO_RUN_ID: runId }))).body)
            .toMatchObject({ code: 'invalid_argument', error: expect.stringContaining('Invalid TCO_RUN_ID') });
        }
      });

    it('takes a run id of 128 characters', async () => {
      const longest = `ai-run-${'a_-9'.repeat(30)}z`;
      expect(longest).toHaveLength(128);

      expect((await report({ run: longest })).body).toMatchObject({ success: true, runId: longest });
    });

    it('trims the summary, keeps its lines with LF, and counts 2000 characters, not UTF-16 units', async () => {
      expect((await report({ summary: ' \r\n一行目\r\n二行目\r三行目\n\n' })).body.summary).toBe('一行目\n二行目\n三行目');
      expect((await report({ run: 'ai-run-long', summary: '😀'.repeat(2000) })).body.success).toBe(true);
    });

    it.each([
      [{ summary: ' \n ' }, '--summary must not be empty.'],
      [{ summary: '😀'.repeat(2001) }, '--summary is too long (2001 characters). Maximum is 2000.'],
      [{ outcome: 'done' }, 'Invalid --outcome: "done". Use succeeded or failed.'],
      [{ artifact: ['a', ' '] }, '--artifact must not be empty.'],
      [{ artifact: ['x'.repeat(2001)] }, 'An --artifact is too long (2001 characters). Maximum is 2000.'],
      [{ artifact: Array.from({ length: 51 }, () => 'a') }, 'Too many --artifact (51). Maximum is 50.'],
    ])('refuses %j', async (options, error) => {
      expect((await nothingWritten(() => report(options))).body).toEqual({ success: false, error, code: 'invalid_argument' });
    });

    it('takes 50 artifacts of 2000 characters', async () => {
      const artifact = Array.from({ length: 50 }, () => '字'.repeat(2000));

      expect((await report({ artifact })).body.artifacts).toEqual(artifact);
    });

    it('finds no task in a note without a taskId, named by its title', async () => {
      await box.write('TaskChute/Task/no id.md', note(TASK).replace(`taskId: ${TASK}\n`, ''));

      expect((await nothingWritten(() => box.aiReport('title:no id', NOW, { run: RUN, ...DONE }, { TCO_RUN_ID: RUN }))).body)
        .toEqual({ success: false, error: 'Task not found with title: "no id"', code: 'not_found' });
    });

    it('refuses a task that is not there, a name of two tasks, and a task that is not the AI\'s', async () => {
      await box.write('TaskChute/Task/sub/digest.md', note('tc-task-twin'));
      await box.write('TaskChute/Task/human.md', note('tc-task-human', false));
      const of = (task: string) => nothingWritten(() => box.aiReport(task, NOW, { run: RUN, ...DONE }));

      expect((await of('tc-task-gone')).body).toEqual({ success: false, error: 'Task not found: tc-task-gone', code: 'not_found' });
      const ambiguous = (await of('title:digest')).body;
      expect(ambiguous).toMatchObject({ code: 'ambiguous' });
      expect((ambiguous.candidates as Array<{ taskId: string }>).map(({ taskId }) => taskId).sort()).toEqual([TASK, 'tc-task-twin']);
      expect((await of('tc-task-human')).body).toEqual({ success: false, error: 'human is not an AI task.', code: 'ai_task' });
    });
  });

  describe('a second report of the run', () => {
    it('changes nothing when it says the same, and answers with the first one\'s time', async () => {
      await report({ artifact: ['a.md'] });
      const before = await box.files();

      const again = await report({ summary: '3 件を要約した\r\n', artifact: ['a.md'] }, LATER);

      expect(again).toEqual({
        exitCode: undefined,
        body: {
          success: true, action: 'ai-report', taskId: TASK, runId: RUN, outcome: 'succeeded', summary: '3 件を要約した',
          artifacts: ['a.md'], changed: false, reportPath: REPORT, reportedAt: NOW.toISOString(),
        },
      });
      expect(await box.files()).toEqual(before);
    });

    it.each([
      ['outcome', { outcome: 'failed' }],
      ['summary', { summary: '4 件を要約した' }],
      ['artifacts', { artifact: ['b.md', 'a.md'] }],
    ])('is refused when its %s is another, and answers with the first', async (_name, other) => {
      await report({ artifact: ['a.md', 'b.md'] });

      const run = await nothingWritten(() => report({ artifact: ['a.md', 'b.md'], ...other }, LATER));

      expect(run.body).toEqual({
        success: false, code: 'conflict', reason: 'report_conflict', error: expect.stringContaining(REPORT),
        existing: { taskId: TASK, runId: RUN, outcome: 'succeeded', summary: '3 件を要約した', artifacts: ['a.md', 'b.md'], reportedAt: NOW.toISOString() },
      });
    });

    it('gets the same answers once the run was stopped and a newer one began', async () => {
      await report();
      await log('old', { run: RUN, status: 'stopped', start: '01:00:00' });
      await log('new', { run: NEWER, start: '02:00:00' });

      expect((await report({}, LATER)).body).toMatchObject({ success: true, changed: false });
      const other = (await nothingWritten(() => report({ outcome: 'failed' }))).body;
      expect(other).toMatchObject({ reason: 'report_conflict', existing: { artifacts: [] } });
    });

    it('is refused for another task, by the report or by the run\'s log, before its content is looked at', async () => {
      await report();
      expect((await nothingWritten(() => box.aiReport(OTHER, NOW, { run: RUN, ...DONE }))).body)
        .toEqual({ success: false, code: 'conflict', reason: 'run_task_mismatch', error: expect.stringContaining(REPORT) });

      const logPath = await log('other', { run: RUN, path: OTHER_PATH, start: '01:00:00' });
      expect((await nothingWritten(() => report())).body)
        .toEqual({ success: false, code: 'conflict', reason: 'run_task_mismatch', error: expect.stringContaining(logPath) });
    });

    it('names what the file holds without its control characters', async () => {
      await report();
      const text = readFileSync(box.path(REPORT), 'utf-8');
      await box.write(REPORT, text.replace(TASK, 'tc-task-\\u001b[31mred'));
      expect((await report()).body.error).toContain('is the report of tc-task-[31mred (');
      await box.write(REPORT, '\u001b[31mred');
      const { error } = (await report()).body;
      expect(error).toContain('[31mred');
      expect(error).not.toContain('\u001b');
    });

    it('is refused when the file says another run', async () => {
      await report();
      await box.write(REPORT, readFileSync(box.path(REPORT), 'utf-8').replace(RUN, 'ai-run-copy'));

      expect((await nothingWritten(() => report())).body).toMatchObject({ code: 'conflict', reason: 'run_task_mismatch' });
    });

    const whole = { schemaVersion: 1, runId: RUN, taskId: TASK, outcome: 'succeeded', summary: 's', reportedAt: '2026-02-26T00:00:00.000Z' };
    it.each<[string, string | Buffer]>([
      ['half of one', JSON.stringify(whole).slice(0, 40)],
      ['an empty file', ''],
      ['a list', '[]'],
      ['another schemaVersion', JSON.stringify({ ...whole, schemaVersion: 2 })],
      ...['schemaVersion', 'runId', 'taskId', 'outcome', 'summary', 'reportedAt'].map(key =>
        [`no ${key}`, JSON.stringify({ ...whole, [key]: undefined })] as [string, string]),
      ['a reportedAt of another form', JSON.stringify({ ...whole, reportedAt: '2026-02-26 (\u001b[31m)' })],
      ['an outcome it does not know', JSON.stringify({ ...whole, outcome: 'partial' })],
      ['artifacts that are no strings', JSON.stringify({ ...whole, artifacts: [1] })],
      ['a reportedAt that is no day', JSON.stringify({ ...whole, reportedAt: '2026-02-30T01:00:00.000Z' })],
      ['an empty summary', JSON.stringify({ ...whole, summary: ' \n' })],
      ['a summary of 2001 characters', JSON.stringify({ ...whole, summary: '😀'.repeat(2001) })],
      ['51 artifacts', JSON.stringify({ ...whole, artifacts: Array.from({ length: 51 }, () => 'a') })],
      ['an empty artifact', JSON.stringify({ ...whole, artifacts: ['a', ''] })],
      ['an artifact of 2001 characters', JSON.stringify({ ...whole, artifacts: ['x'.repeat(2001)] })],
      ['bytes that are not UTF-8', Buffer.from(JSON.stringify({ ...whole, summary: 's\xff' }), 'latin1')],
    ])('never writes over a report it cannot read: %s', async (_name, content) => {
      mkdirSync(box.path(LOGS), { recursive: true });
      writeFileSync(box.path(REPORT), content);

      const run = await nothingWritten(() => report({ summary: 's' }));

      expect(run.body).toEqual({ success: false, code: 'io_error', error: expect.stringContaining(REPORT) });
    });
  });

  describe('whether the run is the newest of its task', () => {
    const stale = (body: Record<string, unknown>) => ({ code: body.code, reason: body.reason, currentRunId: body.currentRunId });

    it('takes the report of the newest run in the logs without a warning', async () => {
      await log('old', { run: NEWER, start: '01:00:00' });
      await log('own', { run: RUN, start: '02:00:00' });
      await log('other', { run: 'ai-run-of-other', path: OTHER_PATH, start: '03:00:00' });

      const run = await report();

      expect(run.body).toMatchObject({ success: true, changed: true });
      expect(run.body).not.toHaveProperty('warning');
    });

    it('refuses the run when a newer one is logged, by started_at and not by the order of the ids', async () => {
      await log('own', { run: RUN, start: '01:00:00' });
      await log('newer', { run: 'ai-run-between', start: '02:00:00' });
      await log('newest', { run: NEWER, start: '03:00:00' });

      const { body } = await nothingWritten(() => report());

      expect(stale(body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: NEWER });
      expect(body.error).toBe(`${RUN} is not the current run of digest: a newer run of the task is logged in ${MONTH}/newest.md. Nothing was written.`);
    });

    it('refuses it also when the newer run\'s log has no run_id, and is in another month', async () => {
      await log('own', { run: RUN, start: '01:00:00' });
      const newer = await log('newer', { start: '03:00:00' });
      await box.write(`${LOGS}/2026-03/newer.md`, readFileSync(box.path(newer), 'utf-8'));
      await fsp.unlink(box.path(newer));

      expect(stale((await nothingWritten(() => report())).body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: null });
    });

    it.each<[string, () => Promise<unknown>]>([
      ['another run of the task that started at the same time', () => log('tie', { run: 'ai-run-tie', start: '03:00:00' })],
      ['a run with no time', () => log('undated', { run: 'ai-run-undated' })],
      ['a run whose logs give it two times, one of them later', async () => {
        await log('two a', { run: 'ai-run-two', start: '02:00:00' });
        await log('two b', { run: 'ai-run-two', start: '04:00:00' });
      }],
      ['a later run of a note that is gone', () => log('gone', { run: 'ai-run-gone', path: 'TaskChute/Task/gone.md', start: '04:00:00' })],
      ['a log it cannot read', () => box.write(`${MONTH}/broken.md`, '---\nstatus: [running\n---\n')],
    ])('refuses it, naming no current run, when that may be %s', async (_name, add) => {
      await log('own', { run: RUN, start: '01:00:00' });
      await log('newer', { run: NEWER, start: '03:00:00' });
      await add();

      expect(stale((await nothingWritten(() => report())).body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: null });
    });

    it('names the current run past what cannot be newer: an older run of a note that is gone, another task\'s, a copy of its own log', async () => {
      await log('own', { run: RUN, start: '01:00:00' });
      await log('newer', { run: NEWER, start: '03:00:00' });
      await log('newer (copy)', { run: NEWER, start: '03:00:00' });
      await log('gone', { run: 'ai-run-gone', path: 'TaskChute/Task/gone.md', start: '02:00:00' });
      await log('other', { run: 'ai-run-of-other', path: OTHER_PATH });

      expect(stale((await nothingWritten(() => report())).body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: NEWER });
    });

    it.each(['""', '"  "'])('takes a note whose taskId is %s for one without: the run its log is of may be this task\'s', async blank => {
      await log('own', { run: RUN, start: '01:00:00' });
      await log('newer', { run: NEWER, start: '02:00:00' });
      await log('later', { run: 'ai-run-later', path: OTHER_PATH, start: '03:00:00' });
      const refused = async () => stale((await nothingWritten(() => report())).body);
      const newest = async () => {
        const { body } = await report({ run: NEWER });
        await fsp.unlink(box.path(`${LOGS}/${NEWER}.report.json`));
        return body;
      };
      expect(await refused()).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: NEWER });
      expect(await newest()).not.toHaveProperty('warning');

      await box.write(OTHER_PATH, note(blank));

      expect(await refused()).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: null });
      expect((await newest()).warning).toContain(`${MONTH}/later.md did not start before it, and tco cannot tell whose run that is.`);
    });

    // Each is a date to `tco ai logs`; the plugin writes none of them.
    it.each(['2027-02-30T01:00:00.000Z', '2026-12-16', '2026-02-26T03:00:00Z', '2026-02-26T12:00:00.000+09:00'])(
      'takes started_at %s for no time, of another run and of its own', async start => {
        await log('own', { run: RUN, start: '01:00:00' });
        await log('newer', { run: NEWER, start });
        expect((await report()).body.warning).toBe(`${UNTOLD}no valid started_at time is in ${MONTH}/newer.md.`);

        await fsp.unlink(box.path(REPORT));
        await log('own', { run: RUN, start });
        await log('newer', { run: NEWER, start: '01:00:00' });
        expect((await report()).body.warning).toBe(`${UNTOLD}its log ${MONTH}/own.md has no valid started_at time.`);
      });

    it('refuses a run whose logs give it two times only when a run is newer than both', async () => {
      await log('own a', { run: RUN, start: '01:00:00' });
      await log('own b', { run: RUN, start: '03:00:00' });
      await log('between', { run: NEWER, start: '02:00:00' });
      expect((await report()).body.warning).toContain(`${UNTOLD}its logs disagree on when it started: ${MONTH}/own a.md, ${MONTH}/own b.md`);

      await fsp.unlink(box.path(REPORT));
      await log('after', { run: 'ai-run-after', start: '04:00:00' });
      expect(stale((await nothingWritten(() => report())).body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: 'ai-run-after' });
    });

    it('is not refused for a run whose own logs do not agree that it is newer', async () => {
      await log('own', { run: RUN, start: '02:00:00' });
      await log('two a', { run: NEWER, start: '01:00:00' });
      await log('two b', { run: NEWER, start: '03:00:00' });

      expect((await report()).body.warning).toBe(`${UNTOLD}${MONTH}/two a.md, ${MONTH}/two b.md disagree on when their run started.`);
    });

    it('cannot tell whose a log is that has only a name two notes have', async () => {
      await log('own', { run: RUN, path: null, name: 'digest', start: '01:00:00' });
      expect((await report()).body).not.toHaveProperty('warning');

      await fsp.unlink(box.path(REPORT));
      await box.write('TaskChute/Task/sub/digest.md', note('tc-task-twin'));
      expect((await report()).body.warning).toBe(`${UNTOLD}tco cannot tell from its log ${MONTH}/own.md whose run it is.`);

      await fsp.unlink(box.path(REPORT));
      await log('own', { run: RUN, start: '01:00:00' });
      await log('newer', { run: NEWER, path: null, name: 'digest', start: '02:00:00' });
      expect((await report()).body.warning).toBe(`${UNTOLD}${MONTH}/newer.md did not start before it, and tco cannot tell whose run that is.`);
    });

    it.each(['stopped', 'interrupted'])('refuses a run that was %s, naming the newer one when there is one', async status => {
      await log('own', { run: RUN, status, start: '02:00:00' });
      await log('older', { run: 'ai-run-older', start: '01:00:00' });
      expect(stale((await nothingWritten(() => report())).body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: null });

      await log('newer', { run: NEWER, start: '03:00:00' });
      expect(stale((await nothingWritten(() => report())).body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: NEWER });
    });

    it.each([['broken', '---\ntaskId: [x\n---\n'], ['empty', '']])('takes it with a warning when the note its log names is %s', async (_name, content) => {
      await log('own', { run: RUN, path: 'TaskChute/Task/left.md', start: '01:00:00' });
      await box.write('TaskChute/Task/left.md', content);

      expect((await report()).body.warning).toBe(`${UNTOLD}tco cannot tell from its log ${MONTH}/own.md whose run it is.`);
    });

    it('takes it with a warning when another task\'s log has the same run_id', async () => {
      await log('own', { run: RUN, start: '01:00:00' });
      await log('other', { run: RUN, path: OTHER_PATH, start: '01:00:00' });

      expect((await report()).body.warning).toBe(`${UNTOLD}${MONTH}/other.md has the same run_id and is another task's.`);
    });

    it('names the log of the run that has no date, and at most three of the logs in doubt', async () => {
      await log('own a', { run: RUN, start: '01:00:00' });
      await log('own b', { run: RUN });
      expect((await report()).body.warning).toBe(`${UNTOLD}its log ${MONTH}/own b.md has no valid started_at time.`);

      await fsp.unlink(box.path(REPORT));
      await fsp.unlink(box.path(`${MONTH}/own b.md`));
      for (const n of [1, 2, 3, 4, 5]) await log(`gone ${n}`, { path: 'TaskChute/Task/gone.md', start: `0${9 - n}:00:00` });
      expect((await report()).body.warning).toBe(`${UNTOLD}${[1, 2, 3].map(n => `${MONTH}/gone ${n}.md`).join(', ')} and 2 more ` +
        'did not start before it, and tco cannot tell whose run that is.');
    });

    it('takes it with a warning when two logs of the run disagree on whether it was stopped', async () => {
      await log('own', { run: RUN, start: '01:00:00' });
      await log('own (conflicted copy)', { run: RUN, status: 'stopped', start: '01:00:00' });

      expect((await report()).body.warning).toBe(`${UNTOLD}its logs disagree on whether it was stopped: ${MONTH}/own (conflicted copy).md.`);
    });

    it('refuses a run that is another task\'s, or a shell session\'s, by its log', async () => {
      await log('other', { run: RUN, path: OTHER_PATH, start: '01:00:00' });
      await log('shell', { run: 'ai-run-shell', path: '', start: '01:00:00' });

      expect((await nothingWritten(() => report())).body).toMatchObject({ code: 'conflict', reason: 'run_task_mismatch' });
      expect((await nothingWritten(() => report({ run: 'ai-run-shell' }))).body).toMatchObject({ code: 'conflict', reason: 'run_task_mismatch' });
    });

    it('knows another task\'s note by its name in NFC where the disk keeps it in NFD', async () => {
      const nfc = 'TaskChute/Task/ガイド.md';
      await box.write(nfc.normalize('NFD'), note('tc-task-guide'));
      await log('guide', { run: RUN, path: nfc, start: '01:00:00' });
      const real = VaultService.prototype.readFile;
      // As on Linux; a Mac's disk opens either name.
      jest.spyOn(VaultService.prototype, 'readFile').mockImplementation(function (this: VaultService, path) {
        return path === nfc ? Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })) : real.call(this, path);
      });

      expect((await nothingWritten(() => report())).body).toMatchObject({ code: 'conflict', reason: 'run_task_mismatch' });
    });

    it('takes it with a warning when the task has logs but none with the run\'s id', async () => {
      await log('before', { start: '01:00:00' });

      expect((await report()).body).toMatchObject({ success: true, changed: true, warning: `${UNTOLD}no AI run log has run_id ${RUN}.` });
    });

    it('does not take a log it cannot read for "no newer run"', async () => {
      await log('own', { run: RUN, start: '01:00:00' });
      await box.write(`${MONTH}/broken.md`, '---\nstatus: [running\n---\n');

      expect((await report()).body.warning).toBe(`${UNTOLD}tco could not read ${MONTH}/broken.md.`);
    });

    (process.platform === 'win32' ? it.skip : it)('nor a month it cannot list whole, and still reads what it can there', async () => {
      await log('own', { run: RUN, start: '01:00:00' });
      symlinkSync(box.path(`${MONTH}/own.md`), box.path(`${MONTH}/link.md`));
      expect((await report()).body.warning).toBe(`${UNTOLD}tco could not read ${MONTH}.`);

      await log('newer', { run: NEWER, start: '02:00:00' });
      await fsp.unlink(box.path(REPORT));
      expect((await nothingWritten(() => report())).body).toMatchObject({ reason: 'stale_run', currentRunId: null });
    });

    (process.platform === 'win32' ? it.skip : it)('nor a month that is a link, which it does not follow', async () => {
      await log('own', { run: RUN, start: '01:00:00' });
      mkdirSync(box.path('Elsewhere'));
      symlinkSync(box.path('Elsewhere'), box.path(`${LOGS}/2026-03`));

      expect((await report()).body.warning).toBe(`${UNTOLD}tco could not read ${LOGS}.`);
    });

    it('takes it with a warning when the times do not settle it', async () => {
      await log('own', { run: RUN });
      await log('newer', { run: NEWER, start: '02:00:00' });
      expect((await report()).body.warning).toBe(`${UNTOLD}its log ${MONTH}/own.md has no valid started_at time.`);

      await fsp.unlink(box.path(REPORT));
      await log('own', { run: RUN, start: '02:00:00' });
      expect((await report()).body.warning).toBe(`${UNTOLD}${MONTH}/newer.md started at the same time.`);

      await fsp.unlink(box.path(REPORT));
      await log('newer', { run: NEWER });
      expect((await report()).body.warning).toBe(`${UNTOLD}no valid started_at time is in ${MONTH}/newer.md.`);
    });

    it('has no doubt over an undated log that is another task\'s or a shell session\'s', async () => {
      await log('own', { run: RUN, start: '01:00:00' });
      await log('other', { path: OTHER_PATH });
      await log('shell', { path: '' });

      expect((await report()).body).not.toHaveProperty('warning');
    });

    it('takes it with a warning when a log names a note that is gone, which may be this task under its old name', async () => {
      await log('own', { run: RUN, start: '01:00:00' });
      await log('moved', { run: NEWER, path: 'TaskChute/Task/old.md', start: '02:00:00' });
      expect((await report()).body.warning)
        .toBe(`${UNTOLD}${MONTH}/moved.md did not start before it, and tco cannot tell whose run that is.`);

      await fsp.unlink(box.path(REPORT));
      await fsp.unlink(box.path(`${MONTH}/moved.md`));
      await log('own', { run: RUN, path: 'TaskChute/Task/old.md', start: '01:00:00' });
      expect((await report()).body.warning).toBe(`${UNTOLD}tco cannot tell from its log ${MONTH}/own.md whose run it is.`);
    });
  });

  describe('writing', () => {
    it.each([
      ['the report is written halfway', () => {
        const real = fsp.writeFile;
        jest.spyOn(fsp, 'writeFile').mockImplementationOnce(async (file, content) => {
          await real(file, String(content).slice(0, 20));
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        });
      }],
      ['it cannot take its name', () => {
        jest.spyOn(fsp, 'rename').mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
      }],
    ])('leaves no part of a report when %s, and the next try writes it', async (_name, fail) => {
      fail();
      expect(await report()).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
      expect(readdirSync(box.path(LOGS))).toEqual([]);

      expect((await report()).body).toMatchObject({ success: true, changed: true });
    });

    it('gives the report its name by a rename only, also where no hard link can be made', async () => {
      jest.spyOn(fsp, 'link').mockRejectedValue(Object.assign(new Error('EPERM: operation not permitted, link'), { code: 'EPERM' }));
      const opened: string[] = [];
      for (const name of ['writeFile', 'open'] as const) {
        const real = fsp[name] as (...args: unknown[]) => Promise<unknown>;
        (jest.spyOn(fsp, name) as jest.SpyInstance).mockImplementation((...args: unknown[]) => {
          opened.push(basename(String(args[0])));
          return real(...args);
        });
      }

      expect((await report()).body).toMatchObject({ success: true, changed: true });

      expect(opened).toEqual(['.tco-ai-report.lock', expect.stringMatching(/^\.ai-run-1772067600000-1\.report\.json\.tmp-/), '.tco-ai-report.lock']);
      expect(onDisk()).toMatchObject({ runId: RUN });
    });

    /** `content` is put at the report's path, as a sync would, once this tco looked for one and is about to write. */
    function arrivesMeanwhile(content: Record<string, unknown>): void {
      const real = VaultService.prototype.writeFileIfUnchanged;
      jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged').mockImplementationOnce(function (this: VaultService, ...args) {
        writeFileSync(box.path(REPORT), JSON.stringify({ schemaVersion: 1, runId: RUN, taskId: TASK, ...DONE, reportedAt: '2026-02-26T00:00:00.000Z', ...content }));
        return real.apply(this, args);
      });
    }

    it('answers by a report that arrived right before its own, and never replaces it', async () => {
      arrivesMeanwhile({});
      expect((await report()).body).toMatchObject({ success: true, changed: false, reportedAt: '2026-02-26T00:00:00.000Z' });

      await fsp.unlink(box.path(REPORT));
      arrivesMeanwhile({ outcome: 'failed' });
      expect((await report()).body).toMatchObject({ reason: 'report_conflict', existing: { outcome: 'failed' } });
      expect(onDisk()).toMatchObject({ outcome: 'failed' });
    });
  });

  describe('the lock', () => {
    const QUICK = { waitMs: 100, pollMs: 5 };
    const locked = async (): Promise<unknown> => {
      const services = await box.services();
      return services.aiReportService.report(
        { taskId: TASK, runId: RUN, outcome: 'succeeded', summary: '3 件を要約した', artifacts: [] }, NOW, QUICK,
      ).then(({ changed }) => ({ changed }), (err: { code?: string; message: string }) => ({ code: err.code, message: err.message }));
    };

    it('of a tco that runs is never taken: conflict, with no report', async () => {
      const holder = sleeper();
      try {
        await box.write(LOCK, `${holder.pid} ${'ab'.repeat(12)}`);

        expect(await locked()).toEqual({ code: 'conflict', message: expect.stringContaining(`${LOCK} (it names process ${holder.pid}, which runs); no report was written`) });
        expect(readdirSync(box.path(LOGS))).toEqual(['.tco-ai-report.lock']);
      } finally {
        await ended(holder);
      }
    });

    it('answers by the report the tco ahead wrote, when the wait runs out', async () => {
      const holder = sleeper();
      try {
        await box.write(LOCK, `${holder.pid} ${'ab'.repeat(12)}`);
        const real = VaultService.prototype.withLockIn;
        jest.spyOn(VaultService.prototype, 'withLockIn').mockImplementationOnce(function (this: VaultService, ...args) {
          writeFileSync(box.path(REPORT), JSON.stringify({ schemaVersion: 1, runId: RUN, taskId: TASK, ...DONE, reportedAt: '2026-02-26T00:00:00.000Z' }));
          return real.apply(this, args);
        });

        expect(await locked()).toEqual({ changed: false });
      } finally {
        await ended(holder);
      }
    });

    /** `change` is made once this tco looked the task up and before it has the lock. */
    function whileItWaits(change: () => Promise<void>): void {
      const real = VaultService.prototype.withLockIn;
      jest.spyOn(VaultService.prototype, 'withLockIn').mockImplementationOnce(async function (this: VaultService, ...args) {
        await change();
        return real.apply(this, args);
      });
    }

    it('is followed by another look at the logs: a run that began during the wait makes this one stale', async () => {
      await log('own', { run: RUN, start: '01:00:00' });
      whileItWaits(async () => {
        await log('newer', { run: NEWER, start: '02:00:00' });
      });

      expect((await report()).body).toMatchObject({ reason: 'stale_run', currentRunId: NEWER });
      expect(box.exists(REPORT)).toBe(false);
    });

    it('is followed by another look at the note: its old path may be another task\'s by now', async () => {
      whileItWaits(async () => {
        await fsp.rename(box.path(TASK_PATH), box.path('TaskChute/Task/moved.md'));
        await box.write(TASK_PATH, note('tc-task-new'));
        await log('own', { run: RUN, start: '01:00:00' });
      });

      expect((await report()).body).toEqual({
        success: false, code: 'conflict', reason: 'run_task_mismatch',
        error: `${RUN} is not a run of moved (${TASK}): its log ${MONTH}/own.md is not of that task. Nothing was written.`,
      });
      expect(box.exists(REPORT)).toBe(false);
    });

    it.each([
      ['is gone', () => fsp.unlink(box.path(TASK_PATH)), 'not_found'],
      ['is no AI task any more', () => box.write(TASK_PATH, note(TASK, false)), 'ai_task'],
    ])('is followed by no report when the note %s by then', async (_name, change, code) => {
      whileItWaits(change);

      expect(await report()).toMatchObject({ exitCode: 1, body: { success: false, code } });
      expect(box.exists(REPORT)).toBe(false);
    });

    it.each([['was made', false], ['was there already', true]])('says the report is in place when the folder goes after it %s', async (_name, there) => {
      const real = VaultService.prototype.withLockIn;
      jest.spyOn(VaultService.prototype, 'withLockIn').mockImplementationOnce(async function (this: VaultService, ...args) {
        if (there) writeFileSync(box.path(REPORT), JSON.stringify({ schemaVersion: 1, runId: RUN, taskId: TASK, ...DONE, reportedAt: NOW.toISOString() }));
        await real.apply(this, args);
        throw new FolderChangedError(box.path(LOGS), true);
      });
      mkdirSync(box.path(LOGS), { recursive: true });

      expect((await report()).body).toEqual({ success: false, code: 'conflict', error: expect.stringContaining(`the report of ${RUN} was there when tco last looked`) });
    });

    it('of a tco that was killed is removed, and something else there is left alone', async () => {
      await box.write(LOCK, `${exitedPid()} ${'ab'.repeat(12)}`);
      expect(await locked()).toEqual({ changed: true });
      expect(hidden()).toEqual([]);

      await fsp.unlink(box.path(REPORT));
      await box.write(LOCK, 'not a lock of tco');
      expect(await locked()).toEqual({ code: 'conflict', message: expect.stringContaining(`${LOCK} is a file whose content is not a tco token`) });
      expect(readFileSync(box.path(LOCK), 'utf-8')).toBe('not a lock of tco');
      expect(existsSync(box.path(REPORT))).toBe(false);
    });
  });

  it('plans a first report with the time of the plan, and writes nothing', async () => {
    const plan = new WritePlan(true);
    const before = await box.files();
    const log = jest.mocked(console.log);
    log.mockClear();

    await aiReportCommand(await createServices(box.vault, plan), TASK, { json: true, run: RUN, ...DONE }, NOW, {});

    expect(JSON.parse(log.mock.calls[0][0] as string)).toMatchObject({ success: true, changed: true, reportedAt: NOW.toISOString() });
    expect(plan.writes).toEqual([{ op: 'write', path: box.path(REPORT), bytes: expect.any(Number) }]);
    expect(await box.files()).toEqual(before);
    expect(box.exists('TaskChute/AI')).toBe(false);
  });
});
