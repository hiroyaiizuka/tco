import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { PLUGIN_ID } from '../obsidian/paths';

// LEV-466: AI instructions saved through the real plugin's project "Edit" dialog
// (3.1.1: an AI room with AGENTS.md, linked by `ai_instructions`) are read back
// by `tco project show` / `tco project list` with the same text the plugin hands
// to a run, and tco lists the same tasks the dialog does.

test.use({ vaultSeed: 'fresh' });

const PROJECT = 'TaskChute/Projects/Project - Launch.md';
const ROOM_AGENTS = 'TaskChute/AI/Projects/Project - Launch/AGENTS.md';
const INSTRUCTIONS = '\n  日本語で答える。\n\n# 守ること\n- npm に出す前に必ず聞く。\n  \n';

interface ObsidianFiles {
  vault: {
    getAbstractFileByPath(path: string): unknown;
    createFolder(path: string): Promise<void>;
    create(path: string, data: string): Promise<unknown>;
  };
  metadataCache: {
    getCache(path: string): { frontmatter?: Record<string, unknown> } | null;
    fileToLinktext(file: unknown, sourcePath: string, omitMdExtension?: boolean): string;
    getFirstLinkpathDest(linkpath: string, sourcePath: string): { path: string } | null;
  };
  workspace: { getLeaf(newLeaf: boolean): { openFile(file: unknown): Promise<void> } };
}

interface TcoProject {
  path: string;
  name: string;
  status: string;
  goal: unknown;
  hasInstructions: boolean;
  taskCount: number;
  linkValue: string;
}

async function waitForIndexed(page: Page, filePath: string): Promise<void> {
  await page.waitForFunction(p => {
    const app = window.app as unknown as ObsidianFiles;
    return !!app.metadataCache.getCache(p)?.frontmatter;
  }, filePath);
}

/** Pro is needed for the instructions field; CI has no license, so the dialog's check is answered yes while it is open. */
async function setLicensed(page: Page, licensed: boolean): Promise<void> {
  await page.evaluate(({ id, on }) => {
    const plugin = window.app.plugins.plugins[id] as { licenseManager?: { isActive?: () => boolean } };
    const manager = plugin.licenseManager;
    if (!manager) throw new Error('the plugin has no licenseManager');
    if (on) {
      if (Object.prototype.hasOwnProperty.call(manager, 'isActive')) throw new Error('isActive is already replaced');
      manager.isActive = () => true;
    } else {
      delete manager.isActive;
    }
  }, { id: PLUGIN_ID, on: licensed });
}

/** Opens the project's "Edit" dialog the way a person does: the project note active, then the command. */
async function openEditDialog(page: Page) {
  await page.evaluate(async path => {
    const app = window.app as unknown as ObsidianFiles;
    await app.workspace.getLeaf(true).openFile(app.vault.getAbstractFileByPath(path));
  }, PROJECT);
  expect(await page.evaluate(id => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:edit-project-ai-instructions`)).toBe(true);
  const modal = page.locator('.project-edit-modal');
  await expect(modal).toBeVisible();
  return modal;
}

test('AI instructions saved by the plugin are read by tco project show and list with the same text', async ({ obsidian, tco }) => {
  const { page } = obsidian;

  await page.evaluate(async () => {
    const app = window.app as unknown as ObsidianFiles;
    for (const dir of ['TaskChute/Projects', 'TaskChute/Tasks']) {
      if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
    }
    await app.vault.create('TaskChute/Projects/Project - Launch.md', '---\nstatus: in-progress\n---\n# Launch\n');
    await app.vault.create('TaskChute/Projects/Project - Quiet.md', '---\nstatus: todo\n---\n');
    await app.vault.create('TaskChute/Tasks/Write README.md', '---\ntaskId: tc-task-e2e-proj-1\nproject: "[[Project - Launch]]"\ntags:\n  - task\n---\n');
    await app.vault.create(
      'TaskChute/Tasks/Publish.md',
      '---\ntaskId: tc-task-e2e-proj-2\ntitle: Publish to npm\nproject_path: TaskChute/Projects/Project - Launch.md\ngoal_order: 1\ntags:\n  - task\n---\n',
    );
    await app.vault.create('TaskChute/Tasks/Unrelated.md', '---\ntaskId: tc-task-e2e-proj-3\ntags:\n  - task\n---\n');
  });
  for (const path of [PROJECT, 'TaskChute/Projects/Project - Quiet.md', 'TaskChute/Tasks/Write README.md', 'TaskChute/Tasks/Publish.md']) {
    await waitForIndexed(page, path);
  }

  // Save the instructions through the plugin's own dialog (ProjectInstructionsStore.save makes the AI room).
  await setLicensed(page, true);
  const modal = await openEditDialog(page);
  const dialogName = await modal.locator('.project-edit-title').inputValue();
  const dialogTasks = await modal.locator('.project-edit-tasks__list .project-edit-tasks__name').evaluateAll(
    inputs => inputs.map(input => (input as HTMLInputElement).value),
  );
  await modal.locator('.project-instructions-input').fill(INSTRUCTIONS);
  await modal.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(modal).toBeHidden();
  await expect.poll(() => page.evaluate(path => {
    const app = window.app as unknown as ObsidianFiles;
    return app.metadataCache.getCache(path)?.frontmatter?.ai_instructions ?? null;
  }, PROJECT)).toBe('[[TaskChute/AI/Projects/Project - Launch/AGENTS]]');
  await expect.poll(() => page.evaluate(path => {
    const app = window.app as unknown as ObsidianFiles;
    return app.vault.getAbstractFileByPath(path) !== null;
  }, ROOM_AGENTS)).toBe(true);

  // What the plugin reads back as the instructions: the dialog shows ProjectInstructionsStore.read.
  const reopened = await openEditDialog(page);
  const pluginInstructions = await reopened.locator('.project-instructions-input').inputValue();
  await reopened.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(reopened).toBeHidden();
  await setLicensed(page, false);
  expect(pluginInstructions).toBe(INSTRUCTIONS.trim());

  const linktext = await page.evaluate(path => {
    const app = window.app as unknown as ObsidianFiles;
    return app.metadataCache.fileToLinktext(app.vault.getAbstractFileByPath(path), 'TaskChute/Tasks/New task.md', true);
  }, PROJECT);

  const show = tco.json<{
    success: boolean;
    project: TcoProject & { frontmatter: Record<string, unknown> };
    tasks: Array<{ taskId: string | null; path: string; name: string }>;
    instructions: { path: string; body: string } | null;
    warnings: unknown[];
  }>('project', 'show', 'Launch');
  expect(show.success).toBe(true);
  expect(show.instructions).toEqual({ path: ROOM_AGENTS, body: pluginInstructions });
  expect(show.project).toMatchObject({
    path: PROJECT,
    name: dialogName,
    status: 'in-progress',
    hasInstructions: true,
    taskCount: 2,
    linkValue: `[[${linktext}]]`,
  });
  expect(show.project.frontmatter.ai_instructions).toBe('[[TaskChute/AI/Projects/Project - Launch/AGENTS]]');
  expect(show.tasks.map(task => task.name)).toEqual(dialogTasks);
  expect(show.tasks.map(task => task.taskId)).toEqual(['tc-task-e2e-proj-2', 'tc-task-e2e-proj-1']);
  expect(show.warnings).toEqual([]);

  const resolved = await page.evaluate(link => {
    const app = window.app as unknown as ObsidianFiles;
    return app.metadataCache.getFirstLinkpathDest(link.replace(/^\[\[|\]\]$/g, ''), 'TaskChute/Tasks/New task.md')?.path ?? null;
  }, show.project.linkValue);
  expect(resolved, 'Obsidian resolves linkValue from a task back to the project').toBe(PROJECT);

  const list = tco.json<{ success: boolean; projectsFolder: string; projects: TcoProject[]; warnings: unknown[] }>('project', 'list');
  expect(list).toEqual({
    success: true,
    projectsFolder: 'TaskChute/Projects',
    projects: [
      { path: PROJECT, name: 'Launch', status: 'in-progress', goal: null, hasInstructions: true, taskCount: 2, linkValue: '[[Project - Launch]]' },
      {
        path: 'TaskChute/Projects/Project - Quiet.md',
        name: 'Quiet',
        status: 'todo',
        goal: null,
        hasInstructions: false,
        taskCount: 0,
        linkValue: '[[Project - Quiet]]',
      },
    ],
    warnings: [],
  });
});
