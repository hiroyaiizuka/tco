import { appendFileSync } from 'node:fs';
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

  async function interrupt(where: 'before' | 'after' | 'again') {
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
    const result = await stop();
    spy.mockRestore();
    expect(result).toMatchObject({ exitCode: 1, body: { success: false, code: where === 'before' ? 'io_error' : 'conflict' } });
    expect(conflicts).toBe(where === 'before' ? 0 : TRIES);
    expect(await active()).toContainEqual(expect.objectContaining({ taskId: TASK, instanceId: id, startTime: START.toISOString() }));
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

  it('copies the same text for another instance started at the same instant', async () => {
    const duplicate = await box.duplicate(TASK, START);
    const second = duplicate.body.instanceId as string;
    expect(second).toEqual(expect.any(String));
    expect(second).not.toBe(id);
    expect((await box.start(TASK, START, DAY, second)).body).toMatchObject({ success: true, instanceId: second });
    await interrupt('after');
    expect((await stop(second)).body.success).toBe(true);
    expect(await copies()).toHaveLength(2);
    expect((await stop()).body.success).toBe(true);
    expect(await active()).toEqual([]);
    expect(await logs()).toHaveLength(2);
    expect(await logs()).toEqual(expect.arrayContaining([entry(id), entry(second)]));
    expect(await copies()).toHaveLength(2);
  });
});
