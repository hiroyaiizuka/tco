import { posix } from 'node:path';

/**
 * The link path a frontmatter value points at: `[[path]]`, `[[path|alias]]`,
 * `[[path#heading]]` or a bare `path`. Null for anything else, including an
 * empty link — a frontmatter value written by hand can be any shape.
 */
export function readWikilinkPath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const inner = /^\[\[(.*)\]\]$/.exec(trimmed)?.[1] ?? trimmed;
  const linkpath = inner.split('|')[0].split('#')[0].trim();
  return linkpath.length > 0 ? linkpath : null;
}

function normalizeVaultPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/|\/$/g, '');
}

function normalizeRelative(linkpath: string, sourcePath: string): { path: string; relativeOnly: boolean } | null {
  const cleaned = linkpath.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  if (!cleaned) return null;

  const isExplicitRelative = cleaned === '.' || cleaned === '..' || cleaned.startsWith('./') || cleaned.startsWith('../');
  if (isExplicitRelative) {
    const sourceNorm = normalizeVaultPath(sourcePath);
    const sourceDir = sourceNorm.includes('/') ? sourceNorm.slice(0, sourceNorm.lastIndexOf('/')) : '';
    const joined = sourceDir ? `${sourceDir}/${cleaned}` : cleaned;
    const resolved = posix.normalize(joined).replace(/^\/|\/$/g, '');
    if (!resolved || resolved === '.' || resolved === '..' || resolved.startsWith('../')) return null;
    return { path: resolved, relativeOnly: true };
  }

  const normalized = normalizeVaultPath(cleaned);
  return normalized ? { path: normalized, relativeOnly: false } : null;
}

interface Candidate {
  original: string;
  nfc: string;
  lower: string;
  /** Place in the file list, so ties go to the earlier file as a scan of the list would. */
  index: number;
}

/** Lookups over one file list: the first file with each path, and the files with each name. */
interface VaultIndex {
  byNfc: Map<string, Candidate>;
  byLower: Map<string, Candidate>;
  byLowerName: Map<string, Candidate[]>;
}

const indexes = new WeakMap<readonly string[], VaultIndex>();

/**
 * Built once per file list: a command passes the same list to every
 * resolveLink, and re-reading the whole vault for each link made a command
 * over thousands of tasks take seconds. The list is frozen so a later change
 * to it throws instead of resolving against a stale index.
 */
function indexOf(vaultFiles: readonly string[]): VaultIndex {
  const cached = indexes.get(vaultFiles);
  if (cached) return cached;
  const index: VaultIndex = { byNfc: new Map(), byLower: new Map(), byLowerName: new Map() };
  vaultFiles.forEach((original, i) => {
    const nfc = normalizeVaultPath(original).normalize('NFC');
    const candidate: Candidate = { original, nfc, lower: nfc.toLowerCase(), index: i };
    if (!index.byNfc.has(nfc)) index.byNfc.set(nfc, candidate);
    if (!index.byLower.has(candidate.lower)) index.byLower.set(candidate.lower, candidate);
    const name = candidate.lower.slice(candidate.lower.lastIndexOf('/') + 1);
    const sameName = index.byLowerName.get(name);
    if (sameName) sameName.push(candidate);
    else index.byLowerName.set(name, [candidate]);
  });
  Object.freeze(vaultFiles);
  indexes.set(vaultFiles, index);
  return index;
}

function earlier(left: Candidate | undefined, right: Candidate | undefined): Candidate | null {
  if (!left || !right) return left ?? right ?? null;
  return left.index <= right.index ? left : right;
}

function matchExact(index: VaultIndex, targetNfc: string): Candidate | null {
  const targetLower = targetNfc.toLowerCase();
  const wantsMdFallback = !targetLower.endsWith('.md');
  return earlier(index.byNfc.get(targetNfc), wantsMdFallback ? index.byNfc.get(`${targetNfc}.md`) : undefined) ??
    earlier(index.byLower.get(targetLower), wantsMdFallback ? index.byLower.get(`${targetLower}.md`) : undefined);
}

/**
 * The vault file at `path`, or null. Unicode forms compare alike, but case
 * must match (unless `anyCase`) and no `.md` is added, as with Obsidian's
 * `getAbstractFileByPath(normalizePath(path))`.
 */
export function findVaultFile(path: string, vaultFiles: readonly string[], { anyCase = false } = {}): string | null {
  const target = normalizeVaultPath(path).normalize('NFC');
  if (!target) return null;
  const index = indexOf(vaultFiles);
  const found = index.byNfc.get(target) ?? (anyCase ? index.byLower.get(target.toLowerCase()) : undefined);
  return found?.original ?? null;
}

function depthOf(path: string): number {
  let count = 0;
  for (let i = 0; i < path.length; i++) {
    if (path[i] === '/') count += 1;
  }
  return count;
}

function commonDirDepth(pathA: string, pathB: string): number {
  const partsA = pathA.split('/').slice(0, -1);
  const partsB = pathB.split('/').slice(0, -1);
  const limit = Math.min(partsA.length, partsB.length);
  let shared = 0;
  for (let i = 0; i < limit; i++) {
    if (partsA[i].toLowerCase() !== partsB[i].toLowerCase()) break;
    shared += 1;
  }
  return shared;
}

/**
 * Resolves an Obsidian wikilink target (`linkpath`) from `sourcePath` against
 * `vaultFiles` (vault-relative paths), mirroring Obsidian's
 * `metadataCache.getFirstLinkpathDest(linkpath, sourcePath)`:
 *
 * 1. Explicit `./` or `../` links resolve strictly relative to `sourcePath`'s folder.
 * 2. Exact vault-relative path (`target` or `target.md`).
 * 3. Path relative to `sourcePath`'s folder (`sourceDir/target` or `sourceDir/target.md`).
 * 4. Shortest matching path/basename suffix across the vault (preferring exact case,
 *    shallower depth, closer common ancestor with `sourcePath`, shorter path).
 *
 * `vaultFiles` is indexed and frozen on its first use.
 */
export function resolveLink(
  linkpath: string,
  sourcePath: string,
  vaultFiles: readonly string[],
): string | null {
  const parsed = normalizeRelative(linkpath, sourcePath);
  if (!parsed || vaultFiles.length === 0) return null;

  const index = indexOf(vaultFiles);
  const targetNfc = parsed.path.normalize('NFC');

  // 1. Exact vault-relative path (also handles explicit ./ and ../ after resolution)
  const exact = matchExact(index, targetNfc);
  if (exact) return exact.original;
  if (parsed.relativeOnly) return null;

  // 2. Relative to sourcePath's folder
  const sourceNorm = normalizeVaultPath(sourcePath).normalize('NFC');
  const sourceDir = sourceNorm.includes('/') ? sourceNorm.slice(0, sourceNorm.lastIndexOf('/')) : '';
  if (sourceDir) {
    const relativeMatch = matchExact(index, `${sourceDir}/${targetNfc}`);
    if (relativeMatch) return relativeMatch.original;
  }

  // 3. Suffix / basename match anywhere in the vault
  const targetLower = targetNfc.toLowerCase();
  const wantsMdFallback = !targetLower.endsWith('.md');
  const suffixExact = `/${targetNfc}`;
  const suffixLower = `/${targetLower}`;
  const mdSuffixExact = wantsMdFallback ? `/${targetNfc}.md` : null;
  const mdSuffixLower = wantsMdFallback ? `/${targetLower}.md` : null;

  const name = targetLower.slice(targetLower.lastIndexOf('/') + 1);
  const sameName = [
    ...(index.byLowerName.get(name) ?? []),
    ...(wantsMdFallback ? index.byLowerName.get(`${name}.md`) ?? [] : []),
  ];
  const matched = sameName.filter(c =>
    c.lower.endsWith(suffixLower) || (mdSuffixLower !== null && c.lower.endsWith(mdSuffixLower)),
  );
  if (matched.length === 0) return null;

  const isCaseExact = (c: Candidate): boolean =>
    c.nfc.endsWith(suffixExact) || (mdSuffixExact !== null && c.nfc.endsWith(mdSuffixExact));

  matched.sort((a, b) =>
    Number(isCaseExact(b)) - Number(isCaseExact(a)) ||
    depthOf(a.nfc) - depthOf(b.nfc) ||
    commonDirDepth(b.nfc, sourceNorm) - commonDirDepth(a.nfc, sourceNorm) ||
    a.nfc.length - b.nfc.length ||
    a.nfc.localeCompare(b.nfc, 'en') ||
    a.index - b.index,
  );

  return matched[0].original;
}

/** A vault path as a link spells it: NFC, without `.md`. */
export function linkpathOf(path: string): string {
  return normalizeVaultPath(path).normalize('NFC').replace(/\.md$/i, '');
}

function nameOf(linkpath: string): string {
  return linkpath.slice(linkpath.lastIndexOf('/') + 1);
}

/** A note's name as Obsidian tells names apart for the shortest link: NFC, letter case aside. */
function noteNameKey(linkpath: string): string {
  return nameOf(linkpath).toLowerCase();
}

/** How many notes in `vaultFiles` carry each note name, for shortestLinktext. */
export function countNoteNames(vaultFiles: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of vaultFiles) {
    const key = noteNameKey(linkpathOf(file));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * The link text Obsidian's `metadataCache.fileToLinktext(file, sourcePath, true)`
 * gives the note at `path` with the default "shortest" link format: its note
 * name when no other note in the vault has that name (`noteNames` counts the
 * note itself), else its vault path; NFC, as Obsidian names files, even when
 * the note is NFD on disk, with `.md` left off either way.
 */
export function shortestLinktext(path: string, noteNames: ReadonlyMap<string, number>): string {
  const linkpath = linkpathOf(path);
  return (noteNames.get(noteNameKey(linkpath)) ?? 0) > 1 ? linkpath : nameOf(linkpath);
}
