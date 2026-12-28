import { readFileSync, writeFileSync } from 'node:fs';
import { diskTree } from './externalMarker';
import { Sandbox } from './tco';

// LEV-708, LEV-750, LEV-751: the built CLI, with the commands a refusal gives typed as they are.
// The combinations of row, note kind, day and selector are in tests/integration/move-running.test.ts.

interface Row { taskId: string; state: string; slotKey: string }
type Body = Record<string, unknown>;

describe('計測中・終えた行の move（ビルド済み CLI）', () => {
  const day = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(Date.now() + offset * 86_400_000);
  const [TODAY, TOMORROW] = [day(0), day(1)];
  let sandbox: Sandbox;
  let taskId: string;

  beforeEach(() => {
    sandbox = new Sandbox();
    taskId = String(sandbox.json('add', '資料を作る', '--date', TODAY).body.taskId);
    expect(sandbox.json('start', taskId).body).toMatchObject({ success: true, date: TODAY });
  });
  afterEach(() => sandbox.dispose());

  const rows = (date: string) => sandbox.json<{ tasks: Row[] }>('list', date).body.tasks
    .filter(row => row.taskId === taskId).map(row => `${row.state} ${row.slotKey}`);

  function refused(...args: string[]): string {
    const before = diskTree(sandbox);
    const { status, body } = sandbox.json<Body>(...args);
    expect({ status, ...body }).toMatchObject({ status: 1, success: false, code: 'conflict' });
    expect(diskTree(sandbox)).toEqual(before);
    return String(body.error);
  }

  /** Types the `verb` command the error gives, with the instanceId it names. */
  function typeAs(error: string, verb: string): void {
    const [, typed] = new RegExp(`"tco (${verb} [^"]+)"`, 'u').exec(error) ?? [];
    const [, instanceId] = /instanceId: (.+)$/u.exec(error) ?? [];
    expect(sandbox.json(...typed.replace('<instanceId>', instanceId).split(' ')).status).toBe(0);
  }

  it.each(['stop', 'reset'])('move --date は計測中なら何も書かずに断り、案内の %s を打った後は同じ move が通る', verb => {
    const move = ['move', taskId, '--date', TOMORROW];
    const errors = [refused(...move), refused(...move, '--dry-run'), refused(...move, '--slot', 'none')];
    expect(new Set(errors).size).toBe(1);

    typeAs(errors[0], verb);

    expect(sandbox.json(...move).status).toBe(0);
    expect(rows(TOMORROW)).toEqual([expect.stringMatching('^idle ')]);
    expect(rows(TODAY)).toEqual(verb === 'stop' ? [expect.stringMatching('^done ')] : []);
  });

  // LEV-708: `running` names a timer, and once it is stopped the taskId of the error is what is left to go on with.
  it.each([
    ['元の行', 'delete', []],
    ['元の行', 'move', ['--date', TOMORROW]],
    ['複製', 'delete', []],
    ['複製', 'move', ['--date', TOMORROW]],
    ['複製', 'move', ['--slot', 'none']],
  ])('%sが計測中の %s running %j は何も書かずに断り、案内の stop と taskId を打つと最後まで通る', (who, command, options) => {
    if (who === '複製') {
      const { instanceId } = sandbox.json<Body>('duplicate', taskId).body;
      expect(sandbox.json('reset', taskId).status).toBe(0);
      expect(sandbox.json('start', taskId, '--instance', String(instanceId)).status).toBe(0);
    }
    const error = refused(command, 'running', ...options);
    expect(refused(command, 'running', ...options, '--dry-run')).toBe(error);

    typeAs(error, 'stop');

    expect(sandbox.json(command, 'running', ...options).body).toMatchObject({ success: false, code: 'not_found' });
    const [, again, option, date] = /again with (\S+) in the place of running and (--\S+) (\S+)(?: \(a day its own row is on the list\))?, which/u.exec(error) ?? [];
    expect(date).toBe(who === '複製' ? '<date>' : TODAY);
    expect(sandbox.json(command, again, ...options, option, date.replace('<date>', TODAY)).body).toMatchObject({ success: true, taskId });
  });

  it('show running は、計測中の行を消した後、標準エラーに1行だけ警告し、答えは変えない', () => {
    expect(sandbox.run('show', 'running', '--json').stderr).toBe('');
    const state = `TaskChute/Log/${TODAY.slice(0, 7)}-state.json`;
    const month = JSON.parse(readFileSync(sandbox.path(state), 'utf8')) as { days: Record<string, Body> };
    month.days[TODAY] = { ...month.days[TODAY], deletedInstances: [{ taskId, instanceId: `${taskId}::${TODAY}`, deletionType: 'temporary', deletedAt: Date.now() }] };
    writeFileSync(sandbox.path(state), JSON.stringify(month));

    const { status, stdout, stderr } = sandbox.run('show', 'running', '--json');

    expect({ status, ...JSON.parse(stdout) as Body }).toMatchObject({ status: 0, success: true, date: TODAY, instances: [] });
    expect(stderr).toMatch(new RegExp(`^Warning: [^\\n]*${taskId} on ${TODAY}, whose timer points at [^\\n]*, is not among the rows shown here\\.\\n$`, 'u'));
    expect(sandbox.run('show', taskId, '--json')).toEqual({ status: 0, stdout, stderr: '' });
  });

  it('move --slot は計測中の行を動かし、止めた後の記録も同じ時間帯に付き、終えた行は断る', () => {
    expect(sandbox.json('move', taskId, '--slot', 'none').status).toBe(0);
    expect(rows(TODAY)).toEqual(['running none']);

    expect(sandbox.json('stop', taskId).status).toBe(0);
    expect(rows(TODAY)).toEqual(['done none']);

    refused('move', taskId, '--slot', '8:00-12:00');
    refused('move', taskId, '--slot', '8:00-12:00', '--dry-run');
  });
});
