import { isDeepStrictEqual } from 'node:util';
import yaml from 'js-yaml';
import type { VaultService } from './VaultService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import { noteBody } from './FrontmatterService.js';
import { asWrittenSchema } from '../utils/yamlAsWritten.js';
import { joinNote, setTopLevelKeys, splitNote } from '../utils/noteText.js';

/** What to change; `null` removes the field, a missing key leaves it alone. Values are already validated. */
export interface EditRequest {
  title?: string;
  scheduledTime?: string | null;
  estimatedMinutes?: number | null;
  project?: string | null;
  body?: string;
}

/** The edited fields of a note, as `tco edit --json` shows them before and after. */
export interface NoteFields {
  title: string | null;
  scheduledTime: string | null;
  estimatedMinutes: number | null;
  project: string | null;
  /** Characters in the body as `tco show` returns it (LF line ends, one final newline). */
  bodyLength: number;
  /** The first lines of that body, leading blank lines skipped. */
  bodyHead: string[];
}

export interface EditResult {
  taskId: string;
  filePath: string;
  changed: string[];
  before: NoteFields;
  after: NoteFields;
}

const BODY_HEAD_LINES = 3;
const LEGACY_TIME = '開始時刻';

/** The frontmatter keys an edit writes, in the order `changed` lists them. */
const KEYS = ['title', 'scheduled_time', LEGACY_TIME, 'estimatedMinutes', 'project', 'project_path'] as const;

/**
 * The frontmatter writes of each field, as the plugin makes them:
 * - scheduled_time: setScheduledTime(…, { preferNew: true }) (ScheduledTimeModal) writes it and
 *   drops the legacy 開始時刻; clearing drops both and leaves reminder_time alone.
 * - project: ProjectController writes it and drops project_path either way, so a stale path
 *   (which the plugin's loader prefers over `project`) never outlives the change. The value is the
 *   bare name as `tco add` writes it; a note already on that project (`[[name]]` too) keeps its `project` line.
 */
function frontmatterUpdates(request: EditRequest, before: Record<string, unknown>): Array<[string, unknown]> {
  const updates: Array<[string, unknown]> = [];
  const value = <T>(v: T | null): T | undefined => (v === null ? undefined : v);
  if (request.title !== undefined) updates.push(['title', request.title]);
  if (request.scheduledTime !== undefined) {
    updates.push(['scheduled_time', value(request.scheduledTime)], [LEGACY_TIME, undefined]);
  }
  if (request.estimatedMinutes !== undefined) updates.push(['estimatedMinutes', value(request.estimatedMinutes)]);
  if (request.project !== undefined) {
    if (request.project === null || projectName(before.project) !== request.project) updates.push(['project', value(request.project)]);
    updates.push(['project_path', undefined]);
  }
  return updates;
}

/** The plugin's extractProjectTitle: the name inside the first `[[…]]`, or the whole value. */
function projectName(value: unknown): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  return value.match(/\[\[([^\]]+)\]\]/u)?.[1] ?? value;
}

function loadFrontmatter(lines: string[]): Record<string, unknown> {
  const loaded: unknown = yaml.safeLoad(lines.join(''), { schema: asWrittenSchema() });
  if (loaded === undefined || loaded === null) return {};
  if (typeof loaded !== 'object' || Array.isArray(loaded)) throw new Error('The note\'s frontmatter is not a key: value map.');
  return loaded as Record<string, unknown>;
}

function noteFields(data: Record<string, unknown>, rawBody: string): NoteFields {
  const body = noteBody(rawBody);
  const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  return {
    title: text(data.title),
    scheduledTime: text(data.scheduled_time) ?? text(data[LEGACY_TIME]),
    estimatedMinutes: typeof data.estimatedMinutes === 'number' ? data.estimatedMinutes : null,
    project: text(data.project),
    bodyLength: body.length,
    bodyHead: bodyHead(body),
  };
}

function bodyHead(body: string): string[] {
  const lines = body.replace(/^(?:[ \t]*\n)+/, '').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.slice(0, BODY_HEAD_LINES);
}

/** The plugin's isTaskFile: a `#task` anywhere in the file, `task` in tags, or a truthy estimatedMinutes. */
function pluginSeesTask(raw: string, data: Record<string, unknown>): boolean {
  if (raw.includes('#task')) return true;
  const tags = data.tags;
  if (Array.isArray(tags) ? tags.includes('task') : tags === 'task') return true;
  return Boolean(data.estimatedMinutes);
}

const NOT_WRITTEN = 'tco could not change these fields without touching the rest of the frontmatter; nothing was written.';

function loadEdited(lines: string[]): Record<string, unknown> {
  try {
    return loadFrontmatter(lines);
  } catch {
    throw new Error(NOT_WRITTEN);
  }
}

/**
 * The edited frontmatter must hold exactly the requested values, every other
 * key unchanged and in its place, and new keys at the end. Guards the line edit
 * of setTopLevelKeys against a layout it misreads.
 */
function assertOnlyRequested(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  updates: Array<[string, unknown]>,
): void {
  const requested = new Map(updates);
  const kept = Object.keys(before).filter(key => !requested.has(key) || requested.get(key) !== undefined);
  const added = updates.filter(([key, v]) => v !== undefined && !Object.hasOwn(before, key)).map(([key]) => key);
  const ok = isDeepStrictEqual(Object.keys(after), [...kept, ...added]) &&
    Object.keys(after).every(key => (requested.has(key) ? after[key] === requested.get(key) : isDeepStrictEqual(after[key], before[key])));
  if (!ok) throw new Error(NOT_WRITTEN);
}

/** Edits a task note's frontmatter fields and body in place. Never renames the file or touches runs and routine rules. */
export class TaskEditService {
  constructor(
    private readonly vault: VaultService,
    private readonly taskMutationService: TaskMutationService,
  ) {}

  /** Writes only when something changes. */
  async edit(taskId: string, request: EditRequest): Promise<EditResult> {
    const task = await this.taskMutationService.findTaskByTaskId(taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    const raw = await this.vault.readFile(task.filePath);
    const note = splitNote(raw);
    const before = loadFrontmatter(note.lines);

    // A field already holding the value (or already absent) is left as written.
    const updates = frontmatterUpdates(request, before).filter(([key, v]) =>
      (v === undefined ? Object.hasOwn(before, key) : before[key] !== v));
    const lines = setTopLevelKeys(note.lines, updates, note.eol);
    // A new body takes the note's line ends, so a CRLF note does not end up with mixed ones.
    const body = request.body === undefined ? note.body : request.body.replace(/\r?\n/g, note.eol);
    const after = loadEdited(lines);
    assertOnlyRequested(before, after, updates);
    const next = joinNote({ ...note, lines, body });

    if (pluginSeesTask(raw, before) && !pluginSeesTask(next, after)) {
      throw new Error('After this edit TaskChute would no longer treat the note as a task (no "task" tag, "#task" or estimatedMinutes left); nothing was written.');
    }

    const changed: string[] = KEYS.filter(key => !isDeepStrictEqual(before[key], after[key]));
    if (body !== note.body) changed.push('body');
    if (next !== raw) await this.vault.writeFile(task.filePath, next);

    return {
      taskId,
      filePath: task.filePath,
      changed,
      before: noteFields(before, note.body),
      after: noteFields(after, body),
    };
  }
}
