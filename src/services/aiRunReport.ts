import { isDeepStrictEqual } from 'node:util';
import type { VaultService } from './VaultService.js';
import { isObject } from '../utils/object.js';
import { printable } from '../utils/table.js';
import { TcoError } from '../utils/tcoError.js';
import { isUtf8 } from '../utils/utf8.js';

/** The one report an AI run leaves of how its work ended: `<AI logs>/<runId>.report.json`. */

export const AI_REPORT_OUTCOMES = ['succeeded', 'failed'] as const;
export type AiReportOutcome = (typeof AI_REPORT_OUTCOMES)[number];

/** What the run says of its work, apart from which run says it and when. */
export interface AiReportContent {
  outcome: AiReportOutcome;
  summary: string;
  /** Paths or URLs as they were given, in order; tco never opens them. */
  artifacts: string[];
}

export interface AiRunReport extends AiReportContent {
  taskId: string;
  runId: string;
  /** UTC with milliseconds and `Z`. */
  reportedAt: string;
}

const SCHEMA_VERSION = 1;
/** Lengths in code points, as people count characters. */
const MAX_TEXT_LENGTH = 2000;
const MAX_ARTIFACTS = 50;

/**
 * The run ids a report is taken for. The id becomes a file name as it is, so it must be one on every OS and never
 * differ from another only by letter case. Narrower than what `tco ai stop --run` takes (validateRunId).
 */
const REPORT_RUN_ID_RE = /^ai-run-[a-z0-9_-]+$/;
const MAX_RUN_ID_LENGTH = 128;

export function isReportRunId(runId: string): boolean {
  return runId.length <= MAX_RUN_ID_LENGTH && REPORT_RUN_ID_RE.test(runId);
}

const REPORTED_AT_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

const lengthOf = (value: string): number => Array.from(value).length;

const isOutcome = (value: unknown): value is AiReportOutcome => (AI_REPORT_OUTCOMES as readonly unknown[]).includes(value);

/** The options of `tco ai report` as the report keeps them; anything it would have to cut or guess is refused. */
export function checkReportContent(given: { outcome: string; summary: string; artifacts: string[] }): AiReportContent {
  const { outcome, artifacts } = given;
  if (!isOutcome(outcome)) {
    throw new TcoError('invalid_argument', `Invalid --outcome: "${outcome}". Use ${AI_REPORT_OUTCOMES.join(' or ')}.`);
  }
  const summary = given.summary.replace(/\r\n?/g, '\n').trim();
  if (summary === '') throw new TcoError('invalid_argument', '--summary must not be empty.');
  if (lengthOf(summary) > MAX_TEXT_LENGTH) {
    throw new TcoError('invalid_argument', `--summary is too long (${lengthOf(summary)} characters). Maximum is ${MAX_TEXT_LENGTH}.`);
  }
  if (artifacts.length > MAX_ARTIFACTS) {
    throw new TcoError('invalid_argument', `Too many --artifact (${artifacts.length}). Maximum is ${MAX_ARTIFACTS}.`);
  }
  for (const artifact of artifacts) {
    if (artifact.trim() === '') throw new TcoError('invalid_argument', '--artifact must not be empty.');
    if (lengthOf(artifact) > MAX_TEXT_LENGTH) {
      throw new TcoError('invalid_argument', `An --artifact is too long (${lengthOf(artifact)} characters). Maximum is ${MAX_TEXT_LENGTH}.`);
    }
  }
  return { outcome, summary, artifacts };
}

export function isSameContent(a: AiReportContent, b: AiReportContent): boolean {
  return a.outcome === b.outcome && a.summary === b.summary && isDeepStrictEqual(a.artifacts, b.artifacts);
}

/** The vault path of a run's report; `runId` is one isReportRunId takes. */
export function aiReportPath(logsPath: string, runId: string): string {
  return `${logsPath}/${runId}.report.json`;
}

/** The file's text: `artifacts` is left out when there is none. */
export function aiReportText({ runId, taskId, outcome, summary, artifacts, reportedAt }: AiRunReport): string {
  return `${JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    runId,
    taskId,
    outcome,
    summary,
    ...(artifacts.length > 0 ? { artifacts } : {}),
    reportedAt,
  }, null, 2)}\n`;
}

/** Why `value` is not a report this tco reads, or the report. */
function parseReport(value: unknown): AiRunReport | string {
  if (!isObject(value)) return 'it is not a JSON object';
  if (value.schemaVersion !== SCHEMA_VERSION) return `its schemaVersion is ${JSON.stringify(value.schemaVersion)}, not ${SCHEMA_VERSION}`;
  const { runId, taskId, outcome, summary, artifacts = [], reportedAt } = value;
  if (typeof runId !== 'string') return 'it has no runId';
  if (typeof taskId !== 'string') return 'it has no taskId';
  if (!isOutcome(outcome)) return `it has no outcome of ${AI_REPORT_OUTCOMES.join(' or ')}`;
  if (typeof summary !== 'string') return 'it has no summary';
  if (!Array.isArray(artifacts) || !artifacts.every(artifact => typeof artifact === 'string')) return 'its artifacts are not a list of strings';
  if (typeof reportedAt !== 'string' || !REPORTED_AT_RE.test(reportedAt)) return 'it has no reportedAt time';
  return { taskId, runId, outcome, summary, artifacts, reportedAt };
}

/**
 * The report at `path`, or null when nothing is there. One that is there but cannot be read as a report is an
 * `io_error` naming the file: it is neither "no report" nor one to write over.
 */
export async function readAiReport(vault: Pick<VaultService, 'readFileBytes'>, path: string): Promise<AiRunReport | null> {
  let report: AiRunReport | string;
  try {
    const bytes = await vault.readFileBytes(path);
    report = isUtf8(bytes) ? parseReport(JSON.parse(bytes.toString('utf-8'))) : 'it is not UTF-8 text';
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    report = err instanceof Error ? err.message : String(err);
  }
  if (typeof report !== 'string') return report;
  throw new TcoError('io_error', `tco cannot read the AI run report ${path} (${printable(report)}), and left it as it is.`);
}
