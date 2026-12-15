import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Sandbox } from './tco';

const DAY = '2026-02-26';
const BOM = String.fromCharCode(0xfeff);
const LOGS = 'TaskChute/AI/Logs/2026-02';
const SETTINGS = {
  locationMode: 'vaultRoot',
  goalFeatureEnabled: true,
  goalsFolder: 'TaskChute/Goals',
  projectsFolder: 'TaskChute/Projects',
};

/** 1 行目の `---` の後ろに印が付いたノート。印の言語で読むと、値が `ta-g` になり、stderr にも `ta-g` が出る。 */
const tagged = (key: string, first = '---js'): string =>
  `${first}\n{ ${key}: [console.error('ta-g'), 'ta', 'g'].slice(1).join('-') }\n---\n本文\n`;

/** 1 行目に印の付いたノートは、Obsidian と同じく frontmatter の無いノートとして読む。 */
describe('1 行目に印の付いたノート（LEV-541）', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
    write('.obsidian/plugins/taskchute-plus/data.json', JSON.stringify(SETTINGS));
    write('TaskChute/Task/ふつう.md', `---\ntaskId: tc-task-plain\ntitle: ふつうの題\ntarget_date: ${DAY}\n---\n本文\n`);
    write('TaskChute/Task/印.md', tagged('title'));
    write('TaskChute/Task/印 BOM.md', BOM + tagged('title', '--- JS'));
    write('TaskChute/Task/印 CRLF.md', tagged('title', '---javascript').replace(/\n/g, '\r\n'));
    write('TaskChute/Projects/ふつうの計画.md', '---\nstatus: done\n---\n');
    write('TaskChute/Projects/印の計画.md', tagged('status'));
    write('TaskChute/Goals/ふつうの目標.md', '---\nstatus: done\n---\n');
    write('TaskChute/Goals/印の目標.md', tagged('status'));
    write(`${LOGS}/20260226-090000-ふつう.md`, '---\ntask_path: "TaskChute/Task/ふつう.md"\ntask_name: "ふつう"\n' +
    'host: claude\nstatus: success\nstarted_at: "2026-02-26T00:00:00.000Z"\n---\n');
    write(`${LOGS}/20260226-100000-ふつう.md`, tagged('started_at'));
  });
  afterEach(() => sandbox.dispose());

  function write(path: string, text: string): void {
    mkdirSync(dirname(sandbox.path(path)), { recursive: true });
    writeFileSync(sandbox.path(path), text);
  }

  /** Every file under the sandbox with its content and mtime. */
  function snapshot(): Record<string, string> {
    return Object.fromEntries((readdirSync(sandbox.root, { recursive: true }) as string[])
      .map(path => join(sandbox.root, path))
      .filter(path => statSync(path).isFile())
      .map(path => [path, `${statSync(path).mtimeMs} ${readFileSync(path, 'utf8')}`]));
  }

  describe.each<[string, Record<string, string>]>([
    ['読むコマンド', {}],
    ['読むコマンド（TCO_READONLY=1）', { TCO_READONLY: '1' }],
  ])('%s', (_name, env) => {
    function read(...args: string[]): { stderr: string; body: Record<string, unknown> } {
      const before = snapshot();
      const run = sandbox.runWithEnv(env, ...args, '--json');
      expect(run.stderr).not.toContain('ta-g');
      expect(run.status).toBe(0);
      expect(snapshot()).toEqual(before);
      return { stderr: run.stderr, body: JSON.parse(run.stdout) as Record<string, unknown> };
    }

    it('tco list は、ふつうのタスクを今までどおり出す', () => {
      const { tasks } = read('list', DAY).body as { tasks: Array<{ filePath: string; title: string }> };

      expect(tasks.find(task => task.filePath === 'TaskChute/Task/ふつう.md')?.title).toBe('ふつうの題');
      expect(tasks.map(task => task.title)).not.toContain('ta-g');
    });

    it('tco show は、ふつうのタスクを今までどおり出す', () => {
      expect(read('show', 'tc-task-plain', '--date', DAY).body).toMatchObject({ title: 'ふつうの題', body: '本文\n' });
    });

    it('tco ai logs は、印の付いた記録を読めない記録に数え、ほかの記録を出す', () => {
      const { stderr, body } = read('ai', 'logs', '--month', '2026-02');

      expect(body).toMatchObject({ count: 1, runs: [{ logPath: `${LOGS}/20260226-090000-ふつう.md`, taskId: 'tc-task-plain' }] });
      expect(stderr).toBe(`Warning: skipped 1 AI run log whose frontmatter cannot be read or has no started_at date: ${LOGS}/20260226-100000-ふつう.md\n`);
    });

    it('tco project list / show は、印の付いたノートを設定の無いプロジェクトとして出す', () => {
      const { projects } = read('project', 'list').body as { projects: Array<{ name: string; status: string }> };

      expect(Object.fromEntries(projects.map(({ name, status }) => [name, status]))).toEqual({ ふつうの計画: 'done', 印の計画: 'todo' });
      expect(read('project', 'show', '印の計画').body).toMatchObject({ project: { status: 'todo', frontmatter: {} }, body: tagged('status') });
    });

    it('tco goal list / show は、印の付いたノートを設定の無いゴールとして出す', () => {
      const { goals } = read('goal', 'list').body as { goals: Array<{ name: string; status: string }> };

      expect(Object.fromEntries(goals.map(({ name, status }) => [name, status]))).toEqual({ ふつうの目標: 'done', 印の目標: 'todo' });
      expect(read('goal', 'show', '印の目標').body).toMatchObject({ goal: { status: 'todo' }, body: tagged('status') });
    });
  });

  it.each([
    ['project', 'TaskChute/Projects/印の計画.md'],
    ['goal', 'TaskChute/Goals/印の目標.md'],
  ])('tco %s edit は、前に frontmatter を足し、元の文字を全部残す', (kind, path) => {
    const run = sandbox.run(kind, 'edit', path, '--status', 'done', '--json');

    expect(run).toMatchObject({ status: 0, stderr: '' });
    expect(readFileSync(sandbox.path(path), 'utf8')).toBe(`---\nstatus: done\n---\n${tagged('status')}`);
  });
});
