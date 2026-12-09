/**
 * Project note readers. Mirrors the TaskChute plugin's
 * ProjectInstructionsConfig.ts / ProjectInstructionsStore.ts (v3.1.1).
 */
import { readWikilinkPath, shortestLinktext } from '../utils/wikilink.js';

const PROJECT_STATUS_KEY = 'status';
export const PROJECT_INSTRUCTIONS_LINK_KEY = 'ai_instructions';
const DEFAULT_PROJECT_STATUS = 'todo';

const FRONTMATTER_BLOCK = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/** `status` as written, or `todo` when it is not a string (the plugin's GoalTreeData). */
export function readProjectStatus(frontmatter: Record<string, unknown> | null | undefined): string {
  const status = frontmatter?.[PROJECT_STATUS_KEY];
  return typeof status === 'string' ? status : DEFAULT_PROJECT_STATUS;
}

/** The link path a project note holds for its AI instructions, or null (readProjectInstructionsLink). */
export function readProjectInstructionsLink(frontmatter: Record<string, unknown> | null | undefined): string | null {
  return readWikilinkPath(frontmatter?.[PROJECT_INSTRUCTIONS_LINK_KEY]);
}

/**
 * The instructions an AI run gets from a note: its text without the
 * frontmatter block, trimmed (ProjectInstructionsStore.read).
 */
export function instructionsText(content: string): string {
  // Obsidian decodes a note without its byte order mark, so the plugin never sees one.
  const text = content.replace(/^\uFEFF/, '');
  const block = text.match(FRONTMATTER_BLOCK)?.[0] ?? '';
  return text.slice(block.length).trim();
}

/**
 * The `project` value that links a task to `projectPath`, as the plugin writes
 * it: `[[<shortestLinktext>]]` (`noteNames` from countNoteNames).
 */
export function projectLinkValue(projectPath: string, noteNames: ReadonlyMap<string, number>): string {
  return `[[${shortestLinktext(projectPath, noteNames)}]]`;
}
