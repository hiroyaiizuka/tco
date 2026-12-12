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
 * The room's files and what each starts with. AGENTS.md defaults to empty: the
 * plugin hands any text in it to every run of the project's tasks as instructions.
 */
export function roomFiles(room: ProjectRoom, agentsContent = ''): Array<[path: string, content: string]> {
  return [[room.agents, agentsContent], [room.claude, ROOM_CLAUDE_CONTENT], [room.memory, '']];
}

/** The wikilink written into a project note's `ai_instructions` for `room`. */
export function roomLinkValue(room: ProjectRoom): string {
  return `[[${room.agents.replace(/\.md$/, '')}]]`;
}

/** The project note's text with `ai_instructions` pointing at the room's AGENTS.md, as createRoom sets it. */
export function withRoomLink(text: string, room: ProjectRoom): string {
  return processFrontMatter(text, frontmatter => {
    frontmatter[PROJECT_INSTRUCTIONS_LINK_KEY] = roomLinkValue(room);
  });
}

/** The frontmatter's inner lines ('' when none) and the body after it (ProjectInstructionsConfig.splitFrontmatter). */
export function splitFrontmatter(content: string): { frontmatter: string; body: string } {
  const text = content.replace(/^\uFEFF/, '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { frontmatter: '', body: text };
  return { frontmatter: match[1], body: text.slice(match[0].length) };
}

/**
 * The AGENTS.md an old instructions note becomes: its text, and its
 * frontmatter less the two keys TaskChute wrote (dropped when nothing is left).
 * Mirrors ProjectInstructionsStore.legacyToAgents.
 */
export function legacyToAgents(content: string): string {
  const { frontmatter, body } = splitFrontmatter(content);
  const kept = frontmatter
    .split(/\r?\n/)
    .filter(line => !/^(taskchute_kind|project)\s*:/.test(line))
    .filter((line, index, lines) => line.trim() || lines.slice(0, index).some(l => l.trim()));
  const head = kept.some(line => line.trim()) ? `---\n${kept.join('\n').trimEnd()}\n---\n\n` : '';
  const text = body.trim();
  return `${head}${text}${text ? '\n' : ''}`;
}

/**
 * Keeps the note's frontmatter (and any leading BOM) and replaces everything
 * after it. Mirrors ProjectInstructionsStore.replaceBody.
 */
export function replaceBody(content: string, body: string): string {
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = bom ? content.slice(1) : content;
  const match = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const head = match ? match[0].replace(/\r?\n?$/, '\n') : '';
  return `${bom}${head}${head ? '\n' : ''}${body}${body ? '\n' : ''}`;
}
