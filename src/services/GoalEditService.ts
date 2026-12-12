/**
 * tco goal edit: edits a goal note's parent, status, due date, purpose /
 * success-line sections, and sibling order. Frontmatter is updated line by line
 * (utils/noteText.ts) so unrelated keys and comments stay intact byte for byte.
 * Sibling reordering mirrors the plugin's GoalRepository.move, only writing
 * siblings whose `order` actually changes, and rolls back all modified files on
 * a mid-write failure.
 */
import { isDeepStrictEqual } from 'node:util';
import type { VaultService } from './VaultService.js';
import { TcoError } from '../utils/tcoError.js';
import type { GoalNote, GoalService } from './GoalService.js';
import { buildGoalParentLink } from './GoalCreateService.js';
import {
  GOAL_CYCLE_ERROR_MESSAGE,
  GOAL_DUE_KEY,
  GOAL_FEATURE_OFF_MESSAGE,
  GOAL_ORDER_KEY,
  GOAL_PARENT_KEY,
  GOAL_STATUS_KEY,
  GOAL_TEMPLATE_HEADINGS,
  GOALS_FOLDER_UNSET_MESSAGE,
  isGoalPath,
  reachesNode,
  readDue,
  type GoalStatus,
} from './goalConfig.js';
import { findGoal, GoalLookupError } from './goalLookup.js';
import { PURPOSE_HEADINGS, replaceGoalSection, SUCCESS_LINE_HEADINGS } from './goalSections.js';
import type { FrontmatterUpdate } from './taskGoal.js';
import { toYamlQuoted } from '../utils/aiTaskNote.js';
import { loadFrontmatter, setFrontmatterKeys, splitNote, WrittenAs } from '../utils/noteText.js';
import { readWikilinkPath, resolveLink } from '../utils/wikilink.js';

export type GoalEditField = 'parent' | 'status' | 'due' | 'purpose' | 'successLine' | 'order';

export interface GoalEditRequest {
  /** Parent goal query, or `null` for `--no-parent`. */
  parent?: string | null;
  status?: GoalStatus;
  /** Validated `YYYY-MM-DD`, or `null` for `--no-due`. */
  due?: string | null;
  /** Normalized/trimmed purpose text (`''` clears). */
  purpose?: string;
  /** Normalized/trimmed success-line text (`''` clears). */
  successLine?: string;
  /** 1-based sibling position under the target parent. */
  order?: number;
}

export interface GoalFileEdit {
  path: string;
  current: string;
  next: string;
}

/** Every goal edit decided whole before anything on disk is touched. */
export interface GoalEditPlan {
  goalPath: string;
  rawTarget: string;
  nextTarget: string;
  siblingEdits: GoalFileEdit[];
  changed: boolean;
  changedFields: GoalEditField[];
  rewrittenSiblings: string[];
}

const FRONTMATTER_OPEN = /^\uFEFF?---[ \t]*\r?\n/;

function readBeforeFrontmatter(raw: string): Record<string, unknown> {
  return FRONTMATTER_OPEN.test(raw) ? loadFrontmatter(splitNote(raw).lines) : {};
}

function currentParentPath(
  goalPath: string,
  before: Record<string, unknown>,
  goalsFolder: string,
  vaultFiles: readonly string[],
): string | null {
  const linkpath = readWikilinkPath(before[GOAL_PARENT_KEY]);
  if (!linkpath) return null;
  const dest = resolveLink(linkpath, goalPath, vaultFiles);
  if (!dest || dest === goalPath || !isGoalPath(dest, goalsFolder)) return null;
  return dest;
}

export class GoalEditService {
  constructor(
    private readonly vault: VaultService,
    private readonly goalService: GoalService,
  ) {}

  /**
   * Plans all edits for `query` without writing anything. Refuses disabled goal
   * feature, unset/outside goalsFolder, unknown/ambiguous goal or parent,
   * cyclic parent (self or descendant), or uneditable frontmatter.
   */
  async plan(query: string, request: GoalEditRequest): Promise<GoalEditPlan> {
    if (!this.goalService.isEnabled()) {
      throw new GoalLookupError(GOAL_FEATURE_OFF_MESSAGE);
    }
    const goalsFolder = this.goalService.getGoalsFolder();
    if (!goalsFolder) {
      throw new TcoError('goal_feature_off', GOALS_FOLDER_UNSET_MESSAGE);
    }
    this.vault.resolve(goalsFolder);

    const loaded = await this.goalService.loadGoalNotes();
    const goal = findGoal(loaded, query);

    let parentGoal: GoalNote | null = null;
    let parentLink: string | null = null;
    if (typeof request.parent === 'string') {
      parentGoal = findGoal(loaded, request.parent);
      if (parentGoal.path === goal.path || reachesNode(goal.path, parentGoal.path, loaded.linkedParents)) {
        throw new TcoError('conflict', GOAL_CYCLE_ERROR_MESSAGE);
      }
      parentLink = buildGoalParentLink(parentGoal.path, goal.path, goalsFolder, loaded.vaultFiles);
    }

    const rawTarget = await this.vault.readFile(goal.path);
    const editsFrontmatter = request.parent !== undefined ||
      request.status !== undefined ||
      request.due !== undefined ||
      request.order !== undefined;
    const before = editsFrontmatter ? readBeforeFrontmatter(rawTarget) : {};

    const updates: FrontmatterUpdate[] = [];
    if (request.parent === null) {
      updates.push([GOAL_PARENT_KEY, undefined]);
    } else if (parentGoal !== null && parentLink !== null) {
      if (currentParentPath(goal.path, before, goalsFolder, loaded.vaultFiles) !== parentGoal.path) {
        updates.push([GOAL_PARENT_KEY, new WrittenAs(parentLink, [`${GOAL_PARENT_KEY}: ${toYamlQuoted(parentLink)}`])]);
      }
    }

    if (request.status !== undefined) {
      updates.push([GOAL_STATUS_KEY, request.status]);
    }

    if (request.due === null) {
      updates.push([GOAL_DUE_KEY, undefined]);
    } else if (typeof request.due === 'string') {
      if (readDue(before[GOAL_DUE_KEY]) !== request.due) {
        updates.push([GOAL_DUE_KEY, new WrittenAs(request.due, [`${GOAL_DUE_KEY}: ${request.due}`])]);
      }
    }

    const siblingEdits: GoalFileEdit[] = [];
    if (request.order !== undefined) {
      const targetParentPath = request.parent === null
        ? null
        : parentGoal !== null
          ? parentGoal.path
          : (goal.parent?.path ?? null);
      const otherSiblings = loaded.goals.filter(
        other => other.path !== goal.path && (other.parent?.path ?? null) === targetParentPath,
      );
      const insertAt = Math.min(request.order - 1, otherSiblings.length);
      const newSiblings = [
        ...otherSiblings.slice(0, insertAt),
        goal,
        ...otherSiblings.slice(insertAt),
      ];

      for (const [index, sibling] of newSiblings.entries()) {
        const desiredOrder = index + 1;
        if (sibling.path === goal.path) {
          if (sibling.order !== desiredOrder) {
            updates.push([GOAL_ORDER_KEY, desiredOrder]);
          }
          continue;
        }
        if (sibling.order === desiredOrder) continue;
        const current = await this.vault.readFile(sibling.path);
        const next = setFrontmatterKeys(current, [[GOAL_ORDER_KEY, desiredOrder]]);
        if (next !== current) {
          siblingEdits.push({ path: sibling.path, current, next });
        }
      }
    }

    let nextTarget = updates.length === 0 ? rawTarget : setFrontmatterKeys(rawTarget, updates);
    const after = updates.length === 0 ? before : readBeforeFrontmatter(nextTarget);

    let purposeChanged = false;
    if (request.purpose !== undefined) {
      const beforeSection = nextTarget;
      nextTarget = replaceGoalSection(nextTarget, PURPOSE_HEADINGS, GOAL_TEMPLATE_HEADINGS.purpose, request.purpose);
      purposeChanged = nextTarget !== beforeSection;
    }

    let successLineChanged = false;
    if (request.successLine !== undefined) {
      const beforeSection = nextTarget;
      nextTarget = replaceGoalSection(nextTarget, SUCCESS_LINE_HEADINGS, GOAL_TEMPLATE_HEADINGS.successLine, request.successLine);
      successLineChanged = nextTarget !== beforeSection;
    }

    const changedFields: GoalEditField[] = [];
    if (
      request.parent !== undefined &&
      (Object.hasOwn(before, GOAL_PARENT_KEY) !== Object.hasOwn(after, GOAL_PARENT_KEY) ||
        !isDeepStrictEqual(before[GOAL_PARENT_KEY], after[GOAL_PARENT_KEY]))
    ) {
      changedFields.push('parent');
    }
    if (request.status !== undefined && !isDeepStrictEqual(before[GOAL_STATUS_KEY], after[GOAL_STATUS_KEY])) {
      changedFields.push('status');
    }
    if (
      request.due !== undefined &&
      (Object.hasOwn(before, GOAL_DUE_KEY) !== Object.hasOwn(after, GOAL_DUE_KEY) ||
        !isDeepStrictEqual(before[GOAL_DUE_KEY], after[GOAL_DUE_KEY]))
    ) {
      changedFields.push('due');
    }
    if (purposeChanged) changedFields.push('purpose');
    if (successLineChanged) changedFields.push('successLine');
    if (
      request.order !== undefined &&
      (!isDeepStrictEqual(before[GOAL_ORDER_KEY], after[GOAL_ORDER_KEY]) || siblingEdits.length > 0)
    ) {
      changedFields.push('order');
    }

    const changed = nextTarget !== rawTarget || siblingEdits.length > 0;
    return {
      goalPath: goal.path,
      rawTarget,
      nextTarget,
      siblingEdits,
      changed,
      changedFields,
      rewrittenSiblings: siblingEdits.map(edit => edit.path),
    };
  }

  /**
   * Writes the target goal and any renumbered siblings. Writes nothing when
   * `plan.changed` is false. Restores previously written files on mid-write failure.
   */
  async write(plan: GoalEditPlan): Promise<void> {
    if (!plan.changed) return;
    const writes: GoalFileEdit[] = [];
    if (plan.nextTarget !== plan.rawTarget) {
      writes.push({ path: plan.goalPath, current: plan.rawTarget, next: plan.nextTarget });
    }
    writes.push(...plan.siblingEdits);

    const written: GoalFileEdit[] = [];
    try {
      for (const edit of writes) {
        await this.vault.writeFile(edit.path, edit.next);
        written.push(edit);
      }
    } catch (err) {
      if (written.length === 0) throw err;
      const failedRestore: string[] = [];
      for (const edit of written.reverse()) {
        await this.vault.writeFile(edit.path, edit.current).catch(() => failedRestore.push(edit.path));
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new TcoError('io_error', failedRestore.length === 0
        ? `${msg} All previously updated goal notes were restored.`
        : `${msg} Could not restore these updated goal notes: ${failedRestore.join(', ')}`);
    }
  }
}
