import { GOAL_FEATURE_OFF_MESSAGE, GOALS_FOLDER_UNSET_MESSAGE } from './goalConfig.js';
import { matchNotes } from '../utils/noteMatch.js';
import { TcoError, type ErrorCode } from '../utils/tcoError.js';
import type { GoalNote, GoalNotesResult, GoalRef } from './GoalService.js';

/** A goal query that names no goal or more than one; `candidates` lists the goals it matched. */
export class GoalLookupError extends TcoError {
  constructor(message: string, readonly candidates: GoalRef[] = [], code?: ErrorCode) {
    const resolvedCode: ErrorCode = code ?? (
      candidates.length > 0
        ? 'ambiguous'
        : message === GOAL_FEATURE_OFF_MESSAGE || message === GOALS_FOLDER_UNSET_MESSAGE
          ? 'goal_feature_off'
          : 'not_found'
    );
    super(resolvedCode, message, candidates.length > 0 ? { details: { candidates } } : {});
    this.name = 'GoalLookupError';
  }
}

/**
 * The one goal `query` names among the loaded goal notes (see matchNotes).
 * Throws GoalLookupError when goals are off, when nothing matches, or when two
 * or more goals match (listing them as `candidates`).
 */
export function findGoal(loaded: GoalNotesResult, query: string): GoalNote {
  if (loaded.goalFeature === 'off') throw new GoalLookupError(GOAL_FEATURE_OFF_MESSAGE);

  const matches = matchNotes(loaded.goals, query);
  if (matches.length === 1) return matches[0];
  if (matches.length === 0) {
    const folderProblem = loaded.warnings.find(w => w.code === 'goals-folder-unset' || w.code === 'goals-folder-missing');
    throw new GoalLookupError(`Goal not found: "${query}"${folderProblem ? ` (${folderProblem.message})` : ''}`);
  }
  throw new GoalLookupError(
    `"${query}" matches ${matches.length} goals; pass one of their paths: ${matches.map(g => g.path).join(', ')}`,
    matches.map(({ path, name }) => ({ path, name })),
  );
}
