/**
 * Whose run a log says it is, by the first of these it has: its `task_id`, which follows the note wherever it goes; a
 * `task_path` that is the empty string, as the plugin logs a shell session it opened (AiTaskManager.startShellSession),
 * no task's run; its `task_path`; its `task_name`. Every command asks isRunOfNote. Without a `task_id`, `tco ai report`
 * looks no further, and the others also want the log named after the note (AiRunLogService).
 */
export type RunClaim =
  | { by: 'taskId'; taskId: string } |
  { by: 'nobody' } |
  { by: 'path'; taskPath: string } |
  { by: 'name'; taskName: string | null };

export interface AiRunOwner {
  /** The log's `run_id`, which ties a report to the run (aiRunReport.ts); null in the logs of a plugin that writes none. */
  runId: string | null;
  taskPath: string | null;
  taskName: string | null;
  claim: RunClaim;
}

/** A task note, as a log may name it. `taskId` is the one the plugin reads in it, undefined in a note without one. */
export interface RunNote {
  taskId?: string;
  filePath: string;
  name: string;
}

/** A string value, or null when it is not one or is empty. */
export function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** A `task_id` that is no text, or blank, is none, as the plugin reads a note's taskId; any other is taken as it is. */
function claimOf({ task_id: taskId, task_path: taskPath, task_name: taskName }: Record<string, unknown>): RunClaim {
  if (typeof taskId === 'string' && taskId.trim()) return { by: 'taskId', taskId };
  if (taskPath === '') return { by: 'nobody' };
  const path = text(taskPath);
  return path === null ? { by: 'name', taskName: text(taskName) } : { by: 'path', taskPath: path };
}

/** Which run a log is, and whose. */
export function ownerOf(frontmatter: Record<string, unknown>): AiRunOwner {
  const { run_id: runId, task_path: taskPath, task_name: taskName } = frontmatter;
  return { runId: text(runId), taskPath: text(taskPath), taskName: text(taskName), claim: claimOf(frontmatter) };
}

/**
 * Whether a run is of this note, by what its log claims. Paths and names are
 * compared in NFC, as Obsidian names files: the plugin's `task_path` is NFC
 * whatever the disk holds.
 */
export function isRunOfNote(claim: RunClaim, note: RunNote): boolean {
  switch (claim.by) {
    case 'taskId': return claim.taskId === note.taskId;
    case 'nobody': return false;
    case 'path': return claim.taskPath.normalize('NFC') === note.filePath.normalize('NFC');
    case 'name': return claim.taskName !== null && claim.taskName.normalize('NFC') === note.name.normalize('NFC');
  }
}
