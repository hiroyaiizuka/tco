import { readFileSync, writeFileSync } from 'node:fs';
import { Sandbox, TCO_TZ } from './tco';

const TASK_ID = 'tc-task-verbatim-001';
const NOTE = ['TaskChute', 'Task', 'プラグインが書いたノート.md'];

function dayKey(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TCO_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function shift(key: string, days: number): string {
  const date = new Date(`${key}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const TODAY = dayKey(new Date());
const PAST = shift(TODAY, -3);
const FUTURE = shift(TODAY, 5);

/**
 * A note as the plugin (Obsidian's processFrontMatter) and a person leave it:
 * an unquoted date, a quoted one, a timestamp, an HH:mm that YAML 1.1 reads as
 * base 60, a block sequence, a comment and a blank line.
 */
function pluginNote(targetDate: string): string {
  return [
    '---',
    `taskId: ${TASK_ID}`,
    '# プラグインが書いた行',
    `target_date: ${targetDate}`,
    'routine_start: "2026-01-05"',
    'created: 2026-02-26T09:00:00+09:00',
    '開始時刻: 10:30',
    'estimatedMinutes: 30',
    'tags:',
    '  - task',
    '  - work',
    '',
    'title: 表示名のタイトル',
    '---',
    '',
    '本文の 1 行目',
    '',
  ].join('\n');
}

describe('frontmatter を書くコマンドは、触らない行を文字どおり残す', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(() => {
    sandbox.dispose();
  });

  function write(text: string): void {
    writeFileSync(sandbox.path(...NOTE), text);
  }

  function read(): string {
    return readFileSync(sandbox.path(...NOTE), 'utf8');
  }

  function ok(...args: string[]): void {
    const result = sandbox.run(...args);
    expect({ args, status: result.status, stderr: result.stderr }).toEqual({ args, status: 0, stderr: '' });
  }

  it('remind --time は reminder_time の行を足すだけ、--clear はその行を消すだけ', () => {
    const before = pluginNote(PAST);
    write(before);
    ok('remind', TASK_ID, '--time', '09:15');
    expect(read()).toBe(before.replace('title: 表示名のタイトル\n', 'title: 表示名のタイトル\nreminder_time: \'09:15\'\n'));
    ok('remind', TASK_ID, '--clear');
    expect(read()).toBe(before);
  });

  it('move --date は target_date の行だけ書き換える', () => {
    const before = pluginNote(PAST);
    write(before);
    ok('move', TASK_ID, '--date', FUTURE, '--from', PAST);
    expect(read()).toBe(before.replace(`target_date: ${PAST}\n`, `target_date: '${FUTURE}'\n`));
  });

  it('move --slot はノートに触れない', () => {
    const before = pluginNote(PAST);
    write(before);
    ok('move', TASK_ID, '--slot', '8:00-12:00', '--from', PAST);
    expect(read()).toBe(before);
  });

  it('routinize はルーチンの行を足し、routine_start を置き換え、target_date を消すだけ', () => {
    const before = pluginNote(PAST);
    write(before);
    ok('routinize', TASK_ID, '--type', 'weekly', '--weekday', '1,3', '--start', '2026-03-02');
    const expected = before
      .replace(`target_date: ${PAST}\n`, '')
      .replace('routine_start: "2026-01-05"\n', 'routine_start: \'2026-03-02\'\n')
      .replace('title: 表示名のタイトル\n', [
        'title: 表示名のタイトル',
        'isRoutine: true',
        'routine_type: weekly',
        'routine_interval: 1',
        'routine_enabled: true',
        'routine_weekdays:',
        '  - 1',
        '  - 3',
        'weekdays:',
        '  - 1',
        '  - 3',
        '',
      ].join('\n'));
    expect(read()).toBe(expected);
  });

  it('start（過去の日）は target_date の行だけ今日に書き換え、comment と stop はノートに触れない', () => {
    const before = pluginNote(PAST);
    write(before);
    ok('start', TASK_ID, '--date', PAST);
    const moved = before.replace(`target_date: ${PAST}\n`, `target_date: '${TODAY}'\n`);
    expect(read()).toBe(moved);
    ok('comment', TASK_ID, 'コメント');
    ok('stop', TASK_ID);
    expect(read()).toBe(moved);
  });

  it('edit --title は title の行だけ書き換える', () => {
    const before = pluginNote(PAST);
    write(before);
    ok('edit', TASK_ID, '--title', '新しい表示名');
    expect(read()).toBe(before.replace('title: 表示名のタイトル\n', 'title: 新しい表示名\n'));
  });

  it('書き換えた後も、プラグインの読み方（文字列の比較）でその日に出る', () => {
    write(pluginNote(PAST));
    ok('move', TASK_ID, '--date', FUTURE, '--from', PAST);
    const listed = sandbox.json<{ tasks: Array<{ taskId: string }> }>('list', FUTURE);
    expect(listed.body.tasks.map(task => task.taskId)).toContain(TASK_ID);
  });

  it('表示名はプラグインと同じく frontmatter の title。name はファイル名のまま、実行ログの taskTitle は title', () => {
    write(pluginNote(TODAY));
    const fileName = 'プラグインが書いたノート';

    const row = sandbox.json<{ tasks: Array<Record<string, unknown>> }>('list').body.tasks.find(task => task.taskId === TASK_ID);
    expect(row).toMatchObject({ name: fileName, title: '表示名のタイトル' });
    expect(sandbox.run('list').stdout).toContain('表示名のタイトル');
    expect(sandbox.json('show', TASK_ID).body).toMatchObject({ name: fileName, title: '表示名のタイトル' });
    expect(sandbox.run('show', TASK_ID).stdout.split('\n')[0]).toBe('表示名のタイトル');

    expect(sandbox.json('start', TASK_ID).body).toMatchObject({ title: '表示名のタイトル', alreadyRunning: false });
    expect(sandbox.run('start', TASK_ID).stdout).toContain('Already running: 表示名のタイトル');
    const logDir = sandbox.path('TaskChute', 'Log');
    // The plugin's running record keeps the file name (RunningTasksService: inst.task.name).
    expect(JSON.parse(readFileSync(`${logDir}/running-task.json`, 'utf8'))).toEqual([expect.objectContaining({ taskTitle: fileName })]);

    const stopped = sandbox.run('stop', TASK_ID);
    expect(stopped.stdout).toContain('Stopped 表示名のタイトル');
    const { deviceId } = JSON.parse(readFileSync(`${sandbox.home}/.tcorc`, 'utf8')) as { deviceId: string };
    const [line] = readFileSync(`${logDir}/inbox/${deviceId}/${TODAY.slice(0, 7)}.jsonl`, 'utf8').trimEnd().split('\n');
    expect(JSON.parse(line)).toMatchObject({ payload: { taskId: TASK_ID, taskTitle: '表示名のタイトル' } });
  });
});
