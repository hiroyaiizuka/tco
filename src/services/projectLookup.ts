import { matchNotes } from '../utils/noteMatch.js';
import { TcoError, type ErrorCode } from '../utils/tcoError.js';

export interface ProjectRef {
  path: string;
  name: string;
}

/** A project query that names no project or more than one; `candidates` lists the projects it matched. */
export class ProjectLookupError extends TcoError {
  constructor(message: string, readonly candidates: ProjectRef[] = [], code?: ErrorCode) {
    const resolvedCode: ErrorCode = code ?? (candidates.length > 0 ? 'ambiguous' : 'not_found');
    super(resolvedCode, message, candidates.length > 0 ? { details: { candidates } } : {});
    this.name = 'ProjectLookupError';
  }
}

/**
 * The one project `query` names (see matchNotes, which goal show uses too).
 * Throws ProjectLookupError when nothing matches (with `why`, such as a missing
 * projects folder), or when two or more projects match (listing them as `candidates`).
 */
export function findProject<T extends ProjectRef>(projects: readonly T[], query: string, why?: string): T {
  const matches = matchNotes(projects, query);
  if (matches.length === 1) return matches[0];
  if (matches.length === 0) throw new ProjectLookupError(`Project not found: "${query}"${why ? ` (${why})` : ''}`);
  throw new ProjectLookupError(
    `"${query}" matches ${matches.length} projects; pass one of their paths: ${matches.map(p => p.path).join(', ')}`,
    matches.map(({ path, name }) => ({ path, name })),
  );
}
