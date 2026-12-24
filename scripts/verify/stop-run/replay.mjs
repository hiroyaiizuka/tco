import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { loadStop } from './load.mjs';

assert.equal(homedir(), process.env.HOME);
assert.equal(process.env.TCO_VAULT_PATH, homedir() + '/vault');
assert.ok(existsSync(process.env.TCO_VAULT_PATH));
const [sender, receiver, mode] = process.argv.slice(2);
const Service = loadStop(sender, false);
const { AiRequestHandler, createAiRequestHost, TaskChuteView, TaskExecutionService, AiTaskManager,
  RunningTasksService, TFile } = loadStop(receiver, true);
const task = { taskId: 'tc-task-demo', path: 'Demo.md', name: 'Demo', isAiTask: true };
const day = '1970-01-01';
const noop = () => {};
const time = id => new Date(id === 'A' ? 1000 : 3000);
const row = id => ({ instanceId: 'i' + id, state: 'running', task, startTime: time(id), date: day });
const record = inst => ({
  taskId: task.taskId, taskTitle: task.name, taskPath: task.path,
  instanceId: inst.instanceId, startTime: inst.startTime.toISOString(), date: inst.date,
});

async function replay(test) {
  const calls = [], stopped = [], logs = [], writes = [], requested = [], trace = [], reservations = [];
  let statusRun, persistedB = false;
  const a = row('A'), b = row('B');
  const visible = ['blind', 'background', 'timerOnly'].includes(test) ? [] : [a];
  if (!visible.length) a.date = '1969-12-31';
  if (test === 'sameRow') b.instanceId = 'iA';
  const saved = new Map([['iA', record(a)]]);
  function observe(result) {
    const run = manager.getRun('A');
    const owner = manager.runs.has('B') || run.turns ? 'B' : run.cliEndedAt ? '-' : 'A';
    const ids = [...saved.values()].map(t => t.startTime === time('B').toISOString() ? 'iB' : t.instanceId);
    trace.push({ owner, saved: ids, done: [...logs], stopped: [...stopped], persistedB, result });
  }
  const file = new TFile();
  const note = Object.assign(new TFile(), { path: task.path, basename: task.name, extension: 'md' });
  const path = 'Log/running-task.json';
  const adapter = {
    exists: async name => name === path,
    async read(name) {
      assert.equal(name, path);
      return JSON.stringify([...saved.values()]);
    },
    async write(name, json) {
      assert.equal(name, path);
      const rows = JSON.parse(json);
      saved.clear();
      for (const row of rows) saved.set(row.instanceId, row);
      writes.push([...saved.keys()]);
      observe();
    },
  };
  const manager = Object.assign(Object.create(AiTaskManager.prototype), {
    runs: new Map(), pendingStarts: new Map(), preparedStartReservations: new Map(), notifyChange: noop,
  });
  const plugin = {
    app: {
      metadataCache: { getFileCache: entry => entry === note ? { frontmatter: { taskId: task.taskId, ai_task: true } } : null },
      vault: { adapter, getRoot: () => ({ path: '/', children: [note] }),
        getAbstractFileByPath: name => name === path ? file : name === task.path ? note : null,
        read: entry => adapter.read(entry === file ? path : '') },
    },
    pathManager: { getTaskFolderPath: () => '/', getLogDataPath: () => 'Log' },
    aiTaskManager: manager,
  };
  manager.deps = { app: plugin.app };
  function add(id, inst) {
    const record = {
      id, instanceId: inst.instanceId, host: 'codex', mode: 'terminal', endsWithProcess: true,
      status: 'running', taskName: task.name, taskPath: task.path, taskId: task.taskId,
      startedAt: time(id).getTime() + 100, timerStartedAt: inst.startTime.getTime(),
    };
    manager.runs.set(id, { record, handle: { stop() { stopped.push(record.turns?.runId ?? id); observe(); } } });
  }
  add('A', a);
  function end() { manager.getRun('A').cliEndedAt = 2000; }
  let switched = false;
  function replace() {
    assert.equal(switched, false);
    switched = true;
    if (test === 'turn') {
      manager.getRun('A').turns = { runId: 'B', startedAt: 3000, earlierRunIds: ['A'] };
      return;
    }
    end();
    if (['blind', 'replace', 'sameRow'].includes(test)) {
      saved.delete('iA');
      visible.splice(0);
    }
    if (!['lost', 'timerOnly'].includes(test)) add('B', b);
    if (!['absent', 'otherRun', 'noTimerB'].includes(test)) {
      saved.set(b.instanceId, record(b));
      persistedB = true;
      if (!['lost', 'hidden'].includes(test)) visible.push(b);
    }
  }
  if (['ended', 'lost', 'timerOnly', 'noTimerB'].includes(test)) end();
  if (test === 'settled') {
    end();
    saved.clear();
    visible.splice(0);
  }
  if (test === 'otherRun') replace();
  if (test === 'replayed') {
    // The row of A was played again while the AI of A is stopping.
    manager.getRun('A').status = 'stopping';
    a.startTime = time('B');
    saved.set('iA', record(a));
    persistedB = true;
  }
  manager.requestStopForTask = (...args) => {
    reservations.push(args[0]);
    return AiTaskManager.prototype.requestStopForTask.apply(manager, args);
  };
  manager.stopRun = id => {
    requested.push(id);
    return AiTaskManager.prototype.stopRun.call(manager, id);
  };
  const getViewDate = () => new Date(0);
  const executionHost = {};
  const execution = new TaskExecutionService(executionHost);
  const view = Object.assign(Object.create(TaskChuteView.prototype), {
    app: plugin.app, plugin, taskInstances: visible, taskExecutionService: execution, runningTasksService: new RunningTasksService(plugin),
    invalidateAiStartAttempt: noop, getViewDate, getCurrentDateString: () => day,
    aiTaskObsidianLinkCoordinator: { handleSourceStopped: noop }, aiTaskLinkSync: { partnerOf: noop, afterStopped: noop },
    reloadTasksAndRestore: noop, taskReloadCoordinator: { reloadTasksAndRestore: noop },
  });
  Object.assign(executionHost, {
    app: plugin.app, plugin, getViewDate, getCurrentDateString: () => day, getCurrentInstance: noop, getInstanceDisplayTitle: () => task.name,
    calculateCrossDayDuration: () => 60000, sortTaskInstancesByTimeOrder: noop, renderTaskList: noop,
    saveTaskOrders: noop, tv: noop,
    saveRunningTasksState: (...args) => view.saveRunningTasksState(...args),
    removeRunningTaskRecord: (...args) => view.removeRunningTaskRecord(...args),
    executionLogService: { saveTaskLog(inst) {
      assert.equal(inst.state, 'done');
      logs.push(inst.startTime.getTime() === time('B').getTime() ? 'iB' : inst.instanceId);
      observe();
      if (inst.instanceId === 'iA' && ['absent', 'hidden', 'visible'].includes(test)) replace();
    } },
  });
  const host = createAiRequestHost(plugin, {
    getViews: () => [view],
    createBackgroundView: async () => {
      if (test === 'blind') replace();
      return { view, close: noop };
    },
  });
  const loadTimers = host.loadRunningTimers;
  let first = true;
  Object.assign(host, {
    unavailableReason: () => null, taskAtPath: path => path === task.path ? task : null,
    findTask: id => id === task.taskId ? task : null,
    async loadRunningTimers() {
      const rows = await loadTimers();
      if (first && ['lost', 'timerOnly'].includes(test)) replace();
      first = false;
      return rows;
    },
  });
  const handler = new AiRequestHandler(host);
  let response, reply;
  const vault = {
    getVaultName: () => 'fixture', fileExists: () => !!response,
    readFile: () => JSON.stringify(response), deleteFile: () => { response = undefined; },
  };
  const dispatch = {
    nextRequestId: () => 'req-' + calls.length,
    async dispatch(uri) {
      const { vault, requestId, ...params } = Object.fromEntries(new URL(uri).searchParams);
      assert.equal(vault, 'fixture');
      calls.push(params);
      response = await handler.handle({ requestId, ...params });
      if (params.op === 'ai-status') {
        statusRun = response.runs.find(run => !run.cliEndedAt)?.runId ?? '-';
        if (['replace', 'sameRow', 'noTimerB', 'turn'].includes(test)) replace();
      } else {
        reply = [response.runs.map(r => r.runId), response.timers?.map(t => t.instanceId)];
      }
    },
  };
  const service = new Service(vault, { getLogDataPath: () => 'Log' }, null, dispatch);
  let result, code;
  try {
    const answer = await service.stop({ runId: 'A', timer: true });
    assert.equal(answer.op, 'stop-timer');
    assert.equal(answer.warnings, undefined);
    result = answer.alreadyStopped ? 'not_running' : 'ok';
  } catch (e) {
    if (!e.details?.reason) throw e;
    code = e.code;
    if (e.details.reason === 'run_replaced') {
      // bbdc6263 did not know the refusal of the plugin; main does since #86.
      const legacyMapping = mode === 'old-sender' && calls.length === 2;
      assert.equal(code, legacyMapping ? 'internal_error' : 'conflict');
    }
    result = e.details.reason;
  }
  const left = (await new RunningTasksService(plugin).loadAll()).map(t => [t.instanceId, t.startTime]);
  observe(result);
  const observed = { test, calls, switched, writes, logs, requested, stopped, reservations, reply, left, result, code, statusRun, trace };
  console.log(JSON.stringify(observed));
  return observed;
}
const inputs = ['normal', 'otherRun', 'blind', 'absent', 'lost', 'replace', 'timerOnly', 'noTimerB',
  'hidden', 'visible', 'sameRow', 'background', 'ended', 'turn', 'settled', 'replayed'];
const endsWhileLogged = ['absent', 'hidden', 'visible'];
// Completed timers, stopped runs, timers left and the answer of tco.
const publicOutcomes = {
  normal: [['iA'], ['A'], [], 'ok'],
  background: [['iA'], ['A'], [], 'ok'],
  ended: [['iA'], [], [], 'ok'],
  otherRun: [[], [], ['iA'], 'run_replaced'],
  absent: [['iA'], [], [], 'ok'],
  hidden: [['iA'], [], ['iB'], 'stop_failed'],
  visible: [['iA'], [], ['iB'], 'stop_failed'],
  blind: [['iB'], ['B'], [], 'ok'],
  replayed: [['iB'], ['A'], [], 'ok'],
  replace: [['iB'], ['B'], [], 'run_replaced'],
  sameRow: [['iB'], ['B'], [], 'run_replaced'],
  noTimerB: [['iA'], ['B'], [], 'run_replaced'],
  turn: [['iA'], ['B'], [], 'run_replaced'],
  lost: [['iA', 'iB'], [], [], 'run_replaced'],
  timerOnly: [['iB', 'iA'], [], [], 'run_replaced'],
};
for (const name of inputs) {
  const r = await replay(name);
  const single = ['normal', 'background'].includes(name);
  assert.deepEqual(r.calls[0], { op: 'ai-status' });
  if (name === 'settled') {
    assert.equal(r.result, 'not_running');
    assert.equal(r.calls.length, 1);
    assert.deepEqual([r.logs, r.stopped, r.writes, r.reservations], [[], [], [], []]);
    continue;
  }
  assert.equal(r.calls.length, name === 'otherRun' ? 1 : 2);
  if (name === 'otherRun') assert.equal(r.result, 'run_replaced');
  if (mode === 'legacy' || mode === 'legacy-main') {
    if (name === 'blind' || name === 'absent') {
      assert.deepEqual(r.stopped, ['B']);
      assert.deepEqual(r.reply, [['A'], ['iA']]);
      assert.equal(r.result, 'ok');
    }
    if (name === 'lost') assert.deepEqual(r.writes, [['iB'], []]);
    if (name === 'replayed') assert.deepEqual([r.logs, r.left, r.result], [['iB'], [], 'ok']);
    continue;
  }
  if (mode === 'legacy-main-public') {
    // 3.1.12 keeps B in absent, hidden and visible, and still ends the timer or the run of B in the rest.
    const [logs, stopped, left, result] = publicOutcomes[name];
    assert.deepEqual([r.logs, r.stopped, r.left.map(([id]) => id), r.result], [logs, stopped, left, result]);
    continue;
  }
  if (mode.startsWith('old-sender') && name !== 'otherRun') {
    assert.deepEqual(r.calls[1], { op: 'stop-timer', taskId: task.taskId, runId: 'A' });
  } else if (name !== 'otherRun') {
    assert.deepEqual(r.calls[1], {
      op: 'stop-run-timer', taskId: task.taskId, runId: 'A', instanceId: 'iA',
      timerStartedAt: time(name === 'replayed' ? 'B' : 'A').toISOString(),
    });
  }
  assert.deepEqual(r.reservations, []);
  assert.deepEqual(r.requested, r.stopped);
  if (mode.startsWith('unsupported')) {
    assert.equal(r.result, name === 'otherRun' ? 'run_replaced' : 'unknown_op');
    assert.deepEqual([r.logs, r.stopped, r.writes], [[], [], []]);
    continue;
  }
  assert.ok(['old-sender', 'old-sender-main', 'fixed'].includes(mode));
  assert.equal(r.switched, !single && !['ended', 'replayed'].includes(name));
  assert.deepEqual(r.stopped, single ? ['A'] : []);
  if (single) {
    assert.equal(r.result, 'ok');
    assert.deepEqual(r.logs, ['iA']);
    assert.deepEqual(r.reply, [['A'], ['iA']]);
    assert.deepEqual(r.left, []);
  } else if (endsWhileLogged.includes(name)) {
    // The timer of A was stopped before its AI ended by itself, and B goes on.
    assert.equal(r.result, 'ok');
    assert.deepEqual(r.logs, ['iA']);
    assert.deepEqual(r.reply, [['A'], ['iA']]);
  } else {
    assert.equal(r.result, 'run_replaced');
    assert.deepEqual([r.logs, r.writes], [[], []]);
    if (name === 'ended') assert.deepEqual(r.left, [['iA', time('A').toISOString()]]);
    if (name !== 'otherRun') assert.deepEqual(r.reply, [[], undefined]);
  }
  if (r.trace.at(-1).persistedB) {
    assert.ok(r.left.some(([id, start]) => id === (['sameRow', 'replayed'].includes(name) ? 'iA' : 'iB') && start === time('B').toISOString()));
  }
}
