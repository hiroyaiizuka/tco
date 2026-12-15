import { appendFileSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dayOf, DAY_MS, KINDS, parsed, type Timer } from './heldTco';
import { CLI, runTcoAsync, Sandbox, type RunResult } from './tco';

/**
 * Real tco processes let go at once, with nothing that stops or orders them, round after round on a fresh copy of the
 * vault, and a count of what the rounds lost. start-parallel.test.ts runs it, and says how to run many rounds.
 */

/** The note of the task that runs already when a round begins. */
const OTHER = 'other';

/**
 * The notes were made yesterday, so a task without target_date is on that day's list: no test can set a birth time on
 * every OS. With WROTE_AT, the moment the timers were last put in place is left in that file.
 */
const PRELOAD = `
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const { stat, rename } = fsp;
const { WROTE_AT } = process.env;
if (WROTE_AT) fsp.rename = async (from, to) => {
  await rename(from, to);
  if (String(to).endsWith('running-task.json')) fs.writeFileSync(WROTE_AT, String(Date.now()));
};
fsp.stat = async (file, options) => {
  const info = await stat(file, options);
  if (/[\\\\/]n[0-9]+\\.md$/.test(String(file)) && !(options && options.bigint)) info.birthtimeMs = Number(process.env.NOTE_MADE);
  return info;
};
`;

/** What one round runs at once. */
export interface Shape {
  name: string;
  /** How many tasks there are to start, and how many `tco start` run: more than tasks start one twice. */
  tasks: number;
  starts: number;
  /** The kind of the tasks (KINDS) and whether they are started from yesterday's list, which moves the note to today. */
  kind: string;
  past: boolean;
  /** Each process begins at a random moment within this many ms. */
  within?: number;
  /**
   * Also `tco stop` or `tco reset` of one more task, which runs already. It takes another time to come to the timers
   * than a start does, so the quicker one begins later by the difference: else the two would hardly ever meet there.
   */
  ends?: 'stop' | 'reset';
  /** Another program keeps adding to the notes meanwhile, so a start from a past day takes its timer back. */
  noteWriter?: boolean;
  /** The part of the rounds asked for that this shape runs. */
  share?: number;
}

export interface Counts {
  rounds: number;
  /** Starts that answered with a timer of their own. */
  started: number;
  /** Of those, the tasks with no timer in the end. */
  lost: number;
  /** Timers more than one of a task. */
  twoTimers: number;
  /** Starts that said they started a task another start of the round said it started too. */
  bothStarted: number;
  /** `tco stop` or `tco reset` that answered it took the timer away, and those whose timer is there in the end. */
  ended: number;
  endedButThere: number;
  /** Starts that answered they took their timer back, and those whose timer is there in the end. */
  takenBack: number;
  takenBackButThere: number;
  /** Hidden files in the task and log folders after the round: locks, their breakers, temp files. */
  hidden: number;
  /** Failed runs by error code; a timer taken back is one. */
  errors: Record<string, number>;
}

/** The counts of that shape that its zeros are out of: while one of these is 0, the round it is about never came. */
export function outOf({ ends, noteWriter }: Shape, { started, takenBack, ended }: Counts): Partial<Counts> {
  return { ...(noteWriter ? { takenBack } : { started }), ...(ends ? { ended } : {}) };
}

/** How many times the rounds asked for are run while such a count is still 0: whether the note changes in time is up to chance. */
const AT_MOST = 5;

/** How far from that difference the two may begin, as it is not the same each time. */
const JITTER_MS = 15;

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const idOf = (note: string): string => `tc-task-${note}`;

export class ParallelTco {
  private readonly box = new Sandbox();
  private readonly template = join(this.box.root, 'template');
  private readonly today: string;
  private readonly yesterday: string;
  private readonly env: Record<string, string>;

  constructor(private readonly shape: Shape, private readonly cli: string = CLI) {
    const now = Date.now();
    this.today = dayOf(now);
    this.yesterday = dayOf(now - DAY_MS);
    const preload = join(this.box.root, 'preload.cjs');
    writeFileSync(preload, PRELOAD);
    this.env = { NODE_OPTIONS: `--require ${preload.replaceAll('\\', '/')}`, NOTE_MADE: String(now - DAY_MS) };

    const frontmatter = KINDS.find(([kind]) => kind === shape.kind)?.[1];
    if (!frontmatter) throw new Error(`no such kind: ${shape.kind}`);
    const day = shape.past ? this.yesterday : this.today;
    const note = (name: string, lines: string): void => writeFileSync(this.box.path('TaskChute', 'Task', `${name}.md`),
      `---\ntaskId: ${idOf(name)}\ntags:\n  - task\nestimatedMinutes: 30\n${lines}---\n\nbody\n`);
    for (let i = 0; i < shape.tasks; i += 1) note(`n${i}`, frontmatter(day));
    note(OTHER, `target_date: '${this.today}'\n`);
    mkdirSync(this.box.path('TaskChute', 'Log'), { recursive: true });
    writeFileSync(this.timersPath, '[]');
  }

  private get timersPath(): string {
    return this.box.path('TaskChute', 'Log', 'running-task.json');
  }

  private async run(args: string[], env: Record<string, string> = {}): Promise<Record<string, unknown>> {
    const result: RunResult = await runTcoAsync(this.box, [...args, '--json'], { ...this.env, ...env }, this.cli);
    if (result.stdout === '') throw new Error(`tco ${args.join(' ')}: ${result.stderr}`);
    return parsed(result);
  }

  /** `rounds` rounds, or more while one of `outOf` is 0, and what they came to. */
  async count(rounds: number): Promise<Counts> {
    if (this.shape.ends) await this.run(['start', idOf(OTHER)]);
    cpSync(this.box.vault, this.template, { recursive: true });
    const head = await this.headStart();
    const counts: Counts = {
      rounds: 0, started: 0, lost: 0, twoTimers: 0, bothStarted: 0, ended: 0, endedButThere: 0, takenBack: 0, takenBackButThere: 0, hidden: 0, errors: {},
    };
    const shown = (): boolean => Object.values(outOf(this.shape, counts)).every(count => count !== 0);
    while (counts.rounds < rounds || (counts.rounds < rounds * AT_MOST && !shown())) {
      this.freshVault();
      await this.round(counts, head);
      counts.rounds += 1;
    }
    return counts;
  }

  private freshVault(): void {
    rmSync(this.box.vault, { recursive: true, force: true, maxRetries: 10 });
    cpSync(this.template, this.box.vault, { recursive: true });
  }

  private startOf(id: string): string[] {
    return ['start', id, '--date', this.shape.past ? this.yesterday : this.today];
  }

  /** How many ms later than a start the stop or reset comes to the timers, each alone, or sooner when negative. */
  private async headStart(): Promise<number> {
    const { ends } = this.shape;
    if (!ends) return 0;
    const wroteAt = join(this.box.root, 'wrote-at');
    const until = async (args: string[]): Promise<number> => {
      const times: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        this.freshVault();
        const since = Date.now();
        await this.besideNoteWriter(() => this.run(args, { WROTE_AT: wroteAt }));
        times.push(Number(readFileSync(wroteAt, 'utf8')) - since);
      }
      return times.sort((a, b) => a - b)[2];
    };
    return await until([ends, idOf(OTHER)]) - await until(this.startOf(idOf('n0')));
  }

  private async besideNoteWriter<T>(run: () => Promise<T>): Promise<T> {
    const writer = this.shape.noteWriter ? setInterval(() => this.addToNotes(), 2) : undefined;
    return run().finally(() => clearInterval(writer));
  }

  private async round(counts: Counts, head: number): Promise<void> {
    const { tasks, starts, within, ends } = this.shape;
    const spread = within ?? (ends ? JITTER_MS : 0);
    const after = async (ms: number, args: string[]): Promise<Record<string, unknown>> => {
      const wait = Math.max(0, ms) + Math.random() * spread;
      if (wait > 0) await sleep(wait);
      return this.run(args);
    };
    const [end, ...started] = await this.besideNoteWriter(() => Promise.all([
      ends ? after(-head, [ends, idOf(OTHER)]) : undefined,
      ...Array.from({ length: starts }, async (_, i) => {
        const id = idOf(`n${i % tasks}`);
        return { id, body: await after(head, this.startOf(id)) };
      }),
    ]));

    const left = (JSON.parse(readFileSync(this.timersPath, 'utf8')) as Timer[]).map(timer => timer.taskId);
    const own = started.filter(({ body }) => body.success === true && body.alreadyRunning !== true).map(({ id }) => id);
    const back = started.filter(({ body }) => String(body.error).includes('took back the timer it had started')).map(({ id }) => id);
    counts.started += own.length;
    counts.lost += new Set(own.filter(id => !left.includes(id))).size;
    counts.bothStarted += own.length - new Set(own).size;
    counts.twoTimers += left.length - new Set(left).size;
    counts.takenBack += back.length;
    counts.takenBackButThere += back.filter(id => left.includes(id) && !own.includes(id)).length;
    if (end?.success === true) {
      counts.ended += 1;
      if (left.includes(idOf(OTHER))) counts.endedButThere += 1;
    }
    counts.hidden += ['Task', 'Log'].flatMap(folder => readdirSync(this.box.path('TaskChute', folder))).filter(name => name.startsWith('.')).length;
    for (const body of [end, ...started.map(run => run.body)]) {
      if (body && body.success !== true) counts.errors[String(body.code)] = (counts.errors[String(body.code)] ?? 0) + 1;
    }
  }

  private addToNotes(): void {
    for (let i = 0; i < this.shape.tasks; i += 1) {
      try {
        appendFileSync(this.box.path('TaskChute', 'Task', `n${i}.md`), 'more\n');
      } catch {
        // Windows refuses while tco puts the note in its place: the next one gets there.
      }
    }
  }

  dispose(): void {
    this.box.dispose();
  }
}
