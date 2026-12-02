import { isDeepStrictEqual } from 'node:util';
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import { isAiTask } from '../utils/aiTask.js';
import { readAiTaskLink, type AiTaskLink } from '../utils/aiTaskRead.js';
import { text } from '../utils/logKeys.js';
import { editKeys, joinNote, loadFrontmatter, splitNote } from '../utils/noteText.js';
import { isPluginTaskFile } from '../utils/taskFile.js';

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
  raw: string;
  frontmatter: Record<string, unknown>;
  /** resolveTaskDisplayTitle: the trimmed `title`, else the file name (NFC, as Obsidian names files). */
  title: string;
}

const SYNC_KEY = 'obsidian_sync';

/** The plugin's matchesObsidianTaskTitle: exact is case-sensitive equality, contains is one way (the task's name holds the link's). */
function matchesLinkTitle(title: string, link: AiTaskLink): boolean {
  return link.matchType === 'exact' ? title === link.taskTitle : title.includes(link.taskTitle);
}

/** null when the note has a frontmatter block YAML cannot read; {} when it has none. */
function readFrontmatter(raw: string): Record<string, unknown> | null {
  try {
    return loadFrontmatter(splitNote(raw).lines);
  } catch {
    return /^\uFEFF?---/.test(raw) ? null : {};
  }
}

function taskNote(filePath: string, raw: string): TaskNote | null {
  const frontmatter = readFrontmatter(raw);
  if (!frontmatter) return null;
  const name = filePath.split('/').pop()!.replace(/\.md$/, '').normalize('NFC').trim();
  return { filePath, raw, frontmatter, title: text(frontmatter.title) ?? name };
}

/**
 * Why the plugin would not start this note the way a link promises. It couples a started human
 * task only to an enabled AI routine (AiTaskObsidianLinkCoordinator.findMatchingTarget), and its
 * automatic run leaves out every linked note (AiTaskAmbientCandidateFinder), routine or not.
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
    return `${matches.length} human tasks match "${link.taskTitle}" (${link.matchType}). ` +
      'The plugin pairs this task with the first of them in the day\'s list.';
  }
  return undefined;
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
    const notes = await this.taskNotes();
    const note = notes.find(candidate => candidate.frontmatter.taskId === taskId);
    if (!note) throw new Error(`Task not found: ${taskId}`);
    const requested: AiTaskLink = { enabled: true, taskTitle, matchType };
    const { changed, linked } = await this.write(note, requested);

    const matchedHumanTasks = notes
      .filter(other => !isAiTask(other.frontmatter) && isPluginTaskFile(other.raw, other.frontmatter))
      .filter(other => matchesLinkTitle(other.title, requested))
      .map(other => ({ taskId: text(other.frontmatter.taskId) ?? null, title: other.title }));
    const warnings = [runWarning(note), matchWarning(requested, matchedHumanTasks)]
      .filter((warning): warning is string => warning !== undefined);
    return { taskId, title: note.title, linked, matchedHumanTasks, changed, warnings };
  }

  /** Removes the whole `obsidian_sync` entry, whatever it holds; a note without one is left as it is. */
  async unlink(taskId: string): Promise<AiLinkResult & { previous: AiTaskLink | null }> {
    const found = await this.taskMutationService.findTaskByTaskId(taskId);
    const note = found && taskNote(found.filePath, await this.vault.readFile(found.filePath));
    if (!note) throw new Error(`Task not found: ${taskId}`);
    const { changed, linked } = await this.write(note, undefined);
    return {
      taskId, title: note.title, linked, matchedHumanTasks: [], changed, warnings: [],
      previous: readAiTaskLink(note.frontmatter),
    };
  }

  /**
   * Sets (or, with undefined, removes) the note's `obsidian_sync` line by line. editKeys checks the
   * YAML holds exactly that; the link is then read back as the plugin reads it (readAiTaskLink), so
   * a value the plugin would not take as a link is never written.
   */
  private async write(note: TaskNote, value: AiTaskLink | undefined): Promise<{ changed: boolean; linked: AiTaskLink | null }> {
    if (!isAiTask(note.frontmatter)) throw new Error(`${note.title} is not an AI task.`);
    const parts = splitNote(note.raw);
    const { lines, after } = editKeys(parts.lines, note.frontmatter, [[SYNC_KEY, value]], parts.eol);
    const linked = readAiTaskLink(after);
    if (value !== undefined && !isDeepStrictEqual(linked, value)) {
      throw new Error(`tco could not write ${SYNC_KEY} so that the plugin reads it back as given; nothing was written.`);
    }
    const next = joinNote({ ...parts, lines });
    if (next !== note.raw) await this.vault.writeFile(note.filePath, next);
    return { changed: next !== note.raw, linked };
  }

  /** Every note in the task folder whose frontmatter reads, in folder order. */
  private async taskNotes(): Promise<TaskNote[]> {
    const notes: TaskNote[] = [];
    for (const filePath of await this.vault.listMarkdownFiles(this.pathService.getTaskFolderPath())) {
      const raw = await this.vault.readFile(filePath).catch(() => null);
      const note = raw === null ? null : taskNote(filePath, raw);
      if (note) notes.push(note);
    }
    return notes;
  }
}
