/**
 * A project's AI room as the TaskChute plugin's ProjectInstructionsStore.createRoom
 * makes one (src/features/project/instructions/ProjectInstructionsStore.ts, the same
 * in 3.1.1 and 3.1.2): `<rooms root>/<name>/` with AGENTS.md, CLAUDE.md and
 * sources/, which the project note links to with `ai_instructions`. tco adds an
 * empty MEMORY.md, which the plugin does not read.
 */
import { processFrontMatter } from '../utils/obsidianFrontmatter.js';
import { PROJECT_INSTRUCTIONS_LINK_KEY } from './projectConfig.js';

/** CLAUDE.md only points Claude Code at AGENTS.md (ROOM_CLAUDE_CONTENT). */
const ROOM_CLAUDE_CONTENT = '@AGENTS.md\n';

/** Vault paths of a room and what is made in it. */
export interface ProjectRoom {
  path: string;
  agents: string;
  claude: string;
  memory: string;
  sources: string;
}

/** The plugin's roomName: the characters folders can't hold become spaces. */
export function roomName(projectBasename: string): string {
  const cleaned = projectBasename.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || 'Project';
}

/** The plugin's pickFreeFolderPath: `<root>/<name>`, else `<name> 2`, `<name> 3`, …. */
export function pickFreeFolderPath(root: string, name: string, isTaken: (path: string) => boolean): string {
  const prefix = root ? `${root}/` : '';
  let candidate = `${prefix}${name}`;
  for (let n = 2; isTaken(candidate); n += 1) {
    candidate = `${prefix}${name} ${n}`;
  }
  return candidate;
}

/** The room the project note `projectBasename` gets under `root`; `isTaken` says whether anything is at a path. */
export function projectRoom(root: string, projectBasename: string, isTaken: (path: string) => boolean): ProjectRoom {
  const path = pickFreeFolderPath(root, roomName(projectBasename), isTaken);
  return {
    path,
    agents: `${path}/AGENTS.md`,
    claude: `${path}/CLAUDE.md`,
    memory: `${path}/MEMORY.md`,
    sources: `${path}/sources`,
  };
}

/**
 * The room's files and what each starts with. AGENTS.md is empty: the plugin
 * hands any text in it to every run of the project's tasks as instructions.
 */
export function roomFiles(room: ProjectRoom): Array<[path: string, content: string]> {
  return [[room.agents, ''], [room.claude, ROOM_CLAUDE_CONTENT], [room.memory, '']];
}

/** The project note's text with `ai_instructions` pointing at the room's AGENTS.md, as createRoom sets it. */
export function withRoomLink(text: string, room: ProjectRoom): string {
  return processFrontMatter(text, frontmatter => {
    frontmatter[PROJECT_INSTRUCTIONS_LINK_KEY] = `[[${room.agents.replace(/\.md$/, '')}]]`;
  });
}
