import { isDeepStrictEqual } from 'node:util';
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import { isAiTask } from '../utils/aiTask.js';
import { readAiTaskLink, type AiTaskLink } from '../utils/aiTaskRead.js';
import { text } from '../utils/logKeys.js';
import { editKeys, joinNote, loadFrontmatter, splitNote } from '../utils/noteText.js';
import { isPluginTaskFile } from '../utils/taskFile.js';
import { displayTitle } from '../utils/taskTitle.js';

export type AiLinkMatchType = AiTaskLink['matchType'];

export interface HumanTaskMatch {
  /** null for a note without a taskId. */
  taskId: string | null;
  title: string;
}

export interface AiLinkResult {
  taskId: string;
  /** The AI task's display name, for the human output. */
  title: string;
  /** `obsidian_sync` as the plugin reads it from the note after the command (null: none it can use). */
  linked: AiTaskLink | null;
  /** Human task notes in the task folder whose display name the link matches, in folder order. */
  matchedHumanTasks: HumanTaskMatch[];
  /** The note was rewritten. */
  changed: boolean;
  warnings: string[];
}

/** A task note as the plugin reads it: frontmatter as written (an unquoted date stays a string). */
interface TaskNote {
  filePath: string;
  frontmatter: Record<string, unknown>;
  /** resolveTaskDisplayTitle: the trimmed `title`, else the file name (NFC, as Obsidian names files). */
  title: string;
  /** The plugin's isTaskFile: it lists the note as a task. */
  isTask: boolean;
}

const SYNC_KEY = 'obsidian_sync';

/** The plugin's matchesObsidianTaskTitle: exact is case-sensitive equality, contains is one way (the task's name holds the link's). */
function matchesLinkTitle(title: string, link: AiTaskLink): boolean {
  return link.matchType === 'exact' ? title === link.taskTitle : title.includes(link.taskTitle);
}

/** The note read as written; null when it has a frontmatter block YAML cannot read. */
function readNote(filePath: string, raw: string): TaskNote | null {
  let frontmatter: Record<string, unknown>;
  try {
    frontmatter = loadFrontmatter(splitNote(raw).lines);
  } catch {
    if (/^\uFEFF?---/.test(raw)) return null;
    frontmatter = {};
  }
  const name = filePath.split('/').pop()!.replace(/\.md$/, '').normalize('NFC').trim();
  return { filePath, frontmatter, title: displayTitle({ frontmatter, name }), isTask: isPluginTaskFile(raw, frontmatter) };
}

/** An AI routine the plugin can start from a link (AiTaskObsidianLinkCoordinator.findMatchingTarget). */
function startableByLink(note: TaskNote): boolean {
  return isAiTask(note.frontmatter) && note.frontmatter.isRoutine === true && note.frontmatter.routine_enabled !== false;
}

/** The link the note held before, when the new one replaces a different one. */
function replacedWarning(note: TaskNote, requested: AiTaskLink): string | undefined {
  if (!Object.hasOwn(note.frontmatter, SYNC_KEY)) return undefined;
  const previous = readAiTaskLink(note.frontmatter);
  if (!previous) return 'Replaced an obsidian_sync the plugin could not read as a link.';
  if (isDeepStrictEqual(previous, requested)) return undefined;
  return `Replaced the earlier link to "${previous.taskTitle}" (${previous.matchType}${previous.enabled ? '' : ', disabled'}).`;
}

/**
 * Why the plugin would not start this note the way a link promises: it starts only an enabled AI
 * routine from a linked human task, and its automatic run leaves out every linked note
 * (AiTaskAmbientCandidateFinder), routine or not.
 */
function runWarning(note: TaskNote): string | undefined {
  const { frontmatter, title } = note;
  if (frontmatter.isRoutine !== true) {
    return `${title} is not a routine. The plugin starts only an AI routine from a linked human task, ` +
      'and leaves linked notes out of its automatic run, so this task now runs only with ▶ in Obsidian.';
  }
  if (frontmatter.routine_enabled === false) {
    return `${title} is a disabled routine. The plugin starts only an enabled AI routine from a linked human task.`;
  }
  const time = text(frontmatter.scheduled_time) ?? text(frontmatter['開始時刻']);
  if (time !== undefined) {
    return `${title} has scheduled_time ${time}. The plugin leaves linked notes out of its automatic run, ` +
      'so it no longer starts at that time, only when the human task starts.';
  }
  return undefined;
}

function matchWarning(link: AiTaskLink, matches: HumanTaskMatch[]): string | undefined {
  if (matches.length === 0) {
    const how = link.matchType === 'exact' ? 'named' : 'whose name contains';
    return `No human task matches "${link.taskTitle}" (${link.matchType}): no task in the task folder is ${how} it yet. ` +
      'The plugin starts this task when such a task starts.';
  }
  if (matches.length > 1) {
    return `${matches.length} human tasks match "${link.taskTitle}" (${link.matchType}). Starting any of them starts this task; ` +
      'the plugin keeps it in step with the first of them in the day\'s list.';
  }
  return undefined;
}

/** Other AI routines a matching human task would start: the plugin starts only the first of them in the day's list. */
function rivalWarning(others: TaskNote[], matches: HumanTaskMatch[]): string | undefined {
  const rivals = others.filter(other => {
    const link = startableByLink(other) ? readAiTaskLink(other.frontmatter) : null;
    return link?.enabled === true && matches.some(match => matchesLinkTitle(match.title, link));
  });
  if (rivals.length === 0) return undefined;
  return `${rivals.map(rival => rival.title).join(', ')} ${rivals.length === 1 ? 'is' : 'are'} also linked to a matching human task. ` +
    'The plugin starts only the first matching AI routine in the day\'s list.';
}

/**
 * `tco ai link` / `tco ai unlink`: write or remove an AI task note's `obsidian_sync`,
 * the link the plugin reads (ObsidianTaskLinkConfig) to start the AI routine when a
 * human task whose display name matches starts, and to keep the two in step after.
 * Only the `obsidian_sync` lines change; every other line stays as written.
 */
export class AiLinkService {
  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly taskMutationService: TaskMutationService,
  ) {}

  /** `taskTitle` is trimmed and not empty. */
  async link(taskId: string, taskTitle: string, matchType: AiLinkMatchType): Promise<AiLinkResult> {
    const { note, raw } = await this.aiNote(taskId);
    const requested: AiTaskLink = { enabled: true, taskTitle, matchType };
    const { changed, linked } = await this.write(note, raw, requested);

    const others = await this.otherNotes(note.filePath);
    const matchedHumanTasks = others
      .filter(other => other.isTask && !isAiTask(other.frontmatter) && matchesLinkTitle(other.title, requested))
      .map(other => ({ taskId: text(other.frontmatter.taskId) ?? null, title: other.title }));
    const warnings = [
      changed ? replacedWarning(note, requested) : undefined,
      runWarning(note),
      matchWarning(requested, matchedHumanTasks),
      rivalWarning(others, matchedHumanTasks),
    ].filter((warning): warning is string => warning !== undefined);
    return { taskId, title: note.title, linked, matchedHumanTasks, changed, warnings };
  }

  /**
   * Removes the whole `obsidian_sync` entry, whatever it holds; a note without one is left as it is.
   * `previous` is the link the plugin read from it before, if any.
   */
  async unlink(taskId: string): Promise<{ title: string; changed: boolean; previous: AiTaskLink | null }> {
    const { note, raw } = await this.aiNote(taskId);
    const { changed } = await this.write(note, raw, undefined);
    return { title: note.title, changed, previous: readAiTaskLink(note.frontmatter) };
  }

  /** The AI task note, found the way `tco edit` finds a note, read as written. */
  private async aiNote(taskId: string): Promise<{ note: TaskNote; raw: string }> {
    const found = await this.taskMutationService.findTaskByTaskId(taskId);
    if (!found) throw new Error(`Task not found: ${taskId}`);
    const raw = await this.vault.readFile(found.filePath);
    const note = readNote(found.filePath, raw);
    if (!note) throw new Error(`The frontmatter of ${found.filePath} cannot be read as YAML; nothing was written.`);
    if (!isAiTask(note.frontmatter)) throw new Error(`${note.title} is not an AI task.`);
    return { note, raw };
  }

  /**
   * Sets (or, with undefined, removes) the note's `obsidian_sync` line by line. editKeys checks the
   * YAML holds exactly that; the link is then read back as the plugin reads it (readAiTaskLink), so
   * a value the plugin would not take as a link is never written.
   */
  private async write(note: TaskNote, raw: string, value: AiTaskLink | undefined): Promise<{ changed: boolean; linked: AiTaskLink | null }> {
    const parts = splitNote(raw);
    const { lines, after } = editKeys(parts.lines, note.frontmatter, [[SYNC_KEY, value]], parts.eol);
    const linked = readAiTaskLink(after);
    if (value !== undefined && !isDeepStrictEqual(linked, value)) {
      throw new Error(`tco could not write ${SYNC_KEY} so that the plugin reads it back as given; nothing was written.`);
    }
    const next = joinNote({ ...parts, lines });
    if (next !== raw) await this.vault.writeFile(note.filePath, next);
    return { changed: next !== raw, linked };
  }

  /** Every other note in the task folder whose frontmatter reads, in folder order. */
  private async otherNotes(exceptPath: string): Promise<TaskNote[]> {
    const notes: TaskNote[] = [];
    for (const filePath of await this.vault.listMarkdownFiles(this.pathService.getTaskFolderPath())) {
      if (filePath === exceptPath) continue;
      const raw = await this.vault.readFile(filePath).catch(() => null);
      const note = raw === null ? null : readNote(filePath, raw);
      if (note) notes.push(note);
    }
    return notes;
  }
}
