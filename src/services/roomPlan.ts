/**
 * Which folder a project's AI room is and what is made in it, as the TaskChute plugin's ProjectInstructionsStore
 * decides in PR #400 (LEV-580, commit a9d2606d; createRoom and ensureRoom, with fillRoom): the folder roomFolder.ts
 * picks, where only what is missing is made and what is there stays as it is.
 */
import { TcoError } from '../utils/tcoError.js';
import { UnreadableError } from '../utils/unreadable.js';
import { inVaultSpelling } from './goalConfig.js';
import type { NoteEdit, NoteWrites } from './noteEdits.js';
import { ROOM_CLAUDE_CONTENT, roomName, type ProjectRoom } from './projectRoom.js';
import {
  type DiskEntry,
  diskSpelling,
  entryIn,
  findOnDisk,
  folderClaimed,
  linkPathOf,
  otherClaims,
  pickRoomFolder,
  ROOM_INSTRUCTIONS_FILE,
  ROOM_MEMORY_FILE,
  ROOM_SOURCES_FOLDER,
} from './roomFolder.js';
import type { VaultService } from './VaultService.js';

/** A room decided before anything is written: what to make in it, and the blank AGENTS.md to fill, if any. */
export interface RoomPlan {
  room: ProjectRoom;
  /** Whether the room's folder was there before: one no note claims, used with what is in it. */
  wasThere: boolean;
  /** The files to make, in the plugin's order: [path, content]. */
  files: Array<[path: string, content: string]>;
  makeSources: boolean;
  /** An AGENTS.md that is there and blank, which gets the text: written only over the version read. */
  fill: NoteEdit | null;
}

export interface RoomPlanRequest {
  /** The rooms root (TaskChute/AI/Projects). */
  root: string;
  /** The project note's name without `.md`. */
  basename: string;
  /** The project note, whose own link is no other note's claim; null for one not made yet. */
  projectPath: string | null;
  /** Every Markdown note in the vault, sorted, whose `ai_instructions` are read (otherClaims). */
  vaultFiles: readonly string[];
  /** The project's `ai_instructions` when it leads nowhere; null when it has none. */
  brokenLink: string | null;
  /** What a missing AGENTS.md is made with. */
  agentsText: string;
  /**
   * Whether text is written, as the plugin's save writes it: a folder whose AGENTS.md has text is passed over, and a
   * blank one there gets the text. Without, as when an AI session starts, AGENTS.md is used as it is.
   */
  writesText: boolean;
}

/**
 * The room `request` gets and what is made in it, from every note's `ai_instructions` (otherClaims) and what is in
 * the folder; writes nothing. Something of another kind under a room file's name is the person's: it is left alone,
 * as fillRoom leaves it.
 */
export async function planRoom(vault: VaultService, request: RoomPlanRequest): Promise<RoomPlan> {
  const { root, basename, projectPath, vaultFiles, brokenLink, agentsText, writesText } = request;
  const link = brokenLink === null ? null : linkPathOf(brokenLink) || null;
  const pick = (claims: readonly string[]): Promise<string> =>
    pickRoomFolder(vault, { root, name: roomName(basename), link, blank: writesText, claims });
  const claims = await otherClaims(vault, vaultFiles, projectPath, [root]);
  let picked = await pick(claims);
  // A folder that is there is used only when every note was read. The walk passes over a link (a symlinked folder or
  // note, which Obsidian follows): a note behind it may point anywhere, as one that cannot be read may ('').
  if ((await findOnDisk(vault, picked)) && !(await everyNoteListed(vault))) picked = await pick([...claims, '']);
  const at = await diskSpelling(vault, picked);
  const plan: RoomPlan = {
    room: { path: at, agents: '', claude: '', memory: '', sources: '' },
    wasThere: (await findOnDisk(vault, at)) !== null,
    files: [],
    makeSources: false,
    fill: null,
  };
  const items: Array<[key: Exclude<keyof ProjectRoom, 'path'>, name: string, content: string | null]> = [
    ['agents', ROOM_INSTRUCTIONS_FILE, agentsText],
    ['claude', 'CLAUDE.md', ROOM_CLAUDE_CONTENT],
    ['memory', ROOM_MEMORY_FILE, ''],
    ['sources', ROOM_SOURCES_FOLDER, null],
  ];
  let agents: DiskEntry | null = null;
  for (const [key, name, content] of items) {
    const there = await entryIn(vault, at, name);
    if (key === 'agents') agents = there;
    plan.room[key] = there && there.folder === (content === null) ? there.path : `${at}/${name}`;
    if (there) continue;
    if (content === null) plan.makeSources = true;
    else plan.files.push([plan.room[key], content]);
  }
  if (writesText && agents && !agents.folder) {
    const read = await vault.readNote(agents.path);
    if (read.content.trim()) {
      throw new TcoError('conflict', `${agents.path} got text while the AI room was being chosen; run the command again.`);
    }
    if (read.content !== agentsText) plan.fill = { path: agents.path, read, next: agentsText };
  }
  return plan;
}

/** Whether the vault-wide walk reaches every note: no link it passes over may lead to one, and no folder is unreadable. */
async function everyNoteListed(vault: VaultService): Promise<boolean> {
  try {
    await vault.listMarkdownFiles('', { strict: true });
    return true;
  } catch (error) {
    if (error instanceof UnreadableError) return false;
    throw error;
  }
}

/** The files and folders a run made, and whether it filled a blank AGENTS.md, to take back when a later step fails. */
export interface MadeInVault {
  files: Array<[path: string, content: string]>;
  folders: string[];
  filled: boolean;
}

/** Makes what `plan` lacks and fills its blank AGENTS.md through `notes`, noting in `made` what it made. */
export async function writeRoom(vault: VaultService, plan: RoomPlan, made: MadeInVault, notes: NoteWrites): Promise<void> {
  await vault.ensureVaultDir(plan.room.path, made.folders);
  for (const [path, content] of plan.files) {
    if (!(await vault.createFile(path, content))) {
      throw new TcoError('conflict', `${path} appeared while the AI room was being made; run the command again.`);
    }
    made.files.push([path, content]);
  }
  if (plan.fill) {
    await notes.write(plan.fill);
    made.filled = true;
  }
  if (plan.makeSources) await vault.ensureVaultDir(plan.room.sources, made.folders);
}

/** A room a failed run keeps, and why. */
export interface KeptRoom {
  room: string;
  why: string;
}

function isInRoom(path: string, room: string): boolean {
  return path === room || path.startsWith(`${room}/`);
}

/**
 * Why a failed run keeps what it made in the room `plan` picked, or null when it removes it (and when it made nothing
 * there): a note other than `except` links into the room now, read as otherClaims reads the vault and the projects
 * folder (another run, a tco or the plugin, found the room nobody's while this one wrote, and took it), or the vault
 * cannot be listed to tell. A note that cannot be read keeps only a room that was there before: planRoom used it while
 * every note could be read, so that note may have been changed since to link into it. A room this run made is no older
 * note's.
 */
export async function whyKeepRoom(
  vault: VaultService, plan: RoomPlan, made: MadeInVault, { root, projects, except }: { root: string; projects: string; except: string | null },
): Promise<string | null> {
  const room = plan.room.path;
  if (!made.filled && ![...made.files.map(([path]) => path), ...made.folders].some(path => isInRoom(path, room))) return null;
  const unread = 'tco could not read every note to tell whether another links into it';
  let claims: string[];
  try {
    const files = await vault.listMarkdownFiles('');
    const notes = [...new Set([...files, ...inVaultSpelling(await vault.listMarkdownFiles(projects), files)])].sort();
    claims = await otherClaims(vault, notes, except, [root]);
  } catch (error) {
    return `${unread} (${error instanceof Error ? error.message : String(error)})`;
  }
  if (folderClaimed(claims, room)) return 'another note links into it now';
  return plan.wasThere && claims.includes('') ? unread : null;
}

/** What of `made` is not `room`, in it or above it: what a run that keeps the room still removes. */
export function madeOutside(made: MadeInVault, room: string): MadeInVault {
  const ofRoom = (path: string): boolean => isInRoom(path, room) || room.startsWith(`${path}/`);
  return { files: made.files.filter(([path]) => !ofRoom(path)), folders: made.folders.filter(path => !ofRoom(path)), filled: false };
}

/**
 * Empties the AGENTS.md this run made at `agents` with text, in a room it keeps, while it is as written: the text is
 * no instructions of the note that may have taken the room. Returns the path when it was changed or cannot be emptied.
 */
export async function blankMadeAgents(vault: VaultService, made: MadeInVault, agents: string): Promise<string[]> {
  const text = made.files.find(([path]) => path === agents)?.[1];
  if (!text) return [];
  try {
    const read = await vault.readNote(agents);
    if (read.content !== text) return [agents];
    await vault.writeFileIfUnchanged(agents, '', read);
    return [];
  } catch {
    return [agents];
  }
}

/** What a failed run says it left: the room it kept, and what it could not remove or put back (`left`). */
export function undoOutcome(kept: KeptRoom | null, left: readonly string[]): string {
  const said = kept ? [`The AI room ${kept.room} was kept: ${kept.why}.`] : [];
  if (left.length > 0) {
    said.push('What this run made could not all be removed, or another writer changed it. ' +
      `Look at what is there now before you run the command again: ${left.join(', ')}`);
  } else if (!kept) {
    said.push('Nothing this run made is left.');
  }
  return said.join(' ');
}

/** Removes what `made` lists, last first, each only while it is as made. Returns the paths left. */
export async function removeMade(vault: VaultService, made: MadeInVault): Promise<string[]> {
  const left: string[] = [];
  for (const [path, content] of [...made.files].reverse()) await vault.removeMadeFile(path, content).catch(() => left.push(path));
  for (const path of [...made.folders].reverse()) await vault.removeMadeFolder(path).catch(() => left.push(path));
  return left;
}
