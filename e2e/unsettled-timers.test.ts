import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Sandbox } from './tco';

const LOG = ['TaskChute', 'Log'];

/** Loaded into tco before dist/tco.js: another program writes the timers over in place, and is done right after tco's first look. */
const PRELOAD = `
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const path = require('node:path');
const { readFile } = fsp;
let looks = 0;
fsp.readFile = async (file, ...rest) => {
  const seen = await readFile(file, ...rest);
  if (path.basename(String(file)) === 'running-task.json' && (looks += 1) === 1) fs.writeFileSync(file, process.env.WHOLE);
  return seen;
};
`;

describe('running-task.json is empty or cut short when tco reads it (CLI E2E, LEV-533)', () => {
  let box: Sandbox;
  let taskId: string;
  let timers: string;
  let whole: string;

  /** A run in the log with its comment, and its timer in the file all the same. */
  beforeEach(() => {
    box = new Sandbox();
    timers = box.path(...LOG, 'running-task.json');
    ({ taskId } = box.json<{ taskId: string }>('add', 'Writing').body);
    expect(box.json('start', taskId).status).toBe(0);
    whole = readFileSync(timers, 'utf8');
    expect(box.json('stop', taskId, '--comment', 'memo').status).toBe(0);
  });
  afterEach(() => box.dispose());

  const logFiles = (): Record<string, string> => Object.fromEntries((readdirSync(box.path(...LOG), { recursive: true }) as string[])
    .filter(name => /\.jsonl?$/u.test(name))
    .map(name => [name, readFileSync(box.path(...LOG, name), 'utf8')]));

  describe.each([['empty', 0], ['cut short', 0.5]])('%s', (_name, part) => {
    beforeEach(() => writeFileSync(timers, whole.slice(0, whole.length * part)));

    it.each([['reset', () => ['reset', taskId]], ['list', () => ['list']]])('and stays so: tco %s fails and writes nothing', (_command, args) => {
      const before = logFiles();

      const { status, body } = box.json<{ code: string; error: string }>(...args());

      expect({ status, code: body.code }).toEqual({ status: 1, code: 'io_error' });
      expect(body.error).toContain('running-task.json');
      expect(body.error).toContain('Do not remove it');
      expect(logFiles()).toEqual(before);
    });

    it('for a moment: tco reset takes away the timer with the run', () => {
      const preload = join(box.root, 'writer.cjs');
      writeFileSync(preload, PRELOAD);

      const run = box.runWithEnv({ NODE_OPTIONS: `--require ${preload.replaceAll('\\', '/')}`, WHOLE: whole }, 'reset', taskId, '--json');

      expect(JSON.parse(run.stdout)).toMatchObject({ success: true, was: 'running' });
      expect(JSON.parse(readFileSync(timers, 'utf8'))).toEqual([]);
      expect(box.json<{ executions: unknown[] }>('log').body.executions).toEqual([]);
    });
  });
});
