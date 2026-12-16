import type { TaskData, TaskLogEntry } from '../types/index.js';
import { canBeOf, notesOfRecords } from './notesOfRecords.js';
import { candidateDetails, describeTasks } from './taskCandidates.js';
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
  /** The log does not tell which of these notes, each another task, the run is of; `note` is only where the plugin shows it. */
  mayBeOf?: TaskData[];
}

/** A run on the day's list whose task the log does not tell, under the instanceId its row has. */
export interface UndecidedRun {
  entry: TaskLogEntry;
  instanceId: string;
  mayBeOf: TaskData[];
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

/** The path the plugin reads out of an instanceId of its own, `<path>_<date>_<rest>`, when the entry has none. */
const pathInInstanceId = (entry: TaskLogEntry): string | undefined =>
  text(text(entry.instanceId)?.match(/^(.*)_\d{4}-\d{2}-\d{2}_/)?.[1]);

const loggedTask = (taskPath: string | undefined, title: string, taskId: string | undefined): TaskData =>
  ({ filePath: taskPath ?? `${title}.md`, frontmatter: {}, name: title, taskId });

/**
 * The task of each execution, in the order `tco list` adds their rows: those of one title together, at its first. A
 * title only one task has that day is taken as one group, under the first note at the first run's path or of that
 * name. When several have it, each run goes by itself: by its taskId, else its path, and only without either
 * (or when no note is at the path) by the name, where several tasks of the name leave it undecided.
 */
export function tasksOfRuns(executions: readonly TaskLogEntry[], notes: readonly TaskData[]): TaskRun[] {
  const owners = notesOfRecords(executions, notes);
  const byTitle = new Map<string, Recorded[]>();
  executions.forEach((entry, index) => {
    const title = executionTitle(entry) ?? 'Untitled task';
    const run = { entry, title, taskId: text(entry.taskId), taskPath: text(entry.taskPath), owner: owners[index] };
    byTitle.set(title, [...byTitle.get(title) ?? [], run]);
  });
  const taskOfNote = (note: TaskData): string => note.taskId || note.filePath;
  const taskOfRun = ({ taskId, owner }: Recorded): string | undefined => taskId ?? (owner && taskOfNote(owner));
  const noted = new Set(notes.map(taskOfNote));

  return [...byTitle].flatMap(([title, runs]) => {
    const named = notes.filter(note => isNamed(note, title));
    const tasks = new Set([...named.map(taskOfNote), ...runs.map(taskOfRun).filter(task => task !== undefined)]);
    // One note without a taskId and one taskId without a note: nothing says that they are two tasks.
    const isOneNote = named.some(note => !note.taskId) && [...tasks].some(task => !noted.has(task));
    if (tasks.size <= (isOneNote ? 2 : 1)) return runsOfOneTask(title, runs, notes);
    const tasksNamed = [...new Map(named.filter(note => !note.notATask).reverse().map(note => [taskOfNote(note), note])).values()].reverse();
    return runs.map(run => (taskOfRun(run) === undefined ? runByName(run, notes, tasksNamed) : runOfKnownTask(run)));
  });
}

function runsOfOneTask(title: string, runs: Recorded[], notes: readonly TaskData[]): TaskRun[] {
  const [first] = runs;
  const taskId = runs.find(run => run.taskId)?.taskId;
  const note = notes.find(candidate => canBeOf({ taskId }, candidate) && (candidate.filePath === first.taskPath || candidate.name === title));
  const task = note ?? loggedTask(first.taskPath, title, first.taskId);
  return runs.map(({ entry }) => ({ entry, task, note }));
}

/** A note renamed since is left without the run, which keeps the old name and path, as when no other task has the name. */
function runOfKnownTask({ entry, title, taskId, taskPath, owner }: Recorded): TaskRun {
  const note = owner && (owner.filePath === taskPath || owner.name === title) ? owner : undefined;
  return { entry, task: note ?? loggedTask(taskPath, title, taskId), note };
}

function runByName({ entry, title, taskPath }: Recorded, notes: readonly TaskData[], tasksNamed: TaskData[]): TaskRun {
  const path = taskPath ?? pathInInstanceId(entry);
  const note = notes.find(candidate => candidate.filePath === path) ?? notes.find(candidate => candidate.name === title);
  const mayBeOf = note && !tasksNamed.includes(note) ? [...tasksNamed, note] : tasksNamed;
  return { entry, task: note ?? loggedTask(path, title, undefined), note, ...(tasksNamed.length > 1 ? { mayBeOf } : {}) };
}

/**
 * Stops a command that goes by what `taskId` has run that day while one of the runs may be its or another task's: the
 * row that `instanceId` names, or any when none is named. `instead` ends the error.
 */
export function refuseUndecidedRun(
  undecided: readonly UndecidedRun[], taskId: string, dateKey: string, instead: string, instanceId?: string,
): void {
  const run = undecided.find(one => one.mayBeOf.some(note => note.taskId === taskId) && (instanceId ?? one.instanceId) === one.instanceId);
  if (!run) return;
  const { entry, mayBeOf } = run;
  const times = `${text(entry.startTime) ?? '?'}-${text(entry.stopTime) ?? '?'}`;
  const place = text(entry.taskPath);
  const tasks = mayBeOf.map(task => ({ task, title: displayTitle(task) }));
  throw new TcoError(
    'ambiguous',
    `The run of "${executionTitle(entry) ?? 'Untitled task'}" on ${dateKey} (${times}) is logged without a taskId and ` +
    `${place ? `no note is at its path any more (${place})` : 'without a path'}, so tco cannot tell which of these tasks it is of, and wrote nothing: ` +
    `${describeTasks(tasks)}. ${instead}`,
    { details: candidateDetails(tasks) },
  );
}
