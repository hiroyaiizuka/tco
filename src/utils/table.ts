/** Plain-text tables for the human output of `tco log` and `tco ai logs`. */

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 3).replace(/[\uD800-\uDBFF]$/, '')}...` : value;
}

/** `value` without control characters but line breaks, a tab as a space: text from a file is not to steer the terminal it is shown in. */
export function printable(value: string): string {
  return value.replace(/\t/g, ' ').replace(/[^\P{Cc}\n]/gu, '');
}

/** Pads every column but the last to its width. */
export function padRow(cols: string[], widths: number[]): string {
  return cols.map((col, i) => (i < widths.length ? col.padEnd(widths[i]) : col)).join('  ').trimEnd();
}
