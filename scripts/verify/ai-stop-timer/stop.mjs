import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const noop = () => {};
const iso = time => new Date(time).toISOString();

// Drive a real stop on the same manager that writes the ledger.
export async function stop({ Service, api, manager, a, vaultPath, exit, startB, test }) {
  const { TFile, AiRequestHandler, createAiRequestHost, TaskChuteView, TaskExecutionService, RunningTasksService } = api;
  const { taskPath: path, taskName: name, taskId, timerStartedAt, instanceId, id } = a;
  const task = { taskId, path, name, isAiTask: true };
  const timer = { task, state: 'running', instanceId, startTime: new Date(timerStartedAt) };
  const day = iso(timerStartedAt).slice(0, 10);
  const note = Object.assign(new TFile(), { path, basename: name, extension: 'md' });
  const file = new TFile();
  const key = 'Log/running-task.json';
  const disk = join(vaultPath, 'running-task.json');
  const claims = [], logs = [], writes = [], calls = [];
  const adapter = {
    exists: async p => p === key,
    async read(p) {
      assert.equal(p, key);
      return readFileSync(disk, 'utf8');
    },
    async write(p, json) {
      assert.equal(p, key);
      const ids = JSON.parse(json).map(row => row.instanceId);
      if (!ids.length) {
        claims.push(a.pendingTimerStopRunId);
        if (test === 'deferred' && claims.length === 1) {
          await exit();
          throw new Error('injected first delete failure');
        }
        if (test === 'writeError') throw new Error('injected timer failure');
        if (test === 'natural') await exit();
      }
      writeFileSync(disk, json);
      writes.push(ids);
    },
  };
  const app = {
    metadataCache: { getFileCache: entry => entry === note ? { frontmatter: { taskId, ai_task: true } } : null },
    vault: {
      adapter, getRoot: () => ({ path: '/', children: [note] }),
      getAbstractFileByPath: p => p === path ? note : p === key ? file : null,
      read: entry => adapter.read(entry === file ? key : ''),
    },
  };
  manager.deps.app = app;
  const plugin = { app, aiTaskManager: manager, pathManager: { getTaskFolderPath: () => '/', getLogDataPath: () => 'Log' } };
  const storage = new RunningTasksService(plugin);
  writeFileSync(disk, '[]');
  await storage.save([timer], day);
  const execution = Object.create(TaskExecutionService.prototype);
  const view = Object.assign(Object.create(TaskChuteView.prototype), {
    plugin, taskInstances: [timer], taskExecutionService: execution, runningTasksService: storage,
    invalidateAiStartAttempt: noop, getCurrentDateString: () => day,
    aiTaskObsidianLinkCoordinator: { handleSourceStopped: noop }, aiTaskLinkSync: { partnerOf: noop, afterStopped: noop },
  });
  execution.host = {
    plugin, getViewDate: () => new Date(0), getCurrentInstance: noop, getInstanceDisplayTitle: () => name,
    calculateCrossDayDuration: () => 60000, sortTaskInstancesByTimeOrder: noop, renderTaskList: noop,
    saveTaskOrders: noop, tv: noop,
    executionLogService: { async saveTaskLog(inst, seconds, options) {
      assert.equal(inst.state, 'done');
      assert.equal(options.strict, true);
      if (test === 'logError') throw new Error('injected log failure');
      logs.push([inst.instanceId, inst.startTime.getTime()]);
      if (test === 'duringLog') {
        await exit();
        const b = startB();
        await new RunningTasksService(plugin).save([
          { task, instanceId: b.instanceId, startTime: new Date(b.timerStartedAt) },
        ], day);
      }
    } },
  };
  const host = createAiRequestHost(plugin, { getViews: () => [view] });
  host.unavailableReason = () => null;
  host.taskAtPath = () => task;
  const handler = new AiRequestHandler(host);
  let reply;
  const vault = {
    getVaultName: () => 'fixture', fileExists: () => !!reply,
    readFile: () => JSON.stringify(reply), deleteFile: () => { reply = undefined; },
  };
  const dispatch = {
    nextRequestId: () => 'req-' + calls.length,
    async dispatch(uri) {
      const { vault, requestId, ...params } = Object.fromEntries(new URL(uri).searchParams);
      assert.equal(vault, 'fixture');
      calls.push(params);
      reply = await handler.handle({ requestId, ...params });
      if (params.op === 'ai-status' && test === 'afterExit') await exit();
      if (params.op === 'stop-run-timer' && test === 'badReply') reply.timers[0].startedAt = iso(timerStartedAt + 1);
    },
  };
  const service = new Service(vault, plugin.pathManager, null, dispatch);
  let result;
  try {
    const answer = await service.stop({ runId: id, timer: true });
    assert.deepEqual([answer.op, answer.runId, answer.alreadyStopped, answer.warnings], ['stop-timer', id, false, undefined]);
    assert.equal(answer.timers[0].startedAt, iso(timerStartedAt));
    result = 'ok';
  } catch (error) {
    if (!error.details?.reason) throw error;
    result = error.details.reason;
    assert.equal(error.code, result === 'internal_error' ? 'internal_error' : 'conflict');
  }
  const left = (await new RunningTasksService(plugin).loadAll()).map(row => [row.instanceId, row.startTime]);
  console.log(JSON.stringify({ test, calls, claims, writes, logs, left, result }));
  assert.deepEqual(calls, [{ op: 'ai-status' }, {
    op: 'stop-run-timer', taskId, runId: id, instanceId, timerStartedAt: iso(timerStartedAt),
  }]);
  const expected = {
    writeError: 'internal_error', logError: 'internal_error', deferred: 'internal_error', noHandle: 'stop_failed',
    afterExit: 'run_replaced', duringLog: 'run_replaced', badReply: 'run_replaced',
  };
  assert.equal(result, expected[test] ?? 'ok');
  const retained = ['writeError', 'afterExit'].includes(test);
  assert.deepEqual(claims, test === 'afterExit' ? [] : test === 'deferred' ? [id, id] : [id]);
  assert.equal(a.pendingTimerStopRunId, undefined);
  assert.deepEqual(logs, retained || test === 'logError' ? [] : [[instanceId, timerStartedAt]]);
  assert.equal(timer.state, retained ? 'running' : 'done');
  if (['natural', 'deferred'].includes(test)) assert.equal(timer.stopTime.getTime(), a.cliEndedAt);
  const b = manager.getRun('ai-run-b');
  assert.deepEqual(left, b ? [[b.instanceId, iso(b.timerStartedAt)]] : retained ? [[instanceId, iso(timerStartedAt)]] : []);
}
