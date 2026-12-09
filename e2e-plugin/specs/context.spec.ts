import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { PLUGIN_ID } from '../obsidian/paths';

// LEV-467: `tco context --format prompt` prints, character for character, what
// the real plugin (3.1.1, in Japanese) puts at the head of an AI task's first
// prompt: the goal path and the project's AI instructions. The plugin's prompt
// is the one its AiTaskManager.prepareRun composes, which starts nothing.

test.use({ vaultSeed: 'fresh', language: 'ja' });

const SEPARATOR = '\n\n---\n\n';
const LONG_INSTRUCTIONS = `日本語で答える。\n\n${'😀'.repeat(10)}${'お'.repeat(4100)}`;

/** The 4-goal chain: the task's own goal is the last; the top one is left out of its goal path. */
const FILES: Array<[string, string]> = [
  ['TaskChute/Goals/Goal - 会社を伸ばす.md', '---\nstatus: in-progress\n---\n## 目的\n\n売上を倍にする\n\n## 達成ライン\n\n年商 2 億\n'],
  ['TaskChute/Goals/Goal - 講座を出す.md', `---\nparent_goal: "[[Goal - 会社を伸ばす]]"\n---\n## 目的\n${'う'.repeat(2000)}\n## 達成ライン\n12/23 に公開\n`],
  ['TaskChute/Goals/Goal - 集客する.md', '---\nparent_goal: "[[Goal - 講座を出す]]"\n---\n## Purpose\nFill the seats\n'],
  ['TaskChute/Goals/Goal - 広告.md', `---\nparent_goal: "[[Goal - 集客する]]"\n---\n### 目的\n${'え'.repeat(2000)}\n`],
  [
    'TaskChute/Projects/Project - 配布.md',
    '---\ntitle: 配布の準備\nstatus: in-progress\ngoal: "[[Goal - 集客する]]"\nai_instructions: "[[TaskChute/AI/Projects/Project - 配布/AGENTS]]"\n---\n',
  ],
  ['TaskChute/AI/Projects/Project - 配布/AGENTS.md', `\n${LONG_INSTRUCTIONS}\n`],
  ['TaskChute/Projects/Project - 単独.md', '---\nai_instructions: "[[TaskChute/AI/Projects/Project - 単独/AGENTS]]"\n---\n'],
  ['TaskChute/AI/Projects/Project - 単独/AGENTS.md', 'npm に出す前に必ず聞く。\n'],
  [
    'TaskChute/Tasks/広告文.md',
    '---\ntaskId: tc-task-e2e-ctx-1\ngoal: "[[Goal - 広告]]"\nproject: "[[Project - 配布]]"\nai_task: true\nai_task_host: claude\ntags:\n  - task\n---\n\n## Prompt\n\n広告文の下書きを作る。\n',
  ],
  [
    'TaskChute/Tasks/単独.md',
    '---\ntaskId: tc-task-e2e-ctx-2\nproject: "[[Project - 単独]]"\nai_task: true\nai_task_host: claude\ntags:\n  - task\n---\n\n## Prompt\n\nREADME を直す。\n',
  ],
  ['TaskChute/Goals/Goal - 境目.md', '---\nstatus: in-progress\n---\n## 目的\nx\n'],
  [
    'TaskChute/Tasks/境目.md',
    '---\ntaskId: tc-task-e2e-ctx-3\ngoal: "[[Goal - 境目]]"\nai_task: true\nai_task_host: claude\ntags:\n  - task\n---\n\n## Prompt\n\n境目を試す。\n',
  ],
];

interface ObsidianVault {
  vault: {
    getAbstractFileByPath(path: string): unknown;
    createFolder(path: string): Promise<void>;
    create(path: string, data: string): Promise<unknown>;
    modify(file: unknown, data: string): Promise<void>;
  };
  metadataCache: { getCache(path: string): { frontmatter?: unknown } | null };
}

async function writeNotes(page: Page, files: Array<[string, string]>): Promise<void> {
  await page.evaluate(async notes => {
    const app = window.app as unknown as ObsidianVault;
    for (const [file, content] of notes) {
      const parts = file.split('/').slice(0, -1);
      for (let depth = 1; depth <= parts.length; depth += 1) {
        const dir = parts.slice(0, depth).join('/');
        if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
      }
      await app.vault.create(file, content);
    }
  }, files);
  await page.waitForFunction(paths => paths.every(p => {
    const app = window.app as unknown as ObsidianVault;
    return !!app.metadataCache.getCache(p)?.frontmatter;
  }), files.map(([file]) => file).filter(file => !file.endsWith('AGENTS.md')));
}

/** Writes the bytes to disk past Obsidian, as another app would, and waits until Obsidian has indexed each file. */
async function writeFilesOnDisk(page: Page, vaultDir: string, files: Array<[string, string]>): Promise<void> {
  for (const [file, content] of files) {
    fs.mkdirSync(path.dirname(path.join(vaultDir, file)), { recursive: true });
    fs.writeFileSync(path.join(vaultDir, file), content, 'utf8');
  }
  await page.waitForFunction(paths => paths.every(p => {
    const app = window.app as unknown as ObsidianVault;
    return !!app.vault.getAbstractFileByPath(p) && !!app.metadataCache.getCache(p);
  }), files.map(([file]) => file));
}

/**
 * Goals on, AI tasks on in headless mode with a stand-in claude, and the
 * plugin's license stubbed active the way its own E2E does (tests/e2e/helpers/aiTask.ts),
 * so the plugin builds its AiTaskManager.
 */
async function enableGoalsAndAiTasks(page: Page, claudePath: string): Promise<void> {
  await page.evaluate(async ([id, claude]) => {
    const plugin = window.app.plugins.plugins[id] as {
      settings: Record<string, unknown>;
      saveSettings(): Promise<void>;
      licenseManager: { isActive: () => boolean; state: unknown; listeners: Set<(state: unknown) => void> };
    };
    plugin.settings.goalFeatureEnabled = true;
    plugin.settings.goalsFolder = 'TaskChute/Goals';
    plugin.settings.aiTaskEnabled = true;
    plugin.settings.aiTaskRunMode = 'headless';
    plugin.settings.aiTaskClaudePath = claude;
    await plugin.saveSettings();
    const active = { status: 'active' };
    plugin.licenseManager.state = active;
    plugin.licenseManager.isActive = () => true;
    for (const listener of plugin.licenseManager.listeners) listener(active);
  }, [PLUGIN_ID, claudePath] as const);
  await page.waitForFunction(id => !!(window.app.plugins.plugins[id] as { aiTaskManager?: unknown }).aiTaskManager, PLUGIN_ID);
}

async function rewriteNote(page: Page, file: string, content: string): Promise<void> {
  await page.evaluate(async ([target, data]) => {
    const app = window.app as unknown as ObsidianVault;
    await app.vault.modify(app.vault.getAbstractFileByPath(target), data);
  }, [file, content] as const);
}

/** The first prompt the plugin would hand the AI for this task note. */
async function pluginPrompt(page: Page, taskPath: string): Promise<string> {
  return page.evaluate(async ([id, file]) => {
    const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { prepareRun(file: unknown): Promise<{ prompt: string }> } };
    const note = (window.app as unknown as ObsidianVault).vault.getAbstractFileByPath(file);
    return (await plugin.aiTaskManager.prepareRun(note)).prompt;
  }, [PLUGIN_ID, taskPath] as const);
}

test('tco context --format prompt is the head of the prompt the plugin gives an AI task', async ({ obsidian, tco }) => {
  const { page } = obsidian;
  const claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tco-plugin-e2e-claude-'));
  try {
    const claude = path.join(claudeDir, 'claude');
    fs.writeFileSync(claude, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    expect(await page.evaluate(() => window.app.vault.adapter.basePath), 'tco and the plugin name notes under the same vault folder').toBe(obsidian.vaultDir);

    await writeNotes(page, FILES);
    await enableGoalsAndAiTasks(page, claude);

    const context = (taskId: string): string => {
      const result = tco.run('context', taskId, '--format', 'prompt');
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.endsWith('\n')).toBe(true);
      return result.stdout.slice(0, -1);
    };

    // Own goal (4 goals deep) with long purposes, and instructions over 4000 characters.
    const withGoals = context('tc-task-e2e-ctx-1');
    const [goalBlock, instructionsBlock, ...rest] = withGoals.split(SEPARATOR);
    expect(rest).toEqual([]);
    expect(goalBlock).toContain(`## 1. 講座を出す\n\n目的：${'う'.repeat(160)}…\n\n達成ライン：12/23 に公開`);
    expect(goalBlock).toContain(`## 3. 広告\n\n目的：${'え'.repeat(2000)}\n\nノート：${path.join(obsidian.vaultDir, 'TaskChute/Goals/Goal - 広告.md')}`);
    expect(goalBlock).not.toContain('会社を伸ばす');
    expect(instructionsBlock).toContain('Standing instructions for the project "配布".');
    expect(instructionsBlock).toContain(`Read the rest in: ${path.join(obsidian.vaultDir, 'TaskChute/AI/Projects/Project - 配布/AGENTS.md')}]`);

    const pluginWithGoals = await pluginPrompt(page, 'TaskChute/Tasks/広告文.md');
    expect(pluginWithGoals.startsWith('# ゴールの道筋\n'), 'the plugin writes in Japanese').toBe(true);
    // Without a recipe the plugin asks for a progress report at the end of the goal path; tco leaves that line out.
    const progress = '終わったら、最後の報告の終わりに、この作業で「広告」の達成ラインにどこまで近づいたかを書いてください。';
    expect(pluginWithGoals).toBe([`${goalBlock}\n\n${progress}`, instructionsBlock, '広告文の下書きを作る。'].join(SEPARATOR));

    // Instructions alone: tco's output is the plugin's prompt up to the task's own request.
    const alone = context('tc-task-e2e-ctx-2');
    expect(alone.startsWith('# Project instructions\n')).toBe(true);
    expect(await pluginPrompt(page, 'TaskChute/Tasks/単独.md')).toBe(`${alone}${SEPARATOR}README を直す。`);

    // A goal path of exactly 3000 characters without the progress request: the plugin counts the
    // request toward the limit, so it shortens the purpose, and tco shortens it the same way.
    const withOneCharacter = context('tc-task-e2e-ctx-3');
    const purpose = 'か'.repeat(3000 - (Array.from(withOneCharacter).length - 1));
    await rewriteNote(page, 'TaskChute/Goals/Goal - 境目.md', `---\nstatus: in-progress\n---\n## 目的\n${purpose}\n`);
    const boundary = context('tc-task-e2e-ctx-3');
    expect(boundary).toContain(`## 1. 境目\n\n目的：${'か'.repeat(160)}…\n`);
    const boundaryProgress = '終わったら、最後の報告の終わりに、この作業で「境目」の達成ラインにどこまで近づいたかを書いてください。';
    expect(await pluginPrompt(page, 'TaskChute/Tasks/境目.md')).toBe(`${boundary}\n\n${boundaryProgress}${SEPARATOR}境目を試す。`);

    // A goal note and an instructions note saved by another app with a byte order mark.
    await writeFilesOnDisk(page, obsidian.vaultDir, [
      ['TaskChute/Goals/Goal - 印付き.md', '\uFEFF## 目的\n印付きの目的\n'],
      ['TaskChute/AI/Projects/Project - 印付き/AGENTS.md', '\uFEFF---\nfoo: bar\n---\n印付きの指示。\n'],
    ]);
    await writeNotes(page, [
      ['TaskChute/Projects/Project - 印付き.md', '---\nai_instructions: "[[TaskChute/AI/Projects/Project - 印付き/AGENTS]]"\n---\n'],
      [
        'TaskChute/Tasks/印付き.md',
        '---\ntaskId: tc-task-e2e-ctx-4\ngoal: "[[Goal - 印付き]]"\nproject: "[[Project - 印付き]]"\nai_task: true\nai_task_host: claude\ntags:\n  - task\n---\n\n## Prompt\n\n印付きを試す。\n',
      ],
    ]);
    const pluginWithMarks = await pluginPrompt(page, 'TaskChute/Tasks/印付き.md');
    expect(pluginWithMarks, 'Obsidian reads the goal note without its byte order mark').toContain('目的：印付きの目的');
    expect(pluginWithMarks, 'Obsidian reads the instructions without their byte order mark').not.toContain('foo: bar');
    const [markedGoal, markedInstructions, ...markedRest] = context('tc-task-e2e-ctx-4').split(SEPARATOR);
    expect(markedRest).toEqual([]);
    const markedProgress = '終わったら、最後の報告の終わりに、この作業で「印付き」の達成ラインにどこまで近づいたかを書いてください。';
    expect(pluginWithMarks).toBe([`${markedGoal}\n\n${markedProgress}`, markedInstructions, '印付きを試す。'].join(SEPARATOR));
  } finally {
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});
