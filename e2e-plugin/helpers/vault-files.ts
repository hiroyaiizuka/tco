import fs from 'node:fs';
import path from 'node:path';

// Reading what tco and the plugin left in the vault's TaskChute/Logs (or TaskChute/Log).

const logDir = (vault: string) => {
  const plural = path.join(vault, 'TaskChute', 'Logs');
  const singular = path.join(vault, 'TaskChute', 'Log');
  return fs.existsSync(plural) ? plural : singular;
};

function readJson<T>(file: string): T | undefined {
  if (!fs.existsSync(file)) return undefined;
  const raw = fs.readFileSync(file, 'utf8');
  return raw.trim() ? (JSON.parse(raw) as T) : undefined;
}

export interface RunningRecord {
  date: string;
  taskTitle: string;
  taskPath: string;
  startTime: string;
  instanceId?: string;
  taskId?: string;
}

export function runningRecords(vault: string): RunningRecord[] {
  return readJson<RunningRecord[]>(path.join(logDir(vault), 'running-task.json')) ?? [];
}

export interface LogEntry {
  instanceId?: string;
  taskId?: string;
  taskTitle?: string;
  taskPath?: string;
  startTime?: string;
  stopTime?: string;
  durationSec?: number;
  executionComment?: string;
  focusLevel?: number;
  energyLevel?: number;
  deviceId?: string;
}

/** `YYYY-MM-tasks.json`'s executions of one day: what the plugin has folded in. */
export function snapshotEntries(vault: string, dateKey: string): LogEntry[] {
  const snapshot = readJson<{ taskExecutions?: Record<string, LogEntry[]> }>(
    path.join(logDir(vault), `${dateKey.slice(0, 7)}-tasks.json`),
  );
  return snapshot?.taskExecutions?.[dateKey] ?? [];
}

/** One line of `inbox/<deviceId>/YYYY-MM.jsonl` (ExecutionLogDeltaRecord); `folder` is the device folder it sits in. */
export interface InboxLine {
  folder: string;
  op?: string;
  dateKey?: string;
  payload?: LogEntry;
}

/** Every line of every device's inbox for the month of `dateKey`, with the device it came from. */
export function inboxLines(vault: string, dateKey: string): InboxLine[] {
  const inbox = path.join(logDir(vault), 'inbox');
  if (!fs.existsSync(inbox)) return [];
  return fs.readdirSync(inbox).flatMap(folder => {
    const file = path.join(inbox, folder, `${dateKey.slice(0, 7)}.jsonl`);
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').filter(line => line.trim())
      .map(line => ({ ...(JSON.parse(line) as Omit<InboxLine, 'folder'>), folder }));
  });
}

/** tco names its inbox folder after a `tc-dev-tco-` device id (ConfigService.getOrCreateDeviceId). */
export const isTcoDevice = (deviceId: string) => deviceId.startsWith('tc-dev-tco-');

export interface DayComment {
  id: string;
  text: string;
  instanceId?: string;
  deletedAt?: number;
}

/** `days[dateKey].comments` of the month's state file, deleted ones left out. */
export function dayComments(vault: string, dateKey: string): DayComment[] {
  const state = readJson<{ days?: Record<string, { comments?: DayComment[] }> }>(
    path.join(logDir(vault), `${dateKey.slice(0, 7)}-state.json`),
  );
  return (state?.days?.[dateKey]?.comments ?? []).filter(comment => comment.deletedAt === undefined);
}

/** HH:mm:ss of an ISO time, in this process' zone (the one tco and Obsidian run in). */
export function localTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
