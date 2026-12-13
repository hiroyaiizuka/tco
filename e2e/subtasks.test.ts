import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Sandbox } from './tco';

const DAY = '2026-02-26';

interface TaskRef {
  taskId: string | null;
  title: string;
  filePath: string;
}

describe('tco add / edit / show subtasks CLI E2E (LEV-478)', () => {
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

  it('runs add --parent -> show (parent & child) -> edit --parent -> edit --no-parent and cycle error via dist/tco.js', () => {
    const parent1 = sandbox.json<{ taskId: string; filePath: string }>('add', '親1', '--date', DAY);
    expect(parent1.status).toBe(0);
    const parent2 = sandbox.json<{ taskId: string; filePath: string }>('add', '親2', '--date', DAY);
    expect(parent2.status).toBe(0);

    const child = sandbox.json<{ taskId: string; filePath: string; parent: TaskRef }>(
      'add', '子タスク', '--date', DAY, '--parent', parent1.body.taskId,
    );
    expect(child.status).toBe(0);
    expect(child.body.parent).toEqual({
      taskId: parent1.body.taskId,
      title: '親1',
      filePath: parent1.body.filePath,
    });
    expect(readFileSync(sandbox.path(child.body.filePath), 'utf8')).toContain('parent_task: "[[親1]]"');

    // show on parent1 and child
    const shownParent1 = sandbox.json<{ parent: TaskRef | null; subtasks: TaskRef[] }>('show', parent1.body.taskId, '--date', DAY);
    expect(shownParent1.status).toBe(0);
    expect(shownParent1.body.parent).toBeNull();
    expect(shownParent1.body.subtasks).toEqual([{
      taskId: child.body.taskId,
      title: '子タスク',
      filePath: child.body.filePath,
    }]);

    const shownChild = sandbox.json<{ parent: TaskRef | null; subtasks: TaskRef[] }>('show', child.body.taskId, '--date', DAY);
    expect(shownChild.status).toBe(0);
    expect(shownChild.body.parent).toEqual({
      taskId: parent1.body.taskId,
      title: '親1',
      filePath: parent1.body.filePath,
    });
    expect(shownChild.body.subtasks).toEqual([]);

    // Cycle error: setting parent1's parent to child fails with conflict and writes nothing
    const beforeCycle = snapshot();
    const cycleErr = sandbox.json<{ success: boolean; code: string; error: string }>(
      'edit', parent1.body.taskId, '--parent', child.body.taskId,
    );
    expect(cycleErr.status).toBe(1);
    expect(cycleErr.body).toMatchObject({ success: false, code: 'conflict' });
    expect(snapshot()).toEqual(beforeCycle);

    // Re-parent child from parent1 to parent2
    const reparented = sandbox.json<{ changed: string[]; parent: TaskRef }>(
      'edit', child.body.taskId, '--parent', 'title:親2',
    );
    expect(reparented.status).toBe(0);
    expect(reparented.body.changed).toEqual(['parent_task']);
    expect(reparented.body.parent).toEqual({
      taskId: parent2.body.taskId,
      title: '親2',
      filePath: parent2.body.filePath,
    });

    // Idempotent repeat under TCO_READONLY=1 succeeds with changed: []
    const beforeRepeat = snapshot();
    const repeated = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'edit', child.body.taskId, '--parent', parent2.body.taskId, '--json');
    expect(repeated.status).toBe(0);
    expect(JSON.parse(repeated.stdout)).toMatchObject({ success: true, changed: [] });
    expect(snapshot()).toEqual(beforeRepeat);

    // Unlink with --no-parent
    const unlinked = sandbox.json<{ changed: string[]; parent: TaskRef | null }>(
      'edit', child.body.taskId, '--no-parent',
    );
    expect(unlinked.status).toBe(0);
    expect(unlinked.body.changed).toEqual(['parent_task']);
    expect(unlinked.body.parent).toBeNull();
    expect(readFileSync(sandbox.path(child.body.filePath), 'utf8')).not.toContain('parent_task:');

    const shownAfterUnlink = sandbox.json<{ parent: TaskRef | null; subtasks: TaskRef[] }>('show', parent2.body.taskId, '--date', DAY);
    expect(shownAfterUnlink.body.subtasks).toEqual([]);
  });
});
