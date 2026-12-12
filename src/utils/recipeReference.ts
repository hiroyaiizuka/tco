/**
 * A recipe reference as the plugin accepts it (RecipeReferencePolicy): a vault
 * path or a `[[wikilink]]`, `.md` optional, inside the recipe folder.
 */

/** Obsidian's normalizePath: one `/` between segments, none at either end, NBSPs as spaces, NFC. */
export function normalizeObsidianPath(path: string): string {
  const joined = path.replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '');
  return (joined === '' ? '/' : joined).replace(/[\u00A0\u202F]/g, ' ').normalize('NFC');
}

/** The markdown vault path a reference names (normalizeRecipeReference), undefined when it is blank. */
export function normalizeRecipeReference(value: string): string | undefined {
  const raw = value.trim();
  if (!raw) return undefined;
  const wikilink = raw.match(/^\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/u);
  const path = wikilink ? wikilink[1].trim() : raw;
  if (!path) return undefined;
  return normalizeObsidianPath(path.endsWith('.md') ? path : `${path}.md`);
}

/** Inside the folder, not merely sharing its prefix (Recipes-Archive), and with no `.` or `..` segment. */
export function isRecipePathInsideFolder(recipePath: string, recipeFolderPath: string): boolean {
  const path = normalizeObsidianPath(recipePath);
  const folder = normalizeObsidianPath(recipeFolderPath).replace(/\/+$/u, '');
  const traverses = path.split('/').some(segment => segment === '.' || segment === '..');
  return !traverses && folder.length > 0 && path.startsWith(`${folder}/`);
}

/**
 * The recipe note's vault path for `--recipe`, or a message saying why it is
 * refused: blank, outside the recipe folder, or no such note.
 */
export function resolveRecipeReference(
  value: string,
  recipeFolderPath: string,
  exists: (vaultPath: string) => boolean,
): { path: string } | { error: string; code: 'invalid_argument' | 'not_found' } {
  const path = normalizeRecipeReference(value);
  if (!path) return { error: '--recipe must not be empty.', code: 'invalid_argument' };
  if (!isRecipePathInsideFolder(path, recipeFolderPath)) {
    return { error: `--recipe "${value}" is outside the recipe folder ${recipeFolderPath}/ (${path}).`, code: 'invalid_argument' };
  }
  if (!exists(path)) return { error: `--recipe "${value}": no recipe note at ${path}.`, code: 'not_found' };
  return { path };
}
