export type PlannedWriteOp = 'write' | 'append' | 'create' | 'trash' | 'rename' | 'mkdir';

/** One write a command would make; `path` is absolute (the vault's files and ~/.tcorc alike). */
export interface PlannedWrite {
  op: PlannedWriteOp;
  path: string;
  bytes?: number;
}

/**
 * The device id a dry run stands in for the one tco would issue on its first
 * write (`tc-dev-tco-<uuid>`, same length, so `bytes` comes out right). It
 * passes the device id check, so the inbox path is built as for a real id;
 * plannedWrites shows it as `<new deviceId>`.
 */
export const PLANNED_DEVICE_ID = 'tc-dev-tco-00000000-0000-0000-0000-000000000000';

/** A path as plannedWrites and doctor show it: the placeholder device id reads `<new deviceId>`. */
export function displayPlannedPath(path: string): string {
  return path.split(PLANNED_DEVICE_ID).join('<new deviceId>');
}

/** The writes of a run under --dry-run or TCO_READONLY: recorded in order, never made. */
export class WritePlan {
  readonly writes: PlannedWrite[] = [];

  /**
   * @param checkAccess Whether a planned write fails, as the real one would,
   * where tco may not write (--dry-run). TCO_READONLY skips it: the run is
   * refused either way, and the refusal with its plan is the answer.
   */
  constructor(readonly checkAccess: boolean) {}

  record(op: PlannedWriteOp, absPath: string, content?: string): void {
    const path = displayPlannedPath(absPath);
    this.writes.push(content === undefined ? { op, path } : { op, path, bytes: Buffer.byteLength(content, 'utf-8') });
  }
}
