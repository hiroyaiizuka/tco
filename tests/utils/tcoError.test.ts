import { AiTaskStartRefused } from '../../src/utils/aiTask';
import { GoalLookupError } from '../../src/services/goalLookup';
import { ProjectLookupError } from '../../src/services/projectLookup';
import { GOAL_FEATURE_OFF_MESSAGE, GOALS_FOLDER_UNSET_MESSAGE } from '../../src/services/goalConfig';
import { parseTaskSelector } from '../../src/services/taskSelector';
import {
  classifyError,
  ERROR_CODES,
  errorJsonPayload,
  exitCli,
  failCommand,
  TcoError,
  UsageError,
} from '../../src/utils/tcoError';
import { runWriting, type WriteMode } from '../../src/utils/writeGuard';

describe('TcoError and error classification', () => {
  it('defines the exact 9 ErrorCodes', () => {
    expect(ERROR_CODES).toEqual([
      'not_found',
      'ambiguous',
      'readonly',
      'invalid_argument',
      'ai_task',
      'goal_feature_off',
      'conflict',
      'io_error',
      'internal_error',
    ]);
  });

  it('preserves code, exitCode, details, and cause on TcoError', () => {
    const cause = new Error('root');
    const err = new TcoError('ambiguous', 'multiple matches', {
      exitCode: 2,
      details: { candidates: [{ taskId: 'tc-task-1', title: 'A' }] },
      cause,
    });

    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(TcoError);
    expect(err.code).toBe('ambiguous');
    expect(err.exitCode).toBe(2);
    expect(err.details).toEqual({ candidates: [{ taskId: 'tc-task-1', title: 'A' }] });
    expect(err.cause).toBe(cause);
    expect(errorJsonPayload(err)).toEqual({
      success: false,
      error: 'multiple matches',
      code: 'ambiguous',
      candidates: [{ taskId: 'tc-task-1', title: 'A' }],
    });
  });

  it('classifies existing specialized errors while preserving compatibility fields', () => {
    const aiErr = new AiTaskStartRefused('Digest');
    expect(aiErr).toBeInstanceOf(TcoError);
    expect(aiErr.reason).toBe('ai-task');
    expect(errorJsonPayload(aiErr)).toEqual({
      success: false,
      error: aiErr.message,
      code: 'ai_task',
      reason: 'ai-task',
      isAiTask: true,
    });

    const goalOff = new GoalLookupError(GOAL_FEATURE_OFF_MESSAGE);
    expect(classifyError(goalOff).code).toBe('goal_feature_off');

    const goalUnset = new GoalLookupError(GOALS_FOLDER_UNSET_MESSAGE);
    expect(classifyError(goalUnset).code).toBe('goal_feature_off');

    const goalMissing = new GoalLookupError('Goal not found: "X"');
    expect(classifyError(goalMissing).code).toBe('not_found');

    const goalAmbig = new GoalLookupError('2 goals', [{ path: 'a.md', name: 'A' }, { path: 'b.md', name: 'A' }]);
    expect(errorJsonPayload(goalAmbig)).toEqual({
      success: false,
      error: '2 goals',
      code: 'ambiguous',
      candidates: [{ path: 'a.md', name: 'A' }, { path: 'b.md', name: 'A' }],
    });

    const projMissing = new ProjectLookupError('Project not found: "P"');
    expect(classifyError(projMissing).code).toBe('not_found');

    const projAmbig = new ProjectLookupError('2 projects', [{ path: 'p1.md', name: 'P' }, { path: 'p2.md', name: 'P' }]);
    expect(classifyError(projAmbig).code).toBe('ambiguous');

    const usage = new UsageError('Nothing to edit.');
    expect(classifyError(usage).code).toBe('invalid_argument');
  });

  it('classifies Node FS ErrnoExceptions including cross-realm error objects', () => {
    const enoent = Object.assign(new Error('no such file'), { code: 'ENOENT' });
    expect(classifyError(enoent)).toEqual({ message: 'no such file', code: 'not_found', exitCode: 1 });

    const eacces = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    expect(classifyError(eacces)).toEqual({ message: 'permission denied', code: 'io_error', exitCode: 1 });

    // Cross-realm object (not instanceof Error)
    const crossRealm = { code: 'EROFS', message: 'read-only file system' };
    expect(classifyError(crossRealm)).toEqual({ message: 'read-only file system', code: 'io_error', exitCode: 1 });

    expect(classifyError(new Error('unexpected'))).toEqual({ message: 'unexpected', code: 'internal_error', exitCode: 1 });
    expect(classifyError('raw string')).toEqual({ message: 'raw string', code: 'internal_error', exitCode: 1 });
  });
});

describe('parseTaskSelector', () => {
  it('accepts valid taskId, running, and title:<name>', () => {
    expect(parseTaskSelector('tc-task-abc-123')).toEqual({ kind: 'id', taskId: 'tc-task-abc-123' });
    expect(parseTaskSelector('running')).toEqual({ kind: 'running' });
    expect(parseTaskSelector('title:  Daily standup  ')).toEqual({ kind: 'title', query: 'Daily standup' });
    expect(parseTaskSelector('title:か\u3099')).toEqual({ kind: 'title', query: 'が' });
  });

  it.each([
    [''],
    ['bad-id'],
    ['__proto__'],
    ['title:'],
    ['title:   '],
    ['title:a\nb'],
    [`title:${'a'.repeat(256)}`],
  ])('rejects invalid selector %j with invalid_argument', input => {
    try {
      parseTaskSelector(input);
      fail('expected parseTaskSelector to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(TcoError);
      expect((err as TcoError).code).toBe('invalid_argument');
    }
  });
});

describe('writeGuard exit boundary and buffer preservation', () => {
  let exitSpy: jest.SpyInstance;
  let logSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    exitSpy.mockRestore();
    logSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it.each<WriteMode>(['dry-run', 'readonly', 'read-only-command'])(
    '%s: failCommand in JSON prints once (no duplicate) and propagates exitCode (1 and 2)',
    async mode => {
      const originalLog = console.log;

      await runWriting(mode, true, async () => {
        failCommand(new TcoError('not_found', 'missing item', { exitCode: 1 }), { json: true });
      });

      expect(console.log).toBe(originalLog);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(logSpy.mock.calls[0][0] as string)).toEqual({
        success: false,
        error: 'missing item',
        code: 'not_found',
      });

      logSpy.mockClear();
      exitSpy.mockClear();

      await runWriting(mode, true, async () => {
        failCommand(new TcoError('conflict', 'needs confirmation', { exitCode: 2 }), { json: true });
      });

      expect(console.log).toBe(originalLog);
      expect(exitSpy).toHaveBeenCalledWith(2);
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(logSpy.mock.calls[0][0] as string)).toEqual({
        success: false,
        error: 'needs confirmation',
        code: 'conflict',
      });
    },
  );

  it.each<WriteMode>(['readonly', 'read-only-command'])(
    '%s: flushes held stdout buffer when exiting with exitCode 2 and no writes in human and JSON modes',
    async mode => {
      const originalLog = console.log;

      // Human mode: buffered stdout before exitCli(2) must not be lost
      await runWriting(mode, false, async () => {
        console.log('Preview line 1');
        console.log('Preview line 2');
        exitCli(2);
      });

      expect(console.log).toBe(originalLog);
      expect(exitSpy).toHaveBeenCalledWith(2);
      expect(logSpy.mock.calls.map(c => c[0])).toEqual(['Preview line 1', 'Preview line 2']);

      logSpy.mockClear();
      exitSpy.mockClear();

      // JSON mode: a non-error JSON payload held in buffer before exitCli(2) must be flushed once
      await runWriting(mode, true, async () => {
        console.log(JSON.stringify({ success: true, needsConfirmation: true }));
        exitCli(2);
      });

      expect(console.log).toBe(originalLog);
      expect(exitSpy).toHaveBeenCalledWith(2);
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(logSpy.mock.calls[0][0] as string)).toEqual({
        success: true,
        needsConfirmation: true,
      });
    },
  );

  it('enforces readonly refusal and dry-run formatting when a write command plans writes and calls exitCli(2)', async () => {
    // readonly + planned write + exitCli(2) => refused with code: readonly and exit 1
    await runWriting('readonly', true, async plan => {
      plan!.record('write', '/tmp/planned.md', 'body');
      console.log(JSON.stringify({ success: true, needsConfirmation: true }));
      exitCli(2);
    });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(logSpy.mock.calls[0][0] as string)).toEqual({
      success: false,
      error: 'TCO_READONLY is set; refusing to write',
      code: 'readonly',
      plannedWrites: [{ op: 'write', path: '/tmp/planned.md', bytes: 4 }],
    });

    logSpy.mockClear();
    errorSpy.mockClear();
    exitSpy.mockClear();

    // dry-run + planned write + exitCli(2) in JSON => adds dryRun & plannedWrites and exits 2
    await runWriting('dry-run', true, async plan => {
      plan!.record('write', '/tmp/planned.md', 'body');
      console.log(JSON.stringify({ success: true, needsConfirmation: true }));
      exitCli(2);
    });

    expect(exitSpy).toHaveBeenCalledWith(2);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(logSpy.mock.calls[0][0] as string)).toEqual({
      success: true,
      needsConfirmation: true,
      dryRun: true,
      plannedWrites: [{ op: 'write', path: '/tmp/planned.md', bytes: 4 }],
    });

    logSpy.mockClear();
    exitSpy.mockClear();

    // dry-run + planned write + exitCli(2) in human mode => adds [dry-run] prefix & Planned writes and exits 2
    await runWriting('dry-run', false, async plan => {
      plan!.record('write', '/tmp/planned.md', 'body');
      console.log('Preview line 1');
      exitCli(2);
    });

    expect(exitSpy).toHaveBeenCalledWith(2);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy.mock.calls[0][0]).toBe([
      '[dry-run] Preview line 1',
      '[dry-run] Planned writes (1):',
      '[dry-run]   write  /tmp/planned.md (4 bytes)',
    ].join('\n'));

    logSpy.mockClear();
    exitSpy.mockClear();

    // dry-run + no output + no writes + exitCli(2) => still exits 2
    await runWriting('dry-run', true, async () => {
      exitCli(2);
    });

    expect(exitSpy).toHaveBeenCalledWith(2);
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('includes code: readonly and code: internal_error on writeGuard refusals', async () => {
    await runWriting('readonly', true, async plan => {
      plan!.record('write', '/tmp/a.md', 'hi');
    });
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(JSON.parse(logSpy.mock.calls[0][0] as string)).toEqual({
      success: false,
      error: 'TCO_READONLY is set; refusing to write',
      code: 'readonly',
      plannedWrites: [{ op: 'write', path: '/tmp/a.md', bytes: 2 }],
    });

    logSpy.mockClear();
    exitSpy.mockClear();

    await runWriting('read-only-command', true, async plan => {
      plan!.record('write', '/tmp/b.md', 'x');
    });
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(JSON.parse(logSpy.mock.calls[0][0] as string)).toEqual({
      success: false,
      error: 'This command only reads, yet it tried to write; refused under --dry-run / TCO_READONLY',
      code: 'internal_error',
      plannedWrites: [{ op: 'write', path: '/tmp/b.md', bytes: 1 }],
    });
  });
});
