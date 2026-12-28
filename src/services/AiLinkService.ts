import { isDeepStrictEqual } from 'node:util';
import { noteChanged, type NoteRead, type VaultFileSnapshot, type VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import { normalizeReminderTime } from './FrontmatterService.js';
import { rewriteTaskNote, type TargetDateWarning } from './taskCreatedDay.js';
import { isAiTask } from '../utils/aiTask.js';
import { readAiTaskLink, type AiTaskLink } from '../utils/aiTaskRead.js';
import { text } from '../utils/logKeys.js';
import { editKeys, joinNote, loadFrontmatter, splitNote } from '../utils/noteText.js';
import { isObject } from '../utils/object.js';
import { isPluginTaskFile } from '../utils/taskFile.js';
import { displayTitle } from '../utils/taskTitle.js';
import { TcoError } from '../utils/tcoError.js';

export type AiLinkMatchType = AiTaskLink['matchType'];

export interface HumanTaskMatch {
  /** null for a note without a taskId. */
  taskId: string | null;
  title: string;
}

export interface AiLinkResult {
  /** The AI task's display name, for the human output. */
  title: string;
  /** `obsidian_sync` as the plugin reads it from the note after the command. */
  linked: AiTaskLink | null;
  /** Human task notes in the task folder whose display name the link matches, in folder order. */
  matchedHumanTasks: HumanTaskMatch[];
  /** The note was rewritten. */
  changed: boolean;
  warnings: string[];
  /** The target_date written to keep the task on its day. */
  dayWritten?: TargetDateWarning;
}

/** A note in the task folder as the plugin reads it: frontmatter as written (an unquoted date stays a string). */
interface TaskNote {
  filePath: string;
  /** {} when the note has no frontmatter block, or one YAML cannot read (Obsidian then has none either). */
  frontmatter: Record<string, unknown>;
  /** resolveTaskDisplayTitle: the trimmed `title`, else the file name (NFC, as Obsidian names files). */
  title: string;
  /** The plugin's isTaskFile: it lists the note as a task. */
  isTask: boolean;
  /** The version read. */
  read: VaultFileSnapshot;
}

const SYNC_KEY = 'obsidian_sync';
const LINK_KEYS = ['enabled', 'taskTitle', 'matchType'];

/** The plugin's matchesObsidianTaskTitle: exact is case-sensitive equality, contains is one way (the task's name holds the link's). */
function matchesLinkTitle(title: string, link: AiTaskLink): boolean {
  return link.matchType === 'exact' ? title === link.taskTitle : title.includes(link.taskTitle);
}

function toTaskNote({ filePath, read }: NoteRead): TaskNote {
  let frontmatter: Record<string, unknown> = {};
  try {
    frontmatter = loadFrontmatter(splitNote(read.content).lines);
  } catch {
    // No block, no closing line, or YAML Obsidian cannot read either: the note has no frontmatter.
  }
  const name = filePath.split('/').pop()!.replace(/\.md$/, '').normalize('NFC').trim();
  return { filePath, frontmatter, title: displayTitle({ frontmatter, name }), isTask: isPluginTaskFile(read.content, frontmatter), read };
}

/**
 * Why the plugin would not start this note: AiTaskObsidianLinkCoordinator.findMatchingTarget takes
 * only an enabled AI routine the plugin lists as a task, the first that matches in the day's list.
 */
function notStartableByLink(note: TaskNote): string | undefined {
  if (!isAiTask(note.frontmatter)) return 'is not an AI task';
  if (note.frontmatter.isRoutine !== true) return 'is not a routine';
  if (note.frontmatter.routine_enabled === false) return 'is a disabled routine';
  return note.isTask ? undefined : 'is not a task note the plugin lists';
}

/** What the new link replaced, when it was more than a different way of writing the same link. */
function replacedWarning(note: TaskNote, requested: AiTaskLink): string | undefined {
  const before = note.frontmatter[SYNC_KEY];
  if (before === undefined) return undefined;
  const previous = readAiTaskLink(note.frontmatter);
  if (!previous) return 'Replaced an obsidian_sync the plugin could not read as a link.';
  if (!isDeepStrictEqual(previous, requested)) {
    return `Replaced the earlier link to "${previous.taskTitle}" (${previous.matchType}${previous.enabled ? '' : ', disabled'}).`;
  }
  const dropped = isObject(before) ? Object.keys(before).filter(key => !LINK_KEYS.includes(key)) : [];
  return dropped.length > 0 ? `Rewrote obsidian_sync with only ${LINK_KEYS.join(', ')}; dropped ${dropped.join(', ')}.` : undefined;
}

/** The time the plugin's automatic run uses: getScheduledTime (scheduled_time || 開始時刻, a string), a valid HH:mm. */
function automaticRunTime(frontmatter: Record<string, unknown>): string | undefined {
  const value = frontmatter.scheduled_time || frontmatter['開始時刻'];
  return typeof value === 'string' ? normalizeReminderTime(value) : undefined;
}

/**
 * How the plugin will run this note now: a link starts only an enabled AI routine, and the
 * automatic run (AiTaskAmbientCandidateFinder) leaves out every linked note, routine or not.
 */
function runWarning(note: TaskNote): string | undefined {
  const why = notStartableByLink(note);
  if (why) {
    return `${note.title} ${why}. The plugin starts only an enabled AI routine from a linked human task, ` +
      'and leaves linked notes out of its automatic run, so this task now runs only with ▶ in Obsidian.';
  }
  const time = automaticRunTime(note.frontmatter);
  if (time !== undefined) {
    return `${note.title} is scheduled at ${time}. The plugin leaves linked notes out of its automatic run, ` +
      'so it no longer starts at that time, only when the human task starts.';
  }
  return undefined;
}

/** Without its link, a note with a time is a candidate of the automatic run again (never a disabled routine: it is not due). */
function unlinkWarning(note: TaskNote): string | undefined {
  if (note.frontmatter.isRoutine === true && note.frontmatter.routine_enabled === false) return undefined;
  const time = automaticRunTime(note.frontmatter);
  if (time === undefined) return undefined;
  return `${note.title} is scheduled at ${time}. Without the link the plugin's automatic run takes it again: ` +
    'if Obsidian is open and Pro is enabled, it starts within 60 seconds once that time has passed on a day it is due.';
}

function matchWarning(note: TaskNote, link: AiTaskLink, matches: HumanTaskMatch[]): string | undefined {
  if (matches.length === 0) {
    const what = link.matchType === 'exact' ? 'is named it' : 'has a name containing it';
    const then = notStartableByLink(note) ? '' : ' The plugin starts this task when such a task starts.';
    return `No human task matches "${link.taskTitle}" (${link.matchType}): no task in the task folder ${what} yet.${then}`;
  }
  if (matches.length > 1) {
    const then = notStartableByLink(note)
      ? ''
      : ' Starting any of them starts this task; the plugin keeps it in step with the first of them in the day\'s list.';
    return `${matches.length} human tasks match "${link.taskTitle}" (${link.matchType}).${then}`;
  }
  return undefined;
}

/**
 * Other AI routines a human task this link matches would also start (one matching now, or one
 * named exactly the link's title): the plugin starts only the first of them in the day's list.
 */
function rivalWarning(others: TaskNote[], requested: AiTaskLink, matches: HumanTaskMatch[]): string | undefined {
  const titles = [requested.taskTitle, ...matches.map(match => match.title)];
  const rivals = others.filter(other => {
    const link = notStartableByLink(other) ? null : readAiTaskLink(other.frontmatter);
    return link?.enabled === true && titles.some(title => matchesLinkTitle(title, link));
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
  ) {}

  /** `taskTitle` is trimmed, NFC and not empty. Everything is read before anything is written. `chosen` as in TaskMutationService.moveToDate. */
  async link(taskId: string, taskTitle: string, matchType: AiLinkMatchType, chosen?: NoteRead): Promise<AiLinkResult> {
    const { note, others } = await this.aiNote(taskId, { chosen });
    const requested: AiTaskLink = { enabled: true, taskTitle, matchType };
    const matchedHumanTasks = others
      .filter(other => other.isTask && !isAiTask(other.frontmatter) && matchesLinkTitle(other.title, requested))
      .map(other => ({ taskId: text(other.frontmatter.taskId) ?? null, title: other.title }));

    const { changed, linked, dayWritten } = await this.write(note, requested);
    const warnings = [
      changed ? replacedWarning(note, requested) : undefined,
      runWarning(note),
      matchWarning(note, requested, matchedHumanTasks),
      rivalWarning(others, requested, matchedHumanTasks),
    ].filter((warning): warning is string => warning !== undefined);
    return { title: note.title, linked, matchedHumanTasks, changed, warnings, dayWritten };
  }

  /**
   * Removes the whole `obsidian_sync` entry, whatever it holds; a note without one is left as it is.
   * `previous` is the link the plugin read from it before, if any.
   */
  async unlink(
    taskId: string, chosen?: NoteRead,
  ): Promise<Pick<AiLinkResult, 'title' | 'changed' | 'warnings' | 'dayWritten'> & { previous: AiTaskLink | null }> {
    const { note } = await this.aiNote(taskId, { chosen, untilFound: true });
    const { changed, dayWritten } = await this.write(note, undefined);
    const previous = readAiTaskLink(note.frontmatter);
    const warning = changed && previous?.enabled ? unlinkWarning(note) : undefined;
    return { title: note.title, changed, previous, warnings: warning ? [warning] : [], dayWritten };
  }

  /**
   * Sets (or, with undefined, removes) the note's `obsidian_sync` line by line, as `tco edit` does
   * (editKeys checks the YAML then holds exactly that and every other key is unchanged); the link is
   * read back as the plugin reads it (readAiTaskLink), so one the plugin would not take is never written.
   */
  private async write(note: TaskNote, value: AiTaskLink | undefined): Promise<Pick<AiLinkResult, 'changed' | 'linked' | 'dayWritten'>> {
    const { read } = note;
    const parts = splitNote(read.content);
    const { lines, after } = editKeys(parts.lines, note.frontmatter, [[SYNC_KEY, value]], parts.eol);
    const linked = readAiTaskLink(after);
    if (value !== undefined && !isDeepStrictEqual(linked, value)) {
      throw new TcoError('io_error', `tco could not write ${SYNC_KEY} so that the plugin reads it back as given; nothing was written.`);
    }
    const next = joinNote({ ...parts, lines });
    const dayWritten = await rewriteTaskNote(this.vault, note.filePath, next, read);
    return { changed: next !== read.content, linked, dayWritten };
  }

  /**
   * The AI task's note, `chosen` or the first with `taskId`, and the others in the task folder, in folder order (one
   * that cannot be read is skipped), each read once. `untilFound` stops at the task's note.
   */
  private async aiNote(
    taskId: string, { chosen, untilFound = false }: { chosen?: NoteRead; untilFound?: boolean },
  ): Promise<{ note: TaskNote; others: TaskNote[] }> {
    const others: TaskNote[] = [];
    let note: TaskNote | undefined;
    for (const filePath of await this.vault.listMarkdownFiles(this.pathService.getTaskFolderPath())) {
      const read = filePath === chosen?.filePath ? chosen.read : await this.vault.readNote(filePath).catch(() => null);
      if (read === null) continue;
      const candidate = toTaskNote({ filePath, read });
      if (note || (chosen ? filePath !== chosen.filePath : candidate.frontmatter.taskId !== taskId)) {
        others.push(candidate);
        continue;
      }
      note = candidate;
      if (untilFound) break;
    }
    if (!note) throw chosen ? noteChanged(chosen.filePath) : new TcoError('not_found', `Task not found: ${taskId}`);
    if (!isAiTask(note.frontmatter)) throw new TcoError('ai_task', `${note.title} is not an AI task.`);
    return { note, others };
  }
}
