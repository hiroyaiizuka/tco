import type { AiRunLogEntry } from './AiRunLogService.js';

export interface AiRunTotal {
  runs: number;
  succeeded: number;
  failed: number;
  stopped: number;
  interrupted: number;
  /** The sum of the runs that have a cost; null when none has. */
  costUsd: number | null;
  /** The sum of the runs that have both times; null when none has. */
  durationSec: number | null;
}

/** ended_at − started_at in whole seconds, or null without an ended_at at or after the start. */
export function durationOf(entry: AiRunLogEntry): number | null {
  const endedAt = entry.run.endedAt === null ? NaN : Date.parse(entry.run.endedAt);
  return endedAt >= entry.at ? Math.round((endedAt - entry.at) / 1000) : null;
}

/** The totals of `tco ai logs`: counts by status, and the sums of cost and duration over the runs that have them. */
export function totalOf(entries: AiRunLogEntry[]): AiRunTotal {
  const count = (status: string): number => entries.filter(entry => entry.run.status === status).length;
  return {
    runs: entries.length,
    succeeded: count('succeeded'),
    failed: count('failed'),
    stopped: count('stopped'),
    interrupted: count('interrupted'),
    costUsd: sumOf(entries.map(entry => entry.run.costUsd)),
    durationSec: sumOf(entries.map(durationOf)),
  };
}

/** Rounded off past 1e-6, so float noise (0.1 + 0.2) does not show. */
export function roundOff(value: number): number {
  return Number(value.toFixed(6));
}

/** The sum of the known values (roundOff); null when none is known. */
function sumOf(values: Array<number | null>): number | null {
  const known = values.filter((value): value is number => value !== null);
  if (known.length === 0) return null;
  return roundOff(known.reduce((sum, value) => sum + value, 0));
}
