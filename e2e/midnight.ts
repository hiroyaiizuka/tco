const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** Japan (TCO_TZ, where every tco of the e2e runs) is this far ahead of UTC all year. */
const JAPAN_MS = 9 * HOUR_MS;

/**
 * Longer than any test file that goes by "today" runs (85 s at most on the slowest runner of CI, in 36 jobs), and short
 * enough that a job which waits still ends before its timeout-minutes (docs/harness.md).
 */
export const NEAR_MS = 3 * 60_000;

/** How long a test file that would begin at `now` is to wait, so that the day in Japan does not change while it runs. */
export function waitForMidnight(now: number): number {
  const left = DAY_MS - ((now + JAPAN_MS) % DAY_MS);
  // A second more: a timer may fire a little early.
  return left < NEAR_MS ? left + 1000 : 0;
}
