/**
 * tco goal log: appends a dated 1-line progress entry to the end of a goal note,
 * matching the TaskChute plugin's AiProposalApplier.appendLog byte for byte and
 * writing with CAS optimistic locking so concurrent edits are never lost.
 */
import type { VaultFileSnapshot, VaultService } from './VaultService.js';
import type { GoalRef, GoalService, GoalWarning } from './GoalService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import { GOAL_FEATURE_OFF_MESSAGE, GOALS_FOLDER_UNSET_MESSAGE } from './goalConfig.js';
import { findGoal, GoalLookupError } from './goalLookup.js';
import { appendGoalLog, formatGoalLogLine, normalizeGoalLogText } from './goalSections.js';
import { ancestorsOf } from './goalShow.js';
import { formatDate } from '../utils/date.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { TcoError } from '../utils/tcoError.js';
import { countNoteNames, findVaultFile, readWikilinkPath, resolveLink, shortestLinktext } from '../utils/wikilink.js';

export interface GoalLogRequest {
  query: string;
  text: string;
  taskId?: string;
  now?: Date;
}

export interface GoalLogTaskLink {
  taskId: string;
  path: string;
  title: string;
  wikilink: string;
}

/** Everything decided before writing the goal note with CAS. */
export interface GoalLogPlan {
  goal: GoalRef;
  date: string;
  text: string;
  line: string;
  task: GoalLogTaskLink | null;
  addedNotesHeading: boolean;
  warnings: GoalWarning[];
  snapshot: VaultFileSnapshot;
  nextContent: string;
}

/**
 * Builds an Obsidian wikilink from `goalPath` to a task note using the plugin's
 * shortest-link rule (`fileToLinktext(..., true)`), adding `|displayTitle` when
 * the task's display title differs from the linktext and contains no `]` or `|`.
 */
export function buildGoalLogTaskLink(
  taskId: string,
  taskPath: string,
  taskFrontmatter: Record<string, unknown>,
  goalPath: string,
  vaultFiles: readonly string[],
): GoalLogTaskLink {
  const canonicalTaskPath = findVaultFile(taskPath, vaultFiles, { anyCase: true }) ?? taskPath;
  const filesWithTask = vaultFiles.includes(canonicalTaskPath)
    ? vaultFiles
    : [...vaultFiles, canonicalTaskPath];
  const linktext = shortestLinktext(canonicalTaskPath, countNoteNames(filesWithTask));
  const plainLink = `[[${linktext}]]`;
  const linkpath = readWikilinkPath(plainLink);
  const resolved = linkpath ? resolveLink(linkpath, goalPath, filesWithTask) : null;
  if (resolved !== canonicalTaskPath) {
    throw new TcoError(
      'conflict',
      `A link to ${canonicalTaskPath} would not lead back to it ` +
      '(a [[link]] cannot hold its name as it is, for example # | ^ [ ] or a space at either end); nothing was written.',
    );
  }
  const title = displayTitle({ frontmatter: taskFrontmatter, name: taskNoteName(canonicalTaskPath) });
  const canUseAlias = title.normalize('NFC') !== linktext && !/[\]|\r\n]/.test(title);
  const wikilink = canUseAlias ? `[[${linktext}|${title}]]` : plainLink;
  return { taskId, path: canonicalTaskPath, title, wikilink };
}

export class GoalLogService {
  constructor(
    private readonly vault: VaultService,
    private readonly goalService: GoalService,
    private readonly taskMutationService: TaskMutationService,
  ) {}

  /**
   * Resolves the goal (and optional linked task), takes a CAS snapshot of the
   * goal note, and computes the exact next bytes without writing anything.
   */
  async plan(request: GoalLogRequest): Promise<GoalLogPlan> {
    const normalizedText = normalizeGoalLogText(request.text);

    if (!this.goalService.isEnabled()) {
      throw new GoalLookupError(GOAL_FEATURE_OFF_MESSAGE);
    }
    const goalsFolder = this.goalService.getGoalsFolder();
    if (!goalsFolder) {
      throw new TcoError('goal_feature_off', GOALS_FOLDER_UNSET_MESSAGE);
    }
    this.vault.resolve(goalsFolder);

    const loaded = await this.goalService.loadGoalNotes();
    const goal = findGoal(loaded, request.query);

    let linkedTask: GoalLogTaskLink | null = null;
    if (request.taskId !== undefined) {
      const found = await this.taskMutationService.findTaskByTaskId(request.taskId);
      if (!found) {
        throw new TcoError('not_found', `Task not found: ${request.taskId}`);
      }
      linkedTask = buildGoalLogTaskLink(
        request.taskId,
        found.filePath,
        found.frontmatter,
        goal.path,
        loaded.vaultFiles,
      );
    }

    const date = formatDate(request.now ?? new Date());
    const line = formatGoalLogLine(date, normalizedText, linkedTask?.wikilink ?? null);
    const snapshot = await this.vault.readFileWithSnapshot(goal.path);
    const { content: nextContent, addedNotesHeading } = appendGoalLog(snapshot.content, line);

    const ancestors = ancestorsOf(goal, loaded.goals);
    const onPath = new Set([goal.path, ...ancestors.map(ancestor => ancestor.path)]);
    const warnings = loaded.warnings.filter(warning => onPath.has(warning.path));

    return {
      goal: { path: goal.path, name: goal.name },
      date,
      text: normalizedText,
      line,
      task: linkedTask,
      addedNotesHeading,
      warnings,
      snapshot,
      nextContent,
    };
  }

  /** Writes the planned log update with CAS optimistic locking. */
  async write(plan: GoalLogPlan): Promise<void> {
    await this.vault.writeFileIfUnchanged(plan.goal.path, plan.nextContent, plan.snapshot);
  }
}
