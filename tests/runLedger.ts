import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LedgerRun } from '../src/services/RunLedgerService';
import { runLedgerFile } from '../src/utils/security';

/**
 * Run ledgers as the TaskChute plugin writes them, from PR 403 of taskchute-for-obsidian at f5be493c
 * (src/features/ai-task/ledger/runLedgerFormat.ts): `composeLedger` writes one line of JSON and a newline, with these
 * keys in this order, and `withRunState` the keys of a run. Compare with the plugin release that ships the ledger before relying
 * on tco's reading of it.
 */
export function composeLedger(updatedAt: string, runs: readonly LedgerRun[]): string {
  return `${JSON.stringify({ schemaVersion: 1, updatedAt, runs })}\n`;
}

/** A run at work since `startedAt`; `ended` gives it its end and log. */
export function ledgerRun(runId: string, taskId: string | null, startedAt: string | null, ended?: { status: string; at: string; log: string }): LedgerRun {
  return {
    runId,
    taskId,
    mode: 'headless',
    status: ended?.status ?? (startedAt === null ? 'starting' : 'running'),
    startedAt,
    endedAt: ended?.at ?? null,
    log: ended?.log ?? null,
  };
}

/** Puts `text` where tco looks for the ledger of the vault, under the HOME of the test; its path. */
export function placeLedger(vault: string, text: string): string {
  const path = runLedgerFile(vault);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}
