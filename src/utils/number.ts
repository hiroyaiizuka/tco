import { TcoError } from './tcoError.js';

/**
 * Parse a decimal integer string strictly.
 * Returns NaN for malformed input (e.g. "2abc", "1.5").
 */
export function parseStrictInteger(value: string): number {
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) return Number.NaN;
  return Number(trimmed);
}

export const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** A stored level as the plugin's stars show it (convertToFiveScale): older logs used 0-10. */
export function toFiveScale(value: number): number {
  if (value <= 0) return 0;
  return value > 5 ? Math.min(5, Math.ceil(value / 2)) : value;
}

/** A focus or energy level as the plugin's star picker stores it: an integer from 0 to 5. */
export function parseLevel(value: string, option: string): number {
  const level = parseStrictInteger(value);
  if (!Number.isInteger(level) || level < 0 || level > 5) {
    throw new TcoError('invalid_argument', `${option} must be an integer from 0 to 5 (got "${value}").`);
  }
  return level;
}
