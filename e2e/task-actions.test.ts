import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Sandbox } from './tco';

const DAY = '2026-02-26';

interface TaskAction {
  type: 'open_url' | 'run_ai_task';
  url?: string;
  openIn?: 'obsidian' | 'browser';
  taskId?: string;
}

describe('tco add / edit / show task_actions CLI E2E (LEV-477)', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(() => {
    sandbox.dispose();
  });

  function snapshot(): Record<string, string> {
    const files: Record<string, string> = {};
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const abs = join(dir, entry);
        if (statSync(abs).isDirectory()) walk(abs);
        else files[relative(sandbox.root, abs)] = createHash('sha256').update(readFileSync(abs)).digest('hex');
      }
    };
    walk(sandbox.root);
    return files;
  }

  it('runs add -> show -> edit (replace, idempotent repeat, --no-action) and error paths via dist/tco.js', () => {
    const aiAdded = sandbox.json<{ taskId: string }>('add', 'AIサマリー', '--date', DAY, '--ai', '--prompt', 'Summarize');
    expect(aiAdded.status).toBe(0);
    const aiTaskId = aiAdded.body.taskId;

    const added = sandbox.json<{ success: boolean; taskId: string; filePath: string; actions: TaskAction[] }>(
      'add', '朝会', '--date', DAY,
      '--action-url', 'https://zoom.us/j/1', '--open-in', 'browser',
      '--action-ai', 'title:AIサマリー',
      '--action-url', 'https://example.com/notes',
    );
    expect(added.status).toBe(0);
    expect(added.body.actions).toEqual([
      { type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'browser' },
      { type: 'run_ai_task', taskId: aiTaskId },
      { type: 'open_url', url: 'https://example.com/notes', openIn: 'obsidian' },
    ]);

    const rawAfterAdd = readFileSync(sandbox.path(added.body.filePath), 'utf8');
    expect(rawAfterAdd).toContain('open_in: browser');
    expect(rawAfterAdd).not.toContain('open_in: obsidian');

    const shown = sandbox.json<{ actions: TaskAction[] }>('show', added.body.taskId, '--date', DAY);
    expect(shown.status).toBe(0);
    expect(shown.body.actions).toEqual(added.body.actions);

    const replaced = sandbox.json<{ changed: string[]; actions: TaskAction[] }>(
      'edit', added.body.taskId,
      '--action-url', 'https://example.com/only',
    );
    expect(replaced.status).toBe(0);
    expect(replaced.body.changed).toEqual(['task_actions']);
    expect(replaced.body.actions).toEqual([{ type: 'open_url', url: 'https://example.com/only', openIn: 'obsidian' }]);

    const beforeRepeat = snapshot();
    const repeated = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'edit', added.body.taskId, '--action-url', 'https://example.com/only', '--json');
    expect(repeated.status).toBe(0);
    expect(JSON.parse(repeated.stdout)).toMatchObject({ success: true, changed: [] });
    expect(snapshot()).toEqual(beforeRepeat);

    const cleared = sandbox.json<{ changed: string[]; actions: TaskAction[] }>('edit', added.body.taskId, '--no-action');
    expect(cleared.status).toBe(0);
    expect(cleared.body.changed).toEqual(['task_actions']);
    expect(cleared.body.actions).toEqual([]);
    expect(readFileSync(sandbox.path(added.body.filePath), 'utf8')).not.toContain('task_actions:');

    const shownAfterClear = sandbox.json<{ actions: TaskAction[] }>('show', added.body.taskId, '--date', DAY);
    expect(shownAfterClear.body.actions).toEqual([]);

    // Error cases leave Vault & HOME untouched
    const beforeErrors = snapshot();
    const badUrl = sandbox.json<{ success: boolean; code: string }>('add', 'BadUrl', '--action-url', 'javascript:alert(1)');
    expect(badUrl.status).toBe(1);
    expect(badUrl.body).toMatchObject({ success: false, code: 'invalid_argument' });

    const missingAi = sandbox.json<{ success: boolean; code: string }>('add', 'MissingAi', '--action-ai', 'tc-task-no-such-ai');
    expect(missingAi.status).toBe(1);
    expect(missingAi.body).toMatchObject({ success: false, code: 'not_found' });

    const nonAi = sandbox.json<{ success: boolean; code: string }>('add', 'NonAi', '--action-ai', added.body.taskId);
    expect(nonAi.status).toBe(1);
    expect(nonAi.body).toMatchObject({ success: false, code: 'ai_task' });

    const selfRef = sandbox.json<{ success: boolean; code: string }>('edit', aiTaskId, '--action-ai', aiTaskId);
    expect(selfRef.status).toBe(1);
    expect(selfRef.body).toMatchObject({ success: false, code: 'conflict' });

    const conflictFlag = sandbox.json<{ success: boolean; code: string }>('edit', added.body.taskId, '--no-action', '--action-url', 'https://example.com');
    expect(conflictFlag.status).toBe(1);
    expect(conflictFlag.body).toMatchObject({ success: false, code: 'invalid_argument' });

    expect(snapshot()).toEqual(beforeErrors);
  });
});
