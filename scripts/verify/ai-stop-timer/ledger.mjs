import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadFrom } from './evaluate.mjs';
import { stop } from './stop.mjs';
import { checkReload } from './reload.mjs';

const [sender, plugin, mode] = process.argv.slice(2);
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(homedir(), process.env.HOME);
assert.equal(process.env.TCO_VAULT_PATH, join(homedir(), 'vault'));
assert.ok(['legacy', 'beforeAck', 'beforeReady', 'fixed', 'races'].includes(mode));
const fixed = mode === 'fixed' || mode === 'races';
const { loadStop } = await import(join(sender, 'scripts/verify/stop-run/load.mjs'));
const Service = loadStop(sender, false);
const api = loadStop(plugin, true);
const tco = loadFrom(join(process.cwd(), 'src/services'));
const { RunLedgerService } = tco('RunLedgerService');
const { AiWaitService } = tco('AiWaitService');
const { AiRunLogService } = tco('AiRunLogService');
const { FrontmatterService } = tco('FrontmatterService');
const { VaultService } = tco('VaultService');
const { aiReportText } = tco('aiRunReport');
const obsidian = { Platform: { isDesktop: true }, TFile: api.TFile, TFolder: api.TFolder, normalizePath: p => p };
const source = loadFrom(join(plugin, 'src/features/ai-task/ledger'), {
  obsidian, '@/i18n': { t: (_, fallback) => fallback }, '@/utils/stableTimer': {},
  '@/utils/vaultFiles': loadFrom(join(plugin, 'src/utils'), { obsidian })('vaultFiles'),
});
const { AiTaskLogWriter } = source('../services/AiTaskLogWriter');
const { watchSessionTaskEnds } = loadFrom(join(plugin, 'src/features/goal'), {
  '@/features/ai-task/services/cliExit': source('../services/cliExit'),
  '@/features/ai-task/services/aiRunTurns': source('../services/aiRunTurns'),
  '@/features/core/services/RunningTasksService': api,
})('sessionTaskEnd');
globalThis.window = { crypto: globalThis.crypto };
const { createRunLedger } = source('createRunLedger');
const { parseLedger } = source('runLedgerFormat');
const iso = time => new Date(time).toISOString();
const taskId = 'tc-task-demo';
const id = 'ai-run-a';
const next = 'ai-run-b';

function fixture(test) {
  const vaultPath = join(homedir(), mode + '-' + test);
  cpSync(process.env.TCO_VAULT_PATH, vaultPath, { recursive: true });
  let listed = true;
  const waiting = [];
  const workspace = { onLayoutReady: ready => listed ? ready() : waiting.push(ready) };
  const layout = {
    suspend() { listed = false; },
    resume() {
      listed = true;
      for (const ready of waiting.splice(0)) ready();
    },
    listed: () => listed,
  };
  const reader = new RunLedgerService(vaultPath);
  const vault = new VaultService(vaultPath);
  const pathService = {
    getAiLogsPath: () => 'Logs', getAiLogsMonthPath: month => 'Logs/' + month,
    getTaskFolderPath: () => 'TaskChute/Task',
    ensureFolderExists: async path => mkdirSync(vault.resolve(path), { recursive: true }),
  };
  mkdirSync(vault.resolve('Logs'), { recursive: true });
  const frontmatterService = new FrontmatterService(vault);
  const aiRunLogService = new AiRunLogService(vault, pathService, frontmatterService);
  function entry(path) {
    if (!listed) return null;
    const file = vault.resolve(path);
    if (!existsSync(file)) return null;
    if (statSync(file).isDirectory()) return { path, children: readdirSync(file).map(name => entry(join(path, name))) };
    return Object.assign(new api.TFile(), { path });
  }
  const app = {
    workspace,
    vault: {
      getAbstractFileByPath: entry,
      create: async (path, text) => writeFileSync(vault.resolve(path), text, { flag: 'wx' }),
      read: async file => readFileSync(vault.resolve(file.path), 'utf8'),
    },
  };
  const writer = new AiTaskLogWriter({
    app,
    pathManager: pathService, getRetentionDays: () => 0,
  });
  const open = () => createRunLedger({ app, home: homedir(), vaultPath, listLogFiles: () => writer.listLogFiles() });
  const look = runId => new AiWaitService({
    runLedgerService: reader, pathService, vault, frontmatterService, aiRunLogService, note: () => {},
  }).wait({
    tasks: [{ taskId, title: 'Demo', note: { filePath: 'Demo.md', name: 'Demo' } }],
    runId, begunAt: new Date(Date.now()), timeoutMs: 0, timeoutText: '0ms', any: false,
  });
  return { vaultPath, open, reader, writer, aiRunLogService, vault, look, app, layout };
}

async function exercise(test, steps, fault = '') {
  const { vaultPath, open, reader, writer, aiRunLogService, vault, look } = fixture(test + fault);
  const ledger = open();
  ledger.begin([]);
  await ledger.ready();
  const terminal = test !== 'conversation';
  const session = terminal && test !== 'ordinary';
  const epoch = mode === 'races' ? Date.UTC(2026, 11, 16, 12) : Math.floor(Date.now() / 1000) * 1000 - 10000;
  const cliTime = epoch + 4000;
  let report, log;
  const stopped = [], reservations = [], cliLogs = [];
  const manager = Object.assign(Object.create(api.AiTaskManager.prototype), {
    ledger, runs: new Map(), listeners: new Set(), pendingStarts: new Map(), preparedStartReservations: new Map(),
    orphanedTaskPathReconciliationClaims: new Map(), interruptedTaskPathReconciliationClaims: new Map(),
    requestStopForTask: path => reservations.push(path),
    captureTerminalSnapshot: async () => '',
    deps: {
      terminal: { cliExitFile: { read: async file => readFileSync(file, 'utf8'), remove: async () => {} } },
      logWriter: {
        async writeTerminalRunLog(record, transcript) {
          cliLogs.push(record.id);
          if (test === 'failedLog') throw new Error('injected note failure');
          const path = await writer.writeTerminalRunLog(record, transcript);
          log = await aiRunLogService.entryAt(path);
          return path;
        },
        findRunLog: record => writer.findRunLog(record),
        pruneOldLogs: () => writer.pruneOldLogs(),
      },
    },
  });
  function start(runId, at) {
    const record = {
      id: runId, host: 'codex', mode: terminal ? 'terminal' : 'headless', status: 'running',
      taskId, taskPath: 'Demo.md', taskName: 'Demo', startedAt: at, events: [],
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
    if (test !== 'failedLog') {
      assert.equal(log.runId, id);
      assert.equal(log.run.endedAt, iso(cliTime));
    }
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
      let verifyReadback;
      if (step === 'report') {
        report = aiReportText({
          runId: id, taskId, reportedAt: iso(Date.now()), outcome: 'succeeded', summary: 'fixture', artifacts: [],
        });
        writeFileSync(vault.resolve('Logs/' + id + '.report.json'), report, { flag: 'wx' });
      }
      if (step === 'exit') await exit();
      if (step === 'next') startB();
      if (step === 'stop') {
        verifyReadback = await stop({ Service, api, manager, a, vaultPath, exit, startB, test, watchSessionTaskEnds, fault });
        assert.deepEqual(stopped, ['stopFirst', 'reportStop', 'badReply'].includes(test) ? [id] : []);
      }
      if (step === 'shell') {
        manager.handleExit(internal, { status: 'succeeded', exitCode: 0 });
        await internal.persistQueue;
        assert.deepEqual(cliLogs, [id]);
      }
      await observe(step);
      verifyReadback?.();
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
  failedLog: ['exit', 'shell'],
  writeError: ['stop'], logError: ['stop'], noHandle: ['stop'], badReply: ['stop'],
};
if (mode === 'races') {
  for (const test of ['inherit', 'reserve']) {
    await exercise(test, ['stop'], 'omitRestore');
    await exercise(test, ['stop']);
  }
  const failures = [];
  for (const test of ['afterExitB', 'beforeRetire']) {
    try {
      await exercise(test, ['stop']);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Watched timer checks failed');
} else if (mode === 'legacy' || fixed) {
  for (const [test, steps] of Object.entries(cases)) await exercise(test, steps);
  console.log('verified', mode, Object.keys(cases).length);
}
if (mode !== 'legacy' && mode !== 'races') await checkReload({ source, plugin, fixture, mode, id, taskId, next });
