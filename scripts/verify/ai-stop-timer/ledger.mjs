import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadFrom } from './evaluate.mjs';
import { stop } from './stop.mjs';

const [sender, plugin, mode] = process.argv.slice(2);
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(homedir(), process.env.HOME);
assert.equal(process.env.TCO_VAULT_PATH, join(homedir(), 'vault'));
assert.ok(['legacy', 'fixed'].includes(mode));
const fixed = mode === 'fixed';
const { loadStop } = await import(join(sender, 'scripts/verify/stop-run/load.mjs'));
const Service = loadStop(sender, false);
const api = loadStop(plugin, true);
const tco = loadFrom(join(sender, 'src/services'));
const { RunLedgerService } = tco('RunLedgerService');
const { AiWaitService } = tco('AiWaitService');
const { aiReportText } = tco('aiRunReport');
const source = loadFrom(join(plugin, 'src/features/ai-task/ledger'), {
  obsidian: { Platform: { isDesktop: true } }, '@/i18n': {}, '../services/AiTaskLogWriter': {},
});
globalThis.window = { crypto: globalThis.crypto };
const { createRunLedger } = source('createRunLedger');
const { parseLedger } = source('runLedgerFormat');
const iso = time => new Date(time).toISOString();
const taskId = 'tc-task-demo';
const id = 'ai-run-a';
const next = 'ai-run-b';

async function exercise(test, steps) {
  const vaultPath = join(homedir(), mode + '-' + test);
  cpSync(process.env.TCO_VAULT_PATH, vaultPath, { recursive: true });
  const ledger = createRunLedger({
    app: { workspace: { onLayoutReady: ready => ready() } },
    home: homedir(), vaultPath, listLogFiles: () => [],
  });
  ledger.begin([]);
  await ledger.ready();
  const reader = new RunLedgerService(vaultPath);
  const terminal = test !== 'conversation';
  const session = terminal && test !== 'ordinary';
  const epoch = Math.floor(Date.now() / 1000) * 1000 - 10000;
  const cliTime = epoch + 4000;
  let report, log;
  const stopped = [], reservations = [], cliLogs = [];
  const manager = Object.assign(Object.create(api.AiTaskManager.prototype), {
    ledger, runs: new Map(), listeners: new Set(), pendingStarts: new Map(), preparedStartReservations: new Map(),
    requestStopForTask: path => reservations.push(path),
    captureTerminalSnapshot: async () => '',
    deps: {
      terminal: { cliExitFile: { read: async file => readFileSync(file, 'utf8'), remove: async () => {} } },
      logWriter: {
        async writeRunLog(record) {
          cliLogs.push(record.id);
          if (test === 'failedLog') throw new Error('injected note failure');
          log = {
            at: record.startedAt, runId: record.id, claim: { by: 'taskId', taskId: record.taskId },
            run: { status: record.status, startedAt: iso(record.startedAt), endedAt: iso(record.endedAt), exitCode: record.exitCode },
          };
          return 'Logs/fixture.md';
        },
        pruneOldLogs: async () => {},
      },
    },
  });
  function start(runId, at) {
    const record = {
      id: runId, host: 'codex', mode: terminal ? 'terminal' : 'headless', status: 'running',
      taskId, taskPath: 'Demo.md', taskName: 'Demo', startedAt: at,
      instanceId: runId === id ? 'iA' : 'iB', timerStartedAt: at - 100,
      ...(session ? { endsWithProcess: true } : {}),
    };
    const handle = test === 'noHandle' ? undefined : { stop: () => stopped.push(runId) };
    manager.runs.set(runId, { record, handle, persistQueue: Promise.resolve() });
    manager.notifyChange(record);
    return record;
  }
  const a = start(id, epoch);
  const internal = manager.runs.get(id);
  function startB() {
    assert.equal(a.cliEndedAt, cliTime);
    return start(next, cliTime + 1000);
  }
  async function exit() {
    const file = join(vaultPath, id + '.cli-exit');
    writeFileSync(file, '0 ' + cliTime / 1000);
    internal.cliExitFile = file;
    await manager.readCliExit(internal);
    await manager.readCliExit(internal);
    assert.equal(a.cliEndedAt, cliTime);
    await internal.persistQueue;
    assert.deepEqual(cliLogs, [id]);
  }
  async function observe(step) {
    const reading = await reader.read();
    assert.equal(reading.kind, 'read');
    const raw = readFileSync(reading.path, 'utf8');
    const saved = parseLedger(raw);
    assert.equal(saved.kind, 'content');
    assert.deepEqual(saved.content.runs, reading.runs);
    const [first, second] = reading.runs;
    const b = manager.getRun(next);
    assert.equal(reading.runs.length, b ? 2 : 1);
    assert.deepEqual([first.runId, first.status, first.taskId], [id, a.status, taskId]);
    assert.equal(first.endsWithProcess, fixed && session ? true : undefined);
    assert.equal(first.cliEndedAt, fixed && a.cliEndedAt ? iso(cliTime) : undefined);
    if (b) {
      assert.deepEqual([second.runId, second.status, second.cliEndedAt, second.endedAt, second.log],
        [next, 'running', undefined, null, null]);
      assert.equal(second.endsWithProcess, fixed ? true : undefined);
    }
    const wait = new AiWaitService({
      runLedgerService: reader,
      pathService: { getAiLogsPath: () => 'Logs' },
      vault: {
        listFolders: async () => log ? ['2026-12'] : [],
        listMarkdownFiles: async () => ['Logs/2026-12/fixture.md'],
        stat: async () => ({ mtime: 1, size: 1 }),
        async readFileBytes(path) {
          if (report && path === 'Logs/' + id + '.report.json') return Buffer.from(report);
          throw Object.assign(new Error('no report'), { code: 'ENOENT' });
        },
      },
      aiRunLogService: { logsPath: 'Logs', entryAt: async () => log },
    });
    const look = runId => wait.wait({
      tasks: [{ taskId, title: 'Demo', note: { filePath: 'Demo.md', name: 'Demo' } }],
      runId, begunAt: new Date(epoch), timeoutMs: 0, any: false,
    });
    const { kind, runs: [run] } = await look(id);
    const warnings = run.warnings?.map(w => w.code) ?? [];
    console.log(JSON.stringify({ mode, test, step, ledger: reading.runs, stopped, cliLogs, kind, run }));
    assert.deepEqual(reservations, []);
    const pendingLog = !fixed && !!a.cliEndedAt && step === 'shell';
    assert.equal(run.newRunId, b && !pendingLog ? next : null);
    assert.equal(run.outcome, report ? 'succeeded' : null);
    if (b) {
      const other = await look(next);
      assert.equal(other.kind, 'timed-out');
      assert.equal(other.runs[0].endedAt, null);
    }
    const byReport = terminal && report && (!session || !fixed);
    const done = !pendingLog && !!(a.endedAt || (fixed && a.cliEndedAt) || byReport);
    assert.equal(kind, done ? 'done' : b && !pendingLog ? 'replaced' : 'timed-out');
    assert.equal(run.done, done);
    assert.deepEqual(warnings, !done ? [] : byReport && !a.endedAt ? ['terminal-still-open'] : !log ? ['log-unavailable'] : []);
    if (done && log && (a.endedAt || fixed)) {
      assert.equal(run.endedAt, log.run.endedAt);
      assert.equal(run.exitCode, 0);
    }
    if (step === 'shell') {
      assert.equal(first.log, pendingLog ? 'saving' : log ? 'saved' : 'failed');
    }
  }
  try {
    await observe('start');
    for (const step of steps) {
      if (step === 'report') report = aiReportText({
        runId: id, taskId, reportedAt: iso(Date.now()), outcome: 'succeeded', summary: 'fixture', artifacts: [],
      });
      if (step === 'exit') await exit();
      if (step === 'next') startB();
      if (step === 'stop') {
        await stop({ Service, api, manager, a, vaultPath, exit, startB, test });
        assert.deepEqual(stopped, ['stopFirst', 'reportStop', 'badReply'].includes(test) ? [id] : []);
      }
      if (step === 'shell') {
        manager.handleExit(internal, { status: 'succeeded', exitCode: 0 });
        await internal.persistQueue;
        assert.deepEqual(cliLogs, [id]);
      }
      await observe(step);
    }
  } finally {
    ledger.close();
  }
}

const cases = {
  early: ['report', 'exit', 'next'], silent: ['exit', 'next', 'shell'],
  late: ['exit', 'report', 'shell'], ordinary: ['report', 'shell'], conversation: ['report'],
  stopFirst: ['stop', 'exit', 'next', 'shell'], reportStop: ['report', 'stop', 'exit'],
  afterExit: ['stop', 'next'], duringLog: ['stop', 'shell'], natural: ['stop', 'next'], deferred: ['stop', 'shell'],
  failedLog: ['exit', 'shell'], writeError: ['stop'], logError: ['stop'], noHandle: ['stop'], badReply: ['stop'],
};
for (const [test, steps] of Object.entries(cases)) await exercise(test, steps);
console.log('verified', mode, Object.keys(cases).length);
