/**
 * Which folder a project's AI room is, and what is beside its AGENTS.md, read from the disk as the TaskChute plugin
 * reads them in PR #400 (LEV-580, commit a9d2606d): src/features/project/instructions/roomFolder.ts (pickRoomFolder,
 * folderState, otherClaims, isRoomPath, linkPathOf), roomFiles.ts (foldPath, entryIn, findOnDisk) and
 * ProjectInstructionsStore.besideNote.
 *
 * One difference: the plugin gathers the other notes' `ai_instructions` from Obsidian's link index and a few folders,
 * tco from every note in the vault (see otherClaims and docs/architecture.md).
 */
import type { VaultService } from './VaultService.js';
import { obsidianNormalizePath, readFrontMatter } from '../utils/obsidianFrontmatter.js';
import { isMissing } from '../utils/unreadable.js';
import { nodeErrnoOf, TcoError } from '../utils/tcoError.js';
import { resolveLink } from '../utils/wikilink.js';
import { listOtherFiles } from './goalConfig.js';
import { PROJECT_INSTRUCTIONS_LINK_KEY, readProjectInstructionsLink } from './projectConfig.js';

export const ROOM_INSTRUCTIONS_FILE = 'AGENTS.md';
export const ROOM_MEMORY_FILE = 'MEMORY.md';
export const ROOM_SOURCES_FOLDER = 'sources';

const FOLDED_INSTRUCTIONS_STEM = `/${foldPath(ROOM_INSTRUCTIONS_FILE).replace(/\.md$/i, '')}`;

/** Something on disk: its vault path as the disk spells it. */
export interface DiskEntry {
  path: string;
  folder: boolean;
}

/** A path for comparing: letter case and Unicode form aside. */
export function foldPath(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

export function parentPath(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')));
}

/** A path as a link holds it: normalized, without leading or trailing slashes or `.md`. */
export function linkPathOf(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return '';
  return obsidianNormalizePath(trimmed).replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.md$/i, '');
}

/** What `folder` ('' for the vault) holds under `name`, the exact spelling first, folders before files; null when nothing. */
export async function entryIn(vault: VaultService, folder: string, name: string): Promise<DiskEntry | null> {
  const entries = await vault.listEntries(folder);
  if (!entries) return null;
  const same = [...entries.filter(entry => entry.folder), ...entries.filter(entry => !entry.folder)]
    .filter(entry => foldPath(entry.name) === foldPath(name));
  const found = same.find(entry => entry.name === name) ?? same[0];
  return found ? { path: folder ? `${folder}/${found.name}` : found.name, folder: found.folder } : null;
}

/** What is at `path`, each part found as entryIn finds it (Mac and Windows take "site" and "Site" for one folder). */
export async function findOnDisk(vault: VaultService, path: string): Promise<DiskEntry | null> {
  let at: DiskEntry = { path: '', folder: true };
  for (const name of path.split('/')) {
    const next = at.folder ? await entryIn(vault, at.path, name) : null;
    if (!next) return null;
    at = next;
  }
  return at;
}

/** `folder` with each part that is on disk as the disk spells it, as the plugin's ensureFolderOnDisk returns it. */
export async function diskSpelling(vault: VaultService, folder: string): Promise<string> {
  let at = '';
  const names = folder.split('/');
  for (const [index, name] of names.entries()) {
    const found = await entryIn(vault, at, name);
    if (!found?.folder) return [at, ...names.slice(index)].filter(Boolean).join('/');
    at = found.path;
  }
  return at;
}

/** Whether `path` is the AGENTS.md of a folder under `root` (not one in the root itself). */
export function isRoomPath(root: string, path: string): boolean {
  const start = `${foldPath(root)}/`;
  const folded = foldPath(path);
  const rest = folded.startsWith(start) ? folded.slice(start.length) : '';
  return rest.endsWith(`/${foldPath(ROOM_INSTRUCTIONS_FILE)}`);
}

/** The project's memory and reference files folder: only beside an AGENTS.md, and only when on disk (besideNote). */
export interface RoomBeside {
  /** Vault path of `MEMORY.md`, a file, or null. */
  memory: string | null;
  /** Vault path of `sources`, a folder, or null. */
  sources: string | null;
}

/**
 * What is beside the project's instructions file `instructionsPath` (the vault path its `ai_instructions` leads to),
 * as the plugin's besideNote finds it. Reads only. Throws when the folder cannot be listed.
 */
export async function roomBeside(vault: VaultService, instructionsPath: string): Promise<RoomBeside> {
  const folder = parentPath(instructionsPath);
  const name = instructionsPath.slice(folder ? folder.length + 1 : 0);
  if (foldPath(name) !== foldPath(ROOM_INSTRUCTIONS_FILE)) return { memory: null, sources: null };
  const beside = async (entryName: string, isFolder: boolean): Promise<string | null> => {
    const found = await entryIn(vault, folder, entryName);
    if (found?.folder !== isFolder) return null;
    try {
      // A symlink that leads nowhere is listed as a file; resolve throws for one that leads out of the vault.
      return isFolder || vault.fileExists(found.path) ? (vault.resolve(found.path), found.path) : null;
    } catch (error) {
      if (outOfVault(error)) return null;
      throw error;
    }
  };
  return { memory: await beside(ROOM_MEMORY_FILE, false), sources: await beside(ROOM_SOURCES_FOLDER, true) };
}

/**
 * Where the `ai_instructions` of the notes in `files` other than `except` point, as folded `/path`s: to the file the
 * link reaches, a note or a file of another kind as getFirstLinkpathDest finds it (the others listed from the root
 * and `folders`, listOtherFiles), or as written when it reaches none. A note that cannot be read may point anywhere,
 * which '' stands for; one whose frontmatter is not YAML points nowhere, as Obsidian's cache has no frontmatter for it.
 *
 * The plugin reads only the notes that may matter: those Obsidian's link index has linking into the rooms root (or
 * with a link that leads nowhere and may), those in the projects folder and those in the project's folder. tco has
 * no link index, so it reads every note the walk lists. The notes only tco reads link outside the rooms root, which
 * changes nothing unless the end of their folder path is the room's (`Launch/AGENTS.md` at the vault's top, or
 * `Projects/Launch/AGENTS.md`, and the room `Launch`) or they cannot be read: then tco takes the room for theirs.
 * The walk does not enter a symlinked folder, as Obsidian does: planRoom then uses no folder that is there.
 */
export async function otherClaims(
  vault: VaultService, files: readonly string[], except: string | null, folders: readonly string[],
): Promise<string[]> {
  const others = files.filter(file => except === null || !isOwnNote(vault, file, except));
  const links: Array<[file: string, link: string]> = [];
  const claims: string[] = [];
  for (let start = 0; start < others.length; start += READS_AT_ONCE) {
    const batch = others.slice(start, start + READS_AT_ONCE);
    const read = await Promise.all(batch.map(async file => [file, await linkOf(vault, file)] as const));
    for (const [file, link] of read) {
      if (link === '') claims.push('');
      else if (link !== null) links.push([file, link]);
    }
  }
  if (links.length === 0) return claims;
  const targets = [...files, ...await listOtherFiles(vault, folders)].sort();
  for (const [file, link] of links) {
    const normalized = linkPathOf(resolveLink(link, file, targets) ?? link);
    if (normalized) claims.push(foldPath(`/${normalized}`));
  }
  return claims;
}

/** Whether `file` is the project note `own`, under this spelling or another (a symlinked folder keeps its names). */
function isOwnNote(vault: VaultService, file: string, own: string): boolean {
  if (file === own) return true;
  const nameOf = (path: string): string => foldPath(path.slice(path.lastIndexOf('/') + 1));
  return nameOf(file) === nameOf(own) && vault.isSameFile(file, own);
}

/** Notes read at once: a vault of 10,000 notes is read in half the time it takes one by one. */
const READS_AT_ONCE = 32;

/** The `ai_instructions` link of `file`: null when it has none, '' when it cannot be read. */
async function linkOf(vault: VaultService, file: string): Promise<string | null> {
  let text: string;
  try {
    text = await vault.readFrontmatterText(file);
  } catch (error) {
    // Gone since the vault was listed (a sync, a rename): it points nowhere now.
    return isMissing(error) ? null : '';
  }
  if (!text.includes(PROJECT_INSTRUCTIONS_LINK_KEY)) return null;
  try {
    return readProjectInstructionsLink(readFrontMatter(text.replace(/^\uFEFF/, ''))) || null;
  } catch {
    return null;
  }
}

/** Whether one of `claims` (otherClaims) points into `folder`: then the folder is that note's room. */
export function folderClaimed(claims: readonly string[], folder: string): boolean {
  const inside = foldPath(`/${folder}/`);
  return claims.some(claim => claimTargetsFolder(claim, inside));
}

function claimTargetsFolder(claim: string, inside: string): boolean {
  if (!claim) return false;
  if (claim.startsWith(inside)) return true;
  const dir = parentPath(claim.slice(1));
  return dir.length > 0 && inside.endsWith(`/${dir}/`);
}

function claimMayTargetExistingFolder(claim: string, inside: string): boolean {
  return !claim || claim === FOLDED_INSTRUCTIONS_STEM || claimTargetsFolder(claim, inside);
}

/**
 * Whether `folder` can be a room: `taken` when another note's link points into it (or, for one on disk, may), when
 * something other than a folder is there, or its AGENTS.md is a folder, or, with `blank`, has text. Also when tco cannot
 * read it or its AGENTS.md (a symlink that leads out of the vault or nowhere, say), which it then does not write in.
 */
export async function folderState(
  vault: VaultService, claims: readonly string[], folder: string, blank: boolean,
): Promise<'missing' | 'usable' | 'taken'> {
  if (folderClaimed(claims, folder)) return 'taken';
  let entry: DiskEntry | null;
  try {
    entry = await findOnDisk(vault, folder);
  } catch (error) {
    // A folder on the way leads out of the vault. One that cannot be listed throws: every name would be taken.
    if (outOfVault(error)) return 'taken';
    throw error;
  }
  if (!entry) return 'missing';
  const inside = foldPath(`/${folder}/`);
  if (!entry.folder || claims.some(claim => claimMayTargetExistingFolder(claim, inside))) return 'taken';
  try {
    vault.resolve(entry.path);
    const agents = await entryIn(vault, entry.path, ROOM_INSTRUCTIONS_FILE);
    if (!agents) return 'usable';
    if (agents.folder) return 'taken';
    const text = await vault.readFile(agents.path);
    return blank && text.trim() ? 'taken' : 'usable';
  } catch (error) {
    // The folder or its AGENTS.md is not one tco can read: it leads out of the vault, or nowhere, or is locked.
    if (outOfVault(error) || nodeErrnoOf(error) !== undefined) return 'taken';
    throw error;
  }
}

function outOfVault(error: unknown): boolean {
  return error instanceof TcoError && error.code === 'invalid_argument';
}

export interface RoomFolderRequest {
  /** The rooms root (TaskChute/AI/Projects). */
  root: string;
  /** roomName of the project note. */
  name: string;
  /** The project's `ai_instructions` as linkPathOf gives it, when it leads nowhere; else null. */
  link: string | null;
  /** Pass over a folder whose AGENTS.md has text (the plugin's save, which writes text, does). */
  blank: boolean;
  claims: readonly string[];
}

/**
 * The folder for a project without a room: the one its broken link names while it is still there under the root,
 * else `<name>`, `<name> 2`, … under the root, the first that no other note points into. A numbered one whose
 * AGENTS.md has text is always passed over: its name says nothing about whose it was. Throws when the root leads out
 * of the vault, as under another letter case, which the callers' resolve of the setting's spelling does not see: every
 * folder under it would be taken.
 */
export async function pickRoomFolder(vault: VaultService, { root, name, link, blank, claims }: RoomFolderRequest): Promise<string> {
  vault.resolve(await diskSpelling(vault, root));
  const left = link ? parentPath(link) : '';
  if (isRoomPath(root, `${left}/${ROOM_INSTRUCTIONS_FILE}`) && (await folderState(vault, claims, left, blank)) === 'usable') {
    return left;
  }
  for (let n = 1; ; n += 1) {
    const folder = n === 1 ? `${root}/${name}` : `${root}/${name} ${n}`;
    if ((await folderState(vault, claims, folder, blank || n > 1)) !== 'taken') return folder;
  }
}
