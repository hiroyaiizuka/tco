import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { evaluate } from './evaluate.mjs';

// The stop fixture does not load session storage or reattachment. Keep the real
// constructor and restore path here, with a persistent terminal driven by hand.
export async function checkReload({ source, plugin, fixture, mode, id, taskId, next }) {
  const modules = new Map(['aiRunTurns', 'cliExit', 'AiRunSessionStateStore', 'TerminalNotices',
    'terminal-title/ShellForegroundMonitor', 'terminal-title/ShellTitleTracker',
  ].map(name => ['./' + name, source('../services/' + name)]));
  const { AiRunSessionStateStore } = modules.get('./AiRunSessionStateStore');
  const file = join(plugin, 'src/features/ai-task/services/AiTaskManager.ts');
  const { AiTaskManager } = evaluate(file, readFileSync(file, 'utf8'), name => modules.get(name) ?? {});
  const realNow = Date.now;
  const cases = [{ scenario: 'lostAck' }];
  if (mode !== 'beforeAck') {
    for (const unavailable of [false, true]) {
      for (const early of [false, true]) {
        if (early || unavailable) cases.push({ scenario: 'lostAck', early, unavailable });
        cases.push({ scenario: 'failedWrite', early, unavailable });
      }
    }
  }
  if (mode === 'fixed') {
    cases.push({ scenario: 'lostAck', single: true });
    for (const scenario of ['acknowledged', 'otherRun', 'lookupError']) cases.push({ scenario });
  }
  try {
    for (const test of cases) {
      const files = fixture(['reload', test.scenario, test.early ? 'early' : 'ready',
        test.unavailable ? 'missing' : 'shell', test.single ? 'single' : 'matrix'].join('-'));
      await reload({ ...files, AiTaskManager, AiRunSessionStateStore, ...test, mode, id, taskId, next });
    }
  } finally {
    Date.now = realNow;
  }
  console.log('verified reload', mode, cases.length);
}

async function reload({ open, reader, writer, aiRunLogService, vault, look, AiTaskManager, AiRunSessionStateStore,
  scenario, mode, id, taskId, next, app, layout, early = false, unavailable = false, single = false }) {
  const startedAt = Date.UTC(2026, 11, 16);
  const ended = startedAt + 4000;
  let now = startedAt;
  Date.now = () => now;
  const timer = { setTimeout: () => 1, clearTimeout: () => {} };
  const state = vault.resolve('session.json');
  const sessionState = () => new AiRunSessionStateStore({
    saveLocalStorage: (_, value) => writeFileSync(state, JSON.stringify(value)),
    loadLocalStorage: () => JSON.parse(readFileSync(state, 'utf8')),
  }, { timer });
  const record = {
    id, taskId, taskPath: 'Demo.md', taskName: 'Demo', startedAt, events: [],
    host: 'codex', mode: 'terminal', status: 'running', endsWithProcess: true, terminalSessionId: id,
  };
  sessionState().saveNow([{ record, extraArgs: [] }]);
  const marker = runId => vault.resolve(runId + '.cli-exit');
  const created = Promise.withResolvers();
  const ack = Promise.withResolvers();
  const delayed = ['lostAck', 'lookupError'].includes(scenario);
  const withB = mode === 'fixed' && !single && ['lostAck', 'failedWrite'].includes(scenario);
  const checking = Promise.withResolvers();
  const release = Promise.withResolvers();
  const persisted = [];
  let callbacks, note, attaches = 0;
  const lookups = [];
  const terminal = {
    cliExitFile: { path: marker, read: async path => readFileSync(path, 'utf8'), remove: async () => {} },
    dispatcher: { isPersistent: true, attach(runId, listeners) {
      assert.equal(runId, withB && attaches === 2 ? next : id);
      attaches++;
      callbacks = listeners;
      return { sessionId: runId };
    } },
  };
  if (scenario === 'otherRun') {
    note = await writer.writeTerminalRunLog({ ...record, id: 'ai-run-other', status: 'failed', exitCode: 7, endedAt: ended }, '');
  }
  const logWriter = {
    async writeTerminalRunLog(run, transcript) {
      if (['failedWrite', 'otherRun'].includes(scenario)) throw new Error('injected write failure');
      note = await writer.writeTerminalRunLog(run, transcript);
      created.resolve();
      if (delayed) await ack.promise;
      return note;
    },
    async findRunLog(run) {
      lookups.push(layout.listed());
      if (withB) {
        checking.resolve(run.id);
        await release.promise;
      }
      if (scenario === 'lookupError') throw new Error('injected lookup failure');
      return writer.findRunLog(run);
    },
    pruneOldLogs: () => writer.pruneOldLogs(),
  };
  async function restore() {
    const manager = new AiTaskManager({
      app, timer, terminal, logWriter, sessionState: sessionState(), createRunLedger: open,
    });
    if (layout.listed()) await manager.ledger.ready();
    assert.equal(manager.getRun(id).id, id);
    return manager;
  }
  const recovers = mode === 'fixed' || (mode === 'beforeReady' && !early);
  const saved = recovers && ['lostAck', 'acknowledged'].includes(scenario);
  const status = unavailable ? 'interrupted' : 'succeeded';
  async function verifyB(stage) {
    const { runs: [a, b] } = await reader.read();
    const { kind, runs: [run] } = await look(next);
    console.log(JSON.stringify({ mode, scenario, early, unavailable, stage, a, b, kind, run, persisted }));
    assert.deepEqual([b.runId, b.taskId, b.status, b.log, b.cliEndedAt, b.endedAt],
      [next, taskId, 'running', null, undefined, null]);
    assert.deepEqual([kind, run.runId, run.done, run.endedAt, run.exitCode], ['timed-out', next, false, null, null]);
    return b;
  }
  let active;
  async function verify(stage) {
    const reading = await reader.read();
    assert.equal(reading.kind, 'read');
    const [entry] = reading.runs;
    const { kind, runs: [run] } = await look(id);
    const warnings = run.warnings?.map(w => w.code) ?? [];
    console.log(JSON.stringify({ mode, scenario, early, unavailable, withB, stage, attaches, lookups, entry, kind, run }));
    assert.equal(reading.runs.length, withB ? 2 : 1);
    assert.equal(run.newRunId, withB ? next : null);
    if (withB) assert.deepEqual(await verifyB(stage), active);
    assert.deepEqual([entry.runId, entry.status, entry.log, entry.cliEndedAt, entry.endedAt],
      [id, status, saved ? 'saved' : 'failed', new Date(ended).toISOString(), new Date(now).toISOString()]);
    const missing = unavailable ? ['log-unavailable', 'may-still-run'] : ['log-unavailable'];
    assert.deepEqual([kind, run.done, run.status, run.exitCode, warnings],
      saved ? ['done', true, 'failed', 7, []] : ['done', true, status, null, missing]);
    assert.equal(run.endedAt, new Date(saved ? ended : now).toISOString());
    assert.equal(await writer.findRunLog(record), note && scenario !== 'otherRun' ? note : null);
    return entry;
  }
  let manager = await restore();
  try {
    callbacks.onAttached(42);
    now += 5000;
    writeFileSync(marker(id), '7 ' + ended / 1000);
    const original = manager.runs.get(id);
    await manager.readCliExit(original);
    assert.equal(original.record.cliEndedAt, ended);
    if (delayed) await Promise.race([created.promise, original.persistQueue.then(() => assert.fail('note not created'))]);
    else await original.persistQueue;
    const before = note && readFileSync(vault.resolve(note), 'utf8');
    if (note) {
      const log = await aiRunLogService.entryAt(note);
      assert.deepEqual([log.runId, log.run.status, log.run.exitCode, log.run.endedAt],
        [scenario === 'otherRun' ? 'ai-run-other' : id, 'failed', 7, new Date(ended).toISOString()]);
    }
    manager.prepareForRendererReload();
    ack.resolve();
    await original.persistQueue;
    if (early) layout.suspend();
    manager = await restore();
    assert.equal(attaches, 2);
    const restored = manager.getRun(id);
    manager.onChange((run, change) => {
      if (change === 'persisted') persisted.push(run.id);
    });
    assert.equal(restored.cliEndedAt, ended);
    assert.equal(restored.logNotePath !== undefined, scenario === 'acknowledged');
    if (unavailable) callbacks.onUnavailable();
    else {
      callbacks.onAttached(42);
      now += 60000;
      callbacks.onExit({ status: 'succeeded', exitCode: 0, signal: null });
    }
    if (early) {
      // Let the persist queue reach the lookup before exposing the file index.
      await setImmediate();
      layout.resume();
      await manager.ledger.ready();
    }
    const pending = manager.runs.get(id).persistQueue;
    if (withB) {
      assert.equal(await Promise.race([checking.promise, pending]), id);
      // Register B at the same manager boundary as the stop cases. Its
      // terminal must stay live across A's final notification and a reload.
      const b = { ...record, id: next, startedAt: now, terminalSessionId: next };
      manager.runs.set(next, { record: b, terminalListeners: new Set(), extraArgs: [], persistQueue: Promise.resolve() });
      manager.notifyChange(b);
      active = await verifyB('checking');
      const { runs: [first] } = await reader.read();
      const { kind, runs: [waiting] } = await look(id);
      assert.deepEqual([first.log, kind, waiting.done, waiting.newRunId, persisted], ['saving', 'timed-out', false, null, []]);
      release.resolve();
    }
    await pending;
    assert.deepEqual(persisted, [id]);
    assert.deepEqual(lookups, mode === 'beforeAck' || scenario === 'acknowledged' ? [] : [recovers]);
    const closed = await verify(unavailable ? 'brokerMissing' : 'shell');
    manager.prepareForRendererReload();
    manager = await restore();
    assert.equal(attaches, withB ? 3 : 2);
    if (withB) callbacks.onAttached(77);
    assert.deepEqual(await verify('secondReload'), closed);
    assert.equal(writer.listLogFiles().length, note ? 1 : 0);
    if (note) assert.equal(readFileSync(vault.resolve(note), 'utf8'), before);
  } finally {
    release.resolve();
    ack.resolve();
    manager.ledger.close();
  }
}
