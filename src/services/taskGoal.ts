/**
 * A task note's own `goal` (tco add / edit --goal, edit --no-goal), written the
 * way the TaskChute plugin (3.1.1) writes it: GoalLinks.setNoteGoal, and for a
 * new task TaskCreationController.linkGoalAndProject.
 */
import { GOAL_FEATURE_OFF_MESSAGE, GOAL_LINK_KEY, readLinkedGoalPath } from './goalConfig.js';
import { findGoal, GoalLookupError } from './goalLookup.js';
import { goalsFolderOf, type GoalNote, type GoalNotesResult, type GoalRef, type GoalService, type GoalWarning, type ReadText } from './GoalService.js';
import { toYamlQuoted } from '../utils/aiTaskNote.js';
import { WrittenAs } from '../utils/noteText.js';
import { countNoteNames, shortestLinktext } from '../utils/wikilink.js';
import { TcoError } from '../utils/tcoError.js';

export type FrontmatterUpdate = readonly [string, unknown];

/** --no-goal, or the goal --goal names with the goal notes it was found among. */
export type TaskGoalChoice =
  | { goal: null } |
  { goal: GoalNote; goalsFolder: string; loaded: GoalNotesResult };

export type GoalChosen = Extract<TaskGoalChoice, { goal: GoalNote }>;

interface InheritedGoal {
  goal: GoalNote;
  projectPath: string;
}

export function goalRef(choice: TaskGoalChoice): GoalRef | null {
  return choice.goal && { path: choice.goal.path, name: choice.goal.name };
}

/**
 * The goal `query` names (see GoalService.find), or none for null. Throws
 * GoalLookupError when goals are off, for --no-goal too, or when `query` names
 * no goal or more than one, and an Error when no link to the goal would lead
 * back to it. `readText` is as in GoalService.loadGoalNotes.
 */
export async function chooseTaskGoal(goals: GoalService, query: string | null, readText?: ReadText): Promise<TaskGoalChoice> {
  if (!goals.isEnabled()) throw new GoalLookupError(GOAL_FEATURE_OFF_MESSAGE);
  if (query === null) return { goal: null };
  const loaded = await goals.loadGoalNotes(readText);
  const choice = { goal: findGoal(loaded, query), goalsFolder: goalsFolderOf(loaded), loaded };
  // Whether a link leads back depends on the goal's name and path, not on the task linking it.
  goalValue(choice, choice.goal.path);
  return choice;
}

/**
 * The same goal chosen again from the vault as it is now. Reading stdin (or waiting for another tco) can take
 * a while, and the link's spelling depends on the other notes in the vault. `during` names the wait in the error.
 */
export async function chooseTaskGoalAgain(
  goals: GoalService, choice: TaskGoalChoice, during = 'stdin was read', readText?: ReadText,
): Promise<TaskGoalChoice> {
  if (!choice.goal) return choice;
  try {
    return await chooseTaskGoal(goals, choice.goal.path, readText);
  } catch (err) {
    if (!(err instanceof GoalLookupError)) throw err;
    throw new GoalLookupError(
      `The goal ${choice.goal.path} changed while ${during} (${err.message}); nothing was written.`,
      err.candidates,
      err.code,
    );
  }
}

/** The vault's notes once the task's note is among them (a new task is not on disk yet). */
function filesWith(choice: GoalChosen, taskPath: string): readonly string[] {
  const { vaultFiles } = choice.loaded;
  return vaultFiles.includes(taskPath) ? vaultFiles : [...vaultFiles, taskPath];
}

function linkedGoalPath(choice: GoalChosen, taskPath: string, frontmatter: Record<string, unknown>): string | null {
  return readLinkedGoalPath(taskPath, frontmatter, choice.goalsFolder, filesWith(choice, taskPath));
}

/**
 * The `[[<linktext>]]` setNoteGoal writes into the note at `notePath`, a task's
 * or a project's: the linktext Obsidian's fileToLinktext(goal, notePath, true)
 * gives under its default "shortest" link format (shortestLinktext). Throws
 * when such a link would not lead back to the goal.
 */
export function goalLink(choice: GoalChosen, notePath: string): string {
  const link = `[[${shortestLinktext(choice.goal.path, countNoteNames(filesWith(choice, notePath)))}]]`;
  if (linkedGoalPath(choice, notePath, { [GOAL_LINK_KEY]: link }) !== choice.goal.path) {
    throw new TcoError('conflict', `A link to ${choice.goal.path} would not lead back to it ` +
      '(a [[link]] cannot hold its name as it is, for example # | ^ [ ] or a space at either end); nothing was written.');
  }
  return link;
}

/** `goal: "[[<linktext>]]"` as setNoteGoal writes it (goalLink). */
function goalValue(choice: GoalChosen, taskPath: string): WrittenAs {
  const link = goalLink(choice, taskPath);
  return new WrittenAs(link, [`${GOAL_LINK_KEY}: ${toYamlQuoted(link)}`]);
}

/**
 * The write that makes the chosen goal the task's own, or for --no-goal removes
 * it. Nothing when the task's own goal already leads to the chosen one, however
 * it is spelled, so a second run leaves the note as it is.
 */
export function ownGoalUpdates(choice: TaskGoalChoice, taskPath: string, before: Record<string, unknown>): FrontmatterUpdate[] {
  if (!choice.goal) return [[GOAL_LINK_KEY, undefined]];
  if (linkedGoalPath(choice, taskPath, before) === choice.goal.path) return [];
  return [[GOAL_LINK_KEY, goalValue(choice, taskPath)]];
}

/**
 * The goal lines for a new task's frontmatter. Like the plugin's add-task modal
 * (linkGoalAndProject), a goal the task's project already has is left to the
 * project, so the two cannot drift apart later: no line, the task inherits it.
 */
export async function newTaskGoal(
  goals: GoalService,
  choice: GoalChosen,
  taskPath: string,
  frontmatter: Record<string, unknown>,
  options: { keepOwnGoalWhenMatchingProject?: boolean } = {},
): Promise<{ lines: readonly string[]; warnings: GoalWarning[] }> {
  const inherited = await inheritedGoal(goals, choice, taskPath, frontmatter);
  if (!options.keepOwnGoalWhenMatchingProject && inherited?.goal.path === choice.goal.path) {
    return { lines: [], warnings: [] };
  }
  return { lines: goalValue(choice, taskPath).lines, warnings: warningsFor(choice, inherited) };
}

/** A warning when the task's own goal overrides a different goal its project gives it. */
export async function projectGoalWarnings(
  goals: GoalService,
  choice: TaskGoalChoice,
  taskPath: string,
  frontmatter: Record<string, unknown>,
): Promise<GoalWarning[]> {
  return choice.goal ? warningsFor(choice, await inheritedGoal(goals, choice, taskPath, frontmatter)) : [];
}

/** The goal the task's project gives it, when the task has no goal of its own. */
async function inheritedGoal(
  goals: GoalService,
  choice: GoalChosen,
  taskPath: string,
  frontmatter: Record<string, unknown>,
): Promise<InheritedGoal | null> {
  const withoutOwn = { ...frontmatter };
  delete withoutOwn[GOAL_LINK_KEY];
  const resolved = await goals.resolveTaskGoal(taskPath, withoutOwn, choice.loaded);
  return resolved?.projectPath ? { goal: resolved.goal, projectPath: resolved.projectPath } : null;
}

function warningsFor(choice: GoalChosen, inherited: InheritedGoal | null): GoalWarning[] {
  if (!inherited || inherited.goal.path === choice.goal.path) return [];
  return [{
    code: 'project-goal-not-inherited',
    path: inherited.projectPath,
    message: `This task's own goal "${choice.goal.name}" overrides the goal "${inherited.goal.name}" ` +
      `of its project ${inherited.projectPath}, so the task does not inherit that goal.`,
  }];
}
