/**
 * Project note readers. Mirrors the TaskChute plugin's
 * ProjectInstructionsConfig.ts / ProjectInstructionsStore.ts (v3.1.1).
 */
import { readWikilinkPath } from '../utils/wikilink.js';
import { taskNoteName } from '../utils/taskTitle.js';

const PROJECT_STATUS_KEY = 'status';
const PROJECT_INSTRUCTIONS_LINK_KEY = 'ai_instructions';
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

function noteNameKey(path: string): string {
  return taskNoteName(path).normalize('NFC').toLowerCase();
}

/** How many notes in `vaultFiles` carry each note name, for projectLinkValue. */
export function countNoteNames(vaultFiles: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of vaultFiles) {
    const key = noteNameKey(file);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * The `project` value that links a task to `projectPath`: `[[<note name>]]`,
 * as the plugin writes it, or `[[<path without .md>]]` when another note in
 * the vault has the same name (Obsidian's shortest link would be ambiguous).
 * In NFC, as Obsidian names files, even when the note is NFD on disk.
 */
export function projectLinkValue(projectPath: string, noteNames: ReadonlyMap<string, number>): string {
  const linktext = (noteNames.get(noteNameKey(projectPath)) ?? 0) > 1 ? projectPath.replace(/\.md$/, '') : taskNoteName(projectPath);
  return `[[${linktext.normalize('NFC')}]]`;
}
