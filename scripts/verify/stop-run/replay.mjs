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

// "<case>Later": the same case, but A ends (and B starts) after ai-status, so the new tco asks the plugin.
async function replay(name) {
  const late = name.endsWith('Later');
  const test = name.replace(/Later$/, '');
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
  if (!late && ['ended', 'lost', 'timerOnly', 'noTimerB'].includes(test)) end();
  if (test === 'settled') {
    end();
    saved.clear();
    visible.splice(0);
  }
  if (test === 'otherRun') replace();
  if (test === 'closing') {
    // The shell of an older run, whose CLI ended before A, is still closing.
    add('old', { instanceId: 'iOld', startTime: new Date(100) });
    Object.assign(manager.getRun('old'), { status: 'stopping', startedAt: 200, cliEndedAt: 500 });
  }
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
      if (first && !late && ['lost', 'timerOnly'].includes(test)) replace();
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
        if (test === 'ended' && late) end();
        else if (late || ['replace', 'sameRow', 'noTimerB', 'turn'].includes(test)) replace();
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
    result = e.details.reason;
  }
  const left = (await new RunningTasksService(plugin).loadAll()).map(t => [t.instanceId, t.startTime]);
  observe(result);
  const observed = { test: name, calls, switched, writes, logs, requested, stopped, reservations, reply, left, result, code, statusRun, trace };
  console.log(JSON.stringify(observed));
  return observed;
}

const A_STOPPED = [['A'], ['iA']];
const REFUSED = [[], undefined];
const ALIKE = ['normal', 'background', 'closing'];
// The AI of A ended before ai-status, and its timer is left.
const ENDED = ['ended', 'noTimerB', 'lost', 'timerOnly'];
const later = names => names.flatMap(name => [name, name + 'Later']);
const inputs = [...ALIKE, 'otherRun', 'settled', 'replace', 'sameRow', 'turn', 'blind', 'absent', 'hidden', 'visible', 'replayed',
  ...later(ENDED)];
const each = (names, value) => Object.fromEntries(names.map(name => [name, value]));

// Every table: completed timers, stopped runs, timers left, reply (runs, timers), answer of tco. iB is any timer that starts with B.

// Written from the rules: only A and its own timer may stop, and everything else is refused and left as it was.
const beforeAnyStop = {
  ...each([...ALIKE, 'otherRun', 'blind', 'absent', 'hidden', 'visible', 'turn', ...later(['ended', 'noTimerB'])], ['iA']),
  ...each(['replace', 'sameRow', 'replayed'], ['iB']), ...each(later(['lost', 'timerOnly']), ['iA', 'iB']), settled: [],
};
const notAsked = {
  otherRun: [[], [], ['iA'], undefined, 'run_replaced'],
  settled: [[], [], [], undefined, 'not_running'],
};
const leftTimerNotAsked = Object.fromEntries(ENDED.map(name => [name, [[], [], beforeAnyStop[name], undefined, 'run_replaced']]));
const refuse = result => Object.fromEntries(inputs.map(name => [name, [[], [], beforeAnyStop[name], REFUSED, result]]));
const ruleOfA = each(ALIKE, [['iA'], ['A'], [], A_STOPPED, 'ok']);
const fixedReceiver = {
  ...refuse('run_replaced'), ...ruleOfA, ...notAsked,
  // B took the place of A while its view was prepared: its timer is the only one left.
  blind: [[], [], ['iB'], REFUSED, 'run_replaced'],
  // The timer of A was stopped before its AI ended by itself, and B goes on.
  absent: [['iA'], [], [], A_STOPPED, 'ok'],
  ...each(['hidden', 'visible'], [['iA'], [], ['iB'], A_STOPPED, 'ok']),
};
const unknownRequest = { ...refuse('unknown_op'), ...notAsked, ...leftTimerNotAsked };
// The rule of 3.1.x: it also completes the timer an ended AI left.
const oldRules = { ...ruleOfA, ...notAsked, ...each(later(['ended']), [['iA'], [], [], [[], ['iA']], 'ok']) };

// Not rules: records of what the released versions do wrong, copied from Actions run 51544547950 (the Later cases
// from run 51550058011). B or its timer ends, or tco answers wrongly.
const defectsOfBoth = {
  blind: [['iB'], ['B'], [], A_STOPPED, 'ok'],
  replace: [['iB'], ['B'], [], [['B'], ['iB']], 'run_replaced'],
  sameRow: [['iB'], ['B'], [], [['B'], ['iA']], 'run_replaced'],
  ...each(['turn', ...later(['noTimerB'])], [['iA'], ['B'], [], [['B'], ['iA']], 'run_replaced']),
  ...each(later(['timerOnly']), [['iB', 'iA'], [], [], [[], ['iA', 'iB']], 'run_replaced']),
  replayed: [['iB'], ['A'], [], A_STOPPED, 'ok'],
};
const defectsOf3110 = {
  ...defectsOfBoth,
  ...each(['absent', 'hidden'], [['iA'], ['B'], [], A_STOPPED, 'ok']), // In hidden, iB is gone without a log.
  visible: [['iA', 'iB'], ['B'], ['iB'], A_STOPPED, 'stop_failed'],
  ...each(later(['lost']), [['iA'], [], [], [[], ['iA', 'iB']], 'run_replaced']), // iB is gone without a log here too.
};
const defectsOf3112 = {
  ...defectsOfBoth,
  ...each(['hidden', 'visible'], [['iA'], [], ['iB'], A_STOPPED, 'stop_failed']),
  ...each(later(['lost']), [['iA', 'iB'], [], [], [[], ['iA', 'iB']], 'run_replaced']),
};
const old3110 = { ...oldRules, ...defectsOf3110 };
const outcomes = {
  legacy: old3110,
  'legacy-main': old3110,
  'legacy-main-public': { ...oldRules, absent: fixedReceiver.absent, ...defectsOf3112 },
  unsupported: unknownRequest,
  'unsupported-public': unknownRequest,
  'old-sender': fixedReceiver,
  'old-sender-main': fixedReceiver,
  fixed: { ...fixedReceiver, ...leftTimerNotAsked },
}[mode];
assert.deepEqual(Object.keys(outcomes).sort(), [...inputs].sort());

const noSwitch = [...ALIKE, 'settled', 'replayed', ...later(['ended'])];
const newSender = ['fixed', 'unsupported', 'unsupported-public'].includes(mode);
for (const name of inputs) {
  const r = await replay(name);
  const [logs, stopped, left, reply, result] = outcomes[name];
  const leftIds = r.left.map(([id, start]) => start === time('B').toISOString() ? 'iB' : id);
  assert.deepEqual([r.logs, r.stopped, leftIds, r.reply, r.result], [logs, stopped, left, reply, result], name);

  const request = newSender
    ? { op: 'stop-run-timer', taskId: task.taskId, runId: 'A', instanceId: 'iA',
      timerStartedAt: time(name === 'replayed' ? 'B' : 'A').toISOString() }
    : { op: 'stop-timer', taskId: task.taskId, runId: 'A' };
  assert.deepEqual(r.calls, reply ? [{ op: 'ai-status' }, request] : [{ op: 'ai-status' }], name);

  const codes = { run_replaced: 'conflict', stop_failed: 'conflict', unknown_op: 'invalid_argument' };
  // bbdc6263 did not know the refusal of the plugin; main does since #86.
  const unknownRefusal = mode === 'old-sender' && reply && result === 'run_replaced';
  assert.equal(r.code, unknownRefusal ? 'internal_error' : codes[result], name);

  // 3.1.x refuses the new request before the later switches can happen.
  if (!mode.startsWith('unsupported')) assert.equal(r.switched, !noSwitch.includes(name), name);

  // A run is told to stop by its id, also when a later turn is at work in it.
  assert.deepEqual(r.requested, name === 'turn' && stopped.length ? ['A'] : stopped, name);
  if (!logs.length) assert.deepEqual(r.writes, [], name);
  if (!mode.startsWith('legacy')) assert.deepEqual(r.reservations, [], name);
}
