import { chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { doctorCommand } from '../../src/commands/doctor';
import { RunningTaskService } from '../../src/services/RunningTaskService';
import { VaultService } from '../../src/services/VaultService';
import type { RunningTaskRecord } from '../../src/types';
import { itWithPosixPermissions } from '../permissions';
import { at, ExecutionSandbox, LOG } from './execution-sandbox';

const DAY = '2026-02-26';
const NEXT = '2026-02-27';
const START = at(DAY, '09:00:00');
const NOW = at(DAY, '09:30:00');
const TASK = 'tc-task-daily-001';
const NOTE = 'TaskChute/Task/daily-task.md';
const PROJECT = 'TaskChute/Projects/First.md';
const ORIGINAL = '# First\n\n## ログ\n\n## 手書き\nbefore\nmemo\nafter\n';
const TIMERS = `${LOG}/running-task.json`;
const SNAPSHOT = `${LOG}/2026-02-tasks.json`;
const DEVICE = 'tc-dev-tco-fixed';
const INBOX = `${LOG}/inbox/${DEVICE}/2026-02.jsonl`;
const PATH_ID = `${NOTE}_${DAY}_base`;

describe('stop after an interrupted write', () => {
  const box = new ExecutionSandbox();
  const originalVault = process.env.TCO_VAULT_PATH;
  beforeEach(async () => {
    await box.setUp();
    process.env.TCO_VAULT_PATH = box.vault;
    await box.writeJson('.obsidian/plugins/taskchute-plus/manifest.json', { id: 'taskchute-plus', version: '3.0.9' });
    await doctorCommand({ json: true, vault: box.vault }, NOW);
    const report = JSON.parse(jest.mocked(console.log).mock.calls.at(-1)?.[0] as string) as { checks: { ok: boolean }[] };
    expect(report).toMatchObject({ success: true, vault: { path: box.vault, configPath: join(box.home, '.tcorc') } });
    expect(report.checks.filter(check => !check.ok)).toEqual([]);
    await box.writeTcorc({ deviceId: DEVICE, vaultPath: box.vault });
    await box.write(PROJECT, ORIGINAL);
    await box.write(NOTE, (await box.readText(NOTE)).replace('tags:', 'project: "[[First]]"\ntags:'));
  });
  afterEach(async () => {
    if (originalVault === undefined) delete process.env.TCO_VAULT_PATH;
    else process.env.TCO_VAULT_PATH = originalVault;
    await box.tearDown();
  });

  async function start(kind: string) {
    const duplicate = kind === 'duplicate' ? (await box.duplicate(TASK, START)).body.instanceId as string : undefined;
    if (kind === 'duplicate') expect(duplicate).toContain('_dup-');
    const result = await box.start(TASK, START, DAY, duplicate);
    expect(result.body).toMatchObject({ success: true, alreadyRunning: false });
    if (kind !== 'path') return result.body.instanceId as string;
    const [timer] = await box.readJson<object[]>(TIMERS);
    await box.writeJson(TIMERS, [{ ...timer, instanceId: PATH_ID }]);
    return PATH_ID;
  }
  const stop = (id: string, date = DAY) => box.stop(TASK, NOW, date, { comment: 'memo' }, id);
  async function succeeds(id: string, result: Awaited<ReturnType<typeof stop>>, date = DAY) {
    expect(result).toMatchObject({ exitCode: undefined, body: { success: true, instanceId: id } });
    expect(await box.readJson(TIMERS)).toEqual([]);
    expect((await box.log(DAY, NOW)).body.executions).toMatchObject([
      { taskId: TASK, instanceId: id, startTime: '09:00:00', executionComment: 'memo' },
    ]);
    const project = await box.readText(PROJECT);
    expect(project.match(/- ✓ memo/gu)).toHaveLength(1);
    expect(project).toContain('before\nmemo\nafter\n');
    const done = await box.files();
    expect((await stop(id, date)).exitCode).toBe(1);
    expect(await box.files()).toEqual(done);
  }

  it.each(['path', 'duplicate', 'ordinary'])('retries the same %s timer after a cut inbox line', async kind => {
    const id = await start(kind);
    const timers = await box.readText(TIMERS);
    const append = VaultService.prototype.appendFile;
    jest.spyOn(VaultService.prototype, 'appendFile').mockImplementationOnce(async function (this: VaultService, path: string, line: string) {
      await append.call(this, path, line.slice(0, -10));
      throw Object.assign(new Error('interrupted'), { code: 'EIO' });
    });
    expect((await stop(id)).exitCode).toBe(1);
    const cut = await box.readText(INBOX);
    expect(cut).toContain(id);
    expect(await box.readText(TIMERS)).toBe(timers);
    expect(await box.readText(PROJECT)).toBe(ORIGINAL);
    expect(box.exists(SNAPSHOT)).toBe(false);
    await succeeds(id, await stop(id));
    expect((await box.readText(INBOX)).startsWith(cut + '\n')).toBe(true);
  });

  it.each(['before a cut tail', 'completed on reread', 'beside a verified duplicate'])('protects a different task in a line %s', async when => {
    const id = await start(when === 'beside a verified duplicate' ? 'duplicate' : 'path');
    const payload = { taskId: 'tc-task-other', instanceId: id, startTime: '07:00:00', stopTime: '07:30:00', executionComment: 'keep' };
    const line = JSON.stringify({ op: 'upsert', dateKey: DAY, payload });
    await box.write(INBOX, when === 'before a cut tail' ? line + '\n{"cut":' : line);
    if (when === 'completed on reread') {
      const read = VaultService.prototype.readFile;
      let first = true;
      jest.spyOn(VaultService.prototype, 'readFile').mockImplementation(async function (this: VaultService, path: string) {
        if (path !== INBOX || !first) return read.call(this, path);
        first = false;
        return line.slice(0, -10);
      });
    }
    const before = await box.files();
    expect(await stop(id)).toMatchObject({ exitCode: 1, body: { code: 'conflict' } });
    expect(await box.files()).toEqual(before);
  });

  async function moveRunningTask() {
    const id = await start('ordinary');
    expect(id).toBe(`${TASK}::${DAY}`);
    const [timer] = await box.readJson<RunningTaskRecord[]>(TIMERS);
    expect(timer).toMatchObject({ date: DAY, taskId: TASK, instanceId: id, taskPath: NOTE, startTime: START.toISOString() });
    // TaskChute e980e095 moves a running ordinary row by changing only these two dates.
    const moved = { ...timer, date: NEXT, instanceId: id };
    await box.writeJson(TIMERS, [moved]);
    await box.write(NOTE, (await box.readText(NOTE)).replace(DAY, NEXT));
    return moved;
  }

  itWithPosixPermissions.each([
    'readable', 'unreadable', 'retry', 'snapshot collision', 'inbox collision', 'unknown owner collision', 'other start collision',
  ])('stops a moved ordinary timer: %s', async kind => {
    const { instanceId: id } = await moveRunningTask();
    const taskId = kind === 'unknown owner collision' ? undefined : kind === 'other start collision' ? TASK : 'tc-task-other';
    const startTime = kind === 'other start collision' ? '07:00:00' : '09:00:00';
    const other = { taskId, instanceId: id, startTime, stopTime: '09:15:00', executionComment: 'keep' };
    await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: kind === 'snapshot collision' ? [other] : [] } });
    const unreadable = kind !== 'readable' && kind !== 'snapshot collision';
    if (unreadable && kind.endsWith('collision')) await box.write(INBOX, JSON.stringify({ op: 'upsert', dateKey: DAY, payload: other }) + '\n');
    const before = await box.files();
    if (unreadable) await chmod(box.path(SNAPSHOT), 0o000);
    let result;
    try {
      if (kind === 'retry') {
        jest.spyOn(RunningTaskService.prototype, 'removeRecords').mockRejectedValueOnce(new Error('interrupted'));
        expect((await box.stop(TASK, NOW, NEXT, { comment: 'memo' })).exitCode).toBe(1);
        expect(await box.readText(TIMERS)).toEqual(before.get(`vault/${TIMERS}`)?.content);
        expect(await box.readText(INBOX)).toContain(id);
        expect(await box.readText(PROJECT)).toContain('- ✓ memo');
      }
      result = await box.stop(TASK, NOW, NEXT, { comment: 'memo' });
    } finally {
      if (unreadable) await chmod(box.path(SNAPSHOT), 0o644);
    }
    const after = await box.files();
    if (kind.endsWith('collision')) {
      expect(result).toMatchObject({ exitCode: 1, body: { code: 'conflict' } });
      expect(after).toEqual(before);
      return;
    }
    for (const path of [NOTE, SNAPSHOT]) expect(after.get(`vault/${path}`)).toEqual(before.get(`vault/${path}`));
    await succeeds(id, result, NEXT);
  });

  itWithPosixPermissions.each([
    ['path', PATH_ID],
    ['other id', `tc-task-other::${DAY}`],
    ['invalid date', `${TASK}::2026-02-30`],
    ['different start day', `${TASK}::2026-02-25`],
    ['missing owner', `${TASK}::${DAY}`],
    ['second timer', `${TASK}::${DAY}`],
  ])('retains an unverified moved ordinary timer: %s', async (kind, id) => {
    const moved = await moveRunningTask();
    const timer = { ...moved, instanceId: id, taskId: kind === 'missing owner' ? undefined : TASK };
    await box.writeJson(TIMERS, kind === 'second timer' ? [timer, { ...timer, date: DAY, startTime: at(DAY, '08:00:00').toISOString() }] : [timer]);
    await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: [] } });
    const before = await box.files();
    await chmod(box.path(SNAPSHOT), 0o000);
    try {
      expect((await stop(id, NEXT)).exitCode).toBe(1);
    } finally {
      await chmod(box.path(SNAPSHOT), 0o644);
    }
    expect(await box.files()).toEqual(before);
  });

  itWithPosixPermissions.each(['readable', 'unreadable', 'conflicting'])('stops a duplicate moved to another day with a %s snapshot', async kind => {
    const issued = '2026-02-25';
    const created = at(issued, '11:00:00');
    await box.write(NOTE, (await box.readText(NOTE)).replace(DAY, issued));
    const duplicate = await box.duplicate(TASK, created);
    expect(duplicate.body.success).toBe(true);
    const id = duplicate.body.instanceId as string;
    expect(id).toContain(`${TASK}_${issued}_dup-`);
    expect((await box.move(TASK, issued, DAY, created)).body.success).toBe(true);
    expect((await box.start(TASK, START, DAY, id)).body).toMatchObject({ success: true, instanceId: id, date: DAY });
    expect(await box.readJson(`${LOG}/2026-02-state.json`)).toMatchObject({ days: {
      [issued]: { duplicatedInstances: [] },
      [DAY]: { duplicatedInstances: [{ instanceId: id, originalTaskId: TASK, createdMillis: created.getTime() }] },
    } });
    const other = { taskId: 'tc-task-other', instanceId: id, startTime: '07:00:00', stopTime: '07:30:00', executionComment: 'keep' };
    await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: kind === 'conflicting' ? [other] : [] } });
    const before = await box.files();
    if (kind === 'unreadable') await chmod(box.path(SNAPSHOT), 0o000);
    let result;
    try {
      result = await stop(id);
    } finally {
      if (kind === 'unreadable') await chmod(box.path(SNAPSHOT), 0o644);
    }
    if (kind === 'conflicting') {
      expect(result).toMatchObject({ exitCode: 1, body: { code: 'conflict' } });
      expect(await box.files()).toEqual(before);
      return;
    }
    expect((await box.files()).get(`vault/${SNAPSHOT}`)).toEqual(before.get(`vault/${SNAPSHOT}`));
    await succeeds(id, result);
  });

  itWithPosixPermissions.each(['ordinary', 'duplicate', 'lookalike', 'invalid date', 'wrong owner'])('checks ownership of the %s timer when the snapshot is unreadable', async kind => {
    let id = await start(kind === 'ordinary' ? kind : 'duplicate');
    const unverified = kind !== 'ordinary' && kind !== 'duplicate';
    if (unverified) {
      const state = `${LOG}/2026-02-state.json`;
      const original = await box.readText(state);
      if (kind !== 'wrong owner') {
        const changed = kind === 'invalid date' ? id.replace(DAY, '2026-02-30') : id + '-another';
        await box.write(state, original.replaceAll(id, changed));
        await box.write(TIMERS, (await box.readText(TIMERS)).replace(id, changed));
        id = changed;
      } else {
        const changed = original.replace(/("originalTaskId"\s*:\s*")[^"]+"/u, '$1tc-task-another"');
        expect(changed).not.toBe(original);
        await box.write(state, changed);
      }
    }
    await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: [] } });
    const before = await box.files();
    await chmod(box.path(SNAPSHOT), 0o000);
    let result;
    try {
      result = await stop(id);
    } finally {
      await chmod(box.path(SNAPSHOT), 0o644);
    }
    if (unverified) {
      expect(result).toMatchObject({ exitCode: 1, body: { code: 'io_error' } });
      expect(await box.files()).toEqual(before);
      return;
    }
    expect((await box.files()).get(`vault/${SNAPSHOT}`)).toEqual(before.get(`vault/${SNAPSHOT}`));
    await succeeds(id, result);
  });

  itWithPosixPermissions.each([false, true])('retains a path timer until the snapshot can rule out a collision (collision %s)', async collision => {
    const id = await start('path');
    const other = { taskId: 'tc-task-other', instanceId: id, startTime: '07:00:00', stopTime: '07:30:00', executionComment: 'keep' };
    await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: collision ? [other] : [] } });
    const before = await box.files();
    await chmod(box.path(SNAPSHOT), 0o000);
    try {
      expect(await stop(id)).toMatchObject({ exitCode: 1, body: { code: 'io_error' } });
    } finally {
      await chmod(box.path(SNAPSHOT), 0o644);
    }
    expect(await box.files()).toEqual(before);
    if (collision) {
      expect(await stop(id)).toMatchObject({ exitCode: 1, body: { code: 'conflict' } });
      expect(await box.files()).toEqual(before);
    } else {
      await succeeds(id, await stop(id));
    }
  });
});
