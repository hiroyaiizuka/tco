import fs from 'node:fs';
import { dirname } from 'node:path';
import { runCli } from '../../src/cli';
import { ExecutionSandbox } from './execution-sandbox';

// Shared by the `tco goal talk` / `tco project talk` integration tests (LEV-472).

export interface TalkJsonBody {
  success: boolean;
  prompt?: string;
  target?: { kind: 'goal' | 'project'; path: string; name: string };
  mode?: 'brainstorm' | 'advance';
  warnings?: Array<{ code: string; path: string; message: string }>;
  error?: string;
  code?: string;
  candidates?: Array<{ path: string; name: string }>;
  /** From a `--dry-run` of a Plan A example run through the same runner. */
  plannedWrites?: Array<{ op: string; path: string; bytes?: number }>;
}

export interface TalkHarness {
  sandbox: ExecutionSandbox;
  runJson(...args: string[]): Promise<{ exitCode: number | undefined; body: TalkJsonBody }>;
  runHuman(...args: string[]): Promise<{ exitCode: number | undefined; stdout: string; stderr: string }>;
  writeNote(relPath: string, content: string): Promise<void>;
  /** Goals 最上位 → 事業を育てる → 講座を出す → 集客する, the project 告知と集客 (empty AGENTS.md) and three of its tasks. */
  seedHierarchy(): Promise<void>;
}

/** A sandbox vault with goals on (`TaskChute/Goals`), set up before and torn down after each test of the calling describe. */
export function talkHarness(): TalkHarness {
  const sandbox = new ExecutionSandbox();

  beforeEach(async () => {
    await sandbox.setUp();
    await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
      locationMode: 'vaultRoot',
      goalFeatureEnabled: true,
      goalsFolder: 'TaskChute/Goals',
    });
  });

  afterEach(async () => {
    delete process.env.TCO_READONLY;
    await sandbox.tearDown();
  });

  async function runJson(...args: string[]): Promise<{ exitCode: number | undefined; body: TalkJsonBody }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', sandbox.vault, '--json']);
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      body: printed ? JSON.parse(printed) as TalkJsonBody : { success: false },
    };
  }

  async function runHuman(...args: string[]): Promise<{
    exitCode: number | undefined;
    stdout: string;
    stderr: string;
  }> {
    const log = jest.mocked(console.log);
    const err = jest.mocked(console.error);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    err.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', sandbox.vault]);
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      stdout: log.mock.calls.map(c => String(c[0])).join('\n'),
      stderr: err.mock.calls.map(c => String(c[0])).join('\n'),
    };
  }

  async function writeNote(relPath: string, content: string): Promise<void> {
    const abs = sandbox.path(relPath);
    fs.mkdirSync(dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }

  async function seedHierarchy(): Promise<void> {
    await writeNote('TaskChute/Goals/Goal - 最上位.md', '---\nstatus: in-progress\n---\n## 目的\n最上位の目的\n');
    await writeNote('TaskChute/Goals/Goal - 事業を育てる.md', '---\nparent_goal: "[[Goal - 最上位]]"\nstatus: in-progress\n---\n## 目的\n続ける\n\n## 達成ライン\n月 10 件\n');
    await writeNote('TaskChute/Goals/Goal - 講座を出す.md', '---\nparent_goal: "[[Goal - 事業を育てる]]"\nstatus: in-progress\n---\n## 目的\n教える\n\n## 達成ライン\n12 月に公開\n');
    await writeNote('TaskChute/Goals/Goal - 集客する.md', '---\nparent_goal: "[[Goal - 講座を出す]]"\nstatus: todo\n---\n## 目的\n申込を集める\n\n## 達成ライン\n30 人\n');

    await writeNote('TaskChute/Projects/Project - 告知と集客.md', [
      '---',
      'title: 告知と集客（表示名）',
      'status: in-progress',
      'goal: "[[Goal - 集客する]]"',
      'ai_instructions: "[[TaskChute/AI/Projects/Project - 告知と集客/AGENTS]]"',
      '---',
      '',
    ].join('\n'));
    // Empty AGENTS.md must still produce instructionsPath (plugin ProjectInstructionsStore.findNote parity).
    await writeNote('TaskChute/AI/Projects/Project - 告知と集客/AGENTS.md', '');

    await writeNote('TaskChute/Task/LP 見出し.md', '---\ntaskId: tc-task-t1\nproject: "[[Project - 告知と集客]]"\ngoal_order: 1\ntags:\n  - task\n---\n');
    await writeNote('TaskChute/Task/子タスク.md', '---\ntaskId: tc-task-t2\ntitle: サブタスク表示名\nproject: "[[Project - 告知と集客]]"\nparent_task: "[[LP 見出し]]"\ngoal_order: 2\ntags:\n  - task\n---\n');
    await writeNote('TaskChute/Task/メール作成.md', '---\ntaskId: tc-task-t3\nproject_path: TaskChute/Projects/Project - 告知と集客.md\ntags:\n  - task\n---\n');
  }

  return { sandbox, runJson, runHuman, writeNote, seedHierarchy };
}
