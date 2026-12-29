import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { NEAR_MS, waitForMidnight } from '../../e2e/midnight';
import config from '../../jest.e2e.config';

const at = (time: string): number => Date.parse(`${time}+09:00`);
const MIDNIGHT = at('2026-12-27T00:00:00');

/** The days New York goes to daylight saving time and back: 23 and 25 hours long there, 24 in Japan. */
const CASES: Array<[what: string, now: number, wait: number]> = [
  ['at noon', at('2026-12-26T12:00:00'), 0],
  ['1 ms more than near midnight', MIDNIGHT - NEAR_MS - 1, 0],
  ['exactly at the edge', MIDNIGHT - NEAR_MS, 0],
  ['1 ms inside it', MIDNIGHT - NEAR_MS + 1, NEAR_MS - 1 + 1000],
  ['1 ms before midnight', MIDNIGHT - 1, 1001],
  ['at midnight, with 0 s left of the day before', MIDNIGHT, 0],
  ['1 ms after midnight', MIDNIGHT + 1, 0],
  ['a minute before the end of the day New York goes to daylight saving time', at('2026-03-08T23:59:00'), 61_000],
  ['at noon of the day after it', at('2026-03-09T12:00:00'), 0],
  ['a minute before the end of the day New York goes back', at('2026-11-01T23:59:00'), 61_000],
  ['at noon of the day after that', at('2026-11-02T12:00:00'), 0],
];

describe('waitForMidnight, how long a file of the e2e waits before it begins (LEV-741)', () => {
  it.each(CASES)('%s', (_what, now, wait) => {
    expect(waitForMidnight(now)).toBe(wait);
  });

  // In a process of its own: a test cannot change the time zone of the one it runs in.
  it.each([['America/New_York', [300, 240]], ['UTC', [0, 0]], ['Asia/Tokyo', [-540, -540]]])('is the same on a machine in %s', (TZ, offsets) => {
    const built = buildSync({ entryPoints: [resolve(__dirname, '../../e2e/midnight.ts')], bundle: true, format: 'iife', globalName: 'e2e', write: false });
    const script = `${built.outputFiles[0].text}
      const offsets = ['2026-01-01', '2026-07-01'].map(day => new Date(day).getTimezoneOffset());
      console.log(JSON.stringify([offsets, ${JSON.stringify(CASES.map(([, now]) => now))}.map(e2e.waitForMidnight)]));`;

    expect(JSON.parse(execFileSync(process.execPath, ['-e', script], { env: { TZ }, encoding: 'utf8' }))).toEqual([offsets, CASES.map(([, , wait]) => wait)]);
  });
});

describe('what jest runs before it loads a file of the e2e (LEV-741)', () => {
  const setup = jest.requireActual<() => Promise<void>>('../../e2e/setup-midnight');
  afterEach(() => jest.useRealTimers());

  it('is the setup that waits', () => {
    expect(config.setupFiles).toContain('<rootDir>/e2e/setup-midnight.ts');
  });

  it.each([['ends at once at noon', at('2026-12-26T12:00:00'), 0], ['ends a second past midnight, a minute before it', MIDNIGHT - 60_000, 61_000]])('%s', async (_what, now, wait) => {
    jest.useFakeTimers({ now });
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const ended = jest.fn();
    void setup().then(ended);

    await jest.advanceTimersByTimeAsync(Math.max(0, wait - 1));
    expect(ended).toHaveBeenCalledTimes(wait === 0 ? 1 : 0);
    await jest.advanceTimersByTimeAsync(1);
    expect(ended).toHaveBeenCalledTimes(1);
  });
});
