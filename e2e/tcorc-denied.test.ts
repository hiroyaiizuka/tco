import { chmodSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGAIN, IF_THERE, LOOK_FIRST } from '../tests/brokenTcorc';
import { itWithPosixPermissions } from '../tests/permissions';
import { Sandbox } from './tco';

const DAY = '2026-03-10';
const RUN = { instanceId: 'finished-run', taskTitle: '終えた', startTime: '09:00:00', stopTime: '09:25:00', durationSec: 1500, executionComment: '前の感想' };

describe('a ~/.tcorc that tco may not write (CLI E2E, LEV-732)', () => {
  let box: Sandbox;
  let running: string;
  let finished: string;
  const rc = (): string => join(box.home, '.tcorc');
  const files = (): Record<string, string> => Object.fromEntries((readdirSync(box.root, { recursive: true }) as string[])
    .filter(name => statSync(join(box.root, name)).isFile())
    .map(name => [name, readFileSync(join(box.root, name), 'latin1')]));

  beforeEach(() => {
    box = new Sandbox();
    expect(box.run('init', box.vault).status).toBe(0);
    running = box.json<{ taskId: string }>('add', '計測中').body.taskId;
    finished = box.json<{ taskId: string }>('add', '終えた', '--date', DAY).body.taskId;
    expect(box.json('start', running).status).toBe(0);
    writeFileSync(box.path(`TaskChute/Log/${DAY.slice(0, 7)}-tasks.json`), JSON.stringify({ taskExecutions: { [DAY]: [{ taskId: finished, ...RUN }] } }));
  });

  afterEach(() => {
    chmodSync(box.home, 0o755);
    box.dispose();
  });

  const COMMANDS: Array<[string, () => string[], string]> = [
    ['init', () => ['init', box.vault], AGAIN],
    ['stop', () => ['stop', running, '--comment', '終わり'], LOOK_FIRST],
    ['review', () => ['review', finished, '--date', DAY, '--comment', '新しい感想'], LOOK_FIRST],
    ['reset', () => ['reset', finished, '--date', DAY], LOOK_FIRST],
  ];

  itWithPosixPermissions.each(COMMANDS)('tco %s says so and what to do next, and changes nothing', (_name, args, next) => {
    const before = files();
    chmodSync(rc(), 0o444);
    chmodSync(box.home, 0o555);

    expect(box.json(...args())).toEqual({
      status: 1,
      body: {
        success: false,
        error: `${rc()} could not be written (EACCES: permission denied, open '${rc()}'). ` +
          `Nothing was written. ${IF_THERE} ${next}`,
        code: 'io_error',
      },
    });
    expect(files()).toEqual(before);

    chmodSync(box.home, 0o755);
    chmodSync(rc(), 0o644);
    expect(box.json(...args()).status).toBe(0);
  });
});
