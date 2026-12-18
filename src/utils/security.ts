import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseDate, formatDate } from './date.js';
import { TcoError } from './tcoError.js';

/**
 * The folder the TaskChute plugin keeps its run ledgers in, one per vault (LEV-563): ~/.taskchute/runtime, the owner's
 * choice of 2026-12-18. The one place in tco that names it.
 */
export function runLedgerFolder(home: string = homedir()): string {
  return join(home, '.taskchute', 'runtime');
}

/**
 * The run ledger of the vault at `vaultPath`: besides ~/.tcorc and the text files a user names, the one file outside the
 * vault tco reads (AGENTS.md), and it never writes it. Named as the plugin names it: the SHA-256 of the vault's real
 * path in NFC, its first 24 hex digits. Throws when the vault's real path cannot be had.
 */
export function runLedgerFile(vaultPath: string, home?: string): string {
  const mark = createHash('sha256').update(realpathSync.native(vaultPath).normalize('NFC'), 'utf8').digest('hex').slice(0, 24);
  return join(runLedgerFolder(home), `${mark}.json`);
}

export const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function safeFromEntries<T>(entries: Iterable<[string, T]>): Record<string, T> {
  const result: Record<string, T> = Object.create(null) as Record<string, T>;
  for (const [key, value] of entries) {
    if (!DANGEROUS_KEYS.has(key)) {
      result[key] = value;
    }
  }
  return result;
}

export function pickAllowedKeys<T extends Record<string, unknown>>(
  source: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
): Partial<T> {
  const result: Record<string, unknown> = {};
  for (const key of allowedKeys) {
    if (Object.hasOwn(source, key)) {
      result[key] = source[key];
    }
  }
  return result as Partial<T>;
}

export function isSafeKey(key: string): boolean {
  return !DANGEROUS_KEYS.has(key);
}

const TASK_ID_RE = /^tc-task-[a-z0-9][a-z0-9_-]*$/;
export function isValidTaskId(taskId: string): boolean {
  return taskId.length > 0 &&
    taskId.length <= MAX_TASK_NAME_LENGTH &&
    !DANGEROUS_KEYS.has(taskId) &&
    isSafeString(taskId) &&
    TASK_ID_RE.test(taskId);
}

const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export function isValidMonthKey(monthKey: string): boolean {
  return MONTH_KEY_RE.test(monthKey);
}

export function isValidDayKey(dayKey: string): boolean {
  const parsed = parseDate(dayKey);
  return parsed !== null && formatDate(parsed) === dayKey;
}

export function isSafeString(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return !/[\x00-\x1f\x7f]/.test(value);
}

export const MAX_TASK_NAME_LENGTH = 255;
export const MAX_ESTIMATE_MINUTES = 1440;
export const MAX_REMIND_MINUTES = 1440;

/** An option value that names something to look up: not blank, no control characters. */
export function checkQuery(option: string, value: string): string {
  if (value.trim() === '') throw new TcoError('invalid_argument', `${option} must not be empty.`);
  if (!isSafeString(value)) throw new TcoError('invalid_argument', `${option} must not contain control characters.`);
  return value;
}

/** An option value written into a note: a query (checkQuery) of at most MAX_TASK_NAME_LENGTH. */
export function checkText(option: string, value: string): string {
  checkQuery(option, value);
  if (value.length > MAX_TASK_NAME_LENGTH) {
    throw new TcoError('invalid_argument', `${option} is too long (${value.length} chars). Maximum is ${MAX_TASK_NAME_LENGTH} characters.`);
  }
  return value;
}
