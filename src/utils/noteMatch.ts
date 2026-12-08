import { taskNoteName } from './taskTitle.js';

function normalizeName(value: string): string {
  return value.trim().normalize('NFC');
}

function normalizePath(value: string): string {
  return normalizeName(value).replace(/\\/g, '/').replace(/^\/+/, '');
}

/**
 * The notes `query` names: by vault path (with or without `.md`), by note name
 * (the file name without `.md`), or by display name (`name`). Every note that
 * matches one of the three is a candidate, so a caller can refuse a query that
 * names two notes instead of picking one.
 */
export function matchNotes<T extends { path: string; name: string }>(notes: readonly T[], query: string): T[] {
  const wantedName = normalizeName(query);
  if (!wantedName) return [];
  const wantedPath = normalizePath(query);
  return notes.filter(note => {
    const path = normalizePath(note.path);
    return path === wantedPath ||
      path === `${wantedPath}.md` ||
      normalizeName(taskNoteName(note.path)) === wantedName ||
      normalizeName(note.name) === wantedName;
  });
}
