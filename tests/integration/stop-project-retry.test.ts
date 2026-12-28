import { appendFileSync, readdirSync } from 'node:fs';
import { createServices } from '../../src/cli';
import { TRIES } from '../../src/services/RunningTaskService';
import { VaultService, type VaultFileSnapshot } from '../../src/services/VaultService';
import { WritePlan } from '../../src/utils/writePlan';
import { at, ExecutionSandbox, LOG } from './execution-sandbox';

const DAY = '2026-02-26';
const TASK = 'tc-task-work';
const PROJECT = 'TaskChute/Projects/Record.md';
const TIMERS = `${LOG}/running-task.json`;
const TEXT = '確認済み';
const START = at(DAY, '09:00:00');
const STOP = at(DAY, '09:30:00');

describe('retrying stop with a project comment', () => {
  const box = new ExecutionSandbox();
  let id: string;

  beforeEach(async () => {
    await box.setUp();
    await box.write(PROJECT, '# Record\n\n## ログ\n\n## 手書き\n');
    await box.write('TaskChute/Task/Work.md', [
      '---', `taskId: ${TASK}`, `target_date: "${DAY}"`, 'project: "[[Record]]"', 'tags: [task]', '---', '# Work',
    ].join('\n'));
    const started = await box.start(TASK, START);
    expect(started.body).toMatchObject({ success: true, instanceId: expect.any(String) });
    id = started.body.instanceId as string;
  });
  afterEach(() => box.tearDown());

  const stop = (instance = id, comment = TEXT) => box.stop(TASK, STOP, DAY, { comment }, instance);
  const active = async () => (await box.services()).runningTaskService.listAll();
  const logs = async () => (await box.log(DAY, STOP)).body.executions;
  const entry = (instanceId: string) => expect.objectContaining({ taskId: TASK, instanceId, startTime: '09:00:00', executionComment: TEXT });
  const copies = async () => (await box.readText(PROJECT)).split('\n').filter(line => line.trim() === `- ✓ ${TEXT}`);
  const receipts = () => readdirSync(box.path(LOG)).filter(name => name.startsWith('.tco-stop-')).map(name => `${LOG}/${name}`);

  async function interrupt(where: 'before' | 'after' | 'again', instance: string | null = id) {
    const instanceId = instance ?? undefined;
    const write = VaultService.prototype.writeFileIfUnchanged;
    let copied = false;
    let conflicts = 0;
    const spy = jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged').mockImplementation(async function (
      this: VaultService, path: string, content: string, expected: VaultFileSnapshot | null,
    ) {
      if (path === PROJECT && where === 'before') throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      if (path === TIMERS && (copied || where === 'again')) {
        appendFileSync(box.path(TIMERS), ' ');
        conflicts++;
      }
      const result = await write.call(this, path, content, expected);
      if (path === PROJECT) copied = true;
      return result;
    });
    const result = await box.stop(TASK, STOP, DAY, { comment: TEXT }, instanceId);
    spy.mockRestore();
    expect(result).toMatchObject({ exitCode: 1, body: { success: false, code: where === 'before' ? 'io_error' : 'conflict' } });
    expect(conflicts).toBe(where === 'before' ? 0 : TRIES);
    const timer = (await active()).find(row => row.taskId === TASK && row.instanceId === instanceId);
    expect(timer?.startTime).toBe(START.toISOString());
  }

  it.each(['before', 'after'] as const)('leaves one copy and one execution after failure %s the copy', async where => {
    await interrupt(where);
    expect(await logs()).toEqual([entry(id)]);
    expect(await copies()).toHaveLength(where === 'before' ? 0 : 1);

    expect((await stop()).body).toMatchObject({ success: true, instanceId: id });
    expect(await active()).toEqual([]);
    expect(await logs()).toEqual([entry(id)]);
    expect(await copies()).toHaveLength(1);
  });

  it('preserves a handwritten line and another timer across repeated conflicts and a dry run', async () => {
    await interrupt('after');
    appendFileSync(box.path(PROJECT), `before\n${TEXT}\nafter\n`);
    const note = await box.readText(PROJECT);
    const other = await box.start('tc-task-daily-001', START);
    expect(other.body.success).toBe(true);
    await interrupt('again');
    expect(await box.readText(PROJECT)).toBe(note);

    const before = await box.files();
    const plan = new WritePlan(true);
    const services = await createServices(box.vault, plan);
    await services.taskExecutionService.stop(TASK, DAY, STOP, { executionComment: TEXT }, id);
    expect(await box.files()).toEqual(before);
    expect(plan.writes.map(w => w.path)).not.toContain(box.path(PROJECT));
    expect((await stop()).body.success).toBe(true);
    expect(await box.readText(PROJECT)).toBe(note);
    expect(await logs()).toEqual([entry(id)]);
    expect(await active()).toEqual([expect.objectContaining({ instanceId: other.body.instanceId })]);
  });

  async function startSecond() {
    const duplicate = await box.duplicate(TASK, START);
    const second = duplicate.body.instanceId as string;
    expect(second).toEqual(expect.any(String));
    expect(second).not.toBe(id);
    expect((await box.start(TASK, START, DAY, second)).body).toMatchObject({ success: true, instanceId: second });
    return second;
  }

  it('copies the same text for another instance started at the same instant', async () => {
    const second = await startSecond();
    await interrupt('after');
    expect((await stop(second)).body.success).toBe(true);
    expect(await copies()).toHaveLength(2);
    expect((await stop()).body.success).toBe(true);
    expect(await active()).toEqual([]);
    expect(await logs()).toHaveLength(2);
    expect(await logs()).toEqual(expect.arrayContaining([entry(id), entry(second)]));
    expect(await copies()).toHaveLength(2);
  });

  // Suspend without throwing. A thrown error would let stop undo its receipt.
  async function suspendBeforeCopy(when: 'entry' | 'prepared') {
    let reached: () => void;
    const suspended = new Promise<void>(resolve => {
      reached = resolve;
    });
    const pause = () => {
      reached();
      return new Promise<never>(() => {});
    };
    const write = VaultService.prototype.writeFileIfUnchanged;
    const read = VaultService.prototype.readRetryFile;
    const spy = when === 'entry'
      ? jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged').mockImplementation(function (
          this: VaultService, path: string, content: string, expected: VaultFileSnapshot | null,
        ) {
          return path === PROJECT ? pause() : write.call(this, path, content, expected);
        })
      : jest.spyOn(VaultService.prototype, 'readRetryFile').mockImplementation(async function (this: VaultService, path: string) {
          const receipt = await read.call(this, path);
          return receipt ? pause() : null;
        });
    expect(await Promise.race([suspended, stop()])).toBeUndefined();
    spy.mockRestore();
  }

  it.each(['interruption', 'EIO'])('copies both instances when the first resumes after %s before writing', async failure => {
    const second = await startSecond();
    if (failure === 'interruption') await suspendBeforeCopy('entry');
    else {
      const read = VaultService.prototype.readRetryFile;
      const spy = jest.spyOn(VaultService.prototype, 'readRetryFile').mockImplementation(async function (this: VaultService, path: string) {
        if (box.exists(path)) throw Object.assign(new Error('receipt read failed'), { code: 'EIO' });
        return read.call(this, path);
      });
      expect(await stop()).toMatchObject({ exitCode: 1, body: { code: 'io_error', error: expect.stringMatching(/^receipt read failed\. .*tco did not stop its timer/u) } });
      spy.mockRestore();
    }
    expect(await logs()).toEqual([entry(id)]);
    expect(await copies()).toHaveLength(0);
    expect((await active()).map(timer => timer.instanceId).sort()).toEqual([id, second].sort());
    expect((await stop(second)).body).toMatchObject({ success: true, instanceId: second });
    expect(await copies()).toHaveLength(1);
    expect(await active()).toEqual([expect.objectContaining({ instanceId: id })]);
    expect((await stop()).body).toMatchObject({ success: true, instanceId: id });
    expect(await active()).toEqual([]);
    expect(receipts()).toEqual([]);
    expect(await logs()).toHaveLength(2);
    expect(await logs()).toEqual(expect.arrayContaining([entry(id), entry(second)]));
    expect(await copies()).toHaveLength(2);
  });

  it('does not confirm a pending replacement when only another instance wrote the expected bytes', async () => {
    const second = await startSecond();
    await suspendBeforeCopy('prepared');
    expect(await copies()).toHaveLength(0);
    expect(receipts()).toHaveLength(1);
    expect((await stop(second)).body).toMatchObject({ success: true, instanceId: second });
    expect(await copies()).toHaveLength(1);
    const note = await box.readText(PROJECT);
    expect(await stop()).toMatchObject({
      exitCode: 1, body: { code: 'conflict', error: expect.stringContaining('Cannot tell whether the previous stop copied') },
    });
    expect(await active()).toEqual([expect.objectContaining({ instanceId: id })]);
    expect(await box.readText(PROJECT)).toBe(note);
    expect(await logs()).toEqual(expect.arrayContaining([entry(id), entry(second)]));
    expect(receipts()).toHaveLength(1);
  });

  it('reports both the month notification and cleanup failures after removing only the requested timer', async () => {
    const second = await startSecond();
    const month = `${LOG}/2026-02-state.json`;
    const denied = (path: string) => Promise.reject(Object.assign(new Error(`EACCES: ${path}`), { code: 'EACCES' }));
    const notify = jest.spyOn(VaultService.prototype, 'appendMonthNotification').mockImplementation(denied);
    const cleanup = jest.spyOn(VaultService.prototype, 'deleteFile').mockImplementation(denied);
    const result = await stop();
    const [receipt] = receipts();
    expect(notify).toHaveBeenCalledWith(month, expect.any(Function));
    expect(cleanup).toHaveBeenCalledWith(receipt);
    expect(result).toMatchObject({ exitCode: 1, body: { code: 'io_error' } });
    expect(await logs()).toEqual([entry(id)]);
    expect(await copies()).toHaveLength(1);
    expect(await active()).toEqual([expect.objectContaining({ instanceId: second })]);
    expect(result.body.error).toContain('The timer is stopped. Do not run stop again.');
    expect(result.body.error).toContain(`EACCES: ${receipt}`);
    expect(result.body.error).toContain(`EACCES: ${month}`);
  });

  it('keeps only digests until the timer is removed, including when the retry changes the text', async () => {
    await interrupt('after');
    expect(receipts()).toHaveLength(1);
    const receipt = await box.readText(receipts()[0]);
    for (const value of [TEXT, PROJECT, TASK, id, START.toISOString()]) expect(receipt).not.toContain(value);
    expect((await stop(id, '修正')).body.success).toBe(true);
    expect(await copies()).toHaveLength(1);
    expect(await box.readText(PROJECT)).toContain('✓ 修正');
    expect(receipts()).toEqual([]);
  });

  it('copies to the new destination even with the same text', async () => {
    await interrupt('after');
    const task = 'TaskChute/Task/Work.md';
    const other = 'TaskChute/Projects/Other.md';
    await box.write(other, '# Other\n');
    await box.write(task, (await box.readText(task)).replace('[[Record]]', '[[Other]]'));
    expect((await stop()).body.success).toBe(true);
    expect(await copies()).toHaveLength(1);
    expect(await box.readText(other)).toContain(`✓ ${TEXT}`);
    expect(receipts()).toEqual([]);
  });

  it('leaves the first receipt alone when the same row starts again at a different instant', async () => {
    await interrupt('after');
    const first = receipts();
    expect(first).toHaveLength(1);
    const [timer] = await active();
    await box.writeJson(TIMERS, [{ ...timer, startTime: new Date(START.getTime() + 1).toISOString() }]);
    expect((await stop()).body.success).toBe(true);
    expect(await copies()).toHaveLength(2);
    expect(receipts()).toEqual(first);
  });

  it('recognizes a legacy timer with no instanceId on retry', async () => {
    const [timer] = await active();
    await box.writeJson(TIMERS, [{ ...timer, instanceId: undefined }]);
    await interrupt('after', null);
    expect((await box.stop(TASK, STOP, DAY, { comment: TEXT })).body.success).toBe(true);
    expect(await copies()).toHaveLength(1);
    expect(await logs()).toEqual([entry(id)]);
    expect(await active()).toEqual([]);
    expect(receipts()).toEqual([]);
  });

  it('refuses a replaced receipt without changing the file, the note or the timer', async () => {
    await interrupt('after');
    const [path] = receipts();
    await box.write(path, 'unrelated');
    expect(await stop()).toMatchObject({ exitCode: 1, body: { code: 'conflict' } });
    expect(await box.readText(path)).toBe('unrelated');
    expect(await copies()).toHaveLength(1);
    expect(await active()).toHaveLength(1);
  });

  it('does not copy when it cannot create the receipt', async () => {
    const create = VaultService.prototype.createFile;
    const spy = jest.spyOn(VaultService.prototype, 'createFile').mockImplementation(async function (
      this: VaultService, path: string, content: string,
    ) {
      if (path.startsWith(`${LOG}/.tco-stop-`)) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      return create.call(this, path, content);
    });
    expect(await stop()).toMatchObject({ exitCode: 1, body: { code: 'io_error' } });
    spy.mockRestore();
    expect(await copies()).toHaveLength(0);
    expect(await active()).toHaveLength(1);
    expect((await stop()).body.success).toBe(true);
    expect(await copies()).toHaveLength(1);
    expect(receipts()).toEqual([]);
  });

  it.each([false, true])('checks the full note if confirming the copy failed and the note changed=%s', async edited => {
    const write = VaultService.prototype.writeFileIfUnchanged;
    const spy = jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged').mockImplementation(async function (
      this: VaultService, path: string, content: string, expected: VaultFileSnapshot | null,
    ) {
      if (path.startsWith(`${LOG}/.tco-stop-`)) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      return write.call(this, path, content, expected);
    });
    expect(await stop()).toMatchObject({ exitCode: 1, body: { code: 'io_error' } });
    spy.mockRestore();
    expect(await copies()).toHaveLength(1);
    expect(await active()).toHaveLength(1);
    if (edited) appendFileSync(box.path(PROJECT), 'manual\n');
    const note = await box.readText(PROJECT);
    const retry = await stop();
    if (edited) expect(retry).toMatchObject({ exitCode: 1, body: { code: 'conflict' } });
    else expect(retry.body.success).toBe(true);
    expect(await box.readText(PROJECT)).toBe(note);
    expect(await active()).toHaveLength(edited ? 1 : 0);
    expect(receipts()).toHaveLength(edited ? 1 : 0);
    expect(await logs()).toEqual([entry(id)]);
  });

  it('reports cleanup failure after stopping and never tells the user to retry', async () => {
    const spy = jest.spyOn(VaultService.prototype, 'deleteFile').mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }));
    expect(await stop()).toMatchObject({ exitCode: 1, body: { code: 'io_error', error: expect.stringContaining('timer is stopped') } });
    spy.mockRestore();
    expect(await active()).toEqual([]);
    expect(await copies()).toHaveLength(1);
    expect(await logs()).toEqual([entry(id)]);
    expect(receipts()).toHaveLength(1);
  });
});
