import { diskTree } from './externalMarker';
import { Sandbox } from './tco';

// LEV-750, LEV-751: the built CLI, with the commands a refusal gives typed as they are.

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

  it.each(['stop', 'reset'])('move --date は計測中なら何も書かずに断り、案内の %s を打った後は同じ move が通る', verb => {
    const move = ['move', taskId, '--date', TOMORROW];
    const errors = [refused(...move), refused(...move, '--dry-run'), refused('move', 'running', '--date', TOMORROW), refused(...move, '--slot', 'none')];
    expect(new Set(errors).size).toBe(1);

    const [, typed] = new RegExp(`"tco (${verb} [^"]+)"`, 'u').exec(errors[0]) ?? [];
    const [, instanceId] = /instanceId: (.+)$/u.exec(errors[0]) ?? [];
    expect(sandbox.json(...typed.replace('<instanceId>', instanceId).split(' ')).status).toBe(0);

    expect(sandbox.json(...move).status).toBe(0);
    expect(rows(TOMORROW)).toEqual([expect.stringMatching('^idle ')]);
    expect(rows(TODAY)).toEqual(verb === 'stop' ? [expect.stringMatching('^done ')] : []);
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
