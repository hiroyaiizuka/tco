import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { runTcoAsync, Sandbox, TCO_TZ, type RunResult } from './tco';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const dayOf = (millis: number): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TCO_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(millis));

/**
 * Where a held tco waits, once each: `checked` before it asks whether it may write the note (it has read both days'
 * lists and the note), `timer` before it writes the timers' temp file (it has read the timers), `note` before it
 * writes the note's temp file (its timer is saved).
 */
export type Place = 'checked' | 'timer' | 'note';

/**
 * Loaded into tco before dist/tco.js. The note's own file was made yesterday (no test can set a birth time on every
 * OS). A process named by ROLE waits at each place in HOLD until its gate file is there; it gives up by itself, so a
 * failed test leaves none behind. With KILLED=1 it is gone right after it saved the timers, as by kill -9.
 */
const PRELOAD = `
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const path = require('node:path');
const { stat, access, writeFile, rename, link } = fsp;
const { ROLE, GATES, NOTE, KILLED } = process.env;
const places = new Set((process.env.HOLD || '').split(',').filter(Boolean));
const holdAt = async place => {
  if (!places.delete(place)) return;
  const gate = path.join(GATES, ROLE + '.' + place);
  const since = Date.now();
  fs.writeFileSync(gate + '.reached', '');
  while (!fs.existsSync(gate + '.go')) {
    if (Date.now() - since > 60000) process.exit(99);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};
const savedTimers = async file => {
  if (KILLED !== '1' || path.basename(String(file)) !== 'running-task.json') return;
  process.kill(process.pid, 'SIGKILL');
  await new Promise(() => {});
};
fsp.stat = async (file, options) => {
  const info = await stat(file, options);
  const own = String((await stat(file, { bigint: true })).ino) === process.env.NOTE_INO;
  if (own && !(options && options.bigint)) info.birthtimeMs = Number(process.env.NOTE_MADE);
  return info;
};
fsp.access = async (file, ...rest) => {
  if (path.basename(String(file)) === NOTE) await holdAt('checked');
  return access(file, ...rest);
};
fsp.writeFile = async (file, ...rest) => {
  const name = path.basename(String(file));
  if (name.startsWith('.running-task.json.tmp-')) await holdAt('timer');
  if (name.startsWith('.' + NOTE + '.tmp-')) await holdAt('note');
  return writeFile(file, ...rest);
};
fsp.rename = async (from, to) => {
  await rename(from, to);
  await savedTimers(to);
};
fsp.link = async (from, to) => {
  await link(from, to);
  await savedTimers(to);
};
`;

export const KINDS: Array<[kind: string, frontmatter: (yesterday: string) => string]> = [
  ['a task without target_date', () => ''],
  ['a task with target_date', yesterday => `target_date: '${yesterday}'\n`],
  ['a routine', () => 'isRoutine: true\nroutine_type: daily\nroutine_start: \'2026-01-01\'\n'],
];

export type Timer = Record<string, unknown> & { taskId?: string };

export const parsed = (result: RunResult): Record<string, unknown> => JSON.parse(result.stdout) as Record<string, unknown>;

/** A tco that waits at the places it was started with until it is let go. */
export interface HeldRun {
  /** Resolves once the process waits there; fails if it ends before. */
  reaches: (place: Place) => Promise<void>;
  letGo: (place: Place) => void;
  exit: Promise<RunResult>;
}

/** A vault with one task of yesterday, and tco processes on it that stop between their own steps. */
export class HeldTcoSandbox {
  readonly sandbox = new Sandbox();
  readonly today: string;
  readonly yesterday: string;
  readonly taskId: string;
  readonly note: string;
  private readonly timersPath = this.sandbox.path('TaskChute', 'Log', 'running-task.json');
  private readonly gates = join(this.sandbox.root, 'gates');
  private readonly env: Record<string, string>;
  private readonly held: Array<{ letGoAll: () => void; exit: Promise<RunResult> }> = [];

  constructor(frontmatter: (yesterday: string) => string) {
    const now = Date.now();
    this.today = dayOf(now);
    this.yesterday = dayOf(now - DAY_MS);
    const added = this.sandbox.json<{ taskId: string; filePath: string }>('add', '下書き').body;
    this.taskId = added.taskId;
    this.note = this.sandbox.path(...added.filePath.split('/'));
    writeFileSync(this.note, readFileSync(this.note, 'utf8').replace(/^target_date: .*\n/mu, frontmatter(this.yesterday)));
    mkdirSync(this.gates);
    const preload = join(this.sandbox.root, 'preload.cjs');
    writeFileSync(preload, PRELOAD);
    this.env = {
      NODE_OPTIONS: `--require ${preload.replaceAll('\\', '/')}`,
      GATES: this.gates,
      NOTE: basename(this.note),
      NOTE_INO: String(statSync(this.note, { bigint: true }).ino),
      NOTE_MADE: String(now - DAY_MS),
    };
  }

  /** `tco <args> --json`, to its end. */
  json(...args: string[]): Record<string, unknown> {
    return parsed(this.sandbox.runWithEnv(this.env, ...args, '--json'));
  }

  /** `tco <args>` that dies right after it saved the timers. */
  runKilled(...args: string[]): RunResult {
    return this.sandbox.runWithEnv({ ...this.env, KILLED: '1' }, ...args, '--json');
  }

  /** `tco <args> --json` in a process of its own that waits at each of `places`. */
  hold(places: Place[], ...args: string[]): HeldRun {
    const role = String(this.held.length);
    const gate = (place: Place, what: 'reached' | 'go'): string => join(this.gates, `${role}.${place}.${what}`);
    const letGo = (place: Place): void => writeFileSync(gate(place, 'go'), '');
    const exit = runTcoAsync(this.sandbox, [...args, '--json'], { ...this.env, ROLE: role, HOLD: places.join(',') });
    let ended: RunResult | undefined;
    void exit.then(result => {
      ended = result;
    });
    this.held.push({ letGoAll: () => places.forEach(letGo), exit });
    return {
      reaches: async place => {
        while (!existsSync(gate(place, 'reached'))) {
          if (ended) throw new Error(`tco ${args.join(' ')} ended before "${place}": ${ended.stdout}${ended.stderr}`);
          await new Promise(resolve => setTimeout(resolve, 5));
        }
      },
      letGo,
      exit,
    };
  }

  timers(): Timer[] {
    return JSON.parse(readFileSync(this.timersPath, 'utf8')) as Timer[];
  }

  writeTimers(timers: Timer[]): void {
    writeFileSync(this.timersPath, JSON.stringify(timers, null, 2));
  }

  /** The states of the task's rows on that day. */
  states(date: string): string[] {
    return (this.json('list', date).tasks as Array<{ taskId: string; state: string }>)
      .filter(row => row.taskId === this.taskId).map(row => row.state);
  }

  targetDates(): string[] {
    return readFileSync(this.note, 'utf8').match(/^target_date: .*$/gmu) ?? [];
  }

  /** Temp files a write left beside the note or the timers. */
  hidden(): string[] {
    return ['Task', 'Log'].flatMap(folder => readdirSync(this.sandbox.path('TaskChute', folder))).filter(name => name.startsWith('.'));
  }

  /** Let every process still held go on, wait for it, and remove the folder. */
  async dispose(): Promise<void> {
    this.held.forEach(({ letGoAll }) => letGoAll());
    await Promise.all(this.held.map(({ exit }) => exit));
    this.sandbox.dispose();
  }
}
