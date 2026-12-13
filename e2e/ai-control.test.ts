import { existsSync } from 'node:fs';
import { Sandbox } from './tco';

describe('tco ai start / stop / close (CLI E2E — safe non-dispatch paths only)', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(() => {
    sandbox.dispose();
    expect(existsSync(sandbox.root)).toBe(false);
  });

  function addAiTask(name: string): string {
    const added = sandbox.json<{ success: boolean; taskId: string }>('add', name, '--ai', '--prompt', 'Test prompt');
    expect(added.status).toBe(0);
    return added.body.taskId;
  }

  function addHumanTask(name: string): string {
    const added = sandbox.json<{ success: boolean; taskId: string }>('add', name);
    expect(added.status).toBe(0);
    return added.body.taskId;
  }

  it('ai start / stop / close --dry-run --json plan the exact obsidian://taskchute URIs without firing them', () => {
    const aiId = addAiTask('Daily AI');

    const startDry = sandbox.json<{
      success: boolean;
      action: string;
      dryRun: boolean;
      plannedWrites: Array<{ op: string; path: string }>;
    }>('ai', 'start', aiId, '--dry-run');
    expect(startDry.status).toBe(0);
    expect(startDry.body).toMatchObject({
      success: true,
      action: 'ai-start',
      dryRun: true,
      plannedWrites: [{
        op: 'uri',
        path: `obsidian://taskchute?vault=vault&op=start-ai&requestId=<new requestId>&taskId=${aiId}`,
      }],
    });

    const stopDry = sandbox.json<{
      success: boolean;
      action: string;
      dryRun: boolean;
      plannedWrites: Array<{ op: string; path: string }>;
    }>('ai', 'stop', aiId, '--timer', '--dry-run');
    expect(stopDry.status).toBe(0);
    expect(stopDry.body).toMatchObject({
      success: true,
      action: 'ai-stop',
      dryRun: true,
      plannedWrites: [{
        op: 'uri',
        path: `obsidian://taskchute?vault=vault&op=stop-timer&requestId=<new requestId>&taskId=${aiId}`,
      }],
    });

    const stopRunTimerDry = sandbox.json<{
      success: boolean;
      plannedWrites: Array<{ op: string; path: string }>;
    }>('ai', 'stop', '--run', 'ai-run-1', '--timer', '--dry-run');
    expect(stopRunTimerDry.status).toBe(0);
    expect(stopRunTimerDry.body.plannedWrites).toEqual([{
      op: 'uri',
      path: 'obsidian://taskchute?vault=vault&op=ai-status&requestId=<new requestId>',
    }]);

    const closeDry = sandbox.json<{
      success: boolean;
      action: string;
      scope: string;
      dryRun: boolean;
      plannedWrites: Array<{ op: string; path: string }>;
    }>('ai', 'close', '--scope', 'all', '--dry-run');
    expect(closeDry.status).toBe(0);
    expect(closeDry.body).toMatchObject({
      success: true,
      action: 'ai-close',
      scope: 'all',
      dryRun: true,
      plannedWrites: [{
        op: 'uri',
        path: 'obsidian://taskchute?vault=vault&op=close-ai-tabs&requestId=<new requestId>&scope=all',
      }],
    });
  });

  it('TCO_READONLY=1 refuses ai start, ai stop, and ai close with code readonly and plannedWrites', () => {
    const aiId = addAiTask('Readonly AI');

    for (const args of [
      ['ai', 'start', aiId, '--json'],
      ['ai', 'stop', aiId, '--json'],
      ['ai', 'close', '--json'],
    ]) {
      const result = sandbox.runWithEnv({ TCO_READONLY: '1' }, ...args);
      expect(result.status).toBe(1);
      const body = JSON.parse(result.stdout) as { success: boolean; code: string; plannedWrites: Array<{ op: string }> };
      expect(body).toMatchObject({
        success: false,
        code: 'readonly',
      });
      expect(body.plannedWrites[0]?.op).toBe('uri');
    }
  });

  it('rejects missing task, human task, and invalid arguments before URI dispatch', () => {
    const aiId = addAiTask('Valid AI');
    const humanId = addHumanTask('Human Task');

    const notFound = sandbox.json<{ success: boolean; code: string }>('ai', 'start', 'tc-task-missing');
    expect(notFound.status).toBe(1);
    expect(notFound.body).toMatchObject({ success: false, code: 'not_found' });

    const human = sandbox.json<{ success: boolean; code: string }>('ai', 'start', humanId);
    expect(human.status).toBe(1);
    expect(human.body).toMatchObject({ success: false, code: 'ai_task' });

    const stopNeither = sandbox.json<{ success: boolean; code: string }>('ai', 'stop');
    expect(stopNeither.status).toBe(1);
    expect(stopNeither.body).toMatchObject({ success: false, code: 'invalid_argument' });

    const stopBoth = sandbox.json<{ success: boolean; code: string }>('ai', 'stop', aiId, '--run', 'ai-run-1');
    expect(stopBoth.status).toBe(1);
    expect(stopBoth.body).toMatchObject({ success: false, code: 'invalid_argument' });

    const closeBadScope = sandbox.json<{ success: boolean; code: string }>('ai', 'close', '--scope', 'invalid');
    expect(closeBadScope.status).toBe(1);
    expect(closeBadScope.body).toMatchObject({ success: false, code: 'invalid_argument' });

    const closeBoth = sandbox.json<{ success: boolean; code: string }>('ai', 'close', aiId, '--run', 'ai-run-1');
    expect(closeBoth.status).toBe(1);
    expect(closeBoth.body).toMatchObject({ success: false, code: 'invalid_argument' });
  });
});
