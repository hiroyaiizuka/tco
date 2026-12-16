/**
 * tco goal add: creates a goal note matching the TaskChute plugin's
 * GoalRepository.create (3.1.3), with optional initial purpose and success-line
 * sections. Plans everything before writing and rolls back created files/folders
 * on a mid-write failure.
 */
import type { VaultService } from './VaultService.js';
import type { GoalService } from './GoalService.js';
import { classifyError, TcoError } from '../utils/tcoError.js';
import {
  GOAL_DUE_KEY,
  GOAL_FEATURE_OFF_MESSAGE,
  GOAL_PARENT_KEY,
  GOAL_STATUS_KEY,
  GOAL_TEMPLATE_HEADINGS,
  GOALS_FOLDER_UNSET_MESSAGE,
  goalFileName,
  goalNoteTemplate,
  isGoalPath,
  sanitizeGoalFileName,
  validateGoalDue,
} from './goalConfig.js';
import { findGoal, GoalLookupError } from './goalLookup.js';
import {
  PURPOSE_HEADINGS,
  replaceGoalSection,
  SUCCESS_LINE_HEADINGS,
  validateGoalSectionInput,
} from './goalSections.js';
import { obsidianNormalizePath, processFrontMatter } from '../utils/obsidianFrontmatter.js';
import { checkQuery, isSafeString } from '../utils/security.js';
import { countNoteNames, readWikilinkPath, resolveLink, shortestLinktext } from '../utils/wikilink.js';

export interface GoalCreateRequest {
  name: string;
  parent?: string;
  due?: string;
  purpose?: string;
  successLine?: string;
}

/** A new goal note decided whole before anything on disk is touched. */
export interface GoalCreatePlan {
  folder: string;
  path: string;
  content: string;
}

export function buildGoalParentLink(
  parentPath: string,
  childPath: string,
  goalsFolder: string,
  vaultFiles: readonly string[],
): string {
  const filesWithChild = vaultFiles.includes(childPath) ? vaultFiles : [...vaultFiles, childPath];
  const link = `[[${shortestLinktext(parentPath, countNoteNames(filesWithChild))}]]`;
  const linkpath = readWikilinkPath(link);
  const resolved = linkpath ? resolveLink(linkpath, childPath, filesWithChild) : null;
  if (resolved !== parentPath || !isGoalPath(resolved, goalsFolder)) {
    throw new TcoError(
      'conflict',
      `A link to ${parentPath} would not lead back to it ` +
      '(a [[link]] cannot hold its name as it is, for example # | ^ [ ] or a space at either end); nothing was written.',
    );
  }
  return link;
}

export class GoalCreateService {
  constructor(
    private readonly vault: VaultService,
    private readonly goalService: GoalService,
  ) {}

  /**
   * Decides the new goal note's path and exact bytes without writing anything.
   * Refuses disabled goal feature, unset/outside goalsFolder, empty/control-char name,
   * invalid due date, invalid section text, or missing/ambiguous/unlinkable parent.
   */
  async plan(request: GoalCreateRequest): Promise<GoalCreatePlan> {
    if (request.name.includes('\0')) {
      throw new TcoError('invalid_argument', 'The goal name must not contain null bytes.');
    }
    if (!isSafeString(request.name)) {
      throw new TcoError('invalid_argument', 'The goal name must not contain control characters.');
    }
    if (!request.name.trim()) {
      throw new TcoError('invalid_argument', 'The goal name must not be empty.');
    }

    if (!this.goalService.isEnabled()) {
      throw new GoalLookupError(GOAL_FEATURE_OFF_MESSAGE);
    }
    const goalsFolder = this.goalService.getGoalsFolder();
    if (!goalsFolder) {
      throw new TcoError('goal_feature_off', GOALS_FOLDER_UNSET_MESSAGE);
    }
    this.vault.resolve(goalsFolder);

    const due = request.due === undefined ? null : validateGoalDue(request.due);
    const purpose = request.purpose === undefined ? '' : validateGoalSectionInput('--purpose', request.purpose);
    const successLine = request.successLine === undefined ? '' : validateGoalSectionInput('--success-line', request.successLine);

    const parentQuery = request.parent === undefined ? null : checkQuery('--parent', request.parent);
    const loaded = parentQuery === null ? null : await this.goalService.loadGoalNotes();
    const parentGoal = loaded && parentQuery !== null ? findGoal(loaded, parentQuery) : null;

    const prefix = this.goalService.getGoalTitlePrefix();
    const base = sanitizeGoalFileName(goalFileName(request.name, prefix)) || 'Goal';
    const path = this.freePath(goalsFolder, base);
    this.vault.resolve(path);

    const parentLink = parentGoal && loaded
      ? buildGoalParentLink(parentGoal.path, path, goalsFolder, loaded.vaultFiles)
      : null;

    let content = processFrontMatter(goalNoteTemplate(), frontmatter => {
      if (parentLink) frontmatter[GOAL_PARENT_KEY] = parentLink;
      frontmatter[GOAL_STATUS_KEY] = 'todo';
      if (due) frontmatter[GOAL_DUE_KEY] = due;
    });

    if (purpose !== '') {
      content = replaceGoalSection(content, PURPOSE_HEADINGS, GOAL_TEMPLATE_HEADINGS.purpose, purpose);
    }
    if (successLine !== '') {
      content = replaceGoalSection(content, SUCCESS_LINE_HEADINGS, GOAL_TEMPLATE_HEADINGS.successLine, successLine);
    }

    return { folder: goalsFolder, path, content };
  }

  /**
   * Creates `goalsFolder` if missing and writes the goal note exclusively.
   * Rolls back anything created by this run if a step fails.
   */
  async write(plan: GoalCreatePlan): Promise<void> {
    const files: string[] = [];
    const folders: string[] = [];
    try {
      await this.vault.ensureVaultDir(plan.folder, folders);
      if (!(await this.vault.createFile(plan.path, plan.content))) {
        throw new TcoError('conflict', `${plan.path} appeared while the goal was being made; run the command again.`);
      }
      files.push(plan.path);
    } catch (err) {
      if (files.length === 0 && folders.length === 0) throw err;
      const left: string[] = [];
      for (const path of files.reverse()) await this.vault.removeMadeFile(path, plan.content).catch(() => left.push(path));
      for (const path of folders.reverse()) await this.vault.removeMadeFolder(path).catch(() => left.push(path));
      const msg = err instanceof Error ? err.message : String(err);
      const code = left.length === 0 && classifyError(err).code === 'conflict' ? 'conflict' : 'io_error';
      throw new TcoError(code, left.length === 0
        ? `${msg} Nothing this run made is left.`
        : `${msg} What this run made could not all be removed; remove these by hand before running it again: ${left.join(', ')}`);
    }
  }

  /** Plugin GoalRepository.create collision numbering: `<base>.md`, then `<base> 2.md`, `<base> 3.md`… */
  private freePath(folder: string, base: string): string {
    let path = obsidianNormalizePath(`${folder}/${base}.md`);
    for (let n = 2; this.vault.fileExists(path); n += 1) {
      path = obsidianNormalizePath(`${folder}/${base} ${n}.md`);
    }
    return path;
  }
}
