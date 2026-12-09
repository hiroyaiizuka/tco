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
  normalized: string;
  nfc: string;
  lower: string;
}

function prepareCandidates(vaultFiles: readonly string[]): Candidate[] {
  return vaultFiles.map(original => {
    const normalized = normalizeVaultPath(original);
    const nfc = normalized.normalize('NFC');
    return { original, normalized, nfc, lower: nfc.toLowerCase() };
  });
}

function matchExact(candidates: readonly Candidate[], targetNfc: string): Candidate | null {
  const targetLower = targetNfc.toLowerCase();
  const wantsMdFallback = !targetLower.endsWith('.md');
  const mdTargetNfc = wantsMdFallback ? `${targetNfc}.md` : null;
  const mdTargetLower = wantsMdFallback ? `${targetLower}.md` : null;

  let caseInsensitiveMatch: Candidate | null = null;
  for (const c of candidates) {
    if (c.nfc === targetNfc || (mdTargetNfc !== null && c.nfc === mdTargetNfc)) {
      return c;
    }
    if (!caseInsensitiveMatch && (c.lower === targetLower || (mdTargetLower !== null && c.lower === mdTargetLower))) {
      caseInsensitiveMatch = c;
    }
  }
  return caseInsensitiveMatch;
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
 */
export function resolveLink(
  linkpath: string,
  sourcePath: string,
  vaultFiles: readonly string[],
): string | null {
  const parsed = normalizeRelative(linkpath, sourcePath);
  if (!parsed || vaultFiles.length === 0) return null;

  const candidates = prepareCandidates(vaultFiles);
  const targetNfc = parsed.path.normalize('NFC');

  // 1. Exact vault-relative path (also handles explicit ./ and ../ after resolution)
  const exact = matchExact(candidates, targetNfc);
  if (exact) return exact.original;
  if (parsed.relativeOnly) return null;

  // 2. Relative to sourcePath's folder
  const sourceNorm = normalizeVaultPath(sourcePath).normalize('NFC');
  const sourceDir = sourceNorm.includes('/') ? sourceNorm.slice(0, sourceNorm.lastIndexOf('/')) : '';
  if (sourceDir) {
    const relativeMatch = matchExact(candidates, `${sourceDir}/${targetNfc}`);
    if (relativeMatch) return relativeMatch.original;
  }

  // 3. Suffix / basename match anywhere in the vault
  const targetLower = targetNfc.toLowerCase();
  const wantsMdFallback = !targetLower.endsWith('.md');
  const suffixExact = `/${targetNfc}`;
  const suffixLower = `/${targetLower}`;
  const mdSuffixExact = wantsMdFallback ? `/${targetNfc}.md` : null;
  const mdSuffixLower = wantsMdFallback ? `/${targetLower}.md` : null;

  const matched = candidates.filter(c =>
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
    a.nfc.localeCompare(b.nfc, 'en'),
  );

  return matched[0].original;
}

/** A vault path as a link spells it: as the file is named, without `.md`. */
function linkpathOf(path: string): string {
  return normalizeVaultPath(path).replace(/\.md$/i, '');
}

function nameOf(linkpath: string): string {
  return linkpath.slice(linkpath.lastIndexOf('/') + 1);
}

/** Two spellings of one note path, or of one note name, compare equal: NFC, letter case aside. */
function compareKey(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/**
 * The link text Obsidian's `metadataCache.fileToLinktext(file, sourcePath, true)`
 * gives a markdown note with the default "shortest" link format: the note name
 * alone when no other markdown note in `vaultFiles` has that name (letter case
 * and Unicode normalization aside), else its vault path; spelled as the file is
 * named, with `.md` left off either way.
 */
export function fileToLinktext(path: string, vaultFiles: readonly string[]): string {
  const linkpath = linkpathOf(path);
  const self = compareKey(linkpath);
  const name = compareKey(nameOf(linkpath));
  const shared = vaultFiles.some(file => {
    const other = linkpathOf(file);
    return compareKey(other) !== self && compareKey(nameOf(other)) === name;
  });
  return shared ? linkpath : nameOf(linkpath);
}
