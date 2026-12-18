/**
 * tco CLI - Type definitions
 * Derived from TaskChute Plus plugin types, without Obsidian dependencies.
 */

// ============================================================================
// Base Types
// ============================================================================

import type { FolderNameChoices } from '../services/folderNames.js';
import type { VaultFileSnapshot } from '../services/VaultService.js';

export type DateString = string; // YYYY-MM-DD
export type TimeString = string; // HH:mm
export type RoutineType = 'daily' | 'weekly' | 'monthly' | 'monthly_date';
export type RoutineWeek = 1 | 2 | 3 | 4 | 5 | 'last';
export type RoutineMonthday =
  | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
  11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 |
  21 | 22 | 23 | 24 | 25 | 26 | 27 | 28 | 29 | 30 | 31 |
  'last';
export type LocationMode = 'vaultRoot' | 'specifiedFolder';

// ============================================================================
// Section Boundaries
// ============================================================================

export interface SectionBoundary {
  hour: number; // 0-23
  minute: number; // 0-59
}

// ============================================================================
// Settings (from data.json)
// ============================================================================

export interface TaskChuteSettings {
  locationMode?: LocationMode;
  specifiedFolder?: string;
  projectsFolder?: string | null;
  projectTitlePrefix?: string;
  /** The note a new project starts from; null or unset for none. */
  projectTemplatePath?: string | null;
  goalFeatureEnabled?: boolean;
  goalsFolder?: string | null;
  goalTitlePrefix?: string;
  recipeFeatureEnabled?: boolean;
  folderNames?: FolderNameChoices;
  useOrderBasedSort: boolean;
  slotKeys: Record<string, string>;
  customSections?: SectionBoundary[];
  defaultReminderMinutes?: number;
  /** Days the plugin keeps an AI run log before it moves the log to the trash; 0 or less keeps them all. */
  aiTaskLogRetentionDays?: number;
}

// ============================================================================
// Task Data
// ============================================================================

export interface TaskData {
  filePath: string; // Vault-relative path (e.g., "TaskChute/Task/my-task.md")
  frontmatter: Record<string, unknown>;
  name: string; // File basename without extension
  taskId?: string;
  scheduledTime?: string; // HH:mm
  targetDate?: string; // YYYY-MM-DD
  estimatedMinutes?: number;
  project?: string;
  projectPath?: string;
  isRoutine?: boolean;
  routineType?: RoutineType;
  routineEnabled?: boolean;
  reminderTime?: string; // HH:mm
  createdMillis?: number;
  /** The external item the note was added for (`external_source` + `external_id`), when it has one. */
  externalMarker?: ExternalMarker;
  /**
   * For a note the plugin lists on the day its file was made (TaskLoaderService.readTaskNotes says which): the file's
   * birth time, or why a lookup that must read everything could not read it. Never printed.
   */
  fileCreated?: FileCreated;
  /** A file without a taskId that is no task to the plugin and on no day in `tco list`: only there in the task folder. Never printed. */
  notATask?: true;
  /** The version of the note these values were read from, when the load was asked for it (loadDay). Never printed. */
  read?: VaultFileSnapshot;
  [key: string]: unknown;
}

/** A note file's `birthtimeMs` as Node reports it (Obsidian's adapter.stat rounds it into `ctime`), or the read's error. */
export type FileCreated = { readonly birthtimeMs: number } | { readonly error: Error };

/** Where a task came from outside TaskChute: a source such as `gcal` and that source's id for the item. */
export interface ExternalMarker {
  readonly source: string;
  readonly id: string;
}

// ============================================================================
// Task Instance (for list display)
// ============================================================================

export interface TaskInstance {
  task: TaskData;
  instanceId: string;
  state: 'idle' | 'running' | 'done' | 'paused';
  slotKey: string;
  originalSlotKey?: string;
  date: string; // YYYY-MM-DD
  createdMillis?: number;
  order?: number;
  startTime?: string; // HH:mm:ss (local)
  stopTime?: string; // HH:mm:ss (local), done only
  durationSec?: number; // done only
  executionComment?: string; // done only
  focusLevel?: number; // done only, 0-5
  energyLevel?: number; // done only, 0-5
  /** A row from `duplicatedInstances` (the plugin's "Duplicate selected task"). */
  isDuplicate?: boolean;
  /** running only: the running-task.json records the board shows as this row (not printed). */
  timers?: RunningTaskRecord[];
}

// ============================================================================
// Execution (running-task.json and the execution log)
// ============================================================================

/** One entry of `<log>/running-task.json` (plugin: RunningTasksService.RunningTaskRecord). */
export interface RunningTaskRecord {
  date: string;
  taskTitle: string;
  taskPath: string;
  startTime: string; // ISO 8601
  slotKey?: string;
  originalSlotKey?: string;
  instanceId?: string;
  taskDescription?: string;
  isRoutine?: boolean;
  taskId?: string;
}

/** One execution in `YYYY-MM-tasks.json` or a delta payload (plugin: types/ExecutionLog.TaskLogEntry). */
export interface TaskLogEntry {
  entryId?: string;
  deviceId?: string;
  recordedAt?: string;
  taskId?: string;
  taskTitle?: string;
  taskName?: string;
  taskPath?: string;
  instanceId?: string;
  slotKey?: string;
  startTime?: string; // HH:mm:ss
  stopTime?: string; // HH:mm:ss
  durationSec?: number;
  isCompleted?: boolean;
  executionComment?: string;
  focusLevel?: number;
  energyLevel?: number;
  [key: string]: unknown;
}

/** What is left on a finished execution (the plugin's leave-comment modal); levels are 0-5. */
export interface ExecutionReview {
  executionComment?: string;
  focusLevel?: number;
  energyLevel?: number;
}

/** One line of `<log>/inbox/<deviceId>/YYYY-MM.jsonl` (plugin: ExecutionLogDeltaWriter.ExecutionLogDeltaRecord). */
export interface ExecutionLogDeltaRecord {
  schemaVersion: number;
  op: 'upsert' | 'delete' | 'summary';
  entryId: string;
  deviceId: string;
  monthKey: string;
  dateKey: string;
  recordedAt: string;
  payload: TaskLogEntry;
}

// ============================================================================
// DayState Types
// ============================================================================

export interface DeletedInstance {
  instanceId?: string;
  path?: string;
  deletionType?: 'temporary' | 'permanent';
  deletedAt?: number;
  /** Written by older plugins instead of (and by newer ones beside) deletedAt. */
  timestamp?: number;
  restoredAt?: number;
  taskId?: string;
}

export interface HiddenRoutine {
  path: string;
  instanceId?: string | null;
  hiddenAt?: number;
  restoredAt?: number;
}

export interface DuplicatedInstance {
  instanceId: string;
  originalPath: string;
  timestamp?: number;
  createdMillis?: number;
  originalTaskId?: string;
  restoredAt?: number;
  slotKey?: string;
  originalSlotKey?: string;
  /** The duplicate's own scheduled time (null clears the note's), over the note's. */
  scheduledTime?: string | null;
  /** The duplicate's own reminder (null clears the note's). tco carries it over but never sets it. */
  reminderTime?: string | null;
}

export interface SlotOverrideEntry {
  slotKey: string;
  updatedAt: number;
}

/** A comment on the day or on a running task instance (same shape as the plugin's DayComment). */
export interface DayComment {
  id: string;
  at: number;
  text: string;
  instanceId?: string;
  updatedAt: number;
  deletedAt?: number;
}

/**
 * The plugin writes more keys into each day than tco reads (comments,
 * recipeProgress, and whatever it adds later). The index signature keeps
 * them on the object so a tco write never drops them.
 */
export interface DayState {
  hiddenRoutines: HiddenRoutine[];
  deletedInstances: DeletedInstance[];
  duplicatedInstances: DuplicatedInstance[];
  slotOverrides: Record<string, string>;
  slotOverridesMeta?: Record<string, SlotOverrideEntry>;
  orders: Record<string, number>;
  ordersMeta?: Record<string, { order: number; updatedAt: number }>;
  comments?: DayComment[];
  recipeProgress?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface MonthlyDayStateFile {
  days: Record<string, DayState>;
  metadata: {
    version: string;
    lastUpdated: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

// ============================================================================
// Routine Rule
// ============================================================================

export interface RoutineRule {
  type: RoutineType;
  interval: number; // >= 1
  start?: string; // YYYY-MM-DD
  end?: string; // YYYY-MM-DD
  enabled: boolean;
  // weekly
  weekday?: number; // 0..6
  weekdaySet?: number[];
  // monthly
  week?: number | 'last'; // 1..5 | 'last'
  monthWeekday?: number; // 0..6
  weekSet?: (number | 'last')[];
  monthWeekdaySet?: number[];
  // monthly date
  monthDay?: RoutineMonthday;
  monthDaySet?: RoutineMonthday[];
}

// ============================================================================
// Config (.tcorc)
// ============================================================================

export interface TcoConfig {
  vaultPath: string;
}
