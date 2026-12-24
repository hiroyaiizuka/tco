import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';

const noop = () => {};
const iso = time => new Date(time).toISOString();

// Drive a real stop on the same manager that writes the ledger.
export async function stop({ Service, api, manager, a, vaultPath, exit, startB, test, watchSessionTaskEnds, fault }) {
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
  const earlySave = test === 'beforeRetire';
  const beforeClaim = test === 'afterExit' || test === 'afterExitB' || earlySave;
  const inherited = test === 'inherit' || test === 'reserve';
  const watched = [], finishes = [];
  const allowEnd = Promise.withResolvers();
  let reservation, savedB, skipped = 0;
  const adapter = {
    exists: async p => p === key,
    async read(p) {
      assert.equal(p, key);
      return readFileSync(disk, 'utf8');
    },
    async write(p, json) {
      assert.equal(p, key);
      const ids = JSON.parse(json).map(row => row.instanceId);
      if (!ids.length && a.pendingTimerStopRunId !== undefined) {
        claims.push(a.pendingTimerStopRunId);
        if (['deferred', 'reserve'].includes(test) && claims.length === 1) {
          await exit();
          throw new Error('injected first delete failure');
        }
        if (test === 'writeError') throw new Error('injected timer failure');
        if (test === 'natural') await exit();
      }
      if (fault === 'omitRestore' && writes.at(-1)?.length === 0 && ids[0] === instanceId) {
        skipped++;
        return;
      }
      writeFileSync(disk, json);
      writes.push(ids);
      if (inherited && !ids.length) {
        if (test === 'reserve') reservation = manager.reserveTaskStart(path, taskId);
        else a.turns = { runId: 'ai-run-b', startedAt: a.startedAt + 1000, earlierRunIds: [id] };
      }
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
  async function saveHidden(b) {
    await new RunningTasksService(plugin).save([
      { task, instanceId: b.instanceId, startTime: new Date(b.timerStartedAt) },
    ], day, earlySave ? 'upsert' : 'replace-day');
    savedB = await new RunningTasksService(plugin).loadAll();
  }
  const execution = Object.create(TaskExecutionService.prototype);
  const view = Object.assign(Object.create(TaskChuteView.prototype), {
    plugin, taskInstances: [timer], taskExecutionService: execution, runningTasksService: storage,
    invalidateAiStartAttempt: noop, getCurrentDateString: () => day,
    aiTaskObsidianLinkCoordinator: { handleSourceStopped: noop }, aiTaskLinkSync: { partnerOf: noop, afterStopped: noop },
  });
  const watcherView = Object.create(view);
  watcherView.stopTaskTimersForRequest = (taskPath, at) => {
    watched.push([taskPath, at?.getTime()]);
    const pending = allowEnd.promise.then(() => view.stopTaskTimersForRequest(taskPath, at));
    finishes.push(pending);
    return pending;
  };
  plugin.taskChuteViews = { getViews: () => [watcherView] };
  watchSessionTaskEnds(plugin);
  assert.equal(manager.listeners.size, 1);
  execution.host = {
    plugin, getViewDate: () => new Date(0), getCurrentInstance: noop, getInstanceDisplayTitle: () => name,
    removeRunningTaskRecord: params => view.removeRunningTaskRecord(params),
    saveRunningTasksState: () => view.saveRunningTasksState(),
    calculateCrossDayDuration: (start, end) => end.getTime() - start.getTime(),
    sortTaskInstancesByTimeOrder: noop, renderTaskList: noop,
    saveTaskOrders: noop, tv: noop,
    executionLogService: { async saveTaskLog(inst, seconds, options) {
      assert.equal(inst.state, 'done');
      assert.equal(options?.strict, beforeClaim ? undefined : true);
      if (test === 'logError') throw new Error('injected log failure');
      logs.push([inst.instanceId, inst.startTime.getTime(), inst.stopTime.getTime(), seconds]);
      if (test === 'duringLog' || test === 'afterExitB') {
        if (!beforeClaim) await exit();
        await saveHidden(startB());
      }
    } },
  };
  async function settleWatch() {
    // This adapter resolves reads via microtasks. Drain them before counting
    // callbacks, including when a claim suppresses the watch entirely.
    await setImmediate();
    allowEnd.resolve();
    await Promise.all(finishes);
  }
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
      if (params.op === 'ai-status' && beforeClaim) {
        await exit();
        if (earlySave) {
          // The shortest replaceDay trace saves a timer before the next AI
          // is registered. Both rows must exist until the watcher retires A.
          await saveHidden({ instanceId: 'iB', timerStartedAt: a.cliEndedAt + 900 });
          await settleWatch();
        }
      }
      if (params.op === 'stop-run-timer' && test === 'badReply') reply.timers[0].startedAt = iso(timerStartedAt + 1);
    },
  };
  const service = new Service(vault, plugin.pathManager, null, dispatch);
  let result;
  try {
    const answer = await service.stop({ runId: id, timer: true });
    assert.deepEqual([answer.op, answer.runId, answer.warnings], ['stop-timer', id, undefined]);
    if (earlySave && answer.alreadyStopped) {
      assert.deepEqual([answer.reason, answer.timers], ['not_running', []]);
      result = answer.reason;
    } else {
      assert.equal(answer.alreadyStopped, false);
      assert.equal(answer.timers[0].startedAt, iso(timerStartedAt));
      result = 'ok';
    }
  } catch (error) {
    if (!error.details?.reason) throw error;
    result = error.details.reason;
    assert.equal(error.code, result === 'internal_error' ? 'internal_error' : 'conflict');
  }
  if (!earlySave) await settleWatch();
  const left = (await new RunningTasksService(plugin).loadAll()).map(row => [row.instanceId, row.startTime]);
  console.log(JSON.stringify({ test, fault, calls, claims, writes, logs, left, result, watched, savedB,
    turn: a.turns?.runId, reserved: reservation?.taskPath, skipped, ended: a.cliEndedAt, stopTime: timer.stopTime?.getTime() }));
  assert.deepEqual(calls, [{ op: 'ai-status' }, {
    op: 'stop-run-timer', taskId, runId: id, instanceId, timerStartedAt: iso(timerStartedAt),
  }]);
  const expected = {
    writeError: 'internal_error', logError: 'internal_error', deferred: 'internal_error', noHandle: 'stop_failed',
    afterExit: 'run_replaced', afterExitB: 'run_replaced', duringLog: 'run_replaced', badReply: 'run_replaced',
    inherit: 'run_replaced', reserve: 'internal_error', beforeRetire: 'run_replaced',
  };
  const retained = test === 'writeError' || inherited;
  assert.deepEqual(watched, beforeClaim ? [[path, a.cliEndedAt]] : []);
  assert.deepEqual(claims, beforeClaim ? [] : ['deferred', 'reserve'].includes(test) ? [id, id] : [id]);
  assert.equal(a.pendingTimerStopRunId, undefined);
  const end = timer.stopTime?.getTime();
  assert.deepEqual(logs, retained || test === 'logError' ? [] :
    [[instanceId, timerStartedAt, end, Math.floor((end - timerStartedAt) / 1000)]]);
  assert.equal(timer.state, retained ? 'running' : 'done');
  if (beforeClaim || ['natural', 'deferred'].includes(test)) assert.equal(timer.stopTime.getTime(), a.cliEndedAt);
  const b = earlySave ? { instanceId: 'iB', timerStartedAt: a.cliEndedAt + 900 } : manager.getRun('ai-run-b');
  if (b) {
    const rows = [[b.instanceId, iso(b.timerStartedAt), day]];
    if (earlySave) rows.unshift([instanceId, iso(timerStartedAt), day]);
    assert.deepEqual(savedB.map(row => [row.instanceId, row.startTime, row.date]), rows);
  }
  if (test === 'reserve') {
    assert.equal(reservation.taskPath, path);
    assert.equal(manager.preparedStartReservations.get(path), reservation);
  }
  if (test === 'inherit') assert.equal(a.turns.runId, 'ai-run-b');
  const verify = () => assert.deepEqual(left, b ? [[b.instanceId, iso(b.timerStartedAt)]] : retained ? [[instanceId, iso(timerStartedAt)]] : [], test);
  if (fault === 'omitRestore') {
    assert.equal(result, expected[test]);
    assert.equal(skipped, 1);
    assert.deepEqual(left, []);
    assert.throws(verify, assert.AssertionError);
    console.log('caught', fault, test);
  } else return () => {
    verify();
    assert.equal(result, expected[test] ?? 'ok');
  };
}
