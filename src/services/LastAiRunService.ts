import type { AiReportService, AiRunReportFields } from './AiReportService.js';
import type { AiRunLogEntry, AiRunLogService, AiRunSummary } from './AiRunLogService.js';

/** A note's last AI run: what its log says, and what it reported (`tco ai report`). */
export type LastAiRun = AiRunSummary & AiRunReportFields;

export interface LastAiRuns {
  /** In the order of the notes; null for a note without a run, or whose logs cannot be read. */
  runs: Array<LastAiRun | null>;
  /** For stderr. */
  warnings: string[];
}

/** The last AI run of task notes with its report, as `tco show` (lastAiRun) and `tco today` (lastRun) give it. */
export class LastAiRunService {
  constructor(
    private readonly runLogs: Pick<AiRunLogService, 'logsPath' | 'latestEntry' | 'taskIdsOf'>,
    private readonly reports: Pick<AiReportService, 'fieldsOf'>,
  ) {}

  /**
   * A log folder tco cannot read, and a report that cannot be tied to its run, are warnings, not failures. `field` is
   * the output field the first one names. The task notes are listed once, however many notes are asked for.
   */
  async lastRunsOf(notes: ReadonlyArray<{ taskId?: string; filePath: string; name: string }>, field: string): Promise<LastAiRuns> {
    const warnings: string[] = [];
    const found: Array<{ index: number; entry: AiRunLogEntry }> = [];
    for (const [index, note] of notes.entries()) {
      try {
        const entry = await this.runLogs.latestEntry(note);
        if (entry) found.push({ index, entry });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (warnings.length === 0) warnings.push(`Warning: cannot read the AI run logs in ${this.runLogs.logsPath}, so ${field} is null: ${msg}`);
      }
    }
    // The log's own word for whose run it is, as `tco ai logs` takes it: a name two notes have is no one's. Not to
    // know costs the report, not the run; and so does another task, whose note took this one's path since it was read.
    const owners = await this.runLogs.taskIdsOf(found.map(({ entry }) => entry)).catch(() => found.map(() => null));
    const { fields, warning } = await this.reports.fieldsOf(found.map(({ index, entry }, i) => (
      { runId: entry.runId, taskId: owners[i] === notes[index].taskId ? owners[i] : null })));
    if (warning !== undefined) warnings.push(warning);
    const runs: Array<LastAiRun | null> = notes.map(() => null);
    found.forEach(({ index, entry }, i) => {
      runs[index] = { ...entry.run, ...fields[i] };
    });
    return { runs, warnings };
  }
}
