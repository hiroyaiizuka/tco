import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { control, parts, AiRequestHandler } from './sources.mjs';

assert.equal(homedir(), process.env.HOME);
assert.equal(process.env.TCO_VAULT_PATH, homedir() + '/vault');
assert.ok(existsSync(process.env.TCO_VAULT_PATH));
const task = { taskId: 'tc-task-demo', path: 'Demo.md', name: 'Demo', isAiTask: true };
const noop = () => {};
const time = id => new Date(id === 'A' ? 1000 : 3000);
const row = id => ({ instanceId: 'i' + id, state: 'running', task, startTime: time(id) });
const record = inst => ({
  taskId: task.taskId, taskTitle: task.name, taskPath: task.path,
  instanceId: inst.instanceId, startTime: inst.startTime.toISOString(),
});

async function replay(test, fault) {
  const steps = [], calls = [], stopped = [], done = [], logs = [], selected = [];
  const a = row('A'), b = row('B');
  const background = test === 'background' || test === 'blind';
  const visible = background || test === 'timerOnly' ? [] : [a];
  const saved = new Map([['iA', record(a)]]);
  const read = () => [...saved.values()];
  const running = { async loadAll() {
    const rows = read();
    steps.push(['offScreen read', rows.map(t => t.instanceId)]);
    await Promise.resolve();
    if (test === 'late') replace('hidden');
    return rows;
  } };
  const { AiTaskManager, TaskExecutionService, TaskChuteView, createAiRequestHost } = parts(running, fault === 'mute');
  const manager = Object.assign(new AiTaskManager(), {
    runs: new Map(), pendingStarts: new Map(), preparedStartReservations: new Map(), notifyChange: noop,
  });
  for (const method of ['requestStopForTask', 'stopRun']) {
    manager[method] = (...args) => {
      steps.push([method, args[0]]);
      return AiTaskManager.prototype[method].apply(manager, args);
    };
  }
  function add(id) {
    const record = {
      id, instanceId: 'i' + id, host: 'codex', mode: 'terminal', endsWithProcess: true, status: 'running', taskName: task.name,
      taskPath: task.path, taskId: task.taskId, startedAt: time(id).getTime(),
    };
    manager.runs.set(id, { record, handle: { stop() {
      stopped.push(id);
      steps.push(['handle.stop', id, record.status]);
    } } });
  }
  add('A');
  function endA() {
    manager.getRun('A').cliEndedAt = 2000;
    steps.push('cliEndedAt A');
  }
  function replace(where) {
    endA();
    add('B');
    if (where !== 'absent') saved.set('iB', record(b));
    if (where === 'visible') visible.push(b);
    steps.push(['start B', where]);
  }
  if (['ended', 'timerOnly', 'noTimerB'].includes(test)) endA();
  if (test === 'newer') replace('visible');
  if (test === 'otherRun') replace('absent');

  const plugin = { aiTaskManager: manager, pathManager: { getTaskFolderPath: () => '' } };
  const execution = new TaskExecutionService();
  const instances = new Map([['iA', a], ['iB', b]]);
  const getViewDate = () => new Date(0);
  execution.host = {
    plugin, getViewDate, getCurrentInstance: noop, getInstanceDisplayTitle: () => task.name,
    calculateCrossDayDuration: () => 60000, sortTaskInstancesByTimeOrder: noop, renderTaskList: noop,
    saveRunningTasksState: noop, saveTaskOrders: noop, tv: noop,
    async removeRunningTaskRecord({ instanceId }) {
      const state = instances.get(instanceId).state;
      steps.push([instanceId, state]);
      assert.equal(state, 'done');
      done.push(instanceId);
      assert.ok(saved.delete(instanceId));
      await Promise.resolve();
      if (instanceId === 'iA' && ['visible', 'hidden', 'absent'].includes(test)) replace(test);
    },
    executionLogService: { saveTaskLog: inst => logs.push(inst.instanceId) },
  };
  const view = Object.assign(new TaskChuteView(), {
    plugin, taskInstances: visible, taskExecutionService: execution, runningTasksService: running,
    invalidateAiStartAttempt: inst => selected.push(inst.instanceId), getViewDate,
    aiTaskObsidianLinkCoordinator: { handleSourceStopped: noop }, aiTaskLinkSync: { afterStopped: noop },
    async createRunningInstanceFromRecord(t) {
      const inst = row(t.instanceId.slice(1));
      instances.set(t.instanceId, inst);
      steps.push(['hydrate', t.instanceId]);
      return inst;
    },
    reloadTasksAndRestore: () => steps.push('background'),
    stopTaskTimersForRequest(...args) {
      steps.push(['onScreen', visible.map(t => t.instanceId)]);
      return TaskChuteView.prototype.stopTaskTimersForRequest.apply(this, args);
    },
  });
  const host = createAiRequestHost(plugin, {
    getViews: () => [view],
    createBackgroundView: async () => {
      await Promise.resolve();
      if (test === 'blind') {
        endA();
        saved.delete('iA');
        add('B');
        saved.set('iB', record(b));
        visible.push(b);
        steps.push('background switch to B');
      }
      return { view, close: noop };
    },
  });
  let reads = 0;
  Object.assign(host, {
    unavailableReason: () => null, taskAtPath: path => path === task.path ? task : null,
    findTask: id => id === task.taskId ? task : null,
    async loadRunningTimers() {
      const rows = read();
      steps.push([['status', 'before', 'after'][reads++], rows.map(t => t.instanceId)]);
      await Promise.resolve();
      if (reads === 1 && test === 'timerOnly') {
        saved.set('iB', record(b));
        visible.push(b);
        steps.push('save iB before run registration');
      }
      if (reads === 2 && test === 'beforeRuns') replace('visible');
      return rows;
    },
  });
  const handler = new AiRequestHandler(host);
  let response, reply, statusRun;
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
      steps.push(params);
      response = await handler.handle({ requestId, ...params });
      if (params.op === 'ai-status') {
        statusRun = response.runs.find(r => !r.cliEndedAt)?.runId ?? '-';
        if (test === 'replace') {
          saved.delete('iA');
          visible.splice(0);
          replace('visible');
        }
        if (test === 'both') replace('visible');
        if (test === 'noTimerB') {
          add('B');
          steps.push(['start B', 'absent']);
        }
      } else {
        reply = [response.runs.map(r => r.runId), response.timers.map(t => t.instanceId)];
      }
    },
  };
  const Service = control(fault);
  const service = new Service(vault, { getLogDataPath: () => 'Log' }, null, dispatch);
  let result;
  try {
    const answer = await service.stop({ runId: 'A', timer: true });
    result = answer.alreadyStopped ? 'not_running' : 'ok';
  } catch (e) {
    if (e.code !== 'conflict') throw e;
    result = e.details.reason;
  }
  const observation = { test, fault, steps, statusRun, selected, done, logs, stopped, reply, left: [...saved.keys()], result };
  console.log(JSON.stringify(observation));
  assert.deepEqual(selected, done);
  assert.deepEqual(logs, done);
  assert.equal(steps.includes('background'), background);
  assert.ok(steps.filter(s => s[0] === 'handle.stop').every(s => s[2] === 'stopping'));
  if (fault !== 'mute') assert.deepEqual(steps.filter(s => s[0] === 'stopRun').map(s => s[1]), stopped);
  return { calls, done, stopped, reply, left: observation.left, result };
}

const ok = 'ok', warning = 'run_replaced';
const send = [{ op: 'ai-status' }, { op: 'stop-timer', taskId: task.taskId, runId: 'A' }];
const expected = (done, stopped, runs, timers, result, left = []) => ({
  calls: runs ? send : send.slice(0, 1), done, stopped, reply: runs && [runs, timers], result, left,
});
const ia = ['iA'], both = ['iA', 'iB'], A = ['A'], B = ['B'];
const cases = {
  normal: expected(ia, A, A, ia, ok),
  background: expected(ia, A, A, ia, ok),
  blind: expected(['iB'], B, A, ia, ok),
  ended: expected(ia, [], [], ia, ok),
  newer: expected([], [], undefined, [], warning, both),
  otherRun: expected([], [], undefined, [], warning, ia),
  replace: expected(['iB'], B, B, ['iB'], warning),
  both: expected(both, B, B, both, warning),
  noTimerB: expected(ia, B, B, ia, warning),
  timerOnly: expected(['iB', 'iA'], [], [], both, warning),
  beforeRuns: expected(both, B, B, ia, warning),
  absent: expected(ia, B, A, ia, ok),
  visible: expected(both, B, A, ia, ok),
  hidden: expected(both, ['B', 'B'], A, ia, ok),
  late: expected(ia, A, A, ia, 'stop_failed', ['iB']),
};
const verify = async name => assert.deepEqual(await replay(name), cases[name], name);
await verify('normal');
for (const [name, fault, broken] of [
  ['normal', 'disable', expected([], [], undefined, [], 'not_running', ia)],
  ['normal', 'mute', expected(ia, [], A, ia, ok)],
  ['otherRun', 'bypass', cases.noTimerB],
  ['replace', 'ignore', expected(['iB'], B, B, ['iB'], ok)],
]) {
  const actual = await replay(name, fault);
  assert.deepEqual(actual, broken);
  assert.throws(() => assert.deepEqual(actual, cases[name]), assert.AssertionError);
  console.log('caught', fault);
}
for (const name of Object.keys(cases)) await verify(name);
console.log('restored', Object.keys(cases).length);
