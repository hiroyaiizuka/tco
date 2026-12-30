import { appendFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { doctorCommand } from '../../src/commands/doctor';
import { VaultService, type VaultFileSnapshot } from '../../src/services/VaultService';
import { itWithPosixPermissions } from '../permissions';
import { at, ExecutionSandbox, LOG, type CommandRun } from './execution-sandbox';

const DAY = '2026-02-26';
const START = at(DAY, '09:00:00');
const NOW = at(DAY, '09:30:00');
const A = 'tc-task-timed-a';
const B = 'tc-task-other-b';
const OLD = 'TaskChute/Task/Original.md';
const MOVED = 'TaskChute/Task/Moved.md';
const OTHER = 'TaskChute/Task/Other.md';
const FIRST = 'TaskChute/Projects/First.md';
const SECOND = 'TaskChute/Projects/Second.md';
const TIMERS = `${LOG}/running-task.json`;
const PROJECT = '# Project\n\n## ログ\n\n## 手書き\nbefore\nmemo\nafter\n';
const note = (id: string, project: string) =>
  `---\ntaskId: ${id}\ntags: [task]\ntarget_date: "${DAY}"\ntitle: ${project} task\nproject: "[[${project}]]"\n---\n`;

describe('comments after a timed note moves', () => {
  const box = new ExecutionSandbox();
  const vaultEnv = process.env.TCO_VAULT_PATH;
  let id: string;
  beforeEach(async () => {
    await box.setUp();
    process.env.TCO_VAULT_PATH = box.vault;
    await box.writeJson('.obsidian/plugins/taskchute-plus/manifest.json', { id: 'taskchute-plus', version: '3.0.9' });
    await doctorCommand({ json: true, vault: box.vault }, NOW);
    const report = JSON.parse(jest.mocked(console.log).mock.calls.at(-1)?.[0] as string) as { checks: { ok: boolean }[] };
    expect(report).toMatchObject({ success: true, vault: { path: box.vault, configPath: join(box.home, '.tcorc') } });
    expect(report.checks.filter(check => !check.ok)).toEqual([]);
    await box.write(FIRST, PROJECT);
    await box.write(SECOND, PROJECT);
    await box.write(OLD, note(A, 'First'));
    const started = await box.start(A, START);
    expect(started.body).toMatchObject({ success: true, instanceId: expect.any(String) });
    id = started.body.instanceId as string;
  });
  afterEach(async () => {
    if (vaultEnv === undefined) delete process.env.TCO_VAULT_PATH;
    else process.env.TCO_VAULT_PATH = vaultEnv;
    await box.tearDown();
  });

  async function move() {
    await box.write(MOVED, await box.readText(OLD));
    await box.remove(OLD);
  }
  const logs = async () => (await box.services()).executionLogService.loadExecutionsForDate(DAY, { strict: true });
  const stop = () => box.stop(A, NOW, DAY, { comment: 'memo' }, id);
  const saved = () => ({ taskId: A, instanceId: id, startTime: '09:00:00', executionComment: 'memo' });
  async function refused(run: () => Promise<CommandRun>) {
    const before = await box.files();
    const result = await run();
    expect({ result, logs: await logs(), project: await box.readText(SECOND) }).toMatchObject({
      result: { exitCode: 1, body: { success: false, code: 'conflict' } },
      logs: [{ taskId: B, startTime: '07:00:00', stopTime: '07:10:00', executionComment: 'keep' }],
      project: PROJECT,
    });
    expect(await box.files()).toEqual(before);
    expect(await run()).toEqual(result);
    expect(await box.files()).toEqual(before);
  }
  async function finishedB(instanceId: string) {
    await move();
    await box.write(OLD, note(B, 'Second'));
    await box.writeJson(`${LOG}/2026-02-tasks.json`, { taskExecutions: { [DAY]: [{
      taskId: B, taskTitle: 'Second task', taskPath: OLD, instanceId,
      startTime: '07:00:00', stopTime: '07:10:00', durationSec: 600, executionComment: 'keep',
    }] } });
  }

  it('review running leaves the finished task at the old path alone', async () => {
    await finishedB(`${B}::${DAY}`);
    await refused(() => box.review('running', NOW, { comment: 'memo' }));
  });

  it('keeps a second task started and stopped by tco at the old path', async () => {
    await move();
    await box.write(OLD, note(B, 'Second'));
    expect((await box.start(B, at(DAY, '09:05:00'))).body).toMatchObject({ success: true, alreadyRunning: false });
    expect((await box.stop(B, at(DAY, '09:10:00'), DAY, { comment: 'keep' })).body.success).toBe(true);
    const before = await box.files();
    expect(await box.review('running', NOW, { comment: 'memo' })).toMatchObject({ exitCode: 1, body: { code: 'conflict' } });
    expect(await box.files()).toEqual(before);
    expect((await stop()).body.success).toBe(true);
    expect(await logs()).toMatchObject([{ taskId: B, executionComment: 'keep' }, saved()]);
    expect(await box.readText(FIRST)).toContain('- ✓ memo');
    expect((await box.files()).get(`vault/${SECOND}`)).toEqual(before.get(`vault/${SECOND}`));
  });

  it('stop preserves another task logged with the same path-based instanceId', async () => {
    id = `${OLD}_${DAY}_base`;
    const [timer] = await box.readJson<object[]>(TIMERS);
    await box.writeJson(TIMERS, [{ ...timer, instanceId: id }]);
    await finishedB(id);
    await refused(stop);
  });

  it('comment refuses an ID-less note at the path of an Obsidian timer', async () => {
    const instance = `${OLD}_${DAY}_base`;
    const [timer] = await box.readJson<object[]>(TIMERS);
    await box.writeJson(TIMERS, [{ ...timer, instanceId: instance }]);
    await move();
    await box.write(OLD, note(B, 'Second').replace(`taskId: ${B}\n`, ''));
    const before = await box.files();
    const result = await box.comment(A, 'memo', NOW, DAY, instance);
    expect({ result, second: await box.readText(SECOND) }).toMatchObject({
      result: { exitCode: 1, body: { code: 'conflict' } }, second: PROJECT,
    });
    expect(await box.files()).toEqual(before);
  });

  it.each(['known', 'lost', 'replaced'])('warns about AI without borrowing another note after the id is %s', async kind => {
    const ai = note(B, 'Second').replace('title: Second task', 'title: Nightly report\nai_task: true');
    await box.write(OTHER, ai);
    expect((await box.start(B, START, DAY, undefined, true)).body.success).toBe(true);
    const before = await box.readJson<object[]>(TIMERS);
    if (kind !== 'known') {
      const current = kind === 'lost' ? ai : note(A, 'First');
      await box.write(OTHER, current.replace(/^taskId: .*\n/mu, ''));
    }
    const result = await box.stop(B, NOW);
    expect(result.body).toMatchObject({
      success: true, title: kind === 'known' ? 'Nightly report' : 'Other',
      warning: expect.stringMatching(kind === 'known' ? /AI run .*is still running/u : /If .*AI .*Obsidian/u) as string,
    });
    expect(await logs()).toMatchObject([{ taskId: B, taskTitle: result.body.title }]);
    expect(await box.readJson(TIMERS)).toEqual([before[0]]);
  });

  it.each(['lost', 'replaced'])('saves only the selected running comment when the id is %s', async kind => {
    const current = note(A, kind === 'lost' ? 'First' : 'Second').replace(`taskId: ${A}\n`, '');
    await box.write(OLD, current);
    const timers = await box.readText(TIMERS);
    const result = await box.comment(A, 'memo', NOW);
    expect({ result, first: await box.readText(FIRST), second: await box.readText(SECOND) }).toMatchObject({
      result: { exitCode: undefined, body: { success: true, instanceId: id, warnings: [expect.objectContaining({
        code: 'project-not-found', path: OLD, message: expect.stringMatching(/saved.*do not run.*taskId/u) as string,
      })] } },
      first: PROJECT, second: PROJECT,
    });
    expect(await box.readJson(`${LOG}/2026-02-state.json`)).toMatchObject({ days: { [DAY]: { comments: [{ text: 'memo', instanceId: id }] } } });
    expect(await box.readText(TIMERS)).toBe(timers);
    expect(await box.readText(OLD)).toBe(current);
  });

  it('refuses an ambiguous comment when two timers have the id of the same row', async () => {
    await box.write(OLD, note(A, 'First').replace(`taskId: ${A}\n`, ''));
    const [timer] = await box.readJson<object[]>(TIMERS);
    await box.writeJson(TIMERS, [timer, { ...timer, taskId: B, startTime: NOW.toISOString() }]);
    const before = await box.files();
    expect(await box.comment(A, 'memo', NOW)).toMatchObject({
      exitCode: 1, body: { code: 'conflict', error: expect.stringContaining('taskId') as string },
    });
    expect(await box.files()).toEqual(before);
  });

  it('stop keeps the timer title and copies only to the moved task', async () => {
    await move();
    await box.write(OLD, note(B, 'Second'));
    const result = await stop();
    expect({ result, logs: await logs(), second: await box.readText(SECOND) }).toMatchObject({
      result: { exitCode: undefined, body: { success: true, title: 'Original' } },
      logs: [{ ...saved(), taskTitle: 'Original' }], second: PROJECT,
    });
    expect(await box.readText(FIRST)).toContain('- ✓ memo');
    expect(await box.readJson(TIMERS)).toEqual([]);
  });

  it.each(['before', 'after'])('retries the moved timer after interruption %s the copy', async when => {
    await move();
    await box.write(OLD, note(B, 'Second'));
    const write = VaultService.prototype.writeFileIfUnchanged;
    let copied = false;
    const spy = jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged').mockImplementation(async function (
      this: VaultService, path: string, content: string, expected: VaultFileSnapshot | null,
    ) {
      if (path === FIRST && when === 'before') throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      if (path === TIMERS && copied) await appendFile(box.path(TIMERS), ' ');
      const result = await write.call(this, path, content, expected);
      if (path === FIRST) copied = true;
      return result;
    });
    const first = await stop();
    spy.mockRestore();
    expect(first).toMatchObject({ exitCode: 1, body: { code: when === 'before' ? 'io_error' : 'conflict' } });
    expect(first.body.error).toMatch(when === 'before'
      ? /saved.*did not stop.*same --comment/u
      : /took no timer out.*in the execution log already/u);
    expect(await logs()).toMatchObject([saved()]);
    expect(await box.readJson(TIMERS)).toMatchObject([{ taskId: A, instanceId: id, startTime: START.toISOString() }]);
    const copies = async () => (await box.readText(FIRST)).split('\n').filter(line => line.trim() === '- ✓ memo');
    expect(await copies()).toHaveLength(when === 'before' ? 0 : 1);
    expect(await box.readText(SECOND)).toBe(PROJECT);

    await appendFile(box.path(FIRST), 'added by hand\n');
    const other = await box.start('tc-task-daily-001', NOW);
    expect(other.body.success).toBe(true);
    expect((await stop()).body).toMatchObject({ success: true, instanceId: id });
    expect(await box.readJson(TIMERS)).toMatchObject([{ instanceId: other.body.instanceId }]);
    expect(await logs()).toMatchObject([saved()]);
    expect(await copies()).toHaveLength(1);
    expect(await box.readText(FIRST)).toContain('before\nmemo\nafter\nadded by hand\n');
    expect(await box.readText(SECOND)).toBe(PROJECT);
  });

  it.each(['stop', 'review'])('%s gives no warning when neither candidate has a project', async command => {
    const unlinked = note(A, 'First').replace('project: "[[First]]"\n', '');
    await box.write(OLD, unlinked);
    if (command === 'review') expect((await box.stop(A, NOW)).body.success).toBe(true);
    await move();
    await box.write(OTHER, unlinked);
    const result = command === 'stop' ? await stop() : await box.review(A, NOW, { comment: 'memo', instance: id });
    expect(result.body.success).toBe(true);
    expect(await logs()).toMatchObject([saved()]);
    expect(result.body.warnings).toBeUndefined();
    expect(await box.readText(FIRST)).toBe(PROJECT);
    expect(await box.readText(SECOND)).toBe(PROJECT);
  });

  it('review warns only when an old comment could need removing', async () => {
    expect((await box.stop(A, NOW)).body.success).toBe(true);
    await move();
    await box.write(OTHER, note(A, 'Second'));
    const clear = () => box.review(A, NOW, { comment: '  ', instance: id });
    const empty = await clear();
    expect(empty.body.success).toBe(true);
    expect(empty.body.warnings).toBeUndefined();
    expect((await box.review(A, NOW, { comment: 'memo', instance: id })).body.success).toBe(true);
    expect((await clear()).body).toMatchObject({ success: true, warnings: [{ code: 'project-not-found' }] });
    expect(await box.readText(FIRST)).toBe(PROJECT);
    expect(await box.readText(SECOND)).toBe(PROJECT);
  });

  itWithPosixPermissions.each(['unreadable', 'broken'])('saves only the timed comment when another task took the old path (third note %s)', async kind => {
    await move();
    await box.write(OLD, note(B, 'Second'));
    expect((await box.start(B, at(DAY, '09:05:00'))).body.success).toBe(true);
    expect((await box.stop(B, at(DAY, '09:10:00'), DAY, { comment: 'keep' })).body.success).toBe(true);
    await box.write(OTHER, kind === 'unreadable' ? '# Other\n' : '---\ntitle: "folder\\\\memo"\nbroken: a: b\n---\n');
    const before = await box.files();
    if (kind === 'unreadable') await chmod(box.path(OTHER), 0o000);
    let result;
    try {
      result = await box.comment(A, 'memo', NOW);
    } finally {
      if (kind === 'unreadable') await chmod(box.path(OTHER), 0o644);
    }
    const state = `${LOG}/2026-02-state.json`;
    expect({ result, state: await box.readJson(state), first: await box.readText(FIRST) }).toMatchObject({
      result: { exitCode: undefined, body: { success: true, taskId: A, instanceId: id, warnings: [expect.objectContaining({
        code: 'project-not-found', path: OLD, message: expect.stringMatching(/saved.*do not run.*copied/u) as string,
      })] } },
      state: { days: { [DAY]: { comments: [{ text: 'memo', instanceId: id }] } } },
      first: PROJECT,
    });
    const after = await box.files();
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(path =>
      before.get(path)?.content !== after.get(path)?.content);
    expect(changed).toEqual([`vault/${state}`]);
    expect(await logs()).toMatchObject([{ taskId: B, startTime: '09:05:00', stopTime: '09:10:00', executionComment: 'keep' }]);
  });

  itWithPosixPermissions('refuses a moved comment when the old path has only a similar name and an invalid id', async () => {
    await move();
    await box.write(OLD, note('invalid', 'First'));
    await box.write(OTHER, '# Other\n');
    const before = await box.files();
    await chmod(box.path(OTHER), 0o000);
    try {
      expect(await box.comment(A, 'memo', NOW)).toMatchObject({ exitCode: 1, body: { code: 'conflict' } });
    } finally {
      await chmod(box.path(OTHER), 0o644);
    }
    expect(await box.files()).toEqual(before);
  });

  itWithPosixPermissions.each(['timer', 'execution', 'unreadable execution', 'timer at old path', 'execution at old path'])('refuses a moved comment sharing a row with another %s beside an unreadable note', async kind => {
    await move();
    const taskPath = kind.endsWith('at old path') ? OLD : OTHER;
    await box.write(taskPath, note(B, 'Second'));
    if (taskPath === OLD) await box.write(OTHER, '# Other\n');
    const snapshot = `${LOG}/2026-02-tasks.json`;
    const [timer] = await box.readJson<object[]>(TIMERS);
    if (kind.startsWith('timer')) {
      await box.writeJson(TIMERS, [timer, { ...timer, taskId: B, startTime: NOW.toISOString() }]);
    } else {
      await box.writeJson(snapshot, { taskExecutions: { [DAY]: [{
        instanceId: id, taskId: B, taskPath, startTime: '07:00:00', stopTime: '07:10:00', executionComment: 'keep',
      }] } });
    }
    const before = await box.files();
    await chmod(box.path(OTHER), 0o000);
    try {
      if (kind === 'unreadable execution') await chmod(box.path(snapshot), 0o000);
      const code = kind === 'unreadable execution' ? 'io_error' : 'conflict';
      expect(await box.comment(A, 'memo', NOW)).toMatchObject({ exitCode: 1, body: { code } });
    } finally {
      if (kind === 'unreadable execution') await chmod(box.path(snapshot), 0o644);
      await chmod(box.path(OTHER), 0o644);
    }
    expect(await box.files()).toEqual(before);
  });

  describe.each(['comment', 'stop', 'review'])('%s after a move or beside a copy', command => {
    const run = () => command === 'comment'
      ? box.comment(A, 'memo', NOW)
      : command === 'review' ? box.review(A, NOW, { comment: 'memo', instance: id }) : stop();

    beforeEach(async () => {
      if (command === 'review') expect((await box.stop(A, NOW)).body.success).toBe(true);
      await box.write(OTHER, note(A, 'Second'));
    });

    it('uses the known path even beside a copy', async () => {
      const result = await run();
      expect(result.body.success).toBe(true);
      expect(await box.readText(FIRST)).toContain(command === 'comment' ? '- 09:30 memo' : '- ✓ memo');
      expect(await box.readText(SECOND)).toBe(PROJECT);
    });

    it.each(['', `taskId: ${B}\n`])('copies past unrelated broken YAML with %j', async otherId => {
      await move();
      const broken = `---\n${otherId}title: a: b\n---\n`;
      await box.write(OTHER, broken);
      const result = await run();
      expect(result.body.success).toBe(true);
      expect(result.body.warnings).toBeUndefined();
      expect(await box.readText(OTHER)).toBe(broken);
      expect(await box.readText(MOVED)).toBe(note(A, 'First'));
      expect(await box.readText(FIRST)).toContain(command === 'comment' ? '- 09:30 memo' : '- ✓ memo');
      expect(await box.readText(SECOND)).toBe(PROJECT);
      if (command === 'comment') {
        expect(await box.readJson(TIMERS)).toMatchObject([{ instanceId: id }]);
        expect(await box.readJson(`${LOG}/2026-02-state.json`)).toMatchObject({ days: { [DAY]: { comments: [{ text: 'memo', instanceId: id }] } } });
      } else {
        expect(await logs()).toMatchObject([saved()]);
      }
    });

    async function checkUnknown(comment: 'save' | 'refuse', unreadable?: string) {
      const before = await box.files();
      if (unreadable) await chmod(box.path(unreadable), 0o000);
      let result: CommandRun;
      try {
        result = await run();
      } finally {
        if (unreadable) await chmod(box.path(unreadable), 0o644);
      }
      const after = await box.files();
      expect({ result, first: await box.readText(FIRST), second: await box.readText(SECOND) }).toMatchObject({
        result: command === 'comment' && comment === 'refuse'
          ? { exitCode: 1, body: { success: false, code: 'conflict' } }
          : { exitCode: undefined, body: { success: true, warnings: [expect.objectContaining({
              code: 'project-not-found', path: OLD,
              message: expect.stringMatching(/saved.*do not run.*copied/u) as string,
            })] } },
        first: PROJECT, second: PROJECT,
      });
      if (command === 'comment' && comment === 'refuse') {
        expect(after).toEqual(before);
        return;
      }
      const changed = [...new Set([...before.keys(), ...after.keys()])].filter(path =>
        before.get(path)?.content !== after.get(path)?.content);
      if (command === 'comment') {
        expect(changed).toEqual([`vault/${LOG}/2026-02-state.json`]);
        expect(await box.readJson(`${LOG}/2026-02-state.json`)).toMatchObject({ days: { [DAY]: {
          comments: [{ text: 'memo', instanceId: id }],
        } } });
        expect(result.body).toMatchObject({ taskId: A, instanceId: id });
        expect(JSON.stringify(result.body.warnings)).not.toContain('has no taskId');
        return;
      }
      const device = (await box.readTcorc()).deviceId as string;
      expect(changed.sort()).toEqual([
        `vault/${LOG}/inbox/${device}/2026-02.jsonl`,
        `vault/${LOG}/2026-02-state.json`,
        ...command === 'stop' ? ['home/.tcorc', `vault/${TIMERS}`] : [],
      ].sort());
      expect(await logs()).toMatchObject([saved()]);
      expect(await box.readJson(TIMERS)).toEqual([]);
    }

    itWithPosixPermissions('saves the selected record without copying beside an unrelated unreadable note', async () => {
      await move();
      await box.write(OTHER, note(B, 'Second'));
      await checkUnknown('save', OTHER);
    });

    it('saves the selected record without copying beside unrelated broken YAML with escapes', async () => {
      await move();
      await box.write(OTHER, '---\ntitle: "folder\\\\memo"\nbroken: a: b\n---\n');
      await checkUnknown('save');
    });

    it('does not copy to the other project when the moved note has broken YAML', async () => {
      await move();
      await box.write(MOVED, note(A, 'First').replace('First task', '"cut'));
      await checkUnknown('save');
    });

    it('does not rule out an escaped taskId in broken YAML', async () => {
      await move();
      await box.write(MOVED, '---\ntaskId: "\\x74c-task-timed-a"\ntitle: a: b\n---\n');
      await checkUnknown('save');
    });

    it('does not trust a note without a taskId at the old path beside a matching note', async () => {
      await move();
      await box.write(OTHER, note(B, 'Second'));
      await box.write(OLD, '---\ntitle: Second task\nproject: "[[Second]]"\n---\n');
      await checkUnknown('refuse');
      if (command === 'stop') expect(await logs()).toMatchObject([{ taskTitle: 'Original' }]);
    });

    it('does not guess between two readable notes after a move', async () => {
      await move();
      await checkUnknown('refuse');
    });

    itWithPosixPermissions('does not copy to the other project when the moved note is unreadable', async () => {
      await move();
      await checkUnknown('save', MOVED);
    });
  });
});
