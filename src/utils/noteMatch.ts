import { taskNoteName } from './taskTitle.js';

type Fold = (value: string) => string;

function normalizeName(value: string): string {
  return value.trim().normalize('NFC');
}

function normalizePath(value: string): string {
  return normalizeName(value).replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '');
}

function withoutMd(value: string): string {
  return value.replace(/\.md$/i, '');
}

function matchWith<T extends { path: string; name: string }>(notes: readonly T[], query: string, fold: Fold): T[] {
  const name = fold(normalizeName(query));
  if (!name) return [];
  const bareName = withoutMd(name);
  const barePath = withoutMd(fold(normalizePath(query)));
  return notes.filter(note =>
    withoutMd(fold(normalizePath(note.path))) === barePath ||
    fold(normalizeName(taskNoteName(note.path))) === bareName ||
    fold(normalizeName(note.name)) === name);
}

/**
 * The notes `query` names: by vault path or note name (either with or without
 * `.md`), or by display name (`name`). Every note that matches one of the three
 * is a candidate, so a caller can refuse a query that names two notes instead of
 * picking one. Case counts first; only when nothing matches as written does
 * case stop counting, the way Obsidian resolves a link.
 */
export function matchNotes<T extends { path: string; name: string }>(notes: readonly T[], query: string): T[] {
  const exact = matchWith(notes, query, value => value);
  return exact.length > 0 ? exact : matchWith(notes, query, value => value.toLowerCase());
}
