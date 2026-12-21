import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { Sandbox } from './tco';

const taskId = 'tc-task-daily-001';
const runId = 'ai-run-42';
const choices = ['--option=CSV', '--option=表'];
const args = ['ask', '--task', taskId, '--run', runId, '--question=Q?', ...choices];
const other = args.map(value => value === '--question=Q?' ? '--question=Q2?' : value);
const mismatch = { status: 1, body: { success: false, code: 'conflict', reason: 'run_task_mismatch' } };

describe('tco ask source and retries', () => {
  let box: Sandbox;
  let task: string;
  let items: string;

  beforeEach(() => {
    box = new Sandbox();
    const doctor = box.json<{ vault: { path: string; configPath: string }; checks: { ok: boolean }[] }>('doctor');
    expect(doctor.status).toBe(0);
    expect(doctor.body.vault).toMatchObject({ path: box.vault, configPath: join(box.home, '.tcorc') });
    expect(doctor.body.checks.every(check => check.ok)).toBe(true);
    task = box.path('TaskChute/Task/daily-task.md');
    items = box.path('TaskChute/AI/Items');
  });
  afterEach(() => box.dispose());

  function create() {
    const first = box.json<{ itemId: string }>(...args);
    expect(first.status).toBe(0);
    const path = join(items, first.body.itemId + '.md');
    const note = parse(readFileSync(path, 'utf8').split(/^---\r?$/m)[1]);
    return { path, note, itemId: first.body.itemId };
  }

  function log(fields: string, name = 'weekly-routine') {
    const folder = box.path('TaskChute/AI/Logs/2026-12');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `20261221-090000-${name}.md`),
      `---\nrun_id: ${runId}\n${fields}\nstarted_at: "2026-12-21T00:00:00.000Z"\nstatus: succeeded\n---\n`);
  }

  function settle(status: 'done' | 'canceled') {
    const { path, itemId, note } = create();
    const answer = status === 'done' ? { answer: 'CSV', answeredAt: '2026-12-21T00:00:00Z', answeredVia: 'ui' } : {};
    const saved = `---\n${stringify({ ...note, status, ...answer })}---\nKeep this body\n`;
    writeFileSync(path, saved);
    return { path, itemId, saved };
  }

  describe.each([['LF', '\n'], ['CRLF', '\r\n']])('UTF-8 BOM with %s', (_, eol) => {
    it.each(['needs_you', 'done', 'canceled'] as const)('returns the same %s item without rewriting it', status => {
      const { path, itemId } = status === 'needs_you' ? create() : settle(status);
      const text = readFileSync(path, 'utf8').replace(/\r?\n/g, eol);
      for (const prefix of ['', '\uFEFF']) {
        const bytes = Buffer.from(prefix + text);
        writeFileSync(path, bytes);
        const result = box.runWithEnv({ TCO_READONLY: '1' }, ...args, '--json');
        expect(result.status).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({
          success: true, action: 'ask', itemId, status, changed: false, answer: status === 'done' ? 'CSV' : null,
        });
        expect(readFileSync(path)).toEqual(bytes);
      }
    });

    it('keeps the project path from a task with a BOM', () => {
      const original = ['\uFEFF---', `taskId: ${taskId}`, 'project_path: 2026-12-21.md', '---', ''].join(eol);
      writeFileSync(task, original);
      writeFileSync(box.path('2026-12-21.md'), '# Project');
      expect(create().note.project).toBe('2026-12-21.md');
      expect(readFileSync(task, 'utf8')).toBe(original);
    });

    it('excludes a project-instructions note with a BOM', () => {
      const path = box.path('Instructions.md');
      const original = ['\uFEFF---', 'taskchute_kind: project-instructions', '---', ''].join(eol);
      writeFileSync(path, original);
      writeFileSync(task, `---\ntaskId: ${taskId}\nproject_path: Instructions.md\n---\n`);
      expect(create().note).not.toHaveProperty('project');
      expect(readFileSync(path, 'utf8')).toBe(original);
    });
  });

  it('does not strip a second BOM or expose a malformed question', () => {
    const { path, saved } = settle('done');
    const text = '\uFEFF\uFEFF' + saved;
    writeFileSync(path, text);
    expect(box.json(...args)).toMatchObject({ status: 1, body: { code: 'io_error' } });
    expect(readFileSync(path, 'utf8')).toBe(text);
  });

  it('agrees with ai logs on a unique name before returning an answer or creating another item', () => {
    const { path, saved } = settle('done');
    log('task_name: weekly-routine');
    expect(box.json('ai', 'logs', '--month', '2026-12')).toMatchObject({
      status: 0, body: { runs: [{ taskId: 'tc-task-weekly-001', runId }] },
    });
    expect(box.json(...args)).toMatchObject(mismatch);
    expect(box.json(...other, '--dry-run')).toMatchObject(mismatch);
    expect(readFileSync(path, 'utf8')).toBe(saved);
    expect(readdirSync(items)).toHaveLength(1);
  });

  it('rejects a bot claiming a task run identified only by name', () => {
    log('task_name: weekly-routine');
    expect(box.json('ask', '--bot', 'manager', ...args.slice(3), '--dry-run')).toMatchObject(mismatch);
    expect(existsSync(items)).toBe(false);
  });

  it.each(['ambiguous', 'wrong filename'])('does not infer ownership from a name with %s', kind => {
    if (kind === 'ambiguous') {
      mkdirSync(box.path('TaskChute/Task/sub'));
      writeFileSync(box.path('TaskChute/Task/sub/weekly-routine.md'), '---\ntaskId: tc-task-copy\n---\n');
    }
    log('task_name: weekly-routine', kind === 'ambiguous' ? 'weekly-routine' : 'other');
    expect(box.json('ai', 'logs', '--month', '2026-12')).toMatchObject({ body: { runs: [{ taskId: null }] } });
    expect(box.json(...args, '--dry-run')).toMatchObject({ status: 0, body: { changed: true } });
  });

  it.each(['done', 'canceled'] as const)('keeps a %s question after archiving the task but still checks ownership', status => {
    log(`task_id: ${taskId}`);
    const { path, itemId, saved } = settle(status);
    mkdirSync(box.path('Archive'));
    renameSync(task, box.path('Archive/daily-task.md'));
    expect(box.json(...args)).toEqual({ status: 0, body: {
      success: true, action: 'ask', status, itemId, answer: status === 'done' ? 'CSV' : null, changed: false,
    } });
    expect(box.json(...other)).toMatchObject({ status: 1, body: { code: 'not_found' } });
    log('task_name: weekly-routine');
    expect(box.json(...args)).toMatchObject(mismatch);
    log('task_path: TaskChute/Task/weekly-routine.md');
    expect(box.json(...args)).toMatchObject(mismatch);
    expect(readFileSync(path, 'utf8')).toBe(saved);
    expect(readdirSync(items)).toHaveLength(1);
  });

  it.each(['bad: [', 'answer: first'])('keeps broken YAML and terminal controls out of errors (%s)', bad => {
    const { path, itemId } = create();
    const broken = `---\n${bad}\nanswer: Unverified\x1b[31mText\n---\n`;
    writeFileSync(path, broken);
    const human = box.run(...args);
    const json = box.json(...args);
    expect(human.status).toBe(1);
    expect(json).toMatchObject({ status: 1, body: { code: 'io_error' } });
    for (const message of [human.stderr, String(json.body.error)]) {
      expect(message).not.toContain('Unverified');
      expect(message).not.toContain('\x1b');
      expect(message).toContain(itemId);
    }
    expect(readFileSync(path, 'utf8')).toBe(broken);
  });

  it.each(['2026-12-21', '"2026-12-21"', '"[[2026-12-21]]"'])('resolves project: %s with YAML 1.2', value => {
    writeFileSync(box.path('2026-12-21.md'), '# Project');
    writeFileSync(task, `---\ntaskId: ${taskId}\nproject: ${value}\n---\n`);
    expect(create().note.project).toBe('2026-12-21.md');
  });

  it('omits a project-instructions note even if linked directly', () => {
    writeFileSync(box.path('Instructions.md'), '---\ntaskchute_kind: project-instructions\n---\n');
    writeFileSync(task, `---\ntaskId: ${taskId}\nproject_path: Instructions.md\n---\n`);
    expect(create().note).not.toHaveProperty('project');
  });
});
