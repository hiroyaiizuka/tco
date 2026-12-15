import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { KINDS } from './heldTco';
import { outOf, ParallelTco, type Shape } from './parallelTco';
import { CLI } from './tco';

/**
 * tco start, stop and reset let go at once, as they come (LEV-521). Every count is 0 with the lock of the timers;
 * without it, every shape failed in 200 rounds. To run many, or another build, after `npm run build`:
 *
 *   TCO_PARALLEL_ROUNDS=100 TCO_PARALLEL_REPORT=e2e-results/parallel.jsonl \
 *   TCO_PARALLEL_CLI=/path/to/another/dist/tco.js npx jest -c jest.e2e.config.ts start-parallel
 *
 * The report gets one line per shape, also when a count is not 0 and the test fails.
 */
const ROUNDS = Number(process.env.TCO_PARALLEL_ROUNDS ?? 4);
const REPORT = process.env.TCO_PARALLEL_REPORT;
const TCO = process.env.TCO_PARALLEL_CLI ? resolve(process.env.TCO_PARALLEL_CLI) : CLI;

jest.setTimeout(60_000 + ROUNDS * 60_000);

const DATED = 'a task with target_date';
const STARTS: Shape[] = [
  { name: '2 starts of 2 tasks', tasks: 2, starts: 2, kind: DATED, past: false },
  { name: '2 starts of 1 task', tasks: 1, starts: 2, kind: DATED, past: false },
  { name: '2 starts of 1 task of yesterday', tasks: 1, starts: 2, kind: DATED, past: true },
  { name: '2 starts of 2 tasks within 100 ms', tasks: 2, starts: 2, kind: DATED, past: false, within: 100 },
  { name: '2 starts of 1 task of yesterday within 100 ms', tasks: 1, starts: 2, kind: DATED, past: true, within: 100 },
  { name: '10 starts of 10 tasks', tasks: 10, starts: 10, kind: DATED, past: false, share: 1 / 4 },
];
const ENDS: Shape[] = KINDS.flatMap(([kind]) => (['stop', 'reset'] as const).flatMap(ends => [false, true].map(noteWriter => ({
  name: `a ${ends} and a start of ${kind} of yesterday${noteWriter ? ' whose note changes' : ''}`, tasks: 1, starts: 1, kind, past: true, ends, noteWriter,
}))));

describe('tco processes that run at once', () => {
  it.each([...STARTS, ...ENDS].map(shape => [shape.name, shape] as const))('%s', async (name, shape) => {
    const tco = new ParallelTco(shape, TCO);
    try {
      const counts = await tco.count(Math.ceil(ROUNDS * (shape.share ?? 1)));
      if (REPORT) appendFileSync(REPORT, `${JSON.stringify({ name, ...counts, node: process.version, platform: process.platform, tco: TCO })}\n`);

      expect(counts).toMatchObject({ lost: 0, twoTimers: 0, bothStarted: 0, endedButThere: 0, takenBackButThere: 0, hidden: 0 });
      expect(Object.entries(outOf(shape, counts)).filter(([, count]) => count === 0)).toEqual([]);
    } finally {
      tco.dispose();
    }
  });
});
