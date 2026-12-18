/**
 * A project's AI room and its texts, as the TaskChute plugin's ProjectInstructionsStore has them in PR #400 (LEV-580,
 * commit a9d2606d; src/features/project/instructions/ProjectInstructionsStore.ts): `<rooms root>/<name>/` with
 * AGENTS.md, CLAUDE.md, MEMORY.md and sources/, which the project note links to with `ai_instructions`. Which folder,
 * and what is made in it, is roomPlan.ts.
 */
import { processFrontMatter } from '../utils/obsidianFrontmatter.js';
import { PROJECT_INSTRUCTIONS_LINK_KEY } from './projectConfig.js';
import { linkPathOf } from './roomFolder.js';

/** CLAUDE.md only points Claude Code at AGENTS.md, so the rules live in one place. */
export const ROOM_CLAUDE_CONTENT = '@AGENTS.md\n';

/** Vault paths of a room and what is in it, as the disk spells them. */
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

/** The wikilink written into a project note's `ai_instructions` for `room`, as the plugin's link writes it. */
export function roomLinkValue(room: ProjectRoom): string {
  return `[[${linkPathOf(room.agents)}]]`;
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
