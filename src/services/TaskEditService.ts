import { isDeepStrictEqual } from 'node:util';
import type { VaultService } from './VaultService.js';
import type { FoundTask } from './TaskMutationService.js';
import type { RunningTaskService } from './RunningTaskService.js';
import type { GoalRef, GoalService, GoalWarning } from './GoalService.js';
import { PARENT_TASK_KEY } from './goalConfig.js';
import { rewriteTaskNote, type TargetDateWarning } from './taskCreatedDay.js';
import { goalRef, ownGoalUpdates, projectGoalWarnings, type TaskGoalChoice } from './taskGoal.js';
import {
  assertObsidianEditTarget, canonicalVaultPath, parentTaskRef, parentTaskUpdates, readParentTaskPath, vaultFilesWith,
  type ParentTaskChoice, type TaskRef,
} from './taskParent.js';
import { assertNoSelfTaskAction } from './taskActionInput.js';
import { noteBody } from './FrontmatterService.js';
import { AI_ONLY_KEYS, aiBody, aiFrontmatterUpdates, changesType, type AiEdit } from '../utils/aiTaskEdit.js';
import { extractPrompt, readAiTaskView } from '../utils/aiTaskRead.js';
import type { AiTaskHost } from '../utils/aiTaskNote.js';
import { editKeys, joinNote, loadFrontmatter, setTopLevelKeys, splitNote } from '../utils/noteText.js';
import {
  readObsidianTaskActions, readTaskActions, TASK_ACTIONS_KEY, taskActionsFrontmatterUpdates, type TaskAction,
} from '../utils/taskActions.js';
import { isPluginTaskFile } from '../utils/taskFile.js';
import { TcoError } from '../utils/tcoError.js';

/** What to change; `null` removes the field, a missing key leaves it alone. Values are already validated. */
export interface EditRequest {
  title?: string;
  scheduledTime?: string | null;
  estimatedMinutes?: number | null;
  project?: string | null;
  body?: string;
  ai?: AiEdit;
  /** The task's own goal, as chooseTaskGoal gives it; `{ goal: null }` removes it. */
  goal?: TaskGoalChoice;
  /** The task's parent task, as chooseParentTask gives it; `{ parent: null }` removes `parent_task`. */
  parent?: ParentTaskChoice;
  /** Start actions (`task_actions`) to replace with; `[]` removes the key. */
  actions?: TaskAction[];
}

/** The edited fields of a note, as `tco edit --json` shows them before and after. */
export interface NoteFields {
  title: string | null;
  scheduledTime: string | null;
  estimatedMinutes: number | null;
  project: string | null;
  /** The task's own `goal` as written (`[[Goal - …]]`), not one its project gives it. */
  goal: string | null;
  /** The task's raw `parent_task` string as Obsidian reads it, or null. */
  parentTask: string | null;
  /** Start actions (`task_actions`) as the plugin reads them. */
  actions: TaskAction[];
  /** Characters in the body as `tco show` returns it (LF line ends, one final newline). */
  bodyLength: number;
  /** The first lines of that body, leading blank lines skipped. */
  bodyHead: string[];
  /** Characters in the prompt as the plugin reads it from the body's Prompt section; 0 without one. */
  promptLength: number;
}

/** The AI settings after an edit, as `tco add --ai --json` prints them. */
export interface EditedAiTask {
  host: AiTaskHost;
  args: string[];
  cwd: string | null;
  /** The recipe note's vault path. */
  recipe: string | null;
  /** Characters in the prompt as the plugin reads it; 0 without one. */
  promptLength: number;
}

export interface EditResult {
  taskId: string;
  filePath: string;
  changed: string[];
  before: NoteFields;
  after: NoteFields;
  /** The AI settings after the edit, null for a human task. */
  ai: EditedAiTask | null;
  /** With --goal / --no-goal: the task's own goal after the edit. */
  goal?: GoalRef | null;
  /** With --goal: a different goal the task's project gives it, which the task's own goal overrides. Then a target_date written to keep the day. */
  warnings?: Array<GoalWarning | TargetDateWarning>;
  /** With --action-url / --action-ai / --no-action: the start actions after the edit. */
  actions?: TaskAction[];
  /** With --parent / --no-parent: the parent task after the edit, or null. */
  parent?: TaskRef | null;
}

const BODY_HEAD_LINES = 3;
const LEGACY_TIME = '開始時刻';

/** The frontmatter keys an edit writes, in the order `changed` lists them. */
const KEYS = [
  'title', 'scheduled_time', LEGACY_TIME, 'estimatedMinutes', 'project', 'project_path', 'goal', PARENT_TASK_KEY, ...AI_ONLY_KEYS, TASK_ACTIONS_KEY,
] as const;

/**
 * The frontmatter writes of each field, as the plugin makes them:
 * - scheduled_time: setScheduledTime(…, { preferNew: true }) (ScheduledTimeModal) writes it and
 *   drops the legacy 開始時刻; clearing drops both and leaves reminder_time alone.
 * - project: ProjectController writes it and drops project_path either way, so a stale path
 *   (which the plugin's loader prefers over `project`) never outlives the change. The value is the
 *   bare name as `tco add` writes it; a note already on that project (`[[name]]` too) keeps its `project` line.
 */
function frontmatterUpdates(
  request: EditRequest,
  before: Record<string, unknown>,
  obsidianBefore: Record<string, unknown>,
): Array<[string, unknown]> {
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
  if (request.ai) updates.push(...aiFrontmatterUpdates(request.ai, before));
  if (request.actions !== undefined) updates.push(...taskActionsFrontmatterUpdates(request.actions, before, obsidianBefore));
  return updates;
}

/** The plugin's extractProjectTitle: the name inside the first `[[…]]`, or the whole value. */
function projectName(value: unknown): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  return value.match(/\[\[([^\]]+)\]\]/u)?.[1] ?? value;
}

function noteFields(data: Record<string, unknown>, rawBody: string, obsidianFrontmatter: Record<string, unknown>): NoteFields {
  const body = noteBody(rawBody);
  const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  return {
    title: text(data.title),
    scheduledTime: text(data.scheduled_time) ?? text(data[LEGACY_TIME]),
    estimatedMinutes: typeof data.estimatedMinutes === 'number' ? data.estimatedMinutes : null,
    project: text(data.project),
    goal: text(data.goal),
    parentTask: text(obsidianFrontmatter[PARENT_TASK_KEY]),
    actions: readTaskActions(obsidianFrontmatter),
    bodyLength: body.length,
    bodyHead: bodyHead(body),
    promptLength: promptLength(rawBody),
  };
}

function promptLength(body: string): number {
  return extractPrompt(body).prompt?.length ?? 0;
}

/** readAiTaskView (as show reads the note) in the shape of add's `ai`. */
function editedAiTask(frontmatter: Record<string, unknown>, body: string): EditedAiTask | null {
  const view = readAiTaskView(frontmatter, body);
  return view && { host: view.host, args: view.args, cwd: view.cwd, recipe: view.recipe, promptLength: view.prompt?.length ?? 0 };
}

function bodyHead(body: string): string[] {
  const lines = body.replace(/^(?:[ \t]*\n)+/, '').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.slice(0, BODY_HEAD_LINES);
}

/** Edits a task note's frontmatter fields and body in place. Never renames the file or touches runs and routine rules. */
export class TaskEditService {
  constructor(
    private readonly vault: VaultService,
    private readonly runningTaskService: RunningTaskService,
    private readonly goalService: GoalService,
  ) {}

  /** Edits the version of the note the command found. Writes only when something changes. */
  async edit(task: FoundTask, request: EditRequest): Promise<EditResult> {
    const { taskId } = task;
    assertNoSelfTaskAction(taskId, request.actions);
    if (request.parent?.parent && request.parent.parent.taskId === taskId) {
      throw new TcoError('conflict', 'A task cannot be its own parent.');
    }
    const parentFiles = request.parent?.parent ? vaultFilesWith(request.parent.vaultFiles, task.filePath) : undefined;
    const canonicalChildPath = parentFiles ? canonicalVaultPath(task.filePath, parentFiles) : task.filePath;
    const canonicalParentPath = request.parent?.parent && parentFiles
      ? canonicalVaultPath(request.parent.parent.filePath, parentFiles)
      : null;
    if (canonicalParentPath !== null && canonicalParentPath === canonicalChildPath) {
      throw new TcoError('conflict', 'A task cannot be its own parent.');
    }

    const raw = task.read.content;
    if (request.parent !== undefined) {
      assertObsidianEditTarget(raw, taskId);
    }
    const note = splitNote(raw);
    const before = loadFrontmatter(note.lines);
    const obsidianBeforeResult = readObsidianTaskActions(raw);
    const { frontmatter: obsidianBefore } = obsidianBeforeResult;
    const { goal } = request;

    if (request.ai && changesType(request.ai, before)) await this.assertNotRunning(taskId, task.filePath);

    const nonParentUpdates = [
      ...frontmatterUpdates(request, before, obsidianBefore),
      ...(goal ? ownGoalUpdates(goal, task.filePath, before) : []),
    ];
    const parentUpdates = request.parent ? parentTaskUpdates(request.parent, task.filePath, obsidianBefore) : [];
    // When js-yaml expands YAML 1.1 merge keys (<<) differently from Obsidian's YAML 1.2,
    // pass Obsidian's task_actions value into editKeys so it does not skip rewriting to standard YAML 1.2.
    const forceActionRewrite = nonParentUpdates.some(([key]) => key === TASK_ACTIONS_KEY) &&
      Object.hasOwn(before, TASK_ACTIONS_KEY) &&
      !isDeepStrictEqual(before[TASK_ACTIONS_KEY], obsidianBefore[TASK_ACTIONS_KEY]);
    const editBefore = forceActionRewrite
      ? { ...before, [TASK_ACTIONS_KEY]: obsidianBefore[TASK_ACTIONS_KEY] }
      : before;
    const { lines: linesAfterNonParent, after: afterNonParent } = nonParentUpdates.length > 0
      ? editKeys(note.lines, editBefore, nonParentUpdates, note.eol)
      : { lines: note.lines, after: before };

    // Apply parent_task outside js-yaml's merge-key expansion check and verify preservation under YAML 1.2.
    let lines = linesAfterNonParent;
    let after = afterNonParent;
    let obsidianBeforeParent = obsidianBefore;
    if (parentUpdates.length > 0) {
      if (nonParentUpdates.length > 0) {
        obsidianBeforeParent = readObsidianTaskActions(joinNote({ ...note, lines: linesAfterNonParent, body: note.body })).frontmatter;
      }
      lines = setTopLevelKeys(linesAfterNonParent, parentUpdates, note.eol);
      try {
        after = loadFrontmatter(lines);
      } catch {
        throw new TcoError('io_error', 'tco could not change these fields without touching the rest of the frontmatter; nothing was written.');
      }
    }

    // A new body takes the note's line ends, so a CRLF note does not end up with mixed ones.
    const newBody = request.body === undefined ? note.body : request.body.replace(/\r?\n/g, note.eol);
    const body = request.ai ? aiBody(request.ai, before, newBody, note.eol) : newBody;
    const next = joinNote({ ...note, lines, body });
    const obsidianAfterResult = readObsidianTaskActions(next);
    const { frontmatter: obsidianAfter, actions: obsidianAfterActions } = obsidianAfterResult;

    if (
      request.actions !== undefined &&
      (!obsidianBeforeResult.hasBlock || !obsidianAfterResult.hasBlock || !isDeepStrictEqual(obsidianAfterActions, request.actions))
    ) {
      throw new TcoError(
        'io_error',
        'Obsidian could not read back the updated task_actions from this note\'s frontmatter (check its "---" delimiters); nothing was written.',
      );
    }

    if (request.parent !== undefined) {
      const parentOk = obsidianBeforeResult.hasBlock && obsidianAfterResult.hasBlock && (
        request.parent.parent === null
          ? !Object.hasOwn(obsidianAfter, PARENT_TASK_KEY)
          : readParentTaskPath(canonicalChildPath, obsidianAfter, parentFiles!) === canonicalParentPath
      );
      if (!parentOk) {
        throw new TcoError(
          'io_error',
          'Obsidian could not read back the updated parent_task from this note\'s frontmatter (check its "---" delimiters); nothing was written.',
        );
      }
      if (parentUpdates.length > 0) {
        const [, parentVal] = parentUpdates[0];
        const expectedKeys = parentVal === undefined
          ? Object.keys(obsidianBeforeParent).filter(k => k !== PARENT_TASK_KEY)
          : (Object.hasOwn(obsidianBeforeParent, PARENT_TASK_KEY)
              ? Object.keys(obsidianBeforeParent)
              : [...Object.keys(obsidianBeforeParent), PARENT_TASK_KEY]);
        const preserved = isDeepStrictEqual(Object.keys(obsidianAfter), expectedKeys) &&
          Object.keys(obsidianAfter).every(k =>
            k === PARENT_TASK_KEY || isDeepStrictEqual(obsidianAfter[k], obsidianBeforeParent[k]));
        if (!preserved) {
          throw new TcoError(
            'io_error',
            'tco could not change these fields without touching the rest of the frontmatter; nothing was written.',
          );
        }
      }
    }

    if (isPluginTaskFile(raw, before) && !isPluginTaskFile(next, after)) {
      throw new TcoError('conflict', 'After this edit TaskChute would no longer treat the note as a task (no "task" tag, "#task" or estimatedMinutes left); nothing was written.');
    }

    const changed: string[] = KEYS.filter(key =>
      key === PARENT_TASK_KEY
        ? !isDeepStrictEqual(obsidianBefore[key], obsidianAfter[key])
        : (key === TASK_ACTIONS_KEY
            ? (!isDeepStrictEqual(before[key], after[key]) || !isDeepStrictEqual(obsidianBefore[key], obsidianAfter[key]))
            : !isDeepStrictEqual(before[key], after[key])));
    if (body !== note.body) changed.push('body');
    const goalWarnings = goal && await projectGoalWarnings(this.goalService, goal, task.filePath, after);
    const dayWritten = await rewriteTaskNote(this.vault, task.filePath, next, task.read);
    if (dayWritten) changed.push('target_date');

    return {
      taskId,
      filePath: task.filePath,
      changed,
      before: noteFields(before, note.body, obsidianBefore),
      after: noteFields(after, body, obsidianAfter),
      ai: editedAiTask(after, body),
      ...(goal ? { goal: goalRef(goal) } : {}),
      ...(goalWarnings || dayWritten ? { warnings: [...(goalWarnings ?? []), ...(dayWritten ? [dayWritten] : [])] } : {}),
      ...(request.actions !== undefined ? { actions: obsidianAfterActions } : {}),
      ...(request.parent !== undefined ? { parent: parentTaskRef(request.parent) } : {}),
    };
  }

  /** The plugin changes no running task's type: its timer and its AI run move together. */
  private async assertNotRunning(taskId: string, filePath: string): Promise<void> {
    const running = (await this.runningTaskService.listAll())
      .some(record => record.taskId === taskId || (!record.taskId && record.taskPath === filePath));
    if (running) throw new TcoError('conflict', `Task ${taskId} is running; stop it before changing its type (human or AI). Nothing was written.`);
  }
}
