import { isDeepStrictEqual } from 'node:util';
import type { DayState, RunningTaskRecord, TaskLogEntry } from '../types/index.js';
import type { NoteRead, VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import { DayStateService, type RunLog } from './DayStateService.js';
import type { RunningTaskService } from './RunningTaskService.js';
import { isTimedNote } from './runningNote.js';
import type { TaskSelectorServices } from './taskSelector.js';
import { canBeOf, isAnothersPlace } from './notesOfRecords.js';
import { createdDay } from './taskCreatedDay.js';
import { frontmatterDate } from '../utils/date.js';
import { loggedPath, noteShownByPlugin, refuseUndecidedRun, tasksOfRuns, type TaskRun } from './runsOfTasks.js';
import { generateInstanceId, isOwnRowId } from '../utils/id.js';
import { text } from '../utils/logKeys.js';
import { isValidTaskId, isSafeKey } from '../utils/security.js';
import { classifyError, TcoError } from '../utils/tcoError.js';
import { setFrontmatterKeys } from '../utils/noteText.js';
import { undoDaySave, type DaySave } from '../utils/undoDaySave.js';

/** A task's note as a command found it: `read` is the version it goes by, and the only one it writes over. */
export interface FoundTask extends NoteRead {
  taskId: string;
  frontmatter: Record<string, unknown>;
}

const IN_OBSIDIAN = 'Delete it in Obsidian, which for a one-off task moves its note to the trash too.';

type RowServices = Pick<TaskSelectorServices, 'taskLoaderService' | 'runningTaskService'>;

/** What tells whether a row ran that day: its run in the log, or its timer. */
type RunServices = { executionLogService: RunLog; runningTaskService: Pick<RunningTaskService, 'listForDate'> };

/**
 * What to do first about a timer a command is refused for, and `then`. tco stop goes by the timer's own taskId, `timerTaskId`; `canReset`
 * offers tco reset too. Neither is offered while a run `ofDay`, logged or timed, is another task's and has the timer's instanceId: a stop,
 * in tco or in Obsidian, logs by that id alone, over the run that has it. A run without a taskId counts as the same task's.
 */
export function stopFirst({ date, instanceId }: RunningTaskRecord, timerTaskId: string, then: string, ofDay: Array<Pick<TaskLogEntry, 'instanceId' | 'taskId'>>, canReset = false): string {
  const id = text(instanceId);
  if (id && ofDay.some(run => text(run.instanceId) === id && (text(run.taskId) ?? timerTaskId) !== timerTaskId)) {
    return `A run of another task than the timer's (${timerTaskId}) on ${date} has the same instanceId, so a stop would write over the record of one of the two. ` +
      `First note the times and the comments of both, from "tco log ${date}", "tco list ${date} --json" and "tco today", then put them right in Obsidian. instanceId: ${id}`;
  }
  if (!isValidTaskId(timerTaskId)) return 'tco does not take that one: stop it in Obsidian first.';
  const row = `${timerTaskId} --date ${date}${instanceId ? ' --instance <instanceId>' : ''}`;
  return `First run "tco stop ${row}" to keep the run in the log${canReset ? `, or "tco reset ${row}" to cancel it` : ''}, then ${then}.` +
    (instanceId ? ` instanceId: ${instanceId}` : '');
}

const isNamedDay = (named: readonly RunningTaskRecord[] | undefined, date: string): boolean => named?.some(timer => timer.date === date) === true;

function cloneDayState(state: DayState): DayState {
  return JSON.parse(JSON.stringify(state)) as DayState;
}

/**
 * TaskMutationService - Handles task modifications:
 * move (date/slot), delete (temporary/permanent)
 */
export class TaskMutationService {
  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly frontmatterService: FrontmatterService,
    private readonly dayStateService: DayStateService,
  ) {}

  private validateTaskId(taskId: string): void {
    if (!isValidTaskId(taskId)) {
      throw new TcoError('invalid_argument', `Invalid taskId format: "${taskId}". Expected "tc-task-<id>".`);
    }
  }

  /** Find a task file by taskId, scanning TaskChute/Task/ folder */
  async findTaskByTaskId(taskId: string): Promise<FoundTask | null> {
    return (await this.scanForTaskId(taskId, 1))[0] ?? null;
  }

  /** Every note with this taskId, in the order of the folder: findTaskByTaskId's comes first. One that cannot be read is left out. */
  async findTasksByTaskId(taskId: string): Promise<FoundTask[]> {
    return this.scanForTaskId(taskId);
  }

  /** The notes with this taskId, in the order of the folder, up to `limit` of them. */
  private async scanForTaskId(taskId: string, limit = Infinity): Promise<FoundTask[]> {
    this.validateTaskId(taskId);
    const found: FoundTask[] = [];
    const taskFolderPath = this.pathService.getTaskFolderPath();
    const mdFiles = await this.vault.listMarkdownFiles(taskFolderPath);

    for (const filePath of mdFiles) {
      try {
        const { data, read } = await this.frontmatterService.parseFrontmatter(filePath);
        if (data.taskId === taskId) found.push({ taskId, filePath, frontmatter: data, read });
      } catch {
        continue;
      }
      if (found.length >= limit) break;
    }
    return found;
  }

  /** Move task to a different date. `chosen` is its note when a title chose it: the one written, not looked for again. `named` as in deleteTask; a one-off task has one row, which would leave a timer of any day but `toDate`. `setSlot`, of the timers on `toDate`, returns what puts them back. */
  async moveToDate(
    taskId: string,
    fromDate: string,
    toDate: string,
    chosen?: FoundTask,
    runs?: RunServices & RowServices,
    named?: readonly RunningTaskRecord[],
    setSlot?: () => Promise<() => Promise<unknown>>,
  ): Promise<void> {
    this.validateTaskId(taskId);
    const task = chosen ?? await this.findTaskByTaskId(taskId);
    if (!task) throw new TcoError('not_found', `Task not found: ${taskId}`);
    const { filePath, frontmatter, read } = task;
    const isRoutine = frontmatter.isRoutine === true;
    const single = !isRoutine || frontmatter.routine_enabled === false;
    if (runs) await this.refuseRunning('move', task, await this.timerOf(task, date => date !== toDate && (date === fromDate || isNamedDay(named, date) || single), false, runs), runs, named);
    if (fromDate === toDate) {
      let target = frontmatterDate(frontmatter.target_date);
      if (!isRoutine && !target && runs) {
        const note = await runs.taskLoaderService.readTask(filePath);
        if (note.task) target = createdDay(note.task);
      }
      if (single && target && target !== toDate) {
        const how = named ? `To move it to ${toDate}, give ${taskId} in the place of running and --from ${target}.` : `Add "--from ${target}" to move it to ${toDate}.`;
        throw new TcoError('conflict', `Task ${taskId} is scheduled for ${target}, so tco moved nothing. ${how}`);
      }
      return;
    }
    // Before any day is written: a note whose frontmatter tco cannot edit fails here.
    const movedText = setFrontmatterKeys(read.content, [['target_date', toDate]]);
    const sourceState = await this.dayStateService.loadDay(fromDate);
    const isOwnDuplicate = (entry: DayState['duplicatedInstances'][number]): boolean =>
      entry.originalTaskId === taskId || (entry.originalPath === filePath && canBeOf({ taskId: entry.originalTaskId }, { taskId }));
    const ownDuplicates = sourceState.duplicatedInstances.filter(isOwnDuplicate);
    // Those that have not run go along; one that ran stays with its timer and its run, which keep their day.
    const ranIds = runs && ownDuplicates.length > 0 ? await this.idsRunOn(fromDate, runs) : undefined;
    const hiddenCopies = new Set(sourceState.hiddenRoutines.filter(DayStateService.isHidden).map(entry => entry.instanceId));
    const dupsToMove = ownDuplicates.filter(entry => !ranIds?.has(entry.instanceId) && !hiddenCopies.has(entry.instanceId));
    let putSlotBack: (() => Promise<unknown>) | undefined;
    const saves: DaySave[] = [];
    const updateDay = async (
      dateKey: string,
      mutator: (state: DayState) => DayState | void,
    ): Promise<DayState> => {
      let before: DayState | undefined;
      const after = await this.dayStateService.updateDay(dateKey, state => {
        before = cloneDayState(state);
        return mutator(state);
      });
      if (!isDeepStrictEqual(before, after)) saves.push({ dateKey, before: before!, after });
      return after;
    };

    // The days are written before the note: with a note that changed already, write neither.
    await this.vault.assertUnchanged(filePath, read);

    const timestamp = Date.now();
    const isLifted = runs && await this.dayStateService.marksToLift(filePath, toDate, runs.executionLogService, taskId);

    try {
      // Restore deleted tombstones on destination so moved tasks become visible again.
      await updateDay(toDate, state => void DayStateService.bringRowBack(state, filePath, taskId, toDate, timestamp, isLifted));
      if (isRoutine) await updateDay(fromDate, state => DayStateService.hideRoutine(state, filePath, timestamp));

      // Transfer slot overrides from source to target
      if (sourceState.slotOverrides[taskId]) {
        if (!isSafeKey(taskId)) throw new TcoError('invalid_argument', `Unsafe key rejected: "${taskId}".`);
        const slotKey = sourceState.slotOverrides[taskId];
        await updateDay(toDate, state => {
          state.slotOverrides[taskId] = slotKey;
          if (!state.slotOverridesMeta) state.slotOverridesMeta = {};
          state.slotOverridesMeta[taskId] = { slotKey, updatedAt: Date.now() };
        });
        await updateDay(fromDate, state => {
          delete state.slotOverrides[taskId];
          if (state.slotOverridesMeta) {
            delete state.slotOverridesMeta[taskId];
          }
        });
      }

      // Transfer duplicated instances
      if (dupsToMove.length > 0) {
        const dupInstanceIds = new Set(dupsToMove.map(d => d.instanceId));
        const deletedDupEntriesToMove = sourceState.deletedInstances
          .filter(entry =>
            typeof entry.instanceId === 'string' &&
            dupInstanceIds.has(entry.instanceId) &&
            DayStateService.isDeleted(entry),
          )
          .map(entry => ({ ...entry }));

        await updateDay(toDate, state => {
          const existing = new Set(state.duplicatedInstances.map(d => d.instanceId));
          for (const dup of dupsToMove) {
            if (existing.has(dup.instanceId)) continue;
            state.duplicatedInstances.push(dup);
            existing.add(dup.instanceId);
          }

          if (deletedDupEntriesToMove.length > 0) {
            const activeDeletedDupIds = new Set(
              state.deletedInstances
                .filter(d => typeof d.instanceId === 'string' && DayStateService.isDeleted(d))
                .map(d => d.instanceId as string),
            );

            for (const deletedEntry of deletedDupEntriesToMove) {
              const instanceId = deletedEntry.instanceId;
              if (typeof instanceId !== 'string') continue;
              if (activeDeletedDupIds.has(instanceId)) continue;
              state.deletedInstances.push({ ...deletedEntry });
              activeDeletedDupIds.add(instanceId);
            }
          }
        });

        await updateDay(fromDate, state => {
          state.duplicatedInstances = state.duplicatedInstances.filter(entry => !(isOwnDuplicate(entry) && dupInstanceIds.has(entry.instanceId)));

          if (deletedDupEntriesToMove.length > 0) {
            const movedDeletedDupIds = new Set(
              deletedDupEntriesToMove
                .map(d => d.instanceId)
                .filter((id): id is string => typeof id === 'string'),
            );
            state.deletedInstances = state.deletedInstances.filter(
              d => !(typeof d.instanceId === 'string' &&
                movedDeletedDupIds.has(d.instanceId) &&
                DayStateService.isDeleted(d)),
            );
          }
        });
      }

      putSlotBack = await setSlot?.();
      // Write the note after DayState updates to avoid partial move on DayState failure.
      await this.vault.writeFileIfUnchanged(filePath, movedText, read);
    } catch (error) {
      const { code, message, details } = classifyError(error);
      const slotLeft = await putSlotBack?.().then(() => [], (undoError: unknown) => [`tco could not put the time slot of the timer back. ${classifyError(undoError).message}`]) ?? [];
      // The day it left first: what the move carried goes from the other day only once this one has it back.
      for (const days of [[fromDate, toDate], [toDate]]) {
        try {
          for (const save of saves.filter(({ dateKey }) => dateKey === days[0]).reverse()) {
            await this.dayStateService.updateDay(save.dateKey, now => undoDaySave(now, save));
          }
        } catch (undoError) {
          throw new TcoError(code, `${message} (tco had begun the move, and part of it may still be there: ` +
            `${[`tco could not put the state of ${days.join(' and ')} back. ${classifyError(undoError).message}`, ...slotLeft].join('; ')})`, { details });
        }
      }
      if (slotLeft.length > 0) throw new TcoError(code, `${message} (tco had begun the move, and part of it may still be there: ${slotLeft.join('; ')})`, { details });
      if (code !== 'conflict') throw error;
      throw new TcoError(code, `${message} Nothing was moved.`, { details });
    }
  }

  /** The instanceIds with a timer or a run on that day. The timers first: a stop writes the log before it drops the timer. */
  private async idsRunOn(dateKey: string, { runningTaskService, executionLogService }: RunServices): Promise<Set<string>> {
    const timers = await runningTaskService.listForDate(dateKey);
    const ran = [...timers, ...await executionLogService.loadExecutionsForDate(dateKey, { strict: true })];
    return new Set(ran.flatMap(({ instanceId }) => text(instanceId) ?? []));
  }

  /** The day whose row a move to a slot is of, and the timers the task's own row runs by there. For `running` of any day (`runningDate`, its first timer's), the day of the task's own timer, today's first. Refused for a done row, whose slot is in the log, and without a row while it runs on another day, unless one comes along to `toDate`. */
  async timersOfSlot(task: FoundTask, fromDate: string, toDate: string | undefined, runningDate: string | undefined, services: RowServices): Promise<{ dateKey: string; timers: RunningTaskRecord[] }> {
    const dateKey = toDate ?? (runningDate ? (await this.timerOf(task, date => date === fromDate, false, services) ?? await this.timerOf(task, () => true, false, services))?.date ?? runningDate : fromDate);
    const { instances, tasks } = await services.taskLoaderService.loadDay(dateKey, undefined, { strictLog: true });
    const rows = instances.filter(row => row.task.taskId === task.taskId && row.isDuplicate !== true);
    if (rows.length > 0 && rows.every(row => row.state === 'done')) throw new TcoError('conflict', `Task ${task.taskId} is done on ${dateKey}, and a done row stays in the time slot it ran in, so tco moved nothing.`);
    const timers = rows.flatMap(row => row.timers ?? []);
    const other = timers.find(timer => !canBeOf(timer, task) || (!text(timer.taskId) && timer.taskPath !== task.filePath));
    if (other) throw new TcoError('conflict', `Task ${task.taskId} shows a timer of another task (${other.taskId || other.taskPath}) on ${dateKey}, so tco moved nothing.`);
    // A hidden row or a renamed note may leave a timer off the list. Only a slot-only move can take it directly.
    const missing = timers.length ? undefined : await this.timerOf(task, date => date === dateKey, false, services);
    if (missing) {
      if (toDate || rows.length || !canBeOf(missing, task) || isAnothersPlace(missing.taskPath, task.taskId, tasks)) {
        throw new TcoError('conflict', `The timer of ${task.taskId} on ${dateKey} is not on its own row, so tco moved nothing. Check "tco list ${dateKey}" and "tco today" first.`);
      }
      timers.push(missing);
    }
    if (tasks.some(note => note.taskId === task.taskId && note.filePath !== task.filePath) &&
      timers.some(timer => !isTimedNote(this.vault, timer, task.filePath))) {
      throw new TcoError('conflict', `Several notes have taskId ${task.taskId}, so tco cannot move the timer of just one of them on ${dateKey}.`);
    }
    if (!rows.length && !timers.length && (!toDate || toDate === fromDate)) {
      const timer = await this.timerOf(task, (date, record) => date !== dateKey && canBeOf(record, task), false, services);
      if (timer) throw new TcoError('conflict', `Task ${task.taskId} has no row on ${dateKey} and runs on ${timer.date}, so tco moved nothing. Add "--from ${timer.date}" to move its row of that day.`);
    }
    return { dateKey, timers };
  }

  /** Move task to a different slot */
  async moveToSlot(
    taskId: string,
    dateKey: string,
    slotKey: string,
  ): Promise<void> {
    this.validateTaskId(taskId);
    const task = await this.findTaskByTaskId(taskId);
    if (!task) throw new TcoError('not_found', `Task not found: ${taskId}`);

    if (!isSafeKey(taskId)) throw new TcoError('invalid_argument', `Unsafe key rejected: "${taskId}".`);
    await this.dayStateService.updateDay(dateKey, state => {
      state.slotOverrides[taskId] = slotKey;
      if (!state.slotOverridesMeta) state.slotOverridesMeta = {};
      state.slotOverridesMeta[taskId] = { slotKey, updatedAt: Date.now() };
    });
  }

  /**
   * The instanceIds a temporary deletion names, which take every row of the task (not its duplicates') off tco's list and
   * the plugin's board: tco's `<taskId>::<date>`, the plugin's id of each note's row that has not run, and the day's
   * runs. The plugin hides a one-off task's row by its id alone, so a run logged without one, or one that may be
   * another task's, is refused; a routine's goes with its path. So is one that may be a duplicate's, by a month tco cannot read.
   */
  private async ownRowIds({ taskId, filePath, frontmatter }: FoundTask, dateKey: string, { taskLoaderService }: RowServices): Promise<string[]> {
    const isRoutine = frontmatter.isRoutine === true;
    const { tasks, executions } = await taskLoaderService.loadDay(dateKey, undefined, { strictLog: !isRoutine });
    const unreadable: unknown[] = [];
    const duplicates = await this.dayStateService.duplicateIdsOfAllMonths(error => unreadable.push(error));
    const allRuns = tasksOfRuns(executions, tasks);
    const notes = tasks.filter(note => note.taskId === taskId);
    // The plugin holds a path in NFC, whatever the disk does.
    const isAt = (path: string, { entry }: TaskRun): boolean => loggedPath(entry)?.normalize('NFC') === path.normalize('NFC');
    // A run logged without a taskId (an older plugin's) is the note's when it was at its place, whatever its title.
    const isOwn = (run: TaskRun): boolean => (!text(run.entry.taskId) && notes.some(note => isAt(note.filePath, run))) || (run.task.taskId ?? text(run.entry.taskId)) === taskId;
    const runs = allRuns.filter(run => isOwn(run) && !duplicates.has(text(run.entry.instanceId) ?? ''));
    for (const { entry, mayBeOf } of runs) {
      const runId = text(entry.instanceId);
      if (unreadable.length > 0 && runId && !isOwnRowId(runId, taskId)) {
        throw new TcoError('io_error', `tco cannot tell whether the execution ${runId} of ${taskId} on ${dateKey} is a duplicate's, so it deleted nothing. ${classifyError(unreadable[0]).message.replace(/\.$/u, '')}. Repair that file, or wait for the sync to finish, then delete it again.`);
      }
      if (isRoutine && noteShownByPlugin(entry, tasks)?.filePath === filePath) continue;
      if (mayBeOf) refuseUndecidedRun([{ entry, instanceId: '', mayBeOf }], taskId, dateKey, `First look which task Obsidian shows it under. ${IN_OBSIDIAN}`);
      if (!runId) {
        throw new TcoError('conflict', `The execution of ${taskId} on ${dateKey} has no instanceId, so Obsidian would go on showing it; tco deleted nothing. ${IN_OBSIDIAN}`);
      }
    }
    return [...new Set([
      generateInstanceId(taskId, dateKey),
      ...notes.flatMap(({ filePath: path }) => {
        const ids = [path, path.normalize('NFC')].map(place => DayStateService.pluginRowId(place, dateKey));
        const others = allRuns.filter(run => !isOwn(run) && ids.includes(text(run.entry.instanceId) ?? ''));
        // A run another task left at the place has the id too, and a mark would take it off. Shown at the place, it stands for the note's row there.
        if (!isRoutine && others.some(run => !isAt(path, run))) {
          throw new TcoError('conflict', `Another task ran on ${dateKey} where the note of ${taskId} is now (${path}), and its row has the same instanceId as this one's, so tco cannot take off this one alone and deleted nothing. "tco delete ${taskId} --date ${dateKey} --permanent" does: it moves the note to the trash, off every day.`);
        }
        return others.length > 0 ? [] : ids;
      }),
      ...runs.flatMap(({ entry }) => text(entry.instanceId) ?? []),
    ])];
  }

  /**
   * The timer that refuses to delete or move a row, on a day `isOn` takes. A temporary deletion leaves the task's duplicates
   * and its other days as they are, running or not, unless the timer was what named the task; a permanent one takes the note of them all.
   */
  async timerOf({ taskId, filePath }: FoundTask, isOn: (date: string, record: RunningTaskRecord) => boolean, permanent: boolean, services: RowServices): Promise<RunningTaskRecord | undefined> {
    const records = (await services.runningTaskService.listAll()).filter(record => isOn(record.date, record));
    const duplicates = permanent ? new Set<string>() : await this.dayStateService.duplicateIdsOfAllMonths();
    return records.find(record => (record.taskId === taskId || record.taskPath === filePath) && !duplicates.has(text(record.instanceId) ?? ''));
  }

  private async areDuplicates(timers: readonly RunningTaskRecord[]): Promise<boolean> {
    const duplicates = await this.dayStateService.duplicateIdsOfAllMonths();
    return timers.every(({ instanceId }) => duplicates.has(text(instanceId) ?? ''));
  }

  /** Refuse to move a row of the task that no timer `running` named is of: the task's own is of the day the row would go to, or duplicates alone run. */
  async refuseOtherRow(task: FoundTask, named: readonly RunningTaskRecord[], fromDate: string, toDate: string, services: RowServices): Promise<void> {
    if (fromDate !== toDate && isNamedDay(named, toDate) && !await this.timerOf(task, date => date === fromDate, false, services)) throw new TcoError('conflict', `running names a timer of ${toDate}, whose row is on that day already, so tco moved nothing. Only if "tco list ${fromDate}" has a row of ${task.taskId} that is not a duplicate, move that one: give ${task.taskId} in the place of running and --from ${fromDate}.`);
    if (await this.areDuplicates(named)) await this.refuseRunning('move', task, named[0], services, named);
  }

  /** With `named`, the error gives the taskId to go on with: `running` finds no timer once it is stopped, and never named a duplicate's row. */
  private async refuseRunning(verb: 'delete' | 'move', { taskId, filePath }: FoundTask, timer: RunningTaskRecord | undefined, services: RowServices, named?: readonly RunningTaskRecord[]): Promise<void> {
    if (!timer) return;

    const { date, instanceId } = timer;
    const timerTaskId = timer.taskId || taskId;
    const refused = `Task ${taskId} is running on ${date}, and ${verb.slice(0, -1)}ing it would leave the timer, so tco ${verb}d nothing.` +
      (timerTaskId === taskId ? '' : ` The timer of its note, ${filePath}, has another taskId, ${timerTaskId}.`);
    // tco reset goes by the rows on the list, and takes a done run too: the task's without an instanceId, else the one a stop logged before it failed to drop the timer.
    // A log it cannot read may have the run of another task that a stop would write over (stopFirst).
    const { instances, executions } = await services.taskLoaderService.loadDay(date, undefined, { strictLog: true });
    const canReset = !!instanceId && instances.some(listed => listed.instanceId === instanceId && listed.task.taskId === taskId) &&
      timerTaskId === taskId && !executions.some(run => run.instanceId === instanceId);
    const ofDay = [...executions, ...await services.runningTaskService.listForDate(date)];
    const ownDay = named && await this.areDuplicates(named) ? '<date> (a day its own row is on the list)' : date;
    const again = named ? ` with ${taskId} in the place of running and --${verb === 'move' ? 'from' : 'date'} ${ownDay}, which names the task, not a duplicate` : '';
    throw new TcoError('conflict', `${refused} ${stopFirst(timer, timerTaskId, `${verb} it again${again}`, ofDay, canReset)}`);
  }

  /** Delete a task (temporary or permanent). `chosen` as in moveToDate, for a permanent deletion: only that one touches the note. `named` are the timers `running` named, of any day: one of them is the task's own, or a duplicate's, which tco does not delete, so it is always refused. */
  async deleteTask(
    taskId: string,
    dateKey: string,
    permanent: boolean,
    services: RowServices,
    chosen?: FoundTask,
    named?: readonly RunningTaskRecord[],
  ): Promise<void> {
    this.validateTaskId(taskId);
    const task = (permanent && chosen) || await this.findTaskByTaskId(taskId);
    if (!task) throw new TcoError('not_found', `Task not found: ${taskId}`);

    const { filePath, frontmatter, read } = task;
    const isRoutine = frontmatter.isRoutine === true;
    await this.refuseRunning('delete', task, await this.timerOf(task, date => permanent || isNamedDay(named, date) || date === dateKey, permanent, services) ?? named?.[0], services, named);
    // Validate day state first so an unreadable/malformed state file leaves the note and .trash/ untouched.
    await this.dayStateService.loadDay(dateKey);
    const rowIds = permanent ? [] : await this.ownRowIds(task, dateKey, services);
    const trashedPath = permanent ? await this.vault.moveToTrash(filePath, read) : undefined;

    try {
      await this.dayStateService.updateDay(dateKey, state => {
        if (isRoutine) DayStateService.hideRoutine(state, filePath, Date.now());

        // One deletion's marks have the same deletedAt, which tco restore goes by. It is after every restore of these rows:
        // the plugin merges the marks of a row to the latest of each time.
        const ofRows = state.deletedInstances.filter(entry => entry?.deletionType === 'temporary' && rowIds.includes(entry.instanceId ?? ''));
        const deletedAt = Math.max(Date.now(), ...ofRows.flatMap(entry => [DayStateService.deletedAtOf(entry), entry.restoredAt ?? 0]));
        const deleteEntry: DayState['deletedInstances'][number] = {
          path: filePath,
          deletionType: permanent ? 'permanent' : 'temporary',
          deletedAt,
          taskId,
        };

        // A mark still in force is the row's one mark: the plugin's own has the time in `timestamp` too.
        const inForce = ofRows.filter(entry => entry.taskId === taskId && DayStateService.isInForce(entry));
        for (const entry of inForce) Object.assign(entry, { deletedAt }, entry.timestamp !== undefined && { timestamp: deletedAt });
        const unmarked = rowIds.filter(instanceId => !inForce.some(entry => entry.instanceId === instanceId));
        state.deletedInstances.push(...(permanent ? [deleteEntry] : unmarked.map(instanceId => ({ ...deleteEntry, instanceId }))));
      });
    } catch (error) {
      if (permanent && trashedPath) {
        try {
          if (this.vault.fileExists(filePath)) {
            throw new Error(`another writer put a file at ${filePath} meanwhile, so tco left it there and the note in ${trashedPath}`);
          }
          await this.vault.restoreFromTrash(trashedPath, filePath);
        } catch (rollbackError) {
          const original = error instanceof Error ? error.message : String(error);
          const rollback = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
          throw new TcoError(
            'io_error',
            `Failed to update DayState after moving task to trash: ${original}. ` +
            `Rollback failed while restoring file: ${rollback}`,
          );
        }
      }
      throw error;
    }
  }
}
