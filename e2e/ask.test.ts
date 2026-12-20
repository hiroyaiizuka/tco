import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parse, stringify } from 'yaml';
import { Sandbox, runTcoAsync } from './tco';

const taskId = 'tc-task-abc12345';
const runId = 'ai-run-42';
const question = '動画の一覧はどの形式で作りますか？';
const options = ['CSV（タイトル,再生数）', 'Markdown の表'];
const project = 'TaskChute/Projects/YouTube の企画.md';
const source = ['--task', taskId, '--run', runId];
const choices = options.map(value => `--option=${value}`);
const content = [`--question=${question}`, ...choices, `--recommend=${options[1]}`];
const ask = ['--json', 'ask', ...source, ...content];

describe('tco ask', () => {
  let box: Sandbox;
  let folder: string;
  let task: string;

  beforeEach(() => {
    box = new Sandbox();
    const doctor = box.json<{ vault: { path: string; configPath: string }; checks: { ok: boolean }[] }>('doctor');
    expect(doctor.status).toBe(0);
    expect(doctor.body.vault).toMatchObject({ path: box.vault, configPath: join(box.home, '.tcorc') });
    expect(doctor.body.checks.every(check => check.ok)).toBe(true);
    folder = box.path('TaskChute/AI/Items');
    task = box.path('TaskChute/Task/Video.md');
    mkdirSync(box.path('TaskChute/Projects'), { recursive: true });
    writeFileSync(box.path(project), '# YouTube');
    writeFileSync(task, `---\ntaskId: ${taskId}\nai_task: true\nproject_path: ${project}\n---\n`);
  });
  afterEach(() => box.dispose());

  function send(args = ask, env: Record<string, string> = {}, status = 0) {
    const result = box.runWithEnv(env, ...args);
    const body = JSON.parse(result.stdout);
    expect({ status: result.status, body }).toMatchObject({ status, body: { success: status === 0 } });
    return body;
  }

  const file = (id: string) => join(folder, `${id}.md`);
  const read = (id: string) => readFileSync(file(id), 'utf8');
  const note = (id: string) => parse(read(id).split(/^---\r?$/m)[1]);
  function settle(id: string, status: 'done' | 'canceled') {
    const answer = status === 'done' ? { answer: options[1], answeredAt: new Date().toISOString(), answeredVia: 'ui' } : {};
    const temp = join(folder, '.reply.tmp');
    writeFileSync(temp, `---\n${stringify({ ...note(id), status, ...answer })}---\nKeep me\n`);
    renameSync(temp, file(id));
  }

  it('stores the shared example and keeps the original project, time and answer on retries', () => {
    const first = send();
    const { itemId } = first;
    expect(first).toEqual({ success: true, action: 'ask', itemId, status: 'needs_you', answer: null, changed: true });
    expect(itemId).toMatch(/^q-[a-z0-9_-]{1,126}$/);
    expect(note(itemId)).toEqual({
      schemaVersion: 1, kind: 'question', itemId, status: 'needs_you', createdAt: expect.stringMatching(/Z$/),
      dedupeKey: expect.any(String), taskId, runId, question, options, project, recommend: options[1],
    });
    const original = read(itemId);
    writeFileSync(task, `---\ntaskId: ${taskId}\nai_task: true\n---\n`);
    expect(send(['--json', 'ask', ...content], { TCO_TASK_ID: taskId, TCO_RUN_ID: runId })).toEqual({ ...first, changed: false });
    expect(read(itemId)).toBe(original);
    settle(itemId, 'done');
    const answered = read(itemId);
    expect(send()).toEqual({ ...first, status: 'done', changed: false, answer: options[1] });
    expect(read(itemId)).toBe(answered);
    expect(readdirSync(folder)).toEqual([`${itemId}.md`]);
    const next = send(ask.map(arg => arg === runId ? 'ai-run-43' : arg));
    expect(next.itemId).not.toBe(itemId);
    expect(next).toMatchObject({ changed: true, answer: null, status: 'needs_you' });
    expect(note(next.itemId)).not.toHaveProperty('project');
  });

  it('keeps cancellation and detects reordered, changed and missing recommendations or choices', () => {
    const { itemId } = send();
    settle(itemId, 'canceled');
    const canceled = read(itemId);
    expect(send([...ask, '--wait', '--timeout=.001'])).toMatchObject({ itemId, status: 'canceled', answer: null, changed: false });
    for (const change of [[...choices].reverse().concat(content[3]), [...choices, '--option=other', content[3]], choices,
      [...choices, `--recommend=${options[0]}`]]) {
      expect(send(['--json', 'ask', ...source, content[0], ...change], {}, 1)).toMatchObject({ code: 'conflict', reason: 'question_conflict', itemId });
    }
    expect(read(itemId)).toBe(canceled);
    expect(readdirSync(folder)).toHaveLength(1);
  });

  it('keeps distinct sources, questions and pending runs separate', () => {
    const args = ['--json', 'ask', ...content.slice(0, 3)];
    const a = send([...args, ...source]);
    const b = send([...args, '--task', taskId, '--run', 'ai-run-43']);
    const c = send(args, { TCO_BOT_ID: 'manager', TCO_RUN_ID: runId });
    const d = send([...args, '--bot', 'other', '--run', runId]);
    const e = send([...args, '--task', 'tc-task-daily-001', '--run', runId]);
    const f = send([...args.slice(0, 2), '--question=another', ...choices, ...source]);
    expect(new Set([a, b, c, d, e, f].map(row => row.itemId)).size).toBe(6);
    expect(note(c.itemId)).toMatchObject({ bot: 'manager', runId });
    for (const key of ['taskId', 'project', 'recommend']) expect(note(c.itemId)).not.toHaveProperty(key);
    expect(readdirSync(folder)).toHaveLength(6);
    for (const row of [a, b, c, d, e, f]) expect(note(row.itemId).status).toBe('needs_you');
  });

  it('creates one item across processes', async () => {
    const results = await Promise.all([runTcoAsync(box, ask), runTcoAsync(box, ask)]);
    expect(results.map(row => row.status)).toEqual([0, 0]);
    const bodies = results.map(row => JSON.parse(row.stdout));
    expect(bodies.map(row => row.changed).sort()).toEqual([false, true]);
    expect(bodies[0].itemId).toBe(bodies[1].itemId);
    expect(readdirSync(folder)).toEqual([`${bodies[0].itemId}.md`]);
  });

  it('keeps the winner when two processes disagree on a recommendation', async () => {
    const other = [...ask.slice(0, -1), `--recommend=${options[0]}`];
    const results = await Promise.all([runTcoAsync(box, ask), runTcoAsync(box, other)]);
    const winner = results.findIndex(row => row.status === 0);
    expect(results.map(row => row.status).sort()).toEqual([0, 1]);
    const { itemId } = JSON.parse(results[winner].stdout);
    expect(JSON.parse(results[1 - winner].stdout)).toMatchObject({ code: 'conflict', reason: 'question_conflict', itemId });
    expect(note(itemId).recommend).toBe(options[1 - winner]);
    expect(readdirSync(folder)).toEqual([`${itemId}.md`]);
  });

  it('preserves the pending note and prints the full timeout before exit 2', () => {
    const result = send([...ask, '--wait', '--timeout', '0.0001'], {}, 2);
    expect(result).toEqual({ success: false, code: 'conflict', reason: 'wait_timed_out', timedOut: true,
      itemId: expect.any(String), error: expect.any(String) });
    expect(note(result.itemId).status).toBe('needs_you');
    expect(send()).toMatchObject({ itemId: result.itemId, changed: false });
  });

  it('observes the answer while waiting without changing who created the note', async () => {
    const pending = runTcoAsync(box, [...ask, '--wait', '--timeout=.06']);
    let name: string | undefined;
    for (let i = 0; !name && i < 100; i++) {
      await pause(25);
      if (existsSync(folder) && !existsSync(join(folder, '.tco-ask.lock'))) name = readdirSync(folder).find(entry => entry.endsWith('.md'));
    }
    if (name) settle(name.slice(0, -3), 'done');
    const result = await pending;
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: 'done', answer: options[1], changed: true });
  }, 10_000);

  it('plans or refuses without waiting, even for an existing pending item', () => {
    const args = [...ask, '--wait', '--timeout=.001'];
    const preview = send([...args, '--dry-run']);
    expect(preview).toMatchObject({ dryRun: true, plannedWrites: [{ op: 'write', path: file(preview.itemId) }] });
    expect(send(args, { TCO_READONLY: '1' }, 1).code).toBe('readonly');
    expect(existsSync(folder)).toBe(false);
    const first = send();
    expect(send(args, { TCO_READONLY: '1' })).toEqual({ ...first, changed: false });
    expect(send([...args, '--dry-run'])).toMatchObject({ ...first, changed: false, plannedWrites: [] });
  });

  it('keeps the shared inbox at the vault root with a specified task folder', () => {
    writeFileSync(box.path('.obsidian/plugins/taskchute-plus/data.json'), JSON.stringify({ locationMode: 'specifiedFolder', specifiedFolder: 'Work' }));
    const placed = box.path('Work/TaskChute/Tasks');
    mkdirSync(placed, { recursive: true });
    writeFileSync(join(placed, 'Video.md'), readFileSync(task));
    const { itemId } = send();
    expect(note(itemId)).toMatchObject({ taskId, runId });
    expect(existsSync(box.path('Work/TaskChute/AI/Items'))).toBe(false);
  });

  it('reports a misplaced global flag with the common error', () => {
    const refused = send(['--json', 'ask', '--option', '--dry-run', ...source, ...content], {}, 1);
    expect(refused.error).toContain('option \'--option <text>\' needs a value, but tco reads the \'--dry-run\' after it');
    expect(existsSync(folder)).toBe(false);
  });

  it('leaves damaged items and incomplete answers untouched', () => {
    const { itemId } = send();
    const incomplete = read(itemId).replace('status: needs_you', 'status: done');
    for (const text of [incomplete, '---\nbad: [\n---\n', 'unrelated']) {
      writeFileSync(file(itemId), text);
      send(ask, {}, 1);
      expect(read(itemId)).toBe(text);
    }
    expect(readdirSync(folder)).toHaveLength(1);
  });

  it('rejects a run assigned elsewhere by environment or log', () => {
    const mismatch = { code: 'conflict', reason: 'run_task_mismatch' };
    expect(send(['--json', 'ask', '--task', taskId, ...content], { TCO_TASK_ID: 'tc-task-other', TCO_RUN_ID: runId }, 1)).toMatchObject(mismatch);
    const month = box.path('TaskChute/AI/Logs/2026-12');
    mkdirSync(month, { recursive: true });
    writeFileSync(join(month, 'other.md'), `---\ntask_id: tc-task-other\nrun_id: ${runId}\n---\n`);
    expect(send(ask, {}, 1)).toMatchObject(mismatch);
    expect(existsSync(folder)).toBe(false);
  });

  it('rejects a run of another task in the local ledger or report', () => {
    const now = new Date().toISOString();
    const other = 'tc-task-other';
    const mismatch = { code: 'conflict', reason: 'run_task_mismatch' };
    const runtime = join(box.home, '.taskchute', 'runtime');
    mkdirSync(runtime, { recursive: true });
    const mark = createHash('sha256').update(realpathSync.native(box.vault).normalize('NFC')).digest('hex').slice(0, 24);
    const ledger = join(runtime, `${mark}.json`);
    const run = { runId, taskId: other, mode: 'headless', status: 'running', startedAt: now, endedAt: null, log: null };
    writeFileSync(ledger, JSON.stringify({ schemaVersion: 1, updatedAt: now, runs: [run] }));
    expect(send(ask, {}, 1)).toMatchObject(mismatch);
    writeFileSync(ledger, JSON.stringify({ schemaVersion: 1, updatedAt: now, runs: [] }));
    const logs = box.path('TaskChute/AI/Logs');
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(logs, `${runId}.report.json`), JSON.stringify({
      schemaVersion: 1, runId, taskId: other, outcome: 'succeeded', summary: 'Done', reportedAt: now,
    }));
    expect(send(ask, {}, 1)).toMatchObject(mismatch);
    expect(existsSync(folder)).toBe(false);
  });

  it('keeps joined flag-like values and quoted YAML strings as literal choices', () => {
    const values = ['--wait', '--vault=other', '  A, B  ', 'null', 'true', '---', 'a: b # c'];
    const args = ['ask', '--bot=manager', '--run', runId, '--question=Format?', ...values.map(value => `--option=${value}`)];
    const { itemId } = send(['--json', ...args]);
    expect(note(itemId).options).toEqual(values);
    const again = box.run(...args);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain(itemId);
  });

  it('rejects incomplete, ambiguous or unsafe input before creating Items', () => {
    for (const invalid of [
      content, [...source, '--bot=x', ...content], ['--task', taskId, ...content], ['--bot=../x', '--run', runId, ...content],
      [...source, '--question=q', '--option=one'], [...source, '--question= ', ...choices], [...source, '--question=q', '--option=', ...choices],
      [...source, '--question=q', ...choices, '--recommend=other'], [...source, ...content, '--wait'], [...source, ...content, '--timeout=1'],
      [...source, ...content, '--wait', '--timeout=1441'], [...source, ...content, '--wait', '--timeout=0'],
      [...source, '--question=q', '--option', '--wait', ...choices], [...source, '--question=q', '--option', '--dry-run', ...choices],
      [...source, '--question=q', '--option', '--vault=wrong', ...choices], [...source, ...content, '--run=ai-run-43'],
      ['--task=../bad', '--run', runId, ...content], ['--bot=example', '--run=../bad', ...content],
    ]) expect(send(['--json', 'ask', ...invalid], {}, 1).code).toBe('invalid_argument');
    expect(existsSync(folder)).toBe(false);
  }, 30_000);

  it('never infers the source from an unpaired or ambiguous environment', () => {
    const args = ['--json', 'ask', ...content];
    expect(send([...args, '--task', taskId], { TCO_RUN_ID: runId }, 1).code).toBe('invalid_argument');
    expect(send(args, { TCO_TASK_ID: taskId, TCO_BOT_ID: 'manager', TCO_RUN_ID: runId }, 1).code).toBe('invalid_argument');
    expect(send([...args, '--bot=manager'], { TCO_TASK_ID: taskId, TCO_RUN_ID: runId }, 1).reason).toBe('run_task_mismatch');
    expect(existsSync(folder)).toBe(false);
  });

  if (process.platform !== 'win32') {
    it('refuses linked Items even inside the vault', () => {
      mkdirSync(box.path('TaskChute/AI'));
      symlinkSync(box.path('TaskChute/Task'), folder);
      send(ask, {}, 1);
      expect(readdirSync(box.path('TaskChute/Task')).some(name => name.startsWith('q-'))).toBe(false);
    });

    it('does not follow an item link outside the vault', () => {
      const { itemId } = send([...ask, '--dry-run']);
      mkdirSync(folder, { recursive: true });
      const outside = join(box.home, 'outside.md');
      writeFileSync(outside, 'keep');
      symlinkSync(outside, file(itemId));
      send(ask, {}, 1);
      expect(readFileSync(outside, 'utf8')).toBe('keep');
    });
  }
});
