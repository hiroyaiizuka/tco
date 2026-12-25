import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { CLI, runTcoAsync, type RunResult, type TcoTarget } from '../tco';

export type Json = Record<string, unknown>;

const FIXTURE_VAULT = resolve(__dirname, '..', '..', 'tests', 'fixtures', 'vault');
export const LOG = 'TaskChute/Log';
export const TASKS = 'TaskChute/Task';

/** The three days a combination is looked at, by the name the table gives them. */
export interface Days { yesterday: string; today: string; tomorrow: string }
export const DAY_NAMES = ['yesterday', 'today', 'tomorrow'] as const;

/** A Wednesday in the middle of a month, and the first day of that month. */
export const MID_MONTH: Days = { yesterday: '2026-03-10', today: '2026-03-11', tomorrow: '2026-03-12' };
export const MONTH_START: Days = { yesterday: '2026-02-28', today: '2026-03-01', tomorrow: '2026-03-02' };

/**
 * Loaded into tco before dist/tco.js: its clock stands at COMBO_NOW for as long as it runs. So a run of the table is the
 * same whatever the time is, midnight too (LEV-741), a timer runs for minutes without a wait, and every time tco writes is
 * known to the millisecond, however slow the machine is (LEV-766). tco waits for a lock by performance.now, which runs on.
 * What has its deadline by Date.now, `tco ai start`, `stop` and `close`, never times out here: the table cannot have them as it is.
 */
const CLOCK = `
const RealDate = Date;
const now = Number(process.env.COMBO_NOW);
globalThis.Date = class Date extends RealDate {
  constructor(...args) { if (args.length === 0) super(now); else super(...args); }
  static now() { return now; }
};
`;

/**
 * dist/tco.js run once for each of several command lines, in one process: what the check reads back after a command, six
 * readings of it, would otherwise be most of the time of the table. The commands of the table have a process each.
 */
const READER = `
const { runCli } = require(process.env.COMBO_CLI);
const [commands, ...rest] = process.argv.slice(2);
const print = process.stdout.write.bind(process.stdout);
let stdout = '';
process.stdout.write = (text, ...more) => { stdout += text; more.find(each => typeof each === 'function')?.(); return true; };
class Exit extends Error { constructor(status) { super('exit'); this.status = status; } }
process.exit = status => { throw new Exit(status); };
(async () => {
  const results = [];
  for (const args of JSON.parse(commands)) {
    stdout = '';
    const status = await runCli([...process.argv.slice(0, 2), ...args, ...rest]).then(() => 0, error => {
      if (error instanceof Exit) return error.status;
      throw error;
    });
    results.push({ status, stdout, stderr: '' });
  }
  print(JSON.stringify(results));
})();
`;

/** How many tcos run at once, over all combinations: as many as the machine has cores, or TCO_COMBOS_JOBS. */
let free = Number(process.env.TCO_COMBOS_JOBS || availableParallelism());
if (!Number.isInteger(free) || free < 1) throw new Error(`TCO_COMBOS_JOBS is ${process.env.TCO_COMBOS_JOBS}. Give it a whole number, 1 or more.`);
const waiting: Array<() => void> = [];
async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  if (free > 0) free -= 1;
  else await new Promise<void>(resolve => waiting.push(resolve));
  try {
    return await run();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else free += 1;
  }
}

/** Everything one run of the table writes, in one throwaway folder. */
export class Workshop {
  readonly root = mkdtempSync(join(tmpdir(), 'tco-combos-'));
  readonly clock = join(this.root, 'clock.cjs');
  readonly reader = join(this.root, 'reader.cjs');
  /** Node keeps tco compiled here: a sixth off each of the thousands of runs. */
  readonly compiled = join(this.root, 'compiled');
  private made = 0;

  constructor() {
    writeFileSync(this.clock, CLOCK);
    writeFileSync(this.reader, READER);
  }

  folder(): string {
    this.made += 1;
    return join(this.root, String(this.made));
  }

  dispose(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}

/** The time between two commands. Not a whole number of minutes, so that a time cut to the minute shows. */
export const STEP = 5 * 60_000 + 7_000;

/** A vault and a home folder, a clock that stands at `now` between runs, and the tco that works on them. */
export class Box implements TcoTarget {
  private constructor(private readonly shop: Workshop, readonly root: string, readonly days: Days, public now: number) {}

  static fresh(shop: Workshop, days: Days): Box {
    const box = new Box(shop, shop.folder(), days, Date.parse(`${days.today}T09:00:37.250+09:00`));
    cpSync(FIXTURE_VAULT, box.vault, { recursive: true });
    mkdirSync(box.home);
    return box;
  }

  copy(): Box {
    const box = new Box(this.shop, this.shop.folder(), this.days, this.now);
    cpSync(this.root, box.root, { recursive: true });
    return box;
  }

  get vault(): string {
    return join(this.root, 'vault');
  }

  get home(): string {
    return join(this.root, 'home');
  }

  /** `tco <args> --json`, a STEP after the last one. */
  run(...args: string[]): Promise<RunResult> {
    this.now += STEP;
    return this.look(...args);
  }

  /** `tco <args> --json` with the clock left where it is: for a command that reads. */
  look(...args: string[]): Promise<RunResult> {
    return inTurn(() => runTcoAsync(this, [...args, '--json'], this.env));
  }

  /** Several commands that read, with the clock left where it is. */
  async readAll(commands: string[][]): Promise<RunResult[]> {
    const lines = JSON.stringify(commands.map(args => [...args, '--json']));
    const { status, stdout, stderr } = await inTurn(() => runTcoAsync(this, [lines], { ...this.env, COMBO_CLI: CLI }, this.shop.reader));
    if (status !== 0) throw new Error(`tco cannot be read: ${lines} → ${status} ${stdout}${stderr}`);
    return JSON.parse(stdout) as RunResult[];
  }

  private get env(): Record<string, string> {
    return { NODE_OPTIONS: `--require ${this.shop.clock}`, COMBO_NOW: String(this.now), NODE_COMPILE_CACHE: this.shop.compiled };
  }

  /** A step of a state: it has to succeed. */
  async tco<T = Json>(...args: string[]): Promise<T> {
    const { status, stdout, stderr } = await this.run(...args);
    if (status !== 0) throw new Error(`The state cannot be made: tco ${args.join(' ')} → ${status} ${stdout}${stderr}`);
    return JSON.parse(stdout) as T;
  }

  path(relative: string): string {
    return join(this.vault, relative);
  }

  has(relative: string): boolean {
    return existsSync(this.path(relative));
  }

  read(relative: string): string {
    return readFileSync(this.path(relative), 'utf8');
  }

  write(relative: string, text: string): void {
    mkdirSync(dirname(this.path(relative)), { recursive: true });
    writeFileSync(this.path(relative), text);
  }

  json<T>(relative: string, missing: T): T {
    return this.has(relative) ? JSON.parse(this.read(relative)) as T : missing;
  }

  /** The note's file under another name, as by a rename where no TaskChute board is open: nothing else follows it. */
  rename(from: string, to: string): void {
    mkdirSync(dirname(this.path(to)), { recursive: true });
    renameSync(this.path(from), this.path(to));
  }
}
