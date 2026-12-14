import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { Sandbox, runTcoAsWritten } from './tco';
import { EXAMPLE_VALUES, exampleArgs, exampleLines, shellWords } from './talkExamples';

// LEV-472 Plan A: the `tco` commands `goal talk` / `project talk` print are taken out of
// the prompt and run as written (placeholders filled in) against the built CLI, with
// the default vault (TCO_VAULT_PATH) pointing at another vault B. Every one must exit 0
// and act on the vault the prompt was made from (A) only.

interface PlannedJson {
  success: boolean;
  dryRun?: boolean;
  plannedWrites?: Array<{ op: string; path: string }>;
  projects?: Array<{ path: string }>;
}

function inside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

describe('tco goal talk / project talk: the Plan A commands run as written (LEV-472)', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(() => {
    sandbox.dispose();
  });

  /** dist/tco.js with HOME in the sandbox and TCO_VAULT_PATH at `defaultVault`; no --vault added. */
  function tco(defaultVault: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
    return runTcoAsWritten({ vault: defaultVault, home: sandbox.home }, args);
  }

  function write(vault: string, relPath: string, content: string): void {
    const abs = join(vault, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }

  /**
   * Vault A (at `vaultName` in the sandbox) with a goal under a parent goal and a
   * project linked to it; vault B, the default, holds the same notes and one more project.
   */
  function seedVaults(vaultName: string, folders: { goals: string; projects: string }, names: { goal: string; project: string }): {
    vaultA: string;
    vaultB: string;
  } {
    const vaultA = join(sandbox.root, vaultName);
    cpSync(sandbox.vault, vaultA, { recursive: true });
    write(vaultA, '.obsidian/plugins/taskchute-plus/data.json', JSON.stringify({
      locationMode: 'vaultRoot',
      goalFeatureEnabled: true,
      goalsFolder: folders.goals,
      projectsFolder: folders.projects,
    }));
    write(vaultA, `${folders.goals}/親.md`, '---\nstatus: todo\n---\n## 目的\n親\n');
    write(vaultA, `${folders.goals}/${names.goal}.md`, '---\nparent_goal: "[[親]]"\nstatus: todo\n---\n## 目的\n子\n\n## 達成ライン\n線\n');
    write(vaultA, `${folders.projects}/${names.project}.md`, `---\nstatus: todo\ngoal: "[[${names.goal}]]"\n---\n`);
    const vaultB = join(sandbox.root, 'vault-b');
    cpSync(vaultA, vaultB, { recursive: true });
    write(vaultB, `${folders.projects}/B だけ.md`, '---\nstatus: todo\n---\n');
    return { vaultA, vaultB };
  }

  function prompts(vaultA: string, vaultB: string, goal: string, project: string): string[] {
    return [
      ['goal', 'talk', goal],
      ['goal', 'talk', goal, '--mode', 'advance'],
      ['project', 'talk', project],
      ['project', 'talk', project, '--mode', 'advance'],
    ].map(args => {
      const res = tco(vaultB, ['--vault', vaultA, ...args, '--json']);
      expect(res.status).toBe(0);
      return (JSON.parse(res.stdout) as { prompt: string }).prompt;
    });
  }

  function runExamples(vaultA: string, vaultB: string, lines: readonly string[], values: Readonly<Record<string, string>> = {}): void {
    expect(lines.length).toBeGreaterThanOrEqual(8);
    for (const line of new Set(lines)) {
      const words = shellWords(line);
      if (process.platform !== 'win32') {
        // A real sh splits the line into the same words as shellWords.
        const sh = spawnSync('/bin/sh', ['-c', `set -- ${line}; for a in "$@"; do printf '%s\\0' "$a"; done`], { encoding: 'utf8' });
        expect(sh.status).toBe(0);
        expect(sh.stdout.split('\0').slice(0, -1)).toEqual(words);
      }
      expect(words.slice(0, 3)).toEqual(['tco', '--vault', vaultA]);
      const args = exampleArgs(line, values);
      const res = tco(vaultB, args);
      expect({ line, status: res.status, stderr: res.stderr }).toEqual({ line, status: 0, stderr: '' });
      const body = JSON.parse(res.stdout) as PlannedJson;
      expect(body.success).toBe(true);
      if (args.includes('--dry-run')) {
        expect(body.dryRun).toBe(true);
        const writes = (body.plannedWrites ?? []).map(write => write.path);
        expect(writes.some(path => inside(vaultA, path))).toBe(true);
        expect(writes.filter(path => inside(vaultB, path))).toEqual([]);
      } else {
        expect(body.projects?.map(project => project.path)).not.toContainEqual(expect.stringContaining('B だけ'));
      }
    }
  }

  it('a plain goal and project', () => {
    const { vaultA, vaultB } = seedVaults('vault-a', { goals: 'TaskChute/Goals', projects: 'TaskChute/Projects' }, {
      goal: 'Goal - 講座を出す',
      project: 'Project - 告知と集客',
    });
    const all = prompts(vaultA, vaultB, '講座を出す', '告知と集客');
    runExamples(vaultA, vaultB, all.flatMap(exampleLines));
  });

  it('names and a vault folder with spaces, quotes and $', () => {
    const { vaultA, vaultB } = seedVaults('vault A\'s $HOME', { goals: 'My Goals', projects: 'My Projects' }, {
      goal: 'Goal - It\'s a $x `y` plan',
      project: 'Project - Bob\'s $(id) list',
    });
    const all = prompts(vaultA, vaultB, 'It\'s a $x `y` plan', 'Bob\'s $(id) list');
    runExamples(vaultA, vaultB, all.flatMap(exampleLines));
  });

  it('folders and notes that start with -', () => {
    const { vaultA, vaultB } = seedVaults('vault-a', { goals: '-Goals', projects: '-Projects' }, { goal: '-G', project: '-P' });
    const all = prompts(vaultA, vaultB, './-Goals/-G.md', './-Projects/-P.md');
    expect(all.join('\n')).toContain('goal edit \'./-Goals/-G.md\'');
    expect(all.join('\n')).toContain('project edit \'./-Projects/-P.md\'');
    runExamples(vaultA, vaultB, all.flatMap(exampleLines));
  });

  it('a task named like the project still links to the project, not to itself', () => {
    const { vaultA, vaultB } = seedVaults('vault-a', { goals: 'TaskChute/Goals', projects: 'TaskChute/Projects' }, {
      goal: 'Goal - 講座を出す',
      project: 'LP制作',
    });
    const [, , projectPrompt] = prompts(vaultA, vaultB, '講座を出す', 'LP制作');
    const [line] = exampleLines(projectPrompt).filter(example => exampleArgs(example).slice(2, 4).join(' ') === 'add --project');
    const added = tco(vaultB, exampleArgs(line, { '<タスク名>': 'LP制作' }).filter(arg => arg !== '--dry-run'));
    expect({ status: added.status, stderr: added.stderr }).toEqual({ status: 0, stderr: '' });

    const shown = tco(vaultB, ['--vault', vaultA, 'project', 'show', 'TaskChute/Projects/LP制作.md', '--json']);
    const tasks = (JSON.parse(shown.stdout) as { tasks: Array<{ path: string }> }).tasks.map(task => task.path);
    expect(tasks).toEqual([(JSON.parse(added.stdout) as { filePath: string }).filePath]);
  });

  it('names and lines the AI fills in that start with - (they come after --)', () => {
    const { vaultA, vaultB } = seedVaults('vault-a', { goals: 'TaskChute/Goals', projects: 'TaskChute/Projects' }, {
      goal: 'Goal - 講座を出す',
      project: 'Project - 告知と集客',
    });
    const dashed = Object.fromEntries(Object.entries(EXAMPLE_VALUES)
      .filter(([slot]) => slot.startsWith('<'))
      .map(([slot, value]) => [slot, `- ${value}`]));
    const all = prompts(vaultA, vaultB, '講座を出す', '告知と集客');
    runExamples(vaultA, vaultB, all.flatMap(exampleLines), dashed);
  });
});
