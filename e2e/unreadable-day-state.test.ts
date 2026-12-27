import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { itWithPosixPermissions } from '../tests/permissions';
import { Sandbox, type RunResult } from './tco';

type Json = Record<string, unknown>;

const BAD_SHAPES: Array<[label: string, content: string, expectedWhere: string]> = [
  ['root array', '[{"keep":"me"}]', 'root'],
  ['days as array with valid metadata', JSON.stringify({ days: [1, 2, 3], metadata: { version: '1.0', lastUpdated: 'x' } }), 'days'],
  ['cut JSON', '{"days": {"2026-02-26": ', 'Failed to parse day state file'],
];

jest.setTimeout(60_000);

describe('the month\'s day state file has the wrong shape or cannot be read (CLI E2E, LEV-569)', () => {
  let box: Sandbox;
  let taskId: string;
  let today: string;
  let stateRel: string;

  beforeEach(() => {
    box = new Sandbox();
    const added = box.json<{ taskId: string; targetDate: string }>('add', '朝のレビュー', '--time', '09:00');
    expect(added.status).toBe(0);
    taskId = added.body.taskId;
    const listed = box.json<{ date: string }>('list');
    today = listed.body.date;
    stateRel = `TaskChute/Log/${today.slice(0, 7)}-state.json`;
  });
  afterEach(() => box.dispose());

  const parsed = ({ status, stdout }: RunResult): { status: number | null; body: Json } => ({ status, body: JSON.parse(stdout) as Json });
  const files = (): Record<string, string> => Object.fromEntries((readdirSync(box.root, { recursive: true }) as string[])
    .filter(name => statSync(join(box.root, name)).isFile())
    .map(name => [name, readFileSync(join(box.root, name), 'latin1')]));
  const runs = (args: string[]): Array<{ status: number | null; body: Json }> => [
    parsed(box.run(...args, '--json')),
    parsed(box.run(...args, '--json', '--dry-run')),
    parsed(box.runWithEnv({ TCO_READONLY: '1' }, ...args, '--json')),
  ];
  const refusal = (path: string, detail?: string): unknown => ({
    status: 1,
    body: {
      success: false,
      code: 'io_error',
      error: detail
        ? expect.stringMatching(new RegExp(`${escapeRegex(path)}[\\s\\S]*${escapeRegex(detail)}|${escapeRegex(detail)}[\\s\\S]*${escapeRegex(path)}`))
        : expect.stringContaining(path),
    },
  });

  describe.each(BAD_SHAPES)('state file is %s', (_label, content, expectedWhere) => {
    it('refuses read and write commands in live, --dry-run, and TCO_READONLY=1 with zero bytes changed', () => {
      writeFileSync(box.path(stateRel), content, 'utf8');
      const before = files();

      const commands: string[][] = [
        ['list', today],
        ['today'],
        ['show', taskId],
        ['comment', '--day', 'hello'],
        ['duplicate', taskId],
        ['move', taskId, '--slot', '12:00-16:00'],
        ['delete', taskId],
        ['delete', taskId, '--permanent'],
        ['restore', taskId],
      ];

      for (const args of commands) {
        for (const run of runs(args)) {
          expect(run).toEqual(refusal(stateRel, expectedWhere));
        }
      }

      const doc = box.json<{ checks: Array<{ id: string; ok: boolean; message: string }> }>('doctor');
      expect(doc.status).toBe(0);
      expect(doc.body.checks.find(c => c.id === 'state-json')).toEqual({
        id: 'state-json',
        ok: false,
        message: expect.stringContaining(stateRel) as string,
      });
      expect(files()).toEqual(before);
    });
  });

  it('refuses commands when the state path is a directory or contains invalid UTF-8 bytes', () => {
    mkdirSync(box.path(stateRel), { recursive: true });
    const beforeDir = files();
    for (const run of runs(['comment', '--day', 'hello'])) expect(run).toEqual(refusal(stateRel));
    for (const run of runs(['list', today])) expect(run).toEqual(refusal(stateRel));
    expect(statSync(box.path(stateRel)).isDirectory()).toBe(true);
    expect(files()).toEqual(beforeDir);

    rmSync(box.path(stateRel), { recursive: true });
    const invalidUtf8 = Buffer.concat([
      Buffer.from(`{"days":{"${today}":{"comments":[{"id":"c1","at":1,"text":"`, 'utf8'),
      Buffer.from([0xff, 0xfe]),
      Buffer.from('","updatedAt":1}]}},"metadata":{"version":"1.0","lastUpdated":"x"}}', 'utf8'),
    ]);
    writeFileSync(box.path(stateRel), invalidUtf8);
    const beforeUtf8 = files();
    for (const run of runs(['comment', '--day', 'hello'])) expect(run).toEqual(refusal(stateRel));
    for (const run of runs(['list', today])) expect(run).toEqual(refusal(stateRel));
    expect(files()).toEqual(beforeUtf8);
  });

  it('stops a running duplicate cleanly only with --instance or running, and refuses tco stop <taskId> and tco start <taskId> when state is unreadable', () => {
    const dup = box.json<{ instanceId: string }>('duplicate', taskId);
    expect(dup.status).toBe(0);
    const dupId = dup.body.instanceId;
    const started = box.json<{ startTime: string }>('start', taskId, '--instance', dupId);
    expect(started.status).toBe(0);
    const startTime = started.body.startTime;

    const validState = readFileSync(box.path(stateRel), 'utf8');
    const broken = validState.slice(0, Math.floor(validState.length / 2));
    writeFileSync(box.path(stateRel), broken, 'utf8');
    const before = files();

    for (const run of runs(['stop', taskId])) {
      expect(run).toEqual(refusal(stateRel));
      const err = String(run.body.error);
      expect(err).toContain('朝のレビュー');
      expect(err).toContain(dupId);
      expect(err).toContain(startTime);
    }
    for (const run of runs(['start', taskId])) {
      expect(run).toEqual(refusal(stateRel));
    }
    expect(files()).toEqual(before);

    // Restoring the state file makes tco stop <taskId> return ambiguous (only duplicate running).
    writeFileSync(box.path(stateRel), validState, 'utf8');
    const ambiguousStop = box.json('stop', taskId);
    expect(ambiguousStop.status).toBe(1);
    expect(ambiguousStop.body).toMatchObject({ success: false, code: 'ambiguous' });

    // Breaking it again: --instance stops it and leaves the broken state file byte-for-byte untouched.
    writeFileSync(box.path(stateRel), broken, 'utf8');
    const byInstance = box.json('stop', taskId, '--instance', dupId);
    expect(byInstance.status).toBe(0);
    expect(byInstance.body).toMatchObject({ success: true, instanceId: dupId });
    expect(readFileSync(box.path(stateRel), 'utf8')).toBe(broken);
  });

  it.each([
    ['running', () => ['stop', 'running']],
    ['running --instance', (dupId: string) => ['stop', 'running', '--instance', dupId]],
  ])('still stops a running duplicate via tco stop %s while state has the wrong shape, leaving the file untouched', (_label, makeArgs) => {
    const dupId = box.json<{ instanceId: string }>('duplicate', taskId).body.instanceId;
    expect(box.json('start', taskId, '--instance', dupId).status).toBe(0);

    const wrongShape = JSON.stringify({ days: [1, 2, 3], metadata: { version: '1.0', lastUpdated: 'x' } });
    writeFileSync(box.path(stateRel), wrongShape, 'utf8');

    const stopped = box.json(...makeArgs(dupId));
    expect(stopped.status).toBe(0);
    expect(stopped.body).toMatchObject({ success: true, instanceId: dupId });
    expect(readFileSync(box.path(stateRel), 'utf8')).toBe(wrongShape);
  });

  it('still stops a tco-started own timer (<taskId>::<date>) while state has the wrong shape, leaving the file untouched', () => {
    expect(box.json('start', taskId).status).toBe(0);
    const wrongShape = JSON.stringify({ days: [1, 2, 3], metadata: { version: '1.0', lastUpdated: 'x' } });
    writeFileSync(box.path(stateRel), wrongShape, 'utf8');

    const already = box.json('start', taskId);
    expect(already.status).toBe(0);
    expect(already.body).toMatchObject({ success: true, alreadyRunning: true });

    const stopped = box.json('stop', taskId);
    expect(stopped.status).toBe(0);
    expect(stopped.body).toMatchObject({ success: true, instanceId: `${taskId}::${today}` });
    expect(readFileSync(box.path(stateRel), 'utf8')).toBe(wrongShape);
  });

  // On Windows, the tests above (wrong shape, broken JSON, a folder, invalid UTF-8) run in place of this one.
  itWithPosixPermissions('refuses commands when the state file or Log folder has mode 0000', () => {
    const dupId = box.json<{ instanceId: string }>('duplicate', taskId).body.instanceId;
    expect(box.json('start', taskId, '--instance', dupId).status).toBe(0);

    const cases: Array<[string, string[][]]> = [
      [stateRel, [['list', today], ['comment', '--day', 'hello'], ['stop', taskId], ['start', taskId]]],
      ['TaskChute/Log', [['comment', '--day', 'hello'], ['duplicate', taskId], ['delete', taskId]]],
    ];
    for (const [locked, commands] of cases) {
      const before = files();
      const abs = box.path(locked);
      const { mode } = statSync(abs);
      chmodSync(abs, 0);
      let results: Array<{ status: number | null; body: Json }>;
      try {
        results = commands.flatMap(args => runs(args));
      } finally {
        chmodSync(abs, mode);
      }
      for (const run of results) expect(run).toEqual(refusal(stateRel));
      expect(files()).toEqual(before);
    }

    // tco list reads the execution log too (LEV-532), and of a log and a state it cannot read, the log is the error told.
    const before = files();
    const log = box.path('TaskChute/Log');
    const { mode } = statSync(log);
    chmodSync(log, 0);
    let listed: Array<{ status: number | null; body: Json }>;
    try {
      listed = runs(['list', today]);
    } finally {
      chmodSync(log, mode);
    }
    for (const run of listed) expect(run).toEqual(refusal(`TaskChute/Log/${today.slice(0, 7)}-tasks.json`));
    expect(files()).toEqual(before);
  });
});

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
