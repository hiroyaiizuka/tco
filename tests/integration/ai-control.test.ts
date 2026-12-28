import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ServiceContainer } from '../../src/cli';
import { aiStartCommand } from '../../src/commands/aiStart';
import { aiStopCommand } from '../../src/commands/aiStop';
import { aiCloseCommand } from '../../src/commands/aiClose';
import { AiControlService } from '../../src/services/AiControlService';
import { UriDispatchService, type DispatchCallOptions } from '../../src/services/UriDispatchService';
import type { AiRequestResponse, AiRequestRunInfo } from '../../src/services/aiControlProtocol';
import { TcoError } from '../../src/utils/tcoError';
import { ExecutionSandbox, at } from './execution-sandbox';

interface ParsedUri {
  raw: string;
  params: Record<string, string>;
}

function parseTaskchuteUri(uri: string): ParsedUri {
  const match = uri.match(/^obsidian:\/\/taskchute\?(.*)$/);
  if (!match) throw new Error(`Unexpected URI: ${uri}`);
  const params: Record<string, string> = {};
  for (const pair of match[1].split('&')) {
    const idx = pair.indexOf('=');
    const k = decodeURIComponent(idx < 0 ? pair : pair.slice(0, idx));
    const v = idx < 0 ? '' : decodeURIComponent(pair.slice(idx + 1));
    params[k] = v;
  }
  return { raw: uri, params };
}

function sampleRun(overrides: Partial<AiRequestRunInfo> = {}): AiRequestRunInfo {
  return {
    runId: 'ai-run-001',
    kind: 'task',
    status: 'running',
    taskId: 'tc-task-ai-001',
    taskPath: 'TaskChute/Task/AI Digest.md',
    name: 'AI Digest',
    host: 'claude',
    mode: 'headless',
    startedAt: '2026-12-14T01:00:00.000Z',
    endedAt: null,
    parentRunId: null,
    tabOpen: true,
    ...overrides,
  };
}

class MockUriDispatchService extends UriDispatchService {
  readonly dispatched: ParsedUri[] = [];
  private seq = 0;

  constructor(private readonly onDispatch: (parsed: ParsedUri, options?: DispatchCallOptions) => Promise<void> | void) {
    super();
  }

  override nextRequestId(): string {
    this.seq += 1;
    return `tco-req-test-${this.seq}`;
  }

  override async dispatch(uri: string, options?: DispatchCallOptions): Promise<void> {
    const parsed = parseTaskchuteUri(uri);
    this.dispatched.push(parsed);
    await this.onDispatch(parsed, options);
  }
}

describe('tco ai start / stop / close (integration)', () => {
  const sandbox = new ExecutionSandbox();
  const NOW = at('2026-12-14', '10:00');
  const AI_TASK_ID = 'tc-task-ai-001';
  const HUMAN_TASK_ID = 'tc-task-human-001';

  beforeEach(async () => {
    await sandbox.setUp();
    await sandbox.write('TaskChute/Task/AI Digest.md', [
      '---',
      `taskId: "${AI_TASK_ID}"`,
      'target_date: "2026-12-14"',
      'tags:',
      '  - task',
      'ai_task: true',
      'ai_task_host: claude',
      '---',
      '',
      '## Prompt',
      'Summarize the inbox.',
      '',
    ].join('\n'));
    await sandbox.write('TaskChute/Task/Human Work.md', [
      '---',
      `taskId: "${HUMAN_TASK_ID}"`,
      'target_date: "2026-12-14"',
      'tags:',
      '  - task',
      '---',
      '',
      'Regular task.',
      '',
    ].join('\n'));
  });

  afterEach(async () => {
    await sandbox.tearDown();
  });

  async function writeAtomicAnswer(
    logFolder: string,
    requestId: string,
    content: string | Partial<AiRequestResponse>,
    delayMs = 0,
  ): Promise<string> {
    const rel = `${logFolder}/ai-requests/${requestId}.json`;
    const abs = sandbox.path(rel);
    const partial = `${abs}.partial`;
    const body = typeof content === 'string'
      ? content
      : JSON.stringify({
          schemaVersion: 1,
          requestId,
          op: 'start-ai',
          ok: true,
          handledAt: '2026-12-14T01:00:01.000Z',
          runs: [],
          ...content,
        }, null, 2);

    const commit = async (): Promise<void> => {
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(partial, body, 'utf-8');
      await rename(partial, abs);
    };

    if (delayMs > 0) {
      setTimeout(() => {
        void commit();
      }, delayMs);
    } else {
      await commit();
    }
    return rel;
  }

  async function createHarness(
    onDispatch: (parsed: ParsedUri, logFolder: string, options?: DispatchCallOptions) => Promise<void> | void,
    options: { timeoutMs?: number; pollIntervalMs?: number; deleteRetryDelaysMs?: readonly number[] } = {},
  ): Promise<{ services: ServiceContainer; dispatcher: MockUriDispatchService }> {
    const services = await sandbox.services();
    const logFolder = services.pathService.getLogDataPath();
    const dispatcher = new MockUriDispatchService((parsed, dispatchOpts) => onDispatch(parsed, logFolder, dispatchOpts));
    services.uriDispatchService = dispatcher;
    services.aiControlService = new AiControlService(
      services.vault,
      services.pathService,
      services.taskMutationService,
      dispatcher,
      {
        timeoutMs: options.timeoutMs ?? 2_000,
        pollIntervalMs: options.pollIntervalMs ?? 10,
        deleteRetryDelaysMs: options.deleteRetryDelaysMs ?? [5, 5],
      },
    );
    return { services, dispatcher };
  }

  async function runCommand(fn: () => Promise<void>): Promise<{ exitCode: number | undefined; body: Record<string, unknown> }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await fn();
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      body: printed ? JSON.parse(printed) as Record<string, unknown> : {},
    };
  }

  describe('tco ai start', () => {
    it('starts an AI task, reads atomic answer, deletes answer file, and returns full JSON', async () => {
      let answerRel = '';
      const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
        answerRel = await writeAtomicAnswer(logFolder, params.requestId, {
          op: 'start-ai',
          ok: true,
          task: { taskId: AI_TASK_ID, path: 'TaskChute/Task/AI Digest.md', name: 'AI Digest' },
          runs: [sampleRun()],
        }, 15);
      });

      const run = await runCommand(() => aiStartCommand(services, AI_TASK_ID, { json: true }, NOW));

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toEqual({
        success: true,
        action: 'ai-start',
        requestId: 'tco-req-test-1',
        taskId: AI_TASK_ID,
        title: 'AI Digest',
        filePath: 'TaskChute/Task/AI Digest.md',
        runId: 'ai-run-001',
        status: 'running',
        alreadyRunning: false,
        queued: false,
        reason: null,
        runs: [sampleRun()],
        handledAt: '2026-12-14T01:00:01.000Z',
      });
      expect(dispatcher.dispatched).toHaveLength(1);
      expect(dispatcher.dispatched[0].params).toEqual({
        vault: 'vault',
        op: 'start-ai',
        requestId: 'tco-req-test-1',
        taskId: AI_TASK_ID,
      });
      expect(sandbox.exists(answerRel)).toBe(false);
    });

    it('handles already_running and queued responses with exit 0', async () => {
      const { services } = await createHarness(async ({ params }, logFolder) => {
        if (params.requestId === 'tco-req-test-1') {
          await writeAtomicAnswer(logFolder, params.requestId, {
            op: 'start-ai',
            ok: true,
            reason: 'already_running',
            runs: [sampleRun()],
          });
        } else {
          await writeAtomicAnswer(logFolder, params.requestId, {
            op: 'start-ai',
            ok: true,
            reason: 'queued',
            runs: [sampleRun({ runId: 'ai-run-queued-2', status: 'queued' })],
          });
        }
      });

      const already = await runCommand(() => aiStartCommand(services, AI_TASK_ID, { json: true }, NOW));
      expect(already.exitCode).toBeUndefined();
      expect(already.body).toMatchObject({
        success: true,
        alreadyRunning: true,
        queued: false,
        reason: 'already_running',
        runId: 'ai-run-001',
      });

      const queued = await runCommand(() => aiStartCommand(services, AI_TASK_ID, { json: true }, NOW));
      expect(queued.exitCode).toBeUndefined();
      expect(queued.body).toMatchObject({
        success: true,
        alreadyRunning: false,
        queued: true,
        reason: 'queued',
        runId: 'ai-run-queued-2',
        status: 'queued',
      });
    });

    describe('when TaskChute answers already_running without a run (LEV-705)', () => {
      const task = { taskId: AI_TASK_ID, path: 'TaskChute/Task/AI Digest.md', name: 'AI Digest' };
      const timer = { taskId: AI_TASK_ID, path: task.path, name: task.name, instanceId: 'inst-1', startedAt: '2026-12-14T00:10:00.000Z' };
      const NO_RUN_WARNING = 'TaskChute answered that the task is already running, but returned no running AI. The AI may still be starting; check in Obsidian.';

      /** `extra` may hold what the answer's type does not allow, as a file written by the plugin can. */
      async function startAnswered(extra: Record<string, unknown>, json = true, taskId = AI_TASK_ID) {
        const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
          await writeAtomicAnswer(logFolder, params.requestId, { op: 'start-ai', ok: true, reason: 'already_running', task, runs: [], ...extra });
        });
        const log = jest.mocked(console.log);
        let text = '';
        const run = await runCommand(async () => {
          await aiStartCommand(services, taskId, { json }, NOW);
          if (json) return;
          text = String(log.mock.calls.at(-1)?.[0] ?? '');
          log.mockClear();
        });
        return { ...run, text, dispatched: dispatcher.dispatched.map(({ params }) => params.op) };
      }

      it('fails with conflict / ai_not_running when TaskChute says aiRunning: false', async () => {
        const { exitCode, body, dispatched } = await startAnswered({ aiRunning: false, timers: [timer] });

        expect(exitCode).toBe(1);
        expect(body).toEqual({
          success: false,
          error: expect.stringMatching(/AI Digest is on, but its AI is not running\..*Continue.*■/) as string,
          code: 'conflict',
          reason: 'ai_not_running',
          requestId: 'tco-req-test-1',
          runs: [],
          timers: [timer],
        });
        expect(dispatched).toEqual(['start-ai']);
      });

      it('leaves timers out of the failure when the answer has none', async () => {
        const { exitCode, body } = await startAnswered({ aiRunning: false });
        expect(exitCode).toBe(1);
        expect(body.reason).toBe('ai_not_running');
        expect(body).not.toHaveProperty('timers');
      });

      it.each([
        ['as TaskChute answers it', 'Morning Digest'],
        ['in another Unicode form on the disk', 'ガイド'.normalize('NFD')],
      ])('names the task by its title when the file name differs, with the name %s', async (_name, fileName) => {
        const taskId = 'tc-task-ai-titled';
        await sandbox.write(`TaskChute/Task/${fileName}.md`, `---\ntaskId: "${taskId}"\ntitle: "朝のまとめ"\nai_task: true\n---\n`);
        // The plugin answers with the note's file name, never its title.
        const name = fileName.normalize('NFC');

        const { exitCode, body } = await startAnswered(
          { aiRunning: false, task: { taskId, path: `TaskChute/Task/${name}.md`, name } }, true, taskId,
        );
        expect(exitCode).toBe(1);
        expect(body.error).toMatch(/^The timer of 朝のまとめ is on,/);
      });

      it('names the note TaskChute answered for when two notes share the taskId', async () => {
        const { exitCode, body } = await startAnswered({
          aiRunning: false,
          task: { taskId: AI_TASK_ID, path: 'TaskChute/Task/Z Copy.md', name: 'Z Copy' },
        });
        expect(exitCode).toBe(1);
        expect(body.error).toMatch(/^The timer of Z Copy is on,/);
      });

      it('prints the failure on stderr without --json', async () => {
        const stderr = jest.mocked(console.error);
        stderr.mockClear();
        const { exitCode } = await startAnswered({ aiRunning: false }, false);
        expect(exitCode).toBe(1);
        expect(stderr.mock.calls.at(-1)?.[0]).toMatch(/^Error: The timer of AI Digest is on, but its AI is not running\./);
      });

      it('prints the warning without --json', async () => {
        const { exitCode, text } = await startAnswered({}, false);
        expect(exitCode).toBeUndefined();
        expect(text.split('\n')).toContain(`Warning: ${NO_RUN_WARNING}`);
      });

      it.each([
        ['no aiRunning', {}],
        ['aiRunning: true', { aiRunning: true }],
        ['aiRunning: null', { aiRunning: null }],
        ['aiRunning: "false"', { aiRunning: 'false' }],
        ['aiRunning: 0', { aiRunning: 0 }],
      ])('succeeds with a warning, and does not say the AI is not running, on %s', async (_name, extra) => {
        const { exitCode, body, dispatched } = await startAnswered(extra);

        expect(exitCode).toBeUndefined();
        expect(body).toEqual({
          success: true,
          action: 'ai-start',
          requestId: 'tco-req-test-1',
          taskId: AI_TASK_ID,
          title: 'AI Digest',
          filePath: task.path,
          runId: null,
          status: null,
          alreadyRunning: true,
          queued: false,
          reason: 'already_running',
          runs: [],
          handledAt: '2026-12-14T01:00:01.000Z',
          warnings: [NO_RUN_WARNING],
        });
        expect(dispatched).toEqual(['start-ai']);
      });

      it('trusts the run it got over aiRunning: false', async () => {
        const { exitCode, body } = await startAnswered({ aiRunning: false, runs: [sampleRun()] });
        expect(exitCode).toBeUndefined();
        expect(body).toMatchObject({ success: true, alreadyRunning: true, runId: 'ai-run-001' });
        expect(body).not.toHaveProperty('warnings');
        expect(body).not.toHaveProperty('aiRunning');
      });

      it.each([
        ['a start', { reason: undefined }],
        ['queued', { reason: 'queued' }],
      ])('adds nothing to %s without a run', async (_name, extra) => {
        const { exitCode, body } = await startAnswered({ aiRunning: false, ...extra });
        expect(exitCode).toBeUndefined();
        expect(body.success).toBe(true);
        expect(body).not.toHaveProperty('warnings');
      });
    });

    it('attaches callerRunId and callerBotId from TCO_RUN_ID / TCO_BOT_ID env vars', async () => {
      process.env.TCO_RUN_ID = '  run-parent-42 ';
      process.env.TCO_BOT_ID = 'evergreens-maintainer';
      const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
        await writeAtomicAnswer(logFolder, params.requestId, { op: 'start-ai', ok: true, runs: [sampleRun()] });
      });

      const run = await runCommand(() => aiStartCommand(services, AI_TASK_ID, { json: true }, NOW));

      expect(run.exitCode).toBeUndefined();
      expect(dispatcher.dispatched[0].params).toMatchObject({
        op: 'start-ai',
        taskId: AI_TASK_ID,
        callerRunId: 'run-parent-42',
        callerBotId: 'evergreens-maintainer',
      });
    });

    it('resolves title:<display name> and running selectors', async () => {
      const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
        await writeAtomicAnswer(logFolder, params.requestId, { op: 'start-ai', ok: true, runs: [sampleRun()] });
      });

      const byTitle = await runCommand(() => aiStartCommand(services, 'title:AI Digest', { json: true }, NOW));
      expect(byTitle.exitCode).toBeUndefined();
      expect(dispatcher.dispatched[0].params.taskId).toBe(AI_TASK_ID);

      await sandbox.writeJson('TaskChute/Log/running-task.json', [{
        taskTitle: 'AI Digest',
        taskPath: 'TaskChute/Task/AI Digest.md',
        taskId: AI_TASK_ID,
        startTime: '2026-12-14T09:50:00.000Z',
        date: '2026-12-14',
        instanceId: 'inst-ai-1',
      }]);

      const byRunning = await runCommand(() => aiStartCommand(services, 'running', { json: true }, NOW));
      expect(byRunning.exitCode).toBeUndefined();
      expect(dispatcher.dispatched[1].params.taskId).toBe(AI_TASK_ID);
    });

    it('works with plural TaskChute/Logs folder and ignores .partial files until renamed', async () => {
      await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
        locationMode: 'vaultRoot',
        folderNames: { task: 'Task', log: 'Logs', review: 'Review', project: 'Project' },
      });
      await mkdir(sandbox.path('TaskChute/Logs'), { recursive: true });
      await writeFile(sandbox.path('TaskChute/Logs/placeholder.json'), '{}', 'utf-8');

      let answerRel = '';
      const { services } = await createHarness(async ({ params }, logFolder) => {
        expect(logFolder).toBe('TaskChute/Logs');
        const abs = sandbox.path(`${logFolder}/ai-requests/${params.requestId}.json`);
        const partial = `${abs}.partial`;
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(partial, '{broken-partial', 'utf-8');
        setTimeout(() => {
          void writeAtomicAnswer(logFolder, params.requestId, {
            op: 'start-ai',
            ok: true,
            runs: [sampleRun()],
          });
        }, 25);
        answerRel = `${logFolder}/ai-requests/${params.requestId}.json`;
      });

      const run = await runCommand(() => aiStartCommand(services, AI_TASK_ID, { json: true }, NOW));
      expect(run.exitCode).toBeUndefined();
      expect(run.body.success).toBe(true);
      expect(sandbox.exists(answerRel)).toBe(false);
    });

    it('rejects non-existent task and human task before dispatching any URI', async () => {
      const { services, dispatcher } = await createHarness(() => {});

      const missing = await runCommand(() => aiStartCommand(services, 'tc-task-missing', { json: true }, NOW));
      expect(missing.exitCode).toBe(1);
      expect(missing.body).toMatchObject({ success: false, code: 'not_found' });

      const human = await runCommand(() => aiStartCommand(services, HUMAN_TASK_ID, { json: true }, NOW));
      expect(human.exitCode).toBe(1);
      expect(human.body).toMatchObject({ success: false, code: 'ai_task' });

      expect(dispatcher.dispatched).toHaveLength(0);
    });
  });

  describe('tco ai stop', () => {
    it('stops AI process by <taskId>, by --run, and stops timer+AI by <taskId> --timer', async () => {
      const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
        if (params.op === 'stop-ai') {
          await writeAtomicAnswer(logFolder, params.requestId, {
            op: 'stop-ai',
            ok: true,
            task: { taskId: AI_TASK_ID, path: 'TaskChute/Task/AI Digest.md', name: 'AI Digest' },
            runs: [sampleRun({ status: 'stopped', endedAt: '2026-12-14T01:05:00.000Z' })],
          });
        } else if (params.op === 'stop-timer') {
          await writeAtomicAnswer(logFolder, params.requestId, {
            op: 'stop-timer',
            ok: true,
            task: { taskId: AI_TASK_ID, path: 'TaskChute/Task/AI Digest.md', name: 'AI Digest' },
            runs: [sampleRun({ status: 'stopped' })],
            timers: [{ taskId: AI_TASK_ID, path: 'TaskChute/Task/AI Digest.md', name: 'AI Digest', instanceId: 'i1', startedAt: '2026-12-14T01:00:00.000Z' }],
          });
        }
      });

      const byTask = await runCommand(() => aiStopCommand(services, AI_TASK_ID, { json: true }, NOW));
      expect(byTask.exitCode).toBeUndefined();
      expect(byTask.body).toMatchObject({ success: true, action: 'ai-stop', op: 'stop-ai', taskId: AI_TASK_ID, timer: false, alreadyStopped: false });

      const byRun = await runCommand(() => aiStopCommand(services, undefined, { json: true, run: 'ai-run-001' }, NOW));
      expect(byRun.exitCode).toBeUndefined();
      expect(byRun.body).toMatchObject({ success: true, action: 'ai-stop', op: 'stop-ai', runId: 'ai-run-001', timer: false });

      const withTimer = await runCommand(() => aiStopCommand(services, AI_TASK_ID, { json: true, timer: true }, NOW));
      expect(withTimer.exitCode).toBeUndefined();
      expect(withTimer.body).toMatchObject({ success: true, action: 'ai-stop', op: 'stop-timer', taskId: AI_TASK_ID, timer: true });
      expect((withTimer.body.timers as unknown[]).length).toBe(1);

      expect(dispatcher.dispatched.map(d => [d.params.op, d.params.taskId, d.params.runId])).toEqual([
        ['stop-ai', AI_TASK_ID, undefined],
        ['stop-ai', undefined, 'ai-run-001'],
        ['stop-timer', AI_TASK_ID, undefined],
      ]);
    });

    describe('--run <runId> --timer', () => {
      const task = { taskId: AI_TASK_ID, path: 'TaskChute/Task/AI Digest.md', name: 'AI Digest' };
      const a = sampleRun({ runId: 'ai-run-A' });
      const b = sampleRun({ runId: 'ai-run-B' });
      const timer = { ...task, instanceId: 'inst-1', startedAt: '2026-12-14T01:00:03.123Z' };
      const restarted = { ...timer, startedAt: '2026-12-14T01:02:00.000Z' };
      const status = { runs: [a], timers: [timer] };
      const stopped = { task, runs: [{ ...a, status: 'stopped' }], timers: [timer] };
      const stopping = { ...a, status: 'stopping', cliEndedAt: null };
      const history = { ...b, status: 'stopped', endedAt: a.startedAt };
      const beforeRename = { ...history, taskPath: 'TaskChute/Task/Old.md' };
      const session = sampleRun({ runId: 'ai-run-session', kind: 'session', taskId: null, taskPath: null });

      async function stopA(
        before: Partial<AiRequestResponse>,
        after: Partial<AiRequestResponse> | null = stopped,
      ) {
        const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
          const response = params.op === 'ai-status' ? before : after;
          if (response) await writeAtomicAnswer(logFolder, params.requestId, { op: params.op, ...response });
        }, { timeoutMs: 50 });
        const run = await runCommand(() => aiStopCommand(services, undefined, { json: true, run: a.runId, timer: true }, NOW));
        const requests = dispatcher.dispatched.map(d => d.params);
        return { ...run, requests, ops: requests.map(p => p.op) };
      }

      it('on a second stop of A with no timer, reports not_running after the lookup and leaves later records alone', async () => {
        const answers = [status, { ...stopped, runs: [stopping] }, { runs: [stopping], timers: [] }];
        const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
          await writeAtomicAnswer(logFolder, params.requestId, { op: params.op, ...answers.shift() });
        });
        const stop = () => runCommand(() => aiStopCommand(services, undefined, { json: true, run: a.runId, timer: true }, NOW));
        const first = await stop();
        expect(first.exitCode).toBeUndefined();
        expect(first.body).toMatchObject({ success: true, alreadyStopped: false, runs: [stopping], timers: [timer] });

        await sandbox.writeJson('TaskChute/Log/running-task.json', [{
          taskId: AI_TASK_ID, taskPath: task.path, instanceId: restarted.instanceId, startTime: restarted.startedAt, date: '2026-12-14',
        }]);
        await sandbox.writeJson('TaskChute/Log/2026-12-tasks.json', { taskExecutions: { '2026-12-14': [{ taskId: AI_TASK_ID, taskTitle: task.name }] } });
        const before = await sandbox.files();
        const second = await stop();
        expect(dispatcher.dispatched.map(d => d.params.op)).toEqual(['ai-status', 'stop-run-timer', 'ai-status']);
        expect(await sandbox.files()).toEqual(before);
        expect(second.body).toEqual({
          success: true, action: 'ai-stop', op: 'stop-timer', requestId: 'tco-req-test-3',
          taskId: AI_TASK_ID, runId: a.runId, timer: true, alreadyStopped: true,
          reason: 'not_running', runs: [stopping], timers: [], handledAt: '2026-12-14T01:00:01.000Z',
        });
        expect(second.exitCode).toBeUndefined();
      });

      it.each([
        ['still stopping', stopping, 'Run ai-run-A is stopping. No need to resend the stop request. The AI may still be running.'],
        ['stopped', stopped.runs[0], `${AI_TASK_ID} was not running.`],
        ['CLI already exited', { ...stopping, cliEndedAt: '2026-12-14T01:00:01.000Z' }, `${AI_TASK_ID} was not running.`],
      ] as const)('reports a repeated stop without --json when A has no timer: %s', async (_label, run, message) => {
        const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
          await writeAtomicAnswer(logFolder, params.requestId, { op: 'ai-status', runs: [run], timers: [] });
        });
        const log = jest.mocked(console.log);
        const exit = jest.mocked(process.exit);
        log.mockClear();
        exit.mockClear();
        await aiStopCommand(services, undefined, { json: false, run: a.runId, timer: true }, NOW);
        expect(dispatcher.dispatched.map(d => d.params.op)).toEqual(['ai-status']);
        expect(exit).not.toHaveBeenCalled();
        expect(log.mock.calls).toEqual([[message]]);
      });

      it.each([
        ['another run', { runs: [stopping, b] }],
        ['another run with the same path', { runs: [stopping, { ...b, taskId: HUMAN_TASK_ID }] }],
        ['another run with the same taskId', { runs: [stopping, { ...b, taskPath: 'Other.md' }] }],
        ['another run with no taskId', { runs: [stopping, { ...b, taskId: null, taskPath: 'Other.md' }] }],
        ['another run with no path', { runs: [stopping, { ...b, taskId: HUMAN_TASK_ID, taskPath: null }] }],
        ['a task without either task field', { runs: [stopping, { ...b, taskId: null, taskPath: null }] }],
        ['a session with just a taskId', { runs: [stopping, { ...session, taskId: HUMAN_TASK_ID }] }],
        ['a session with just a path', { runs: [stopping, { ...session, taskPath: 'Other.md' }] }],
        ['a session with an invalid start', { runs: [stopping, { ...session, startedAt: 'invalid' }] }],
        ['a duplicate session ID', { runs: [stopping, session, session] }],
        ['a pre-rename run with an invalid end', { runs: [stopping, { ...beforeRename, endedAt: 'invalid' }] }],
        ['a finished run with a blank path', { runs: [stopping, { ...history, taskPath: ' ' }] }],
        ['an active shell at the old path', { runs: [stopping, { ...b, taskPath: beforeRename.taskPath, cliEndedAt: a.startedAt }] }],
        ['an invalid CLI end on another run', { runs: [stopping, { ...b, cliEndedAt: 'invalid' }] }],
        ['a finished tab with no end', { runs: [stopping, { ...history, endedAt: null }] }],
        ['a finished tab with an invalid end', { runs: [stopping, { ...history, endedAt: 'garbage' }] }],
        ['a finished tab ending before it started', { runs: [stopping, { ...history, endedAt: '2026-12-14T00:59:00Z' }] }],
        ['a finished tab ending after the lookup', { runs: [stopping, { ...history, endedAt: '2026-12-14T01:02:00Z' }] }],
        ['a finished tab with an invalid CLI end', { runs: [stopping, { ...history, cliEndedAt: 'garbage' }] }],
        ['duplicate history IDs', { runs: [stopping, history, history] }],
        ['a later run and its timer', { runs: [stopping, b], timers: [restarted] }],
        ['duplicate A', { runs: [stopping, stopping] }],
        ['different task in reply', { task: { ...task, taskId: HUMAN_TASK_ID } }],
        ['missing timers', { timers: undefined }],
        ['invalid CLI end', { runs: [{ ...stopping, cliEndedAt: 'garbage' }] }],
        ['invalid start', { runs: [{ ...stopping, startedAt: 'garbage' }] }],
        ['an end time while stopping', { runs: [{ ...stopping, endedAt: a.startedAt }] }],
        ['invalid lookup time', { handledAt: 'garbage' }],
        ['a running AI', { runs: [a] }],
        ['a starting AI', { runs: [{ ...a, status: 'starting' }] }],
        ['a timer without a taskId', { timers: [{ ...timer, taskId: null, path: 'Other.md' }] }],
        ['a timer without a path', { timers: [{ ...timer, taskId: HUMAN_TASK_ID, path: '' }] }],
        ['an invalid timer taskId', { timers: [{ ...timer, taskId: 'bad', path: 'Other.md' }] }],
        ['a timer with a conflicting path', { timers: [{ ...timer, path: 'Other.md' }] }],
        ['a timer with a conflicting taskId', { timers: [{ ...timer, taskId: HUMAN_TASK_ID }] }],
      ] satisfies [string, Partial<AiRequestResponse>][])('does not assume A is already stopped with %s', async (_label, change) => {
        await sandbox.writeJson('TaskChute/Log/running-task.json', [{
          taskId: AI_TASK_ID, taskPath: task.path, instanceId: restarted.instanceId, startTime: restarted.startedAt, date: '2026-12-14',
        }]);
        const before = await sandbox.files();
        const { ops, body, exitCode } = await stopA({ runs: [stopping], timers: [], ...change });
        expect(ops).toEqual(['ai-status']);
        expect(exitCode).toBe(1);
        expect(body).toMatchObject({ success: false, code: 'conflict', reason: 'run_replaced' });
        expect(await sandbox.files()).toEqual(before);
      });

      it('keeps a failed lookup even when it lists A as stopping with no timers', async () => {
        const { ops, body, exitCode } = await stopA({ ok: false, reason: 'unlicensed', runs: [stopping], timers: [] });
        expect(ops).toEqual(['ai-status']);
        expect(exitCode).toBe(1);
        expect(body).toMatchObject({ success: false, code: 'conflict', reason: 'unlicensed' });
      });

      it('binds the stop to A and the observed timer start while preserving the public op', async () => {
        const { requests, body, exitCode } = await stopA(status, {
          ...stopped, timers: [{ ...timer, startedAt: '2026-12-14T10:00:03.123+09:00' }],
        });
        expect(requests).toEqual([
          { vault: 'vault', op: 'ai-status', requestId: 'tco-req-test-1' },
          {
            vault: 'vault', op: 'stop-run-timer', requestId: 'tco-req-test-2',
            taskId: AI_TASK_ID, runId: a.runId, instanceId: timer.instanceId, timerStartedAt: timer.startedAt,
          },
        ]);
        expect(exitCode).toBeUndefined();
        expect(body).toMatchObject({
          success: true, action: 'ai-stop', op: 'stop-timer', taskId: AI_TASK_ID,
          runId: a.runId, timer: true, alreadyStopped: false, runs: stopped.runs,
        });
      });

      it.each([
        ['duplicate run ID', { runs: [a, { ...a, status: 'stopped' }] }],
        ['unknown status', { runs: [{ ...a, status: 'unknown' }] }],
        ['another live run', { runs: [a, b] }],
        ['pending run on the same path', { runs: [a, { ...b, status: 'starting', taskId: null }] }],
        ['missing path', { runs: [{ ...a, taskPath: null }] }],
        ['no timer', { timers: [] }],
        ['two timers', { timers: [timer, restarted] }],
        ['different path', { timers: [{ ...timer, path: 'Other.md' }] }],
        ['different task', { timers: [{ ...timer, taskId: HUMAN_TASK_ID }] }],
        ['missing task', { timers: [{ ...timer, taskId: null }] }],
        ['missing instance', { timers: [{ ...timer, instanceId: null }] }],
        ['blank instance', { timers: [{ ...timer, instanceId: '  ' }] }],
        ['control character', { timers: [{ ...timer, instanceId: 'i\n1' }] }],
        ['missing start', { timers: [{ ...timer, startedAt: null }] }],
        ['missing time zone', { timers: [{ ...timer, startedAt: '2026-12-14T01:00:03' }] }],
        ['invalid date', { timers: [{ ...timer, startedAt: '2026-02-30T01:00:00Z' }] }],
        ['invalid CLI exit', { runs: [{ ...a, cliEndedAt: '0' }] }],
      ] satisfies [string, Partial<AiRequestResponse>][])('rejects %s before any stop', async (_label, change) => {
        const { ops, body, exitCode } = await stopA({ ...status, ...change });
        expect(ops).toEqual(['ai-status']);
        expect(exitCode).toBe(1);
        expect(body).toMatchObject({ success: false, code: 'conflict', reason: 'run_replaced', expectedRunId: a.runId });
      });

      describe('beside the run and timer of another task', () => {
        const elsewhere = { taskId: 'tc-task-elsewhere', path: 'TaskChute/Task/Elsewhere.md', name: 'Elsewhere' };
        const y = sampleRun({ runId: 'ai-run-Y', taskId: elsewhere.taskId, taskPath: elsewhere.path });
        const yTimer = { ...elsewhere, instanceId: 'inst-y', startedAt: '2026-12-14T01:00:00.000Z' };
        const nameless = { ...yTimer, taskId: null };
        const others = { runs: [y, session], timers: [yTimer, nameless] };

        it.each([
          ['an open finished tab of another task', [{ ...y, status: 'succeeded', endedAt: a.startedAt }], []],
          ['a finished run of this task', [history], []],
          ['a finished run before a rename', [beforeRename], []],
          ['an open non-task terminal', [{ ...session, host: 'shell', mode: 'terminal' }], []],
          ['a non-task conversation', [session], []],
          ['an older shell whose CLI exited', [{ ...b, cliEndedAt: a.startedAt }], []],
          ['a running AI of another task', [y], []],
          ['a timer of another task', [], [yTimer]],
          ['another task and its timer', [y], [yTimer]],
        ] as const)('reports stopping A as not_running without resending beside %s', async (_label, runs, timers) => {
          await sandbox.writeJson('TaskChute/Log/running-task.json', [{
            taskId: elsewhere.taskId, taskPath: elsewhere.path, instanceId: yTimer.instanceId, startTime: yTimer.startedAt, date: '2026-12-14',
          }]);
          const before = await sandbox.files();
          const { ops, body, exitCode } = await stopA({ runs: [...runs, stopping], timers: [...timers] });
          expect(ops).toEqual(['ai-status']);
          expect(await sandbox.files()).toEqual(before);
          expect(body).toMatchObject({
            success: true, op: 'stop-timer', taskId: AI_TASK_ID, runId: a.runId, alreadyStopped: true,
            reason: 'not_running', runs: [stopping], timers: [],
          });
          expect(exitCode).toBeUndefined();
        });

        it.each([
          ['no timer', { runs: [a], timers: [] }],
          ['two timers', { runs: [a], timers: [timer, restarted] }],
          ['another run of the task', { runs: [a, b], timers: [timer] }],
          ['a duplicate run ID', { runs: [a, { ...a, status: 'stopped' }], timers: [timer] }],
          ['an unknown status', { runs: [{ ...a, status: 'unknown' }], timers: [timer] }],
          ['no path of the run', { runs: [{ ...a, taskPath: null }], timers: [timer] }],
          ['a timer without an instance', { runs: [a], timers: [{ ...timer, instanceId: null }] }],
          ['a timer left after the CLI ended', { runs: [{ ...a, cliEndedAt: '2026-12-14T01:05:00.000Z' }], timers: [timer] }],
        ] satisfies [string, Pick<AiRequestResponse, 'runs' | 'timers'>][])('shows only those of the task when it refuses for %s', async (_label, own) => {
          const { ops, body } = await stopA({ runs: [...own.runs, ...others.runs], timers: [...own.timers, ...others.timers] });
          expect(ops).toEqual(['ai-status']);
          expect(body).toMatchObject({ success: false, code: 'conflict', reason: 'run_replaced', runs: own.runs, timers: own.timers });
        });

        it('shows only the run asked about when nothing names its task', async () => {
          const named = { ...session, runId: a.runId };
          const { body } = await stopA({ runs: [named, named, ...others.runs], timers: others.timers });
          expect(body).toMatchObject({ reason: 'run_replaced', runs: [named, named], timers: [] });
        });

        it.each([
          ['its own check of the reply', {}],
          ['a refusal of the plugin', { ok: false, reason: 'run_replaced' }],
        ] satisfies [string, Partial<AiRequestResponse>][])('shows only those of the task in %s', async (_label, change) => {
          const { ops, body } = await stopA(status, { task, runs: [b, ...others.runs], timers: [restarted, ...others.timers], ...change });
          expect(ops).toEqual(['ai-status', 'stop-run-timer']);
          expect(body).toMatchObject({ success: false, code: 'conflict', reason: 'run_replaced', runs: [b], timers: [restarted] });
        });
      });

      it.each([
        ['no timer', { timers: [] },
          `TaskChute reported no timer of the task (${AI_TASK_ID}). Look at runningTasks in "tco today --json": one may still be running. ` +
          `Leaving out --timer stops the AI of run ai-run-A, but ` +
          'in a goal or project session it also ends every timer of the task. No stop request was sent.'],
        ['two timers', { timers: [timer, restarted] },
          `2 timers of the same task (${AI_TASK_ID}) are running, and tco cannot tell which one is of run ai-run-A. ` +
          'Leaving out --timer stops its AI, but in a goal or project session it also ends every timer of the task. ' +
          'With ■ in Obsidian, the AI goes on while another row of that day, or the row that started it, is running. ' +
          'To stop the AI too, stop the timers of the other rows first: once ■ has stopped the last one, the AI has stopped as well. No stop request was sent.'],
        ['another run and two timers', { runs: [a, b], timers: [timer, restarted] },
          `Another run is at work on the same task (${AI_TASK_ID}). Leaving out --timer stops the AI of run ai-run-A, but ` +
          'in a goal or project session it also ends every timer of the task and can stop the other run. ' +
          'Stop its timer in Obsidian after the other run ends. No stop request was sent.'],
      ] satisfies [string, Partial<AiRequestResponse>, string][])('says what to do next with %s', async (_label, change, error) => {
        const { ops, body, exitCode } = await stopA({ ...status, ...change });
        expect(ops).toEqual(['ai-status']);
        expect(exitCode).toBe(1);
        expect(body).toMatchObject({ success: false, code: 'conflict', reason: 'run_replaced', error });
      });

      // The plugin does not count it either, whatever its status (holdsTask).
      it.each(['running', 'stopping'])('stops A beside an older shell whose CLI ended and which is %s', async shellStatus => {
        const shell = { ...b, status: shellStatus, cliEndedAt: '2026-12-14T00:59:00.000Z' };
        const { ops, body, exitCode } = await stopA({ ...status, runs: [shell, a] });
        expect(ops).toEqual(['ai-status', 'stop-run-timer']);
        expect(exitCode).toBeUndefined();
        expect(body).toMatchObject({ success: true, runId: a.runId, alreadyStopped: false });
      });

      it.each([
        ['B instead of A', { runs: [b] }],
        ['A and B', { runs: [a, b] }],
        ['missing run', { runs: [] }],
        ['wrong run path', { runs: [{ ...a, taskPath: 'Other.md' }] }],
        ['missing task', { task: undefined }],
        ['different task', { task: { ...task, taskId: HUMAN_TASK_ID } }],
        ['different note', { task: { ...task, path: 'Other.md' } }],
        ['missing timer', { timers: [] }],
        ['different timer task', { timers: [{ ...timer, taskId: HUMAN_TASK_ID }] }],
        ['different instance and empty runs', { runs: [], timers: [{ ...timer, instanceId: 'inst-2' }] }],
        ['same row restarted', { timers: [restarted] }],
        ['extra timer', { timers: [timer, restarted] }],
        ['wrong reason', { reason: 'queued' }],
        ['starting A', { runs: [{ ...a, status: 'starting' }] }],
        ['running A', { runs: [a] }],
        ['running A with a malformed CLI end', { runs: [{ ...a, cliEndedAt: '0' }] }],
        ['not_running with running A', { reason: 'not_running', runs: [a], timers: [] }],
        ['not_running with stopping A', { reason: 'not_running', runs: [{ ...a, status: 'stopping' }], timers: [] }],
        ['not_running with B', { reason: 'not_running', runs: [b], timers: [] }],
        ['not_running with a stopped timer', { reason: 'not_running' }],
      ] satisfies [string, Partial<AiRequestResponse>][])('does not report success for %s', async (_label, change) => {
        const answer = { ...stopped, ...change };
        const { body, exitCode } = await stopA(status, answer);
        expect(exitCode).toBe(1);
        expect(body).toMatchObject({
          success: false, code: 'conflict', reason: 'run_replaced', expectedRunId: a.runId,
          runs: answer.runs, timers: answer.timers,
        });
      });

      it.each([
        ['running', '2026-12-14T01:05:00.000Z'],
        ['stopping', '2026-12-14T01:05:00.000Z'],
        ['stopped', 'invalid'],
      ])('rejects a %s stop reply whose newly reported CLI end %s cannot cover the timer', async (runStatus, cliEndedAt) => {
        const timers = [{ ...timer, startedAt: '2026-12-14T01:06:00.000Z' }];
        const runs = [{ ...a, status: runStatus, cliEndedAt }];
        const { body, exitCode, ops } = await stopA({ ...status, timers }, { task, runs, timers });
        expect(ops).toEqual(['ai-status', 'stop-run-timer']);
        expect(body).toMatchObject({ success: false, code: 'conflict', reason: 'run_replaced', expectedRunId: a.runId, runs, timers });
        expect(exitCode).toBe(1);
      });

      it('accepts a timer starting at the exact CLI end first reported in the stop reply', async () => {
        const runs = [{ ...a, cliEndedAt: '2026-12-14T10:00:03.123+09:00' }];
        const { body, exitCode } = await stopA(status, { ...stopped, runs });
        expect(exitCode).toBeUndefined();
        expect(body).toMatchObject({ success: true, alreadyStopped: false, runs, timers: [timer] });
      });

      it('accepts a confirmed stop while the process is stopping', async () => {
        const runs = [{ ...a, status: 'stopping' }];
        const { body, exitCode } = await stopA(status, { ...stopped, runs });
        expect(exitCode).toBeUndefined();
        expect(body).toMatchObject({ success: true, alreadyStopped: false, runs });
      });

      it.each(['2026-12-14T01:01:00.000Z', '2026-12-14T01:00:02.000Z'])('accepts not_running without a stopped timer when the CLI ended at %s', async cliEndedAt => {
        const runs = [{ ...a, cliEndedAt }];
        const { body, exitCode } = await stopA(status, { task, reason: 'not_running', runs, timers: [] });
        expect(exitCode).toBeUndefined();
        expect(body).toMatchObject({ success: true, alreadyStopped: true, runs });
      });

      it('returns not_running without synthesizing a stale running entry', async () => {
        const { body, exitCode } = await stopA(status, { reason: 'not_running', task, runs: [], timers: [] });
        expect(exitCode).toBeUndefined();
        expect(body).toMatchObject({ success: true, alreadyStopped: true, reason: 'not_running', runs: [], timers: [] });
      });

      it('explains the plugin upgrade on the legacy unknown_op reply without falling back', async () => {
        const { ops, body, exitCode } = await stopA(status, {
          op: 'stop-run-timer', ok: false, reason: 'unknown_op', message: 'Unknown op: stop-run-timer', runs: [],
        });
        expect(ops).toEqual(['ai-status', 'stop-run-timer']);
        expect(exitCode).toBe(1);
        expect(body).toMatchObject({
          success: false, code: 'invalid_argument', reason: 'unknown_op',
          error: 'Nothing was stopped: stopping one run together with its timer needs TaskChute 3.2.0 or later. ' +
            'In Obsidian, check that the run you want to stop is still the one at work, then press ■ on its task. ' +
            'Do not retry with the taskId, which can stop a newer run. ' +
            'Once 3.2.0 is released, update TaskChute only while no AI is running, because updating can stop every AI at work.',
        });
      });

      it('names the timer it saw on a stopping run, and keeps the refusal when that timer is a later one', async () => {
        const { requests, body, exitCode } = await stopA({ runs: [{ ...a, status: 'stopping' }], timers: [restarted] }, {
          ok: false, reason: 'run_replaced', message: 'That run or its timer is no longer the one at work.', task, runs: [],
        });
        expect(requests).toHaveLength(2);
        expect(requests[1]).toMatchObject({ op: 'stop-run-timer', runId: a.runId, instanceId: 'inst-1', timerStartedAt: restarted.startedAt });
        expect(exitCode).toBe(1);
        expect(body).toMatchObject({ success: false, code: 'conflict', reason: 'run_replaced', runs: [], timers: [] });
      });

      it('leaves the timer of a chat that was already stopped without it', async () => {
        const { ops, body, exitCode } = await stopA({ runs: [b], timers: [timer] });
        expect(ops).toEqual(['ai-status']);
        expect(exitCode).toBe(1);
        expect(body).toMatchObject({ success: false, code: 'not_found', reason: 'run_not_found' });
      });

      it.each([
        ['no timers field and empty runs, as TaskChute answers', { runs: [] }, { runs: [], timers: [] }],
        ['the run and timer at work', { runs: [b], timers: [restarted] }, { runs: [b], timers: [restarted] }],
      ])('reports the refusal run_replaced as a conflict with the fields of its own check: %s', async (_label, answer, shown) => {
        const message = 'That run or its timer is no longer the one at work.';
        const { ops, body, exitCode } = await stopA(status, { ok: false, reason: 'run_replaced', message, task, ...answer });
        expect(ops).toEqual(['ai-status', 'stop-run-timer']);
        expect(exitCode).toBe(1);
        expect(body).toEqual({
          success: false, error: message, code: 'conflict', reason: 'run_replaced',
          expectedRunId: a.runId, requestId: 'tco-req-test-2', ...shown,
        });
      });

      it.each([
        ['stop_failed', 'conflict'],
        ['a_reason_tco_does_not_know', 'internal_error'],
      ])('keeps the code and fields of %s', async (reason, code) => {
        const { ops, body, exitCode } = await stopA(status, {
          ok: false, reason: reason as AiRequestResponse['reason'], message: 'Refused.', task, runs: [b], timers: [restarted],
        });
        expect(ops).toEqual(['ai-status', 'stop-run-timer']);
        expect(exitCode).toBe(1);
        expect(body).toEqual({ success: false, error: 'Refused.', code, reason, requestId: 'tco-req-test-2', runs: [b] });
      });

      it.each(['ai-status', 'stop-run-timer'])('warns of a possible stop only when dispatch of the stop times out: %s', async op => {
        const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
          if (params.op === op) throw new TcoError('io_error', 'Timed out running open after 50ms.', { details: { reason: 'timeout' } });
          await writeAtomicAnswer(logFolder, params.requestId, { op: 'ai-status', ...status });
        });
        const { body, exitCode } = await runCommand(() => aiStopCommand(services, undefined, { json: true, run: a.runId, timer: true }, NOW));
        const lookup = op === 'ai-status';
        expect(dispatcher.dispatched.map(d => d.params.op)).toEqual(lookup ? ['ai-status'] : ['ai-status', 'stop-run-timer']);
        expect(exitCode).toBe(1);
        expect(body).toEqual({
          success: false, code: 'io_error', reason: 'timeout',
          error: 'Timed out running open after 50ms.' + (lookup
            ? ''
            : ' The run or its timer may have stopped, or may still stop. Check both in Obsidian before trying again.'),
        });
      });

      it.each([null, { ...stopped, op: 'stop-timer' }, { ...stopped, requestId: 'other' }])('does not retry a missing or unrelated reply %#', async answer => {
        const { ops, body, exitCode } = await stopA(status, answer);
        expect(ops).toEqual(['ai-status', 'stop-run-timer']);
        expect(exitCode).toBe(1);
        expect(body).toMatchObject({ success: false, code: 'io_error', ...(answer === null ? { reason: 'timeout' } : {}) });
        if (answer === null) {
          expect(body.error).toContain('The run or its timer may have stopped, or may still stop. Check both in Obsidian before trying again.');
        }
      });
    });

    it('--run <runId> --timer: already-finished run never calls stop-timer and returns not_running with exit 0', async () => {
      const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
        await writeAtomicAnswer(logFolder, params.requestId, {
          op: 'ai-status',
          ok: true,
          runs: [sampleRun({ runId: 'ai-run-old', status: 'succeeded', kind: 'task', taskId: AI_TASK_ID })],
        });
      });

      const run = await runCommand(() => aiStopCommand(services, undefined, { json: true, run: 'ai-run-old', timer: true }, NOW));

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toMatchObject({
        success: true,
        action: 'ai-stop',
        runId: 'ai-run-old',
        timer: true,
        alreadyStopped: true,
        reason: 'not_running',
        timers: [],
      });
      expect(dispatcher.dispatched.map(d => d.params.op)).toEqual(['ai-status']);
    });

    it('--run <runId> --timer: missing run returns not_found without calling stop-timer', async () => {
      const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
        await writeAtomicAnswer(logFolder, params.requestId, { op: 'ai-status', ok: true, runs: [] });
      });

      const run = await runCommand(() => aiStopCommand(services, undefined, { json: true, run: 'ai-run-nope', timer: true }, NOW));

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'not_found', reason: 'run_not_found' });
      expect(dispatcher.dispatched.map(d => d.params.op)).toEqual(['ai-status']);
    });

    it.each([
      ['task', null, 'TaskChute/Task/Goal talk.md'],
      ['task', '   ', 'TaskChute/Task/Goal talk.md'],
      ['session', null, null],
    ] as const)('--run <runId> --timer: a %s run whose taskId is %p is refused with not_ai_task and never calls stop-timer', async (kind, taskId, taskPath) => {
      const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
        await writeAtomicAnswer(logFolder, params.requestId, {
          op: 'ai-status',
          ok: true,
          runs: [sampleRun({ runId: 'ai-run-no-task', kind, status: 'running', taskId, taskPath })],
        });
      });

      const run = await runCommand(() => aiStopCommand(services, undefined, { json: true, run: 'ai-run-no-task', timer: true }, NOW));

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({
        success: false,
        code: 'conflict',
        reason: 'not_ai_task',
        error: 'Run ai-run-no-task has no taskId, so tco cannot stop its timer; omit --timer to stop its AI run, and stop the timer in Obsidian.',
      });
      expect(dispatcher.dispatched.map(d => d.params.op)).toEqual(['ai-status']);
    });

    it('--run <runId> --timer: refuses a malformed taskId from ai-status with io_error and never calls stop-timer', async () => {
      const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
        await writeAtomicAnswer(logFolder, params.requestId, {
          op: 'ai-status',
          ok: true,
          runs: [sampleRun({ runId: 'ai-run-bad', kind: 'task', status: 'running', taskId: '../escape' })],
        });
      });

      const run = await runCommand(() => aiStopCommand(services, undefined, { json: true, run: 'ai-run-bad', timer: true }, NOW));

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'io_error' });
      expect(dispatcher.dispatched.map(d => d.params.op)).toEqual(['ai-status']);
    });

    it.each(['task', 'session'] as const)('--run <runId> --timer: a %s run with a taskId (a goal session) stops that task timer with taskId and runId', async kind => {
      const goalTask = { taskId: 'tc-task-goal-001', path: 'TaskChute/Task/Goal talk.md', name: 'Goal talk' };
      const goalTimer = { ...goalTask, instanceId: 'goal-inst-1', startedAt: '2026-12-14T01:00:00.000Z' };
      const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
        if (params.op === 'ai-status') {
          await writeAtomicAnswer(logFolder, params.requestId, {
            op: 'ai-status',
            ok: true,
            runs: [sampleRun({ runId: 'ai-run-goal', kind, status: 'running', taskId: goalTask.taskId, taskPath: goalTask.path, cliEndedAt: null })],
            timers: [goalTimer],
          });
        } else if (params.op === 'stop-run-timer') {
          await writeAtomicAnswer(logFolder, params.requestId, {
            op: 'stop-run-timer',
            ok: true,
            task: goalTask,
            runs: [sampleRun({ runId: 'ai-run-goal', kind, status: 'stopping', taskId: goalTask.taskId, taskPath: goalTask.path, cliEndedAt: null })],
            timers: [goalTimer],
          });
        }
      });

      const run = await runCommand(() => aiStopCommand(services, undefined, { json: true, run: 'ai-run-goal', timer: true }, NOW));

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toMatchObject({
        success: true,
        op: 'stop-timer',
        taskId: goalTask.taskId,
        runId: 'ai-run-goal',
        alreadyStopped: false,
        reason: null,
        timers: [goalTimer],
      });
      expect(dispatcher.dispatched.map(d => [d.params.op, d.params.taskId, d.params.runId])).toEqual([
        ['ai-status', undefined, undefined],
        ['stop-run-timer', goalTask.taskId, 'ai-run-goal'],
      ]);
    });

    describe('--run <runId> --timer on a goal session whose CLI ended (cliEndedAt)', () => {
      const goalTask = { taskId: 'tc-task-goal-001', path: 'TaskChute/Task/Goal talk.md', name: 'Goal talk' };
      const shellRun = sampleRun({
        runId: 'ai-run-shell',
        status: 'running',
        taskId: goalTask.taskId,
        taskPath: goalTask.path,
        cliEndedAt: '2026-12-14T01:05:00.000Z',
      });
      const liveRun = { ...shellRun, cliEndedAt: null };
      const reopenedRun = sampleRun({
        runId: 'ai-run-reopened',
        status: 'running',
        taskId: goalTask.taskId,
        taskPath: goalTask.path,
        startedAt: '2026-12-14T01:06:00.000Z',
        cliEndedAt: null,
      });
      const olderTimer = { ...goalTask, instanceId: 'goal-inst-1', startedAt: '2026-12-14T01:00:00.000Z' };
      const newerTimer = { ...goalTask, instanceId: 'goal-inst-2', startedAt: '2026-12-14T01:06:00.000Z' };

      async function stopShellRun(
        statusTimers: AiRequestResponse['timers'],
        statusRuns: AiRequestRunInfo[] = [shellRun],
        stopTimers: AiRequestResponse['timers'] = statusTimers,
        stopRuns: AiRequestRunInfo[] = [shellRun],
      ): Promise<{ run: Awaited<ReturnType<typeof runCommand>>; dispatched: ParsedUri[] }> {
        const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
          if (params.op === 'ai-status') {
            await writeAtomicAnswer(logFolder, params.requestId, {
              op: 'ai-status',
              ok: true,
              runs: statusRuns,
              timers: statusTimers,
            });
          } else if (params.op === 'stop-run-timer') {
            await writeAtomicAnswer(logFolder, params.requestId, {
              op: 'stop-run-timer',
              ok: true,
              task: goalTask,
              runs: stopRuns,
              timers: stopTimers,
            });
          }
        });
        const run = await runCommand(() => aiStopCommand(services, undefined, { json: true, run: 'ai-run-shell', timer: true }, NOW));
        return { run, dispatched: dispatcher.dispatched };
      }

      it.each([
        ['no timer of the task', []],
        ['only the reopened session timer', [newerTimer]],
      ])('with %s, is already stopped and never calls stop-timer', async (_label, timers) => {
        const { run, dispatched } = await stopShellRun(timers, [shellRun, reopenedRun]);

        expect(run.exitCode).toBeUndefined();
        expect(run.body).toMatchObject({
          success: true,
          op: 'stop-timer',
          taskId: goalTask.taskId,
          runId: 'ai-run-shell',
          alreadyStopped: true,
          reason: 'not_running',
          runs: [shellRun],
          timers: [],
        });
        expect(dispatched.map(d => d.params.op)).toEqual(['ai-status']);
      });

      it.each([
        ['running', reopenedRun],
        ['starting with only the same taskId', sampleRun({ status: 'starting', taskId: goalTask.taskId })],
        ['stopping with only the same path', { ...reopenedRun, status: 'stopping', taskId: null }],
        ['running with an unreadable CLI end', { ...reopenedRun, cliEndedAt: 'garbage' }],
      ] as const)('refuses before stop-timer when only the old timer remains and another run is %s', async (_label, other) => {
        const { run, dispatched } = await stopShellRun([olderTimer], [shellRun, other], [olderTimer], [other]);

        expect(dispatched.map(d => d.params.op)).toEqual(['ai-status']);
        expect(run.exitCode).toBe(1);
        expect(run.body).toMatchObject({
          success: false,
          code: 'conflict',
          reason: 'run_replaced',
          expectedRunId: shellRun.runId,
          requestId: dispatched[0].params.requestId,
          runs: [shellRun, other],
          timers: [olderTimer],
        });
      });

      const stopLeftTimer = 'Check in Obsidian that no newer run is at work on the task, then stop the timer with ■ if it is still running.';
      const leftTimerError = 'Run ai-run-shell ended its CLI at 2026-12-14T01:05:00.000Z, but a timer of its task (tc-task-goal-001) is still running, ' +
        'so nothing was stopped. ' + stopLeftTimer;
      const sameMoment = { ...olderTimer, startedAt: '2026-12-14T01:05:00.000Z' };
      const otherTimer = { taskId: 'tc-task-other-001', path: 'TaskChute/Task/Other.md', name: 'Other', instanceId: 'other-inst-1', startedAt: '2026-12-14T01:06:00.000Z' };
      const otherShell = { ...shellRun, runId: 'ai-run-other-shell' };

      it.each([
        ['alone', [olderTimer], [shellRun], [shellRun], [olderTimer]],
        ['started at the same moment its CLI ended', [sameMoment], [shellRun], [shellRun], [sameMoment]],
        ['beside another shell whose CLI ended', [olderTimer], [shellRun, otherShell], [shellRun, otherShell], [olderTimer]],
        ['beside a finished run', [olderTimer], [shellRun, { ...reopenedRun, status: 'succeeded' }], [shellRun], [olderTimer]],
        ['beside another task', [olderTimer, otherTimer], [shellRun, sampleRun()], [shellRun], [olderTimer]],
        ['while its shell closes', [olderTimer], [{ ...shellRun, status: 'stopping' }], [{ ...shellRun, status: 'stopping' }], [olderTimer]],
      ])('leaves the timer its AI left to the user before any stop: %s', async (_label, timers, runs, shownRuns, shownTimers) => {
        const { run, dispatched } = await stopShellRun(timers, runs);

        expect(dispatched.map(d => d.params.op)).toEqual(['ai-status']);
        expect(run.exitCode).toBe(1);
        expect(run.body).toEqual({
          success: false,
          code: 'conflict',
          reason: 'run_replaced',
          error: leftTimerError,
          expectedRunId: 'ai-run-shell',
          requestId: dispatched[0].params.requestId,
          runs: shownRuns,
          timers: shownTimers,
        });
      });

      it('stops nothing and fails with run_replaced when its cliEndedAt is not a date and a timer of the task runs', async () => {
        const garbledRun = { ...shellRun, cliEndedAt: 'garbage' };
        const { run, dispatched } = await stopShellRun([olderTimer], [garbledRun, reopenedRun]);

        expect(run.exitCode).toBe(1);
        expect(run.body).toMatchObject({
          success: false,
          code: 'conflict',
          reason: 'run_replaced',
          expectedRunId: 'ai-run-shell',
          timers: [olderTimer],
          error: 'Run ai-run-shell has a CLI end time tco cannot read (garbage), so tco cannot tell which timers of the same task (tc-task-goal-001) it left, and nothing was stopped. ' + stopLeftTimer,
        });
        expect(dispatched.map(d => d.params.op)).toEqual(['ai-status']);
      });

      it('lists only the active runs of the task when it stops nothing and fails with run_replaced', async () => {
        const finishedRun = sampleRun({ runId: 'ai-run-earlier', status: 'succeeded', taskId: goalTask.taskId, taskPath: goalTask.path, cliEndedAt: null });
        const { run } = await stopShellRun([olderTimer, newerTimer], [shellRun, reopenedRun, finishedRun]);

        expect(run.exitCode).toBe(1);
        expect(run.body).toMatchObject({ success: false, reason: 'run_replaced', runs: [shellRun, reopenedRun] });
      });

      it('rejects a reply that lists the reopened session first', async () => {
        const { run, dispatched } = await stopShellRun([olderTimer], [liveRun], [olderTimer], [reopenedRun, shellRun]);

        expect(dispatched.map(d => d.params.op)).toEqual(['ai-status', 'stop-run-timer']);
        expect(run.exitCode).toBe(1);
        expect(run.body).toMatchObject({ success: false, reason: 'run_replaced', runs: [reopenedRun, shellRun] });
      });

      it('reports run_replaced when the reply includes a timer started after its CLI ended', async () => {
        const { run, dispatched } = await stopShellRun([olderTimer], [liveRun], [olderTimer, newerTimer]);

        expect(dispatched.map(d => d.params.op)).toEqual(['ai-status', 'stop-run-timer']);
        expect(run.exitCode).toBe(1);
        expect(run.body).toMatchObject({
          success: false,
          code: 'conflict',
          reason: 'run_replaced',
          expectedRunId: 'ai-run-shell',
          timers: [olderTimer, newerTimer],
        });
      });

      it.each([
        [
          'a reopened session timer runs beside the one left from before its CLI ended',
          [olderTimer, newerTimer],
          'a newer run is timing the same task (tc-task-goal-001), so nothing was stopped. After the newer run ends, stop the older timer in Obsidian if it is still running.',
        ],
        [
          'the reopened session is at work beside the timer',
          [olderTimer],
          'stopping the timer could stop another run on the same task (tc-task-goal-001), so nothing was stopped. ' +
          'After the other run ends, stop the timer in Obsidian if it is still running.',
        ],
        [
          'a timer start time cannot be read',
          [{ ...olderTimer, startedAt: null }],
          'a timer of the same task (tc-task-goal-001) has a start time tco cannot read, so nothing was stopped. ' + stopLeftTimer,
        ],
        [
          'a timer start time is not a date',
          [{ ...olderTimer, startedAt: 'yesterday' }],
          'a timer of the same task (tc-task-goal-001) has a start time tco cannot read, so nothing was stopped. ' + stopLeftTimer,
        ],
      ])('when %s, stops nothing and fails with run_replaced', async (_label, timers, why) => {
        const { run, dispatched } = await stopShellRun(timers, [shellRun, reopenedRun]);

        expect(run.exitCode).toBe(1);
        expect(run.body).toMatchObject({
          success: false,
          code: 'conflict',
          reason: 'run_replaced',
          expectedRunId: 'ai-run-shell',
          runs: [shellRun, reopenedRun],
          timers,
          error: `Run ai-run-shell ended its CLI at 2026-12-14T01:05:00.000Z, but ${why}`,
        });
        expect(dispatched.map(d => d.params.op)).toEqual(['ai-status']);
      });
    });

    it('rejects missing target, both targets, and invalid --run without dispatching URI', async () => {
      const { services, dispatcher } = await createHarness(() => {});

      const neither = await runCommand(() => aiStopCommand(services, undefined, { json: true }, NOW));
      const both = await runCommand(() => aiStopCommand(services, AI_TASK_ID, { json: true, run: 'ai-run-1' }, NOW));
      const badRun = await runCommand(() => aiStopCommand(services, undefined, { json: true, run: '../bad' }, NOW));

      for (const r of [neither, both, badRun]) {
        expect(r.exitCode).toBe(1);
        expect(r.body).toMatchObject({ success: false, code: 'invalid_argument' });
      }
      expect(dispatcher.dispatched).toHaveLength(0);
    });
  });

  describe('tco ai close', () => {
    it('closes finished tabs with default scope=task, --scope all, <taskId>, and --run', async () => {
      const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
        await writeAtomicAnswer(logFolder, params.requestId, {
          op: 'close-ai-tabs',
          ok: true,
          runs: [sampleRun({ status: 'succeeded', tabOpen: false })],
        });
      });

      const bulk = await runCommand(() => aiCloseCommand(services, undefined, { json: true }, NOW));
      expect(bulk.exitCode).toBeUndefined();
      expect(bulk.body).toMatchObject({
        success: true,
        action: 'ai-close',
        scope: 'task',
        taskId: null,
        runId: null,
        closedCount: 1,
      });

      const all = await runCommand(() => aiCloseCommand(services, undefined, { json: true, scope: 'all' }, NOW));
      expect(all.body).toMatchObject({ success: true, scope: 'all', closedCount: 1 });

      const byTask = await runCommand(() => aiCloseCommand(services, AI_TASK_ID, { json: true }, NOW));
      expect(byTask.body).toMatchObject({ success: true, taskId: AI_TASK_ID, runId: null });

      const byRun = await runCommand(() => aiCloseCommand(services, undefined, { json: true, run: 'ai-run-001' }, NOW));
      expect(byRun.body).toMatchObject({ success: true, runId: 'ai-run-001' });

      expect(dispatcher.dispatched.map(d => [d.params.op, d.params.taskId, d.params.runId, d.params.scope])).toEqual([
        ['close-ai-tabs', undefined, undefined, 'task'],
        ['close-ai-tabs', undefined, undefined, 'all'],
        ['close-ai-tabs', AI_TASK_ID, undefined, 'task'],
        ['close-ai-tabs', undefined, 'ai-run-001', 'task'],
      ]);
    });

    it('maps run_active to conflict and rejects invalid --scope or both targets', async () => {
      const { services, dispatcher } = await createHarness(async ({ params }, logFolder) => {
        await writeAtomicAnswer(logFolder, params.requestId, {
          op: 'close-ai-tabs',
          ok: false,
          reason: 'run_active',
          message: 'The run has not finished.',
          runs: [sampleRun({ status: 'running', tabOpen: true })],
        });
      });

      const active = await runCommand(() => aiCloseCommand(services, undefined, { json: true, run: 'ai-run-001' }, NOW));
      expect(active.exitCode).toBe(1);
      expect(active.body).toMatchObject({ success: false, code: 'conflict', reason: 'run_active' });
      expect((active.body.runs as unknown[]).length).toBe(1);

      const badScope = await runCommand(() => aiCloseCommand(services, undefined, { json: true, scope: 'sessions' }, NOW));
      const both = await runCommand(() => aiCloseCommand(services, AI_TASK_ID, { json: true, run: 'ai-run-001' }, NOW));
      expect(badScope.exitCode).toBe(1);
      expect(badScope.body).toMatchObject({ success: false, code: 'invalid_argument' });
      expect(both.exitCode).toBe(1);
      expect(both.body).toMatchObject({ success: false, code: 'invalid_argument' });
      expect(dispatcher.dispatched).toHaveLength(1);
    });
  });

  describe('plugin error mapping, strict response validation, cleanup retries, and timeouts', () => {
    it.each([
      ['unlicensed', 'conflict'],
      ['ai_disabled', 'conflict'],
      ['ai_unavailable', 'conflict'],
      ['ambiguous', 'ambiguous'],
    ] as const)('maps plugin reason %s to code %s and deletes the answer file', async (reason, expectedCode) => {
      let answerRel = '';
      const { services } = await createHarness(async ({ params }, logFolder) => {
        answerRel = await writeAtomicAnswer(logFolder, params.requestId, {
          op: 'start-ai',
          ok: false,
          reason,
          message: `failed: ${reason}`,
          ...(reason === 'ambiguous'
            ? { candidates: [{ taskId: AI_TASK_ID, path: 'TaskChute/Task/AI Digest.md', name: 'AI Digest' }] }
            : {}),
        });
      });

      const run = await runCommand(() => aiStartCommand(services, AI_TASK_ID, { json: true }, NOW));

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: expectedCode, reason });
      if (reason === 'ai_disabled') {
        expect(run.body.error).toBe('AI tasks are disabled in TaskChute settings.');
      }
      if (reason === 'ambiguous') {
        expect(run.body.candidates).toEqual([{ taskId: AI_TASK_ID, path: 'TaskChute/Task/AI Digest.md', name: 'AI Digest' }]);
      }
      expect(sandbox.exists(answerRel)).toBe(false);
    });

    it.each([
      ['malformed JSON', '{not-json'],
      ['unsupported schemaVersion', { schemaVersion: 2, op: 'start-ai', ok: true, runs: [] }],
      ['mismatched op', { schemaVersion: 1, op: 'stop-ai', ok: true, runs: [] }],
      ['malformed run entry', { schemaVersion: 1, op: 'start-ai', ok: true, runs: [{ runId: '', kind: 'bogus' } as unknown as AiRequestRunInfo] }],
      ['malformed run cliEndedAt', { schemaVersion: 1, op: 'start-ai', ok: true, runs: [{ ...sampleRun(), cliEndedAt: 123 } as unknown as AiRequestRunInfo] }],
      ['malformed timers entry', { schemaVersion: 1, op: 'start-ai', ok: true, runs: [], timers: [null] as unknown as AiRequestResponse['timers'] }],
      ['malformed task entry', { schemaVersion: 1, op: 'start-ai', ok: true, runs: [], task: { taskId: 123 } as unknown as AiRequestResponse['task'] }],
      ['malformed candidates entry', { schemaVersion: 1, op: 'start-ai', ok: true, runs: [], candidates: [null] as unknown as AiRequestResponse['candidates'] }],
    ])('rejects %s with io_error and still deletes the answer file', async (_label, payload) => {
      let answerRel = '';
      const { services } = await createHarness(async ({ params }, logFolder) => {
        answerRel = await writeAtomicAnswer(logFolder, params.requestId, payload);
      });

      const run = await runCommand(() => aiStartCommand(services, AI_TASK_ID, { json: true }, NOW));

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'io_error' });
      expect(sandbox.exists(answerRel)).toBe(false);
    });

    it('retries response file deletion on transient EPERM and succeeds without warning', async () => {
      let answerRel = '';
      const { services } = await createHarness(async ({ params }, logFolder) => {
        answerRel = await writeAtomicAnswer(logFolder, params.requestId, {
          op: 'start-ai',
          ok: true,
          runs: [sampleRun()],
        });
      });

      const originalDelete = services.vault.deleteFile.bind(services.vault);
      let calls = 0;
      jest.spyOn(services.vault, 'deleteFile').mockImplementation(async relPath => {
        calls += 1;
        if (calls <= 2) {
          const err: NodeJS.ErrnoException = new Error('EPERM: operation not permitted');
          err.code = 'EPERM';
          throw err;
        }
        return originalDelete(relPath);
      });

      const run = await runCommand(() => aiStartCommand(services, AI_TASK_ID, { json: true }, NOW));

      expect(run.exitCode).toBeUndefined();
      expect(run.body.success).toBe(true);
      expect(run.body).not.toHaveProperty('warnings');
      expect(calls).toBe(3);
      expect(sandbox.exists(answerRel)).toBe(false);
    });

    it('returns a warning without failing the command when response file deletion fails 3 times', async () => {
      let answerRel = '';
      const { services } = await createHarness(async ({ params }, logFolder) => {
        answerRel = await writeAtomicAnswer(logFolder, params.requestId, {
          op: 'start-ai',
          ok: true,
          runs: [sampleRun()],
        });
      });

      const deleteSpy = jest.spyOn(services.vault, 'deleteFile').mockImplementation(async () => {
        const err: NodeJS.ErrnoException = new Error('EBUSY: resource busy');
        err.code = 'EBUSY';
        throw err;
      });

      const run = await runCommand(() => aiStartCommand(services, AI_TASK_ID, { json: true }, NOW));

      expect(run.exitCode).toBeUndefined();
      expect(run.body.success).toBe(true);
      expect(deleteSpy).toHaveBeenCalledTimes(3);
      expect(run.body.warnings).toEqual([expect.stringContaining(answerRel)]);
    });

    it('preserves deletion failure warnings on error paths (unlicensed JSON & stderr, malformed JSON, and 2-step run_replaced)', async () => {
      // 1. Plugin failure (unlicensed) with persistent EPERM delete failure
      let unlicensedRel = '';
      const h1 = await createHarness(async ({ params }, logFolder) => {
        unlicensedRel = await writeAtomicAnswer(logFolder, params.requestId, {
          op: 'start-ai',
          ok: false,
          reason: 'unlicensed',
          message: 'AI tasks are not available here.',
        });
      });
      jest.spyOn(h1.services.vault, 'deleteFile').mockRejectedValue(Object.assign(new Error('EPERM: locked'), { code: 'EPERM' }));

      const r1 = await runCommand(() => aiStartCommand(h1.services, AI_TASK_ID, { json: true }, NOW));
      expect(r1.exitCode).toBe(1);
      expect(r1.body).toMatchObject({
        success: false,
        code: 'conflict',
        reason: 'unlicensed',
        warnings: [expect.stringContaining(unlicensedRel)],
      });

      // Human stderr also prints Warning: line on failure
      const errSpy = jest.mocked(console.error);
      errSpy.mockClear();
      await aiStartCommand(h1.services, AI_TASK_ID, { json: false }, NOW);
      const stderrText = errSpy.mock.calls.map(c => String(c[0])).join('\n');
      expect(stderrText).toContain('Error:');
      expect(stderrText).toContain('Warning: Failed to delete response file');

      // 2. Malformed JSON with persistent EPERM delete failure
      let malformedRel = '';
      const h2 = await createHarness(async ({ params }, logFolder) => {
        malformedRel = await writeAtomicAnswer(logFolder, params.requestId, '{broken');
      });
      jest.spyOn(h2.services.vault, 'deleteFile').mockRejectedValue(Object.assign(new Error('EPERM: locked'), { code: 'EPERM' }));

      const r2 = await runCommand(() => aiStartCommand(h2.services, AI_TASK_ID, { json: true }, NOW));
      expect(r2.exitCode).toBe(1);
      expect(r2.body).toMatchObject({
        success: false,
        code: 'io_error',
        warnings: [expect.stringContaining(malformedRel)],
      });

      // 3. Two-step --run --timer run_replaced with persistent EPERM delete failures in BOTH steps
      const stepFiles: string[] = [];
      const h3 = await createHarness(async ({ params }, logFolder) => {
        if (params.op === 'ai-status') {
          stepFiles.push(await writeAtomicAnswer(logFolder, params.requestId, {
            op: 'ai-status',
            ok: true,
            runs: [sampleRun({ runId: 'ai-run-A', status: 'running', kind: 'task', taskId: AI_TASK_ID })],
            timers: [{ taskId: AI_TASK_ID, path: 'TaskChute/Task/AI Digest.md', name: 'AI Digest', instanceId: 'inst-1', startedAt: '2026-12-14T01:00:00.000Z' }],
          }));
        } else {
          stepFiles.push(await writeAtomicAnswer(logFolder, params.requestId, {
            op: 'stop-run-timer',
            ok: true,
            runs: [sampleRun({ runId: 'ai-run-B', status: 'stopped', taskId: AI_TASK_ID })],
          }));
        }
      });
      jest.spyOn(h3.services.vault, 'deleteFile').mockRejectedValue(Object.assign(new Error('EPERM: locked'), { code: 'EPERM' }));

      const r3 = await runCommand(() => aiStopCommand(h3.services, undefined, { json: true, run: 'ai-run-A', timer: true }, NOW));
      expect(r3.exitCode).toBe(1);
      expect(r3.body).toMatchObject({
        success: false,
        code: 'conflict',
        reason: 'run_replaced',
        expectedRunId: 'ai-run-A',
      });
      expect(r3.body.warnings).toEqual([
        expect.stringContaining(stepFiles[0]),
        expect.stringContaining(stepFiles[1]),
      ]);
    });

    it('preserves io_error classification when readFile throws raw EACCES and deleteFile also fails', async () => {
      let answerRel = '';
      const { services } = await createHarness(async ({ params }, logFolder) => {
        answerRel = await writeAtomicAnswer(logFolder, params.requestId, { op: 'start-ai', ok: true, runs: [] });
      });
      const origRead = services.vault.readFile.bind(services.vault);
      jest.spyOn(services.vault, 'readFile').mockImplementation(async relPath => {
        if (relPath === answerRel) {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        }
        return origRead(relPath);
      });
      jest.spyOn(services.vault, 'deleteFile').mockRejectedValue(Object.assign(new Error('EPERM: locked'), { code: 'EPERM' }));

      const res = await runCommand(() => aiStartCommand(services, AI_TASK_ID, { json: true }, NOW));
      expect(res.exitCode).toBe(1);
      expect(res.body).toMatchObject({
        success: false,
        code: 'io_error',
        warnings: [expect.stringContaining(answerRel)],
      });

      const errSpy = jest.mocked(console.error);
      errSpy.mockClear();
      await aiStartCommand(services, AI_TASK_ID, { json: false }, NOW);
      const stderrText = errSpy.mock.calls.map(c => String(c[0])).join('\n');
      expect(stderrText).toContain('Error: EACCES: permission denied');
      expect(stderrText).toContain('Warning: Failed to delete response file');
    });

    it('rejects timers: [null] in ai-status and stop-run-timer with io_error and propagates delete warnings (JSON & stderr)', async () => {
      // Case A: corrupted timers in step 1 (ai-status)
      let step1File = '';
      const h1 = await createHarness(async ({ params }, logFolder) => {
        step1File = await writeAtomicAnswer(logFolder, params.requestId, {
          op: 'ai-status',
          ok: true,
          runs: [sampleRun({ runId: 'ai-run-A', status: 'running', kind: 'task', taskId: AI_TASK_ID })],
          timers: [null] as unknown as AiRequestResponse['timers'],
        });
      });
      jest.spyOn(h1.services.vault, 'deleteFile').mockRejectedValue(Object.assign(new Error('EPERM: locked'), { code: 'EPERM' }));

      const r1 = await runCommand(() => aiStopCommand(h1.services, undefined, { json: true, run: 'ai-run-A', timer: true }, NOW));
      expect(r1.exitCode).toBe(1);
      expect(r1.body).toMatchObject({
        success: false,
        code: 'io_error',
        warnings: [expect.stringContaining(step1File)],
      });

      // Case B: valid step 1 (with delete failure) + corrupted timers in step 2 (with delete failure)
      const stepFiles: string[] = [];
      const h2 = await createHarness(async ({ params }, logFolder) => {
        if (params.op === 'ai-status') {
          stepFiles.push(await writeAtomicAnswer(logFolder, params.requestId, {
            op: 'ai-status',
            ok: true,
            runs: [sampleRun({ runId: 'ai-run-A', status: 'running', kind: 'task', taskId: AI_TASK_ID })],
            timers: [{
              taskId: AI_TASK_ID,
              path: 'TaskChute/Task/AI Digest.md',
              name: 'AI Digest',
              instanceId: 'inst-1',
              startedAt: '2026-12-14T01:00:00.000Z',
            }],
          }));
        } else {
          stepFiles.push(await writeAtomicAnswer(logFolder, params.requestId, {
            op: 'stop-run-timer',
            ok: true,
            runs: [],
            timers: [null] as unknown as AiRequestResponse['timers'],
          }));
        }
      });
      jest.spyOn(h2.services.vault, 'deleteFile').mockRejectedValue(Object.assign(new Error('EPERM: locked'), { code: 'EPERM' }));

      const r2 = await runCommand(() => aiStopCommand(h2.services, undefined, { json: true, run: 'ai-run-A', timer: true }, NOW));
      expect(r2.exitCode).toBe(1);
      expect(r2.body).toMatchObject({
        success: false,
        code: 'io_error',
        warnings: [
          expect.stringContaining(stepFiles[0]),
          expect.stringContaining(stepFiles[1]),
        ],
      });

      const errSpy = jest.mocked(console.error);
      errSpy.mockClear();
      await aiStopCommand(h2.services, undefined, { json: false, run: 'ai-run-A', timer: true }, NOW);
      const stderrText = errSpy.mock.calls.map(c => String(c[0])).join('\n');
      expect(stderrText).toContain('Error: Malformed timers entry');
      expect((stderrText.match(/Warning: Failed to delete response file/g) ?? []).length).toBe(2);
    });

    it('times out with io_error and reason: timeout when Obsidian does not answer', async () => {
      const { services } = await createHarness(() => {}, { timeoutMs: 40, pollIntervalMs: 10 });

      const run = await runCommand(() => aiStartCommand(services, AI_TASK_ID, { json: true }, NOW));

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({
        success: false,
        code: 'io_error',
        reason: 'timeout',
        requestId: 'tco-req-test-1',
      });
    });

    it('passes remaining timeout budget into uriDispatchService.dispatch and propagates dispatch timeouts', async () => {
      const { services } = await createHarness(
        (_parsed, _logFolder, opts) => {
          expect(opts?.timeoutMs).toBeGreaterThan(0);
          expect(opts?.timeoutMs).toBeLessThanOrEqual(50);
          throw new TcoError('io_error', 'Timed out running open', { details: { reason: 'timeout' } });
        },
        { timeoutMs: 50, pollIntervalMs: 10 },
      );

      const run = await runCommand(() => aiStartCommand(services, AI_TASK_ID, { json: true }, NOW));

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({
        success: false,
        code: 'io_error',
        reason: 'timeout',
      });
    });
  });
});
