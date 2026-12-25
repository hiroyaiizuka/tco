import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { type RunResult, type TcoTarget, assertBuilt, runTco, startTco } from '../../e2e/tco';
import { expect, test } from '../fixtures';
import { enableGoalsAndAiTasks, writeNotes } from '../helpers/aiTasks';
import { type StandInClaude, installStandInClaude } from '../helpers/standInClaude';
import { todayKey } from '../helpers/taskchute';
import { PLUGIN_ID } from '../obsidian/paths';

// LEV-681: `tco ai wait` and `tco ai logs` against the run ledger the plugin
// itself wrote (~/.taskchute/runtime/<mark>.json). Nothing here writes a ledger
// or a log: a stand-in for Claude Code runs in the plugin's own runs. What was
// read is printed with the mark below, also when all is well.
//
// Only a chat can be started from the screens of 3.2.0. `headless` and
// `terminal` are asked of the plugin's manager, and `session` (a terminal whose
// work is its AI process, `endsWithProcess`) is a start the plugin itself no
// longer makes: the ledger is its own, the way there is not a user's.

const MARK = '[LEV-681]';
/** The plugin writes the ledger every 30 s; tco takes one quiet for longer than 180 s for one of a plugin no longer at work. */
const QUIET_MS = 180_000;

type Mode = 'chat' | 'terminal' | 'session' | 'headless';

interface LedgerRow {
  runId: string;
  taskId: string | null;
  mode: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  endsWithProcess?: boolean;
  cliEndedAt?: string;
  log: string | null;
  activity?: string;
}

interface Ledger {
  schemaVersion: number;
  updatedAt: string;
  runs: LedgerRow[];
}

interface WaitedRun {
  taskId: string;
  runId: string;
  done: boolean;
  status: string | null;
  outcome: string | null;
  summary: string | null;
  startedAt: string | null;
  endedAt: string | null;
  durationSec: number | null;
  costUsd: number | null;
  exitCode: number | null;
  newRunId: string | null;
  warnings?: Array<{ code: string; message: string }>;
}

interface LogRow {
  runId: string | null;
  taskId: string | null;
  mode: string;
  status: string | null;
  startedAt: string;
  endedAt: string | null;
  costUsd: number | null;
  exitCode: number | null;
  outcome: string | null;
}

interface PluginInternals {
  aiTaskManager: {
    startRun(file: unknown, options: { mode: string }): Promise<{ id: string; mode: string }>;
    prepareRun(file: unknown, options: { mode: string }): Promise<Record<string, unknown>>;
    startPreparedRun(prepared: unknown): Promise<{ id: string; mode: string }>;
    stopRun(runId: string): void;
    getConversation(runId: string): { send(draft: { text: string; attachments: unknown[] }): void };
  };
}

const codes = (run: WaitedRun): string[] => (run.warnings ?? []).map(({ code }) => code);
const messageOf = (run: WaitedRun, code: string): string => run.warnings?.find(warning => warning.code === code)?.message ?? '';

/** One test's Obsidian, its stand-in and its tco, which sees the home folder Obsidian does. */
class Bench {
  readonly target: TcoTarget;
  readonly claude: StandInClaude;
  readonly runIds = new Map<string, string>();

  constructor(readonly page: Page, vault: string, home: string, private readonly testInfo: TestInfo) {
    assertBuilt();
    this.target = { vault, home };
    this.claude = installStandInClaude(home, vault);
  }

  async show(label: string, value: unknown): Promise<void> {
    const body = JSON.stringify(value);
    console.log(`${MARK} ${label}: ${body}`);
    await this.testInfo.attach(label.replace(/[^\w-]+/g, '_'), { body, contentType: 'application/json' });
  }

  /** The bytes of the only ledger in the home folder, as the plugin left them. */
  ledgerText(): string | null {
    const folder = path.join(this.target.home, '.taskchute', 'runtime');
    const names = fs.existsSync(folder) ? fs.readdirSync(folder).filter(name => name.endsWith('.json')) : [];
    expect(names.length, `one ledger in ${folder}: ${names.join(', ')}`).toBeLessThanOrEqual(1);
    return names.length === 0 ? null : fs.readFileSync(path.join(folder, names[0]), 'utf8');
  }

  ledger(): Ledger {
    const text = this.ledgerText();
    if (text === null) throw new Error('The plugin wrote no run ledger');
    return JSON.parse(text) as Ledger;
  }

  row(taskId: string): LedgerRow {
    const row = this.ledger().runs.find(({ runId }) => runId === this.runIds.get(taskId));
    if (!row) throw new Error(`The ledger has no run ${this.runIds.get(taskId)} of ${taskId}: ${this.ledgerText()}`);
    return row;
  }

  /** The frontmatter of the log note of the task's run, as the plugin wrote it. */
  log(taskId: string): Record<string, string> | null {
    const root = path.join(this.target.vault, 'TaskChute', 'AI', 'Logs');
    if (!fs.existsSync(root)) return null;
    for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const head = /^---\n([\s\S]*?)\n---/.exec(fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8'))?.[1] ?? '';
      const fields = Object.fromEntries(head.split('\n').flatMap(line => {
        const field = /^(\w+): (.*)$/.exec(line);
        return field ? [[field[1], field[2].replace(/^"(.*)"$/, '$1')]] : [];
      }));
      if (fields.run_id === this.runIds.get(taskId)) return fields;
    }
    return null;
  }

  async start(taskId: string, mode: Mode): Promise<void> {
    const file = `TaskChute/Task/${taskId}.md`;
    await writeNotes(this.page, [[file, [
      '---', `target_date: "${await todayKey(this.page)}"`, `taskId: "${taskId}"`, 'tags:', '  - task', 'ai_task: true', 'ai_task_host: claude', '---',
      '', '## Prompt', '', '<!-- taskchute-ai-prompt:start -->', 'Do the work, then report.', '<!-- taskchute-ai-prompt:end -->', '',
    ].join('\n')]]);
    const started = await this.page.evaluate(async ([id, note, wanted]) => {
      const { aiTaskManager: manager } = window.app.plugins.plugins[id] as PluginInternals;
      const task = (window.app as unknown as { vault: { getAbstractFileByPath(path: string): unknown } }).vault.getAbstractFileByPath(note);
      const record = wanted === 'session'
        ? await manager.startPreparedRun({ ...await manager.prepareRun(task, { mode: 'terminal' }), session: true })
        : await manager.startRun(task, { mode: wanted });
      return { runId: record.id, mode: record.mode };
    }, [PLUGIN_ID, file, mode] as const);
    expect(started.mode, `${taskId} runs in the mode asked for`).toBe(mode === 'session' ? 'terminal' : mode);
    this.runIds.set(taskId, started.runId);
    const status = () => (this.ledgerText() === null ? undefined : this.ledger().runs.find(({ runId }) => runId === started.runId)?.status);
    await expect.poll(status, { message: `${taskId} runs in the ledger` }).toBe('running');
  }

  /** What closing its chat or its terminal's tab does. */
  async close(taskId: string): Promise<void> {
    await this.page.evaluate(
      ([id, runId]) => (window.app.plugins.plugins[id] as PluginInternals).aiTaskManager.stopRun(runId),
      [PLUGIN_ID, this.runIds.get(taskId)!] as const,
    );
    await this.untilEnded(taskId);
  }

  async untilEnded(taskId: string): Promise<void> {
    await expect.poll(() => this.row(taskId).log, { message: `the log of ${taskId} is settled in the ledger`, timeout: 20_000 }).toMatch(/^(saved|failed|none)$/);
  }

  /** The AI of the task runs `tco ai report` by itself. */
  async report(taskId: string): Promise<void> {
    this.claude.tell(taskId, 'report');
    await expect.poll(() => this.claude.reported(taskId), { message: `${taskId} reported`, timeout: 20_000 }).not.toBeNull();
    const reported = this.claude.reported(taskId)!;
    expect(reported, reported.stdout + reported.stderr).toMatchObject({ run: this.runIds.get(taskId), home: this.target.home, status: 0 });
  }

  startWait(...args: string[]): Waiting {
    return new Waiting(this.target, args);
  }

  async wait(...args: string[]): Promise<WaitEnd> {
    return this.startWait(...args).end;
  }

  /** The first run of a wait that is to end well. */
  async waited(...args: string[]): Promise<WaitedRun> {
    const end = await this.wait(...args);
    expect(end.status, end.stdout + end.stderr).toBe(0);
    return end.runs[0];
  }

  logsOf(taskId: string): { row: LogRow | undefined; stderr: string } {
    const result: RunResult = runTco(this.target, ['ai', 'logs', '--task', taskId, '--json']);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const { runs } = JSON.parse(result.stdout) as { runs: LogRow[] };
    return { row: runs.find(({ runId }) => runId === this.runIds.get(taskId)), stderr: result.stderr };
  }

  /** The run as tco tells it, beside the ledger's row and the log it is to agree with. */
  async compare(label: string, taskId: string, run: WaitedRun): Promise<void> {
    const [row, log] = [this.row(taskId), this.log(taskId)];
    await this.show(label, { tco: run, ledger: row, log });
    expect.soft(run.runId, `${label}: runId`).toBe(row.runId);
    expect.soft(run.startedAt, `${label}: startedAt of the ledger`).toBe(row.startedAt);
    expect.soft(log, `${label}: the plugin wrote a log`).not.toBeNull();
    expect.soft(run.startedAt, `${label}: startedAt of the log`).toBe(log?.started_at);
    expect.soft(run.endedAt, `${label}: endedAt of the log`).toBe(log?.ended_at);
    expect.soft(run.status, `${label}: status of the log`).toBe(log?.status);
    expect.soft(run.costUsd, `${label}: cost of the log`).toBe(log?.cost_usd === undefined ? null : Number(log.cost_usd));
    expect.soft(run.exitCode, `${label}: exit code of the log`).toBe(log?.exit_code === undefined ? null : Number(log.exit_code));
    // The end of a session is its CLI's; the ledger's endedAt is when its shell closed.
    const ledgerEnd = row.cliEndedAt ?? row.endedAt;
    expect.soft(Date.parse(run.endedAt ?? ''), `${label}: endedAt of the ledger`).toBe(Date.parse(ledgerEnd ?? ''));
    if (row.cliEndedAt === undefined) expect.soft(run.status, `${label}: status of the ledger`).toBe(row.status);
  }
}

interface WaitEnd extends RunResult {
  runs: WaitedRun[];
  /** The JSON on stdout: `error`, `reason` and the like when it failed. */
  body: Record<string, unknown>;
}

class Waiting {
  readonly end: Promise<WaitEnd>;
  isOver = false;
  stderr = '';

  constructor(target: TcoTarget, args: string[]) {
    const child = startTco(target, ['ai', 'wait', ...args, '--json']);
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (this.stderr += chunk));
    this.end = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', status => {
        this.isOver = true;
        const body = (stdout.trim() === '' ? {} : JSON.parse(stdout)) as Record<string, unknown>;
        resolve({ status, stdout, stderr: this.stderr, body, runs: (body.runs ?? []) as WaitedRun[] });
      });
    });
  }

  /** Until tco itself has told, on stderr, that so many runs are done: it settled them, and waits for the others. */
  async untilDone(count: number, of: number): Promise<void> {
    await expect.poll(() => this.stderr, { timeout: 45_000 }).toContain(`${count} of ${of} runs done`);
  }
}

/** The plugin's terminals run in a broker of their own, which outlives Obsidian for a while. */
function endBroker(vault: string): void {
  const mark = createHash('sha256').update(`taskchute-plus:${vault}`).digest('hex').slice(0, 24);
  try {
    const { pid } = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), `taskchute-plus-ai-broker-${mark}.json`), 'utf8')) as { pid: number };
    process.kill(pid, 'SIGKILL');
  } catch {
    // None ran, or it is gone.
  }
}

const base = test.extend<{ bench: Bench }>({
  bench: async ({ obsidian, home }, use, testInfo) => {
    const { page, vaultDir } = obsidian;
    const seen = await page.evaluate(() => (window as unknown as { require(name: 'os'): typeof os }).require('os').homedir());
    if (fs.realpathSync(seen) !== fs.realpathSync(home) || fs.realpathSync(seen) === fs.realpathSync(os.homedir())) {
      throw new Error(`Obsidian runs in ${seen}, not in the test's own home folder ${home}`);
    }
    const bench = new Bench(page, vaultDir, home, testInfo);
    await bench.show('homes', { obsidian: seen, tco: home });
    await enableGoalsAndAiTasks(page, bench.claude.cli);
    try {
      await use(bench);
    } finally {
      if (testInfo.status !== testInfo.expectedStatus) {
        console.log(`${MARK} ledger at the end: ${bench.ledgerText()}`);
        console.log(`${MARK} console of Obsidian: ${obsidian.consoleLines.slice(-40).join(' | ')}`);
      }
      endBroker(vaultDir);
    }
  },
});

base.describe('tco reads the run ledger the plugin wrote', () => {
  // The crash test waits for the ledger to go quiet; the fixtures read this time as well.
  base.describe.configure({ timeout: 480_000 });

  base('1. a wait for several tasks tells the end and cost of those that ended while it waited for the last', async ({ bench }) => {
    const [chat, terminal, session, headless, last] = ['chat', 'terminal', 'session', 'headless', 'last'].map(name => `tc-task-many-${name}`);
    await bench.start(chat, 'chat');
    await bench.start(terminal, 'terminal');
    await bench.start(session, 'session');
    await bench.start(headless, 'headless');
    await bench.start(last, 'chat');
    await bench.show('1 ledger, all at work', bench.ledger());

    const all = bench.startWait(chat, terminal, session, headless, last, '--timeout', '5');
    const chatPair = bench.startWait(chat, last, '--timeout', '5');
    const terminalPair = bench.startWait(terminal, last, '--timeout', '5');
    const waits = [all, chatPair, terminalPair];
    for (const taskId of [chat, terminal, session, headless]) await bench.report(taskId);
    // Settled by their reports while still open: the answer LEV-681 looks at again.
    await chatPair.untilDone(1, 2);
    await terminalPair.untilDone(1, 2);
    await all.untilDone(2, 5);

    await bench.close(chat);
    await bench.close(terminal);
    bench.claude.finish(session, { exit: 0, cost: 0.5 });
    await expect.poll(() => bench.row(session).cliEndedAt, { timeout: 20_000 }).toBeDefined();
    await expect.poll(() => bench.log(session), { timeout: 20_000 }).not.toBeNull();
    await bench.show('1 ledger, the CLI of the session ended', bench.row(session));
    bench.claude.finish(headless, { exit: 0, cost: 0.1234 });
    await bench.untilEnded(headless);
    await new Promise(resolve => setTimeout(resolve, 2_500));
    expect(waits.map(({ isOver }) => isOver), 'they wait for the last task').toEqual([false, false, false]);

    await bench.report(last);
    const [allEnd, chatEnd, terminalEnd] = await Promise.all(waits.map(({ end }) => end));
    for (const end of [allEnd, chatEnd, terminalEnd]) expect(end.status, end.stdout + end.stderr).toBe(0);
    await bench.show('1 notes of the wait for all', allEnd.stderr);

    await bench.compare('1 chat, of 2', chat, chatEnd.runs[0]);
    await bench.compare('1 terminal, of 2', terminal, terminalEnd.runs[0]);
    const byTask = new Map(allEnd.runs.map(run => [run.taskId, run]));
    for (const [name, taskId] of Object.entries({ chat, terminal, session, headless })) {
      const run = byTask.get(taskId)!;
      await bench.compare(`1 ${name}, of all`, taskId, run);
      expect.soft(run, name).toMatchObject({ done: true, outcome: 'succeeded', newRunId: null });
      expect.soft(codes(run), name).toEqual([]);
    }
    expect.soft(byTask.get(headless)!.costUsd).toBe(0.1234);

    const open = byTask.get(last)!;
    await bench.show('1 last, of all', { tco: open, ledger: bench.row(last) });
    expect.soft(open).toMatchObject({ done: true, status: 'running', outcome: 'succeeded', endedAt: null, costUsd: null });
    expect.soft(codes(open)).toEqual(['terminal-still-open']);
  });

  for (const mode of ['chat', 'terminal'] as const) {
    base(`2. a ${mode} still open has no end, and one closed before the wait is told as such`, async ({ bench }) => {
      const taskId = `tc-task-open-${mode}`;
      await bench.start(taskId, mode);
      const waiting = bench.startWait(taskId, '--timeout', '1');
      await bench.report(taskId);
      const [first] = (await waiting.end).runs;
      await bench.show(`2 ${mode}, reported while waited for`, { tco: first, ledger: bench.row(taskId) });
      expect.soft(bench.row(taskId)).toMatchObject({ mode, status: 'running', endedAt: null, log: null });
      expect.soft(first).toMatchObject({ done: true, status: 'running', outcome: 'succeeded', endedAt: null, durationSec: null, costUsd: null });
      expect.soft(first.startedAt).toBe(bench.row(taskId).startedAt);
      expect.soft(codes(first)).toEqual(['terminal-still-open']);
      expect.soft(messageOf(first, 'terminal-still-open')).toContain(`while its ${mode} was open`);

      if (mode === 'chat') {
        // A follow-up in the open chat: the same run goes on.
        await expect.poll(() => bench.row(taskId).activity).toBe('idle');
        await bench.page.evaluate(
          ([id, runId]) => (window.app.plugins.plugins[id] as PluginInternals).aiTaskManager.getConversation(runId).send({ text: 'One more thing.', attachments: [] }),
          [PLUGIN_ID, bench.runIds.get(taskId)!] as const,
        );
        await expect.poll(() => bench.row(taskId).activity).toBe('working');
        expect.soft(bench.ledger().runs.filter(run => run.taskId === taskId)).toHaveLength(1);
      }
      const again = await bench.waited(taskId, '--timeout', '1');
      await bench.show(`2 ${mode}, waited for again while open`, { tco: again, ledger: bench.row(taskId) });
      expect.soft(again).toMatchObject({ done: true, status: 'running', endedAt: null, costUsd: null });
      expect.soft(codes(again).sort()).toEqual(['ended-before-wait', 'terminal-still-open']);
      expect.soft(messageOf(again, 'ended-before-wait')).toContain('cannot wait for such a follow-up');
      expect.soft(messageOf(again, 'ended-before-wait')).toContain('--run returns this same report');

      await bench.close(taskId);
      const closed = await bench.waited(taskId, '--timeout', '1');
      await bench.compare(`2 ${mode}, closed`, taskId, closed);
      expect.soft(codes(closed)).toEqual(['ended-before-wait']);
      expect.soft(messageOf(closed, 'ended-before-wait')).toContain(`had ended (at ${bench.row(taskId).endedAt})`);
    });
  }

  base('3. of the ledger Obsidian leaves as it crashes, tco does not say that a run is still open', async ({ bench, obsidian }) => {
    const [chat, terminal, silent, headless] = ['chat', 'terminal', 'silent', 'headless'].map(name => `tc-task-crash-${name}`);
    await bench.start(chat, 'chat');
    await bench.start(terminal, 'terminal');
    await bench.start(silent, 'chat');
    await bench.start(headless, 'headless');
    await bench.report(chat);
    await bench.report(terminal);
    await bench.report(headless);
    const during = bench.startWait(silent, '--timeout', '3.7');
    await new Promise(resolve => setTimeout(resolve, 2_000));

    await obsidian.crash();
    const left = bench.ledgerText()!;
    const { updatedAt } = JSON.parse(left) as Ledger;
    await bench.show('3 ledger left', JSON.parse(left));
    for (const taskId of [chat, terminal, silent, headless]) {
      expect.soft(bench.row(taskId), taskId).toMatchObject({ status: 'running', endedAt: null, log: null });
    }
    const soon = await bench.waited(chat, '--timeout', '0.1');
    await bench.show('3 chat, right after the crash', soon);
    expect.soft(messageOf(soon, 'terminal-still-open')).toContain('while its chat was open');

    await new Promise(resolve => setTimeout(resolve, Date.parse(updatedAt) + QUIET_MS + 3_000 - Date.now()));
    expect(bench.ledgerText(), 'nobody wrote the ledger since').toBe(left);
    for (const [name, taskId] of Object.entries({ chat, terminal })) {
      const run = await bench.waited(taskId, '--timeout', '0.1');
      const { stdout } = runTco(bench.target, ['ai', 'wait', taskId, '--timeout', '0.1']);
      await bench.show(`3 ${name}, once the ledger is quiet`, { tco: run, human: stdout });
      expect.soft(run).toMatchObject({ done: true, status: 'running', outcome: 'succeeded', endedAt: null, costUsd: null });
      expect.soft(messageOf(run, 'terminal-still-open')).toContain('is still open is not known');
      expect.soft(messageOf(run, 'terminal-still-open')).toContain(`last written at ${updatedAt}`);
      expect.soft(stdout).toContain('reported, end not known');
      expect.soft(stdout).not.toContain('still open,');
    }
    for (const [name, taskId] of Object.entries({ silent, headless })) {
      const end = await bench.wait(taskId, '--timeout', '0.05');
      await bench.show(`3 ${name}, once the ledger is quiet`, end.body);
      expect.soft(end.status, name).toBe(2);
      expect.soft(end.body, name).toMatchObject({ success: false, reason: 'wait_timed_out' });
      expect.soft(end.body.error, name).toContain(`last written at ${updatedAt}`);
    }
    const duringEnd = await during.end;
    await bench.show('3 a wait begun before the crash', { status: duringEnd.status, ...duringEnd.body });
    expect.soft(duringEnd.status).toBe(2);
    expect.soft(duringEnd.body.error).toContain('Obsidian may have quit');
    await bench.show('3 tco ai logs', { chat: bench.logsOf(chat), headless: bench.logsOf(headless) });
    for (const taskId of [headless, terminal]) bench.claude.finish(taskId, { exit: 0, cost: 0 });
  });

  base('4. --run and tco ai logs tell what the ledger does, in every mode', async ({ bench }) => {
    const runs = { chat: 'chat', terminal: 'terminal', session: 'session', headless: 'headless', failed: 'headless' } as const;
    const idOf = (name: string) => `tc-task-one-${name}`;
    for (const [name, mode] of Object.entries(runs)) {
      const taskId = idOf(name);
      await bench.start(taskId, mode);
      const waiting = bench.startWait(taskId, '--run', bench.runIds.get(taskId)!, '--timeout', '1');
      // Nothing is reported here: the end alone brings the wait back.
      await new Promise(resolve => setTimeout(resolve, 1_500));
      expect.soft(waiting.isOver, `${name} is waited for while it works`).toBe(false);
      if (mode === 'chat' || mode === 'terminal') await bench.close(taskId);
      else bench.claude.finish(taskId, name === 'failed' ? { exit: 3, cost: 0.75 } : { exit: 0, cost: 0.25 });
      const end = await waiting.end;
      expect.soft(end.status, end.stdout + end.stderr).toBe(0);
      await bench.show(`4 ${name}, as the wait came back`, end.runs[0]);
      if (mode === 'session') await expect.poll(() => bench.log(taskId), { timeout: 20_000 }).not.toBeNull();
      const run = await bench.waited(taskId, '--run', bench.runIds.get(taskId)!, '--timeout', '1');
      await bench.compare(`4 ${name}, --run`, taskId, run);
      expect.soft(codes(run), name).toEqual([]);

      const { row, stderr } = bench.logsOf(taskId);
      await bench.show(`4 ${name}, tco ai logs`, { row, stderr });
      const { runId, status, startedAt, endedAt, costUsd, exitCode } = run;
      expect.soft(row, name).toMatchObject({ taskId, runId, status, startedAt, endedAt, costUsd, exitCode });
      expect.soft(row?.mode, `${name}: the mode of tco ai logs is the ledger's`).toBe(bench.row(taskId).mode);
      if (mode === 'session') await bench.close(taskId);
    }
    expect.soft(bench.row(idOf('failed'))).toMatchObject({ status: 'failed', log: 'saved' });
    await bench.show('4 ledger at the end', bench.ledger());
  });
});
