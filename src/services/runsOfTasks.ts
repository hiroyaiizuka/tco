import type { TaskData, TaskLogEntry } from '../types/index.js';
import { canBeOf, notesOfRecords } from './notesOfRecords.js';
import { candidateDetails, describeTasks, type NamedTask } from './taskCandidates.js';
import { text } from '../utils/logKeys.js';
import { displayTitle, executionTitle } from '../utils/taskTitle.js';
import { TcoError } from '../utils/tcoError.js';

/** One execution of the day and the task `tco list` shows it under. */
export interface TaskRun {
  entry: TaskLogEntry;
  /** The note's values, or only what the log says when no note is the run's. */
  task: TaskData;
  /** The note the run is listed under. */
  note?: TaskData;
  /** The log does not tell which of these tasks the run is of; `note` is only where the plugin shows it. */
  mayBeOf?: NamedTask[];
}

/** A run on the day's list whose task the log does not tell, under the instanceId its row has. */
export interface UndecidedRun {
  entry: TaskLogEntry;
  instanceId: string;
  mayBeOf: NamedTask[];
}

interface Recorded {
  entry: TaskLogEntry;
  title: string;
  taskId?: string;
  taskPath?: string;
  /** The note its taskId or else its path gives. */
  owner?: TaskData;
}

const isNamed = (note: TaskData, title: string): boolean => {
  const wanted = title.normalize('NFC');
  return note.name.normalize('NFC') === wanted || displayTitle(note).normalize('NFC') === wanted;
};

const taskOfNote = (note: TaskData): string => note.taskId || note.filePath;

/** The run's path; when the entry has none, the one the plugin reads out of an instanceId of its own, `<path>_<date>_<rest>`. */
export const loggedPath = (entry: TaskLogEntry): string | undefined =>
  text(entry.taskPath) ?? text(text(entry.instanceId)?.match(/^(.*)_\d{4}-\d{2}-\d{2}_/)?.[1]);

/**
 * The note the plugin shows the run under (loadTasksForContext), whatever its taskId: the one at the run's path, or else
 * the first of its name, unless the run has both a taskId and a path.
 */
export function noteShownByPlugin(entry: TaskLogEntry, notes: readonly TaskData[]): TaskData | undefined {
  const path = loggedPath(entry);
  return notes.find(note => note.filePath === path) ??
    (path && text(entry.taskId) ? undefined : notes.find(note => note.name === executionTitle(entry)));
}

const loggedTask = (taskPath: string | undefined, title: string, taskId: string | undefined): TaskData =>
  ({ filePath: taskPath ?? `${title}.md`, frontmatter: {}, name: title, taskId });

/**
 * The task of each execution, in the order `tco list` adds their rows: those of one title together, at its first. A
 * title only one task has that day is taken as one group, under the first note at the first run's path or of that
 * name. When several have it, each run goes by itself: by its taskId, else its path, and only without either
 * (or when no note is at the path) by the name, where several tasks of the name, one of them a note's, leave it undecided.
 */
export function tasksOfRuns(executions: readonly TaskLogEntry[], notes: readonly TaskData[]): TaskRun[] {
  const owners = notesOfRecords(executions, notes);
  const byTitle = new Map<string, Recorded[]>();
  executions.forEach((entry, index) => {
    const title = executionTitle(entry) ?? 'Untitled task';
    const key = title.normalize('NFC');
    const run = { entry, title, taskId: text(entry.taskId), taskPath: text(entry.taskPath), owner: owners[index] };
    byTitle.set(key, [...byTitle.get(key) ?? [], run]);
  });
  const taskOfRun = ({ taskId, owner }: Recorded): string | undefined => (owner && taskOfNote(owner)) ?? taskId;

  return [...byTitle].flatMap(([titleKey, runs]) => {
    const named = notes.filter(note => !note.notATask && isNamed(note, titleKey));
    const shown = runs.flatMap(run => {
      if (taskOfRun(run) !== undefined) return [];
      const note = noteShownByPlugin(run.entry, notes);
      return note && !note.notATask ? [note] : [];
    });
    const distinctIds = new Set(runs.map(run => run.taskId).filter(id => id !== undefined));
    const tasks = new Set([
      ...named.map(taskOfNote),
      ...shown.map(taskOfNote),
      ...runs.map(taskOfRun).filter(task => task !== undefined),
      ...(distinctIds.size > 1 ? distinctIds : []),
    ]);
    if (tasks.size <= 1) return runsOfOneTask(runs, notes);
    const owners = new Map<string, NamedTask>();
    const addOwner = (note: TaskData): void => {
      if (!owners.has(taskOfNote(note))) owners.set(taskOfNote(note), { task: note, title: displayTitle(note) });
    };
    for (const note of named) addOwner(note);
    for (const run of runs) {
      const task = taskOfRun(run);
      if (task !== undefined && !owners.has(task)) owners.set(task, ownerOfRun(run));
    }
    for (const note of shown) addOwner(note);
    return runs.map(run => (taskOfRun(run) === undefined ? runByName(run, notes, [...owners.values()]) : runOfKnownTask(run)));
  });
}

function runsOfOneTask(runs: Recorded[], notes: readonly TaskData[]): TaskRun[] {
  const [first] = runs;
  const taskId = runs.find(run => run.taskId)?.taskId;
  const note = notes.find(candidate => canBeOf({ taskId }, candidate) && (candidate.filePath === first.taskPath || candidate.name === first.title));
  const task = note ?? loggedTask(first.taskPath, first.title, first.taskId);
  return runs.map(({ entry }) => ({ entry, task, note }));
}

/** A note renamed since is left without the run, which keeps the old name and path, as when no other task has the name. */
function runOfKnownTask({ entry, title, taskId, taskPath, owner }: Recorded): TaskRun {
  const note = owner && (owner.filePath === taskPath || owner.name === title) ? owner : undefined;
  return { entry, task: note ?? loggedTask(taskPath, title, taskId), note };
}

/** The task of a run whose note has another name now, or is gone. */
function ownerOfRun({ title, taskId, taskPath, owner }: Recorded): NamedTask {
  return owner && (!taskId || owner.taskId === taskId)
    ? { task: owner, title: displayTitle(owner) }
    : { task: loggedTask(taskPath, title, taskId), title, gone: true };
}

function runByName({ entry, title }: Recorded, notes: readonly TaskData[], owners: NamedTask[]): TaskRun {
  const note = noteShownByPlugin(entry, notes);
  const mayBeOf = note && !note.notATask && !owners.some(({ task }) => taskOfNote(task) === taskOfNote(note))
    ? [...owners, { task: note, title: displayTitle(note) }]
    : owners;
  return { entry, task: note ?? loggedTask(loggedPath(entry), title, undefined), note, ...(mayBeOf.length > 1 ? { mayBeOf } : {}) };
}

/**
 * Stops a command that goes by what `taskId` has run that day while one of the runs may be its or another task's: the
 * row that `instanceId` names, or any when none is named. `instead` ends the error.
 */
export function refuseUndecidedRun(
  undecided: readonly UndecidedRun[], taskId: string, dateKey: string, instead: string, instanceId?: string,
): void {
  const run = undecided.find(one => one.mayBeOf.some(({ task }) => task.taskId === taskId) && (instanceId ?? one.instanceId) === one.instanceId);
  if (!run) return;
  const { entry, mayBeOf } = run;
  const times = `${text(entry.startTime) ?? '?'}-${text(entry.stopTime) ?? '?'}`;
  const place = text(entry.taskPath);
  throw new TcoError(
    'ambiguous',
    `The run of "${executionTitle(entry) ?? 'Untitled task'}" on ${dateKey} (${times}) is logged without a taskId and ` +
    `${place ? `no note is at its path any more (${place})` : 'without a path'}, so tco cannot tell which of these tasks it is of, and wrote nothing: ` +
    `${describeTasks(mayBeOf)}. ${instead}`,
    { details: candidateDetails(mayBeOf.filter(({ gone }) => !gone)) },
  );
}
