import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { createServices, type ServiceContainer } from '../../src/cli';
import { startCommand } from '../../src/commands/start';
import { stopCommand } from '../../src/commands/stop';
import { listCommand } from '../../src/commands/list';
import { moveCommand } from '../../src/commands/move';
import { commentCommand } from '../../src/commands/comment';
import { reviewCommand } from '../../src/commands/review';
import { showCommand } from '../../src/commands/show';
import { todayCommand } from '../../src/commands/today';
import { resetCommand } from '../../src/commands/reset';
import { restoreCommand } from '../../src/commands/restore';
import { deleteCommand } from '../../src/commands/delete';
import { logCommand } from '../../src/commands/log';
import { duplicateCommand } from '../../src/commands/duplicate';
import { aiScheduleCommand } from '../../src/commands/aiSchedule';
import { aiLogsCommand, type AiLogsOptions } from '../../src/commands/aiLogs';
import { aiReportCommand, type AiReportCommandOptions } from '../../src/commands/aiReport';
import { aiWaitCommand, type AiWaitDeps, type AiWaitOptions } from '../../src/commands/aiWait';

const FIXTURE_VAULT = resolve(__dirname, '../fixtures/vault');
export const LOG = 'TaskChute/Log';

export interface ReviewArgs {
  comment?: string;
  focus?: string;
  energy?: string;
}

export interface CommandRun {
  exitCode: number | undefined;
  body: Record<string, unknown>;
}

/**
 * A copy of the fixture vault and a HOME of its own, so ~/.tcorc is the
 * sandbox's (never the real one). Commands run in-process with an explicit clock.
 */
export class ExecutionSandbox {
  workDir = '';
  vault = '';
  home = '';
  private originalHome: string | undefined;
  private originalUserProfile: string | undefined;
  private originalRunId: string | undefined;
  private originalBotId: string | undefined;
  private logSpy?: jest.SpyInstance;
  private exitSpy?: jest.SpyInstance;

  async setUp(): Promise<void> {
    this.workDir = await mkdtemp(join(tmpdir(), 'tco-exec-'));
    this.vault = join(this.workDir, 'vault');
    this.home = join(this.workDir, 'home');
    await cp(FIXTURE_VAULT, this.vault, { recursive: true });
    await mkdir(this.home);
    this.originalHome = process.env.HOME;
    this.originalUserProfile = process.env.USERPROFILE;
    this.originalRunId = process.env.TCO_RUN_ID;
    this.originalBotId = process.env.TCO_BOT_ID;
    process.env.HOME = this.home;
    process.env.USERPROFILE = this.home;
    delete process.env.TCO_RUN_ID;
    delete process.env.TCO_BOT_ID;
    this.logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    this.exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  }

  async tearDown(): Promise<void> {
    jest.restoreAllMocks();
    if (this.originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = this.originalHome;
    if (this.originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = this.originalUserProfile;
    if (this.originalRunId === undefined) delete process.env.TCO_RUN_ID;
    else process.env.TCO_RUN_ID = this.originalRunId;
    if (this.originalBotId === undefined) delete process.env.TCO_BOT_ID;
    else process.env.TCO_BOT_ID = this.originalBotId;
    await rm(this.workDir, { recursive: true, force: true });
  }

  async services(): Promise<ServiceContainer> {
    return createServices(this.vault);
  }

  private async capture(run: (services: ServiceContainer) => Promise<void>): Promise<CommandRun> {
    this.logSpy!.mockClear();
    this.exitSpy!.mockClear();
    await run(await this.services());
    const exitCall = this.exitSpy!.mock.calls[0] as [number] | undefined;
    const printed = this.logSpy!.mock.calls.at(-1)?.[0] as string | undefined;
    return { exitCode: exitCall?.[0], body: printed ? JSON.parse(printed) as Record<string, unknown> : {} };
  }

  start(taskId: string, now: Date, date?: string, instance?: string, timerOnly?: boolean): Promise<CommandRun> {
    return this.capture(services => startCommand(services, taskId, { json: true, date, instance, timerOnly }, now));
  }

  /** What `tco <command>` prints without --json: stdout lines, then stderr lines. */
  async text(run: (services: ServiceContainer) => Promise<void>): Promise<{ stdout: string; stderr: string }> {
    const log = jest.mocked(console.log);
    const error = jest.mocked(console.error);
    log.mockClear();
    error.mockClear();
    await run(await this.services());
    return {
      stdout: log.mock.calls.map(call => String(call[0])).join('\n'),
      stderr: error.mock.calls.map(call => String(call[0])).join('\n'),
    };
  }

  stop(taskId: string, now: Date, date?: string, review: ReviewArgs = {}, instance?: string): Promise<CommandRun> {
    return this.capture(services => stopCommand(services, taskId, { json: true, date, instance, ...review }, now));
  }

  comment(taskId: string, text: string, now: Date, date?: string, instance?: string): Promise<CommandRun> {
    return this.capture(services => commentCommand(services, taskId, text.split(' '), { json: true, date, instance }, now));
  }

  duplicate(taskId: string, now: Date, options: { date?: string; time?: string; slot?: string } = {}): Promise<CommandRun> {
    return this.capture(services => duplicateCommand(services, taskId, { json: true, ...options }, now));
  }

  aiSchedule(taskId: string, now: Date, at?: string): Promise<CommandRun> {
    return this.capture(services => aiScheduleCommand(services, taskId, { json: true, at }, now));
  }

  aiLogs(now: Date, options: Omit<AiLogsOptions, 'json'> = {}): Promise<CommandRun> {
    return this.capture(services => aiLogsCommand(services, { json: true, ...options }, now));
  }

  /** `env` is all the environment the command sees: no TCO_TASK_ID or TCO_RUN_ID unless given. */
  aiReport(taskId: string | undefined, now: Date, options: Omit<AiReportCommandOptions, 'json'>, env: NodeJS.ProcessEnv = {}): Promise<CommandRun> {
    return this.capture(services => aiReportCommand(services, taskId, { json: true, ...options }, now, env));
  }

  aiWait(taskIds: string[], options: Omit<AiWaitOptions, 'json'>, deps: AiWaitDeps, now: Date): Promise<CommandRun> {
    return this.capture(services => aiWaitCommand(services, taskIds, { json: true, ...options }, deps, now));
  }

  dayComment(text: string, now: Date, date?: string): Promise<CommandRun> {
    return this.capture(services => commentCommand(services, undefined, [], { json: true, date, day: text }, now));
  }

  review(taskId: string, now: Date, args: ReviewArgs & { date?: string; instance?: string }): Promise<CommandRun> {
    return this.capture(services => reviewCommand(services, taskId, { json: true, ...args }, now));
  }

  reset(taskId: string, now: Date, args: { date?: string; instance?: string } = {}): Promise<CommandRun> {
    return this.capture(services => resetCommand(services, taskId, { json: true, ...args }, now));
  }

  restore(taskId: string, now: Date, date?: string): Promise<CommandRun> {
    return this.capture(services => restoreCommand(services, taskId, { json: true, date }, now));
  }

  delete(taskId: string, date: string, permanent = false): Promise<CommandRun> {
    return this.capture(services => deleteCommand(services, taskId, { json: true, date, permanent }));
  }

  show(taskId: string, now: Date, date?: string): Promise<CommandRun> {
    return this.capture(services => showCommand(services, taskId, { json: true, date }, now));
  }

  move(taskId: string, from: string | undefined, date: string | undefined, now: Date, slot?: string): Promise<CommandRun> {
    return this.capture(services => moveCommand(services, taskId, { json: true, from, date, slot }, now));
  }

  today(now: Date): Promise<CommandRun> {
    return this.capture(services => todayCommand(services, { json: true }, now));
  }

  /** What `tco show` prints without --json. */
  async showText(taskId: string, now: Date, date?: string): Promise<string> {
    this.logSpy!.mockClear();
    await showCommand(await this.services(), taskId, { json: false, date }, now);
    return this.logSpy!.mock.calls.at(-1)?.[0] as string;
  }

  log(date: string | undefined, now: Date, month?: string): Promise<CommandRun> {
    return this.capture(services => logCommand(services, date, { json: true, month }, now));
  }

  /** What `tco log` prints without --json. */
  async logText(date: string | undefined, now: Date, month?: string): Promise<string> {
    this.logSpy!.mockClear();
    await logCommand(await this.services(), date, { json: false, month }, now);
    return this.logSpy!.mock.calls.at(-1)?.[0] as string;
  }

  async listBody(date: string): Promise<Record<string, unknown>> {
    return (await this.capture(services => listCommand(services, date, { json: true }))).body;
  }

  async list(date: string): Promise<Array<Record<string, unknown>>> {
    const run = await this.capture(services => listCommand(services, date, { json: true }));
    return run.body.tasks as Array<Record<string, unknown>>;
  }

  path(relative: string): string {
    return join(this.vault, relative);
  }

  /** Every file under the sandbox (vault and HOME) with its content and mtime, to show a command wrote nothing. */
  async files(): Promise<Map<string, { content: string; mtimeMs: number }>> {
    const files = new Map<string, { content: string; mtimeMs: number }>();
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(path);
        } else {
          files.set(posixRelative(this.workDir, path), { content: await readFile(path, 'utf-8'), mtimeMs: (await stat(path)).mtimeMs });
        }
      }
    };
    await walk(this.workDir);
    return files;
  }

  exists(relative: string): boolean {
    return existsSync(this.path(relative));
  }

  async readJson<T = unknown>(relative: string): Promise<T> {
    return JSON.parse(await readFile(this.path(relative), 'utf-8')) as T;
  }

  async readText(relative: string): Promise<string> {
    return readFile(this.path(relative), 'utf-8');
  }

  async write(relative: string, content: string): Promise<void> {
    await mkdir(dirname(this.path(relative)), { recursive: true });
    await writeFile(this.path(relative), content, 'utf-8');
  }

  async remove(relative: string): Promise<void> {
    await rm(this.path(relative));
  }

  async writeJson(relative: string, value: unknown): Promise<void> {
    await this.write(relative, JSON.stringify(value, null, 2));
  }

  async readTcorc(): Promise<Record<string, unknown>> {
    return JSON.parse(await readFile(join(this.home, '.tcorc'), 'utf-8')) as Record<string, unknown>;
  }

  async writeTcorc(value: Record<string, unknown>): Promise<void> {
    await writeFile(join(this.home, '.tcorc'), JSON.stringify(value), 'utf-8');
  }
}

/** `to` relative to `from`, parts joined with `/` on every OS, as the tests spell paths. */
export function posixRelative(from: string, to: string): string {
  return relative(from, to).split(sep).join('/');
}

/** A local-time moment, so tests read the same in every TZ. */
export function at(date: string, time: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm, ss] = time.split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm, ss ?? 0);
}
