import { isDeepStrictEqual } from 'node:util';
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import { isAiTask } from '../utils/aiTask.js';
import { readAiTaskLink, type AiTaskLink } from '../utils/aiTaskRead.js';
import { loadFrontmatter, setFrontmatterKeys, splitNote } from '../utils/noteText.js';
import { displayTitle } from '../utils/taskTitle.js';

export type AiLinkMatchType = AiTaskLink['matchType'];

export interface HumanTaskMatch {
  /** null for a note without a taskId. */
  taskId: string | null;
  title: string;
}

export interface AiLinkResult {
  taskId: string;
  title: string;
  filePath: string;
  /** `obsidian_sync` as the plugin reads it from the note after the command (null: none it can use). */
  linked: AiTaskLink | null;
  /** Human task notes in the task folder whose display name the link matches, in folder order. */
  matchedHumanTasks: HumanTaskMatch[];
  /** The note was rewritten. */
  changed: boolean;
  warnings: string[];
}

interface TaskNote {
  filePath: string;
  name: string;
  frontmatter: Record<string, unknown>;
}

const SYNC_KEY = 'obsidian_sync';

/** The plugin's matchesObsidianTaskTitle: exact is case-sensitive equality, contains is one-way (the task's name holds the link's). */
export function matchesLinkTitle(title: string, link: Pick<AiTaskLink, 'taskTitle' | 'matchType'>): boolean {
  return link.matchType === 'exact' ? title === link.taskTitle : title.includes(link.taskTitle);
}

/**
 * Why the plugin would not start this note from a matching human task: it couples
 * a started human task only to an enabled AI routine (AiTaskObsidianLinkCoordinator.findMatchingTarget),
 * while its automatic run leaves out every linked note (AiTaskAmbientCandidateFinder).
 */
function routineWarning(note: TaskNote, title: string): string | undefined {
  const { frontmatter } = note;
  if (frontmatter.isRoutine !== true) {
    return `${title} is not a routine. The plugin starts only an AI routine from a linked human task, ` +
      'and leaves linked notes out of its automatic run, so this task now runs only with ▶ in Obsidian.';
  }
  if (frontmatter.routine_enabled === false) {
    return `${title} is a disabled routine. The plugin starts only an enabled AI routine from a linked human task.`;
  }
  return undefined;
}

function matchWarning(link: AiTaskLink, matches: HumanTaskMatch[]): string | undefined {
  const how = link.matchType === 'exact' ? 'named' : 'whose name contains';
  if (matches.length === 0) {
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
    private readonly frontmatterService: FrontmatterService,
  ) {}

  /** `taskTitle` is trimmed and not empty. */
  async link(taskId: string, taskTitle: string, matchType: AiLinkMatchType): Promise<AiLinkResult> {
    const notes = await this.taskNotes();
    const { note, title } = this.aiNote(notes, taskId);
    const requested: AiTaskLink = { enabled: true, taskTitle, matchType };
    const { changed, linked } = await this.write(note, requested);
    const matchedHumanTasks = notes
      .filter(other => !isAiTask(other.frontmatter))
      .map(other => ({ taskId: typeof other.frontmatter.taskId === 'string' ? other.frontmatter.taskId : null, title: displayTitle(other) }))
      .filter(match => matchesLinkTitle(match.title, requested));
    const warnings = [routineWarning(note, title), matchWarning(requested, matchedHumanTasks)]
      .filter((warning): warning is string => warning !== undefined);
    return { taskId, title, filePath: note.filePath, linked, matchedHumanTasks, changed, warnings };
  }

  /** Removes the whole `obsidian_sync` entry, whatever it holds; a note without one is left as it is. */
  async unlink(taskId: string): Promise<AiLinkResult & { previous: AiTaskLink | null }> {
    const { note, title } = this.aiNote(await this.taskNotes(), taskId);
    const { changed, linked } = await this.write(note, undefined);
    return {
      taskId, title, filePath: note.filePath, linked, matchedHumanTasks: [], changed, warnings: [],
      previous: readAiTaskLink(note.frontmatter),
    };
  }

  private aiNote(notes: TaskNote[], taskId: string): { note: TaskNote; title: string } {
    const note = notes.find(candidate => candidate.frontmatter.taskId === taskId);
    if (!note) throw new Error(`Task not found: ${taskId}`);
    const title = displayTitle(note);
    if (!isAiTask(note.frontmatter)) throw new Error(`${title} is not an AI task.`);
    return { note, title };
  }

  /**
   * Sets (or, with undefined, removes) the note's `obsidian_sync` line by line, then reads the new
   * text back as the plugin would before writing it: the link it holds must be exactly `value`.
   */
  private async write(note: TaskNote, value: AiTaskLink | undefined): Promise<{ changed: boolean; linked: AiTaskLink | null }> {
    const raw = await this.vault.readFile(note.filePath);
    const next = setFrontmatterKeys(raw, [[SYNC_KEY, value]]);
    const after = loadFrontmatter(splitNote(next).lines);
    const linked = readAiTaskLink(after);
    const readsBack = value === undefined ? !Object.hasOwn(after, SYNC_KEY) : isDeepStrictEqual(linked, value);
    if (!readsBack) {
      throw new Error(`tco could not write ${SYNC_KEY} so that the plugin reads it back as given; nothing was written.`);
    }
    if (next !== raw) await this.vault.writeFile(note.filePath, next);
    return { changed: next !== raw, linked };
  }

  /** Every note in the task folder whose frontmatter parses, in folder order. */
  private async taskNotes(): Promise<TaskNote[]> {
    const notes: TaskNote[] = [];
    for (const filePath of await this.vault.listMarkdownFiles(this.pathService.getTaskFolderPath())) {
      try {
        const { data } = await this.frontmatterService.parseFrontmatter(filePath);
        notes.push({ filePath, name: filePath.split('/').pop()!.replace(/\.md$/, ''), frontmatter: data });
      } catch {
        // A note that cannot be parsed is not a task the plugin lists either.
      }
    }
    return notes;
  }
}
