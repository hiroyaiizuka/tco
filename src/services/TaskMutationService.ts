import { isDeepStrictEqual } from 'node:util';
import type { DayState } from '../types/index.js';
import type { VaultFileSnapshot, VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import { DayStateService } from './DayStateService.js';
import { generateInstanceId } from '../utils/id.js';
import { isValidTaskId, isSafeKey } from '../utils/security.js';
import { classifyError, TcoError } from '../utils/tcoError.js';

/** A day that a move saved: as it was before the first save, as the last one left it, and whether only the move changed it between. */
interface SavedDay {
  before: DayState;
  after: DayState;
  onlyOurs: boolean;
}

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

  /** Find a task file by taskId, scanning TaskChute/Task/ folder. `read` is the version found, for writing only over that one. */
  async findTaskByTaskId(taskId: string): Promise<{ filePath: string; frontmatter: Record<string, unknown>; read: VaultFileSnapshot } | null> {
    this.validateTaskId(taskId);
    const taskFolderPath = this.pathService.getTaskFolderPath();
    const mdFiles = await this.vault.listMarkdownFiles(taskFolderPath);

    for (const filePath of mdFiles) {
      try {
        const read = await this.vault.readFileWithSnapshot(filePath);
        const { data } = this.frontmatterService.parseString(read.content);
        if (data.taskId === taskId) {
          return { filePath, frontmatter: data, read };
        }
      } catch {
        continue;
      }
    }
    return null;
  }

  /** Move task to a different date */
  async moveToDate(
    taskId: string,
    fromDate: string,
    toDate: string,
  ): Promise<void> {
    this.validateTaskId(taskId);
    const task = await this.findTaskByTaskId(taskId);
    if (!task) throw new TcoError('not_found', `Task not found: ${taskId}`);
    if (fromDate === toDate) return;

    const { filePath, frontmatter, read } = task;
    const isRoutine = frontmatter.isRoutine === true;
    const sourceState = await this.dayStateService.loadDay(fromDate);
    const saved = new Map<string, SavedDay>();
    const updateDay = async (
      dateKey: string,
      mutator: (state: DayState) => DayState | void,
    ): Promise<DayState> => {
      const last = saved.get(dateKey);
      let found: DayState | undefined;
      const after = await this.dayStateService.updateDay(dateKey, state => {
        found = cloneDayState(state);
        return mutator(state);
      });
      const onlyOurs = !last || (last.onlyOurs && isDeepStrictEqual(found, last.after));
      saved.set(dateKey, { before: last?.before ?? found!, after, onlyOurs });
      return after;
    };

    // The days are written before the note: with a note that changed already, write neither.
    await this.vault.assertUnchanged(filePath, read);

    const timestamp = Date.now();
    const destinationInstanceId = generateInstanceId(taskId, toDate);

    try {
      // Restore deleted tombstones on destination so moved tasks become visible again.
      await updateDay(toDate, state => {
        for (const entry of state.deletedInstances) {
          // The deletions that keep the task's own row off that day, as tco list reads them (not a duplicate's).
          if (!DayStateService.deletionMatches(entry, filePath, destinationInstanceId, taskId, toDate)) continue;

          const deletedAt = DayStateService.deletedAtOf(entry);
          const restoredAt = entry.restoredAt ?? 0;
          if (deletedAt === 0 || deletedAt >= restoredAt) {
            entry.restoredAt = DayStateService.restoredAtFor(deletedAt, entry.restoredAt, timestamp);
          }
        }
      });

      if (isRoutine) {
        // Restore hidden tombstones in destination date first to avoid hiding source on destination failure.
        await updateDay(toDate, state => {
          for (const entry of state.hiddenRoutines) {
            if (entry.path !== filePath) continue;
            const hiddenAt = entry.hiddenAt ?? 0;
            const restoredAt = entry.restoredAt ?? 0;
            if (hiddenAt === 0 || hiddenAt >= restoredAt) {
              entry.restoredAt = DayStateService.restoredAtFor(hiddenAt, entry.restoredAt, timestamp);
            }
          }
        });

        // Add hidden routine tombstone in source date's DayState
        await updateDay(fromDate, state => {
          state.hiddenRoutines.push({
            path: filePath,
            instanceId: null,
            hiddenAt: timestamp,
          });
        });
      }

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
      const dupsToMove = sourceState.duplicatedInstances.filter(
        d => d.originalTaskId === taskId || d.originalPath === filePath,
      );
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
          state.duplicatedInstances = state.duplicatedInstances.filter(
            d => !(d.originalTaskId === taskId || d.originalPath === filePath),
          );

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

      // Update frontmatter after DayState updates to avoid partial move on DayState failure.
      await this.frontmatterService.updateFrontmatter(filePath, {
        target_date: toDate,
      }, read);
    } catch (error) {
      const { code, message, details } = classifyError(error);
      const left = await this.putDaysBack(saved);
      if (left.length > 0) {
        throw new TcoError(code, `${message} (tco had begun the move, and part of it may still be there: ` +
          `tco did not put back the state of ${left.join(' or ')})`, { details });
      }
      if (code !== 'conflict') throw error;
      throw new TcoError(code, `${message} Nothing was moved: tco put the state of ${[...saved.keys()].join(' and ')} back as it was.`, { details });
    }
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

  /** Delete a task (temporary or permanent) */
  async deleteTask(
    taskId: string,
    dateKey: string,
    permanent: boolean,
  ): Promise<void> {
    this.validateTaskId(taskId);
    const task = await this.findTaskByTaskId(taskId);
    if (!task) throw new TcoError('not_found', `Task not found: ${taskId}`);

    const { filePath, frontmatter } = task;
    const isRoutine = frontmatter.isRoutine === true;
    const instanceId = generateInstanceId(taskId, dateKey);
    let trashedPath: string | undefined;

    // Permanent deletion: move file to trash first so failed move does not leave stale tombstones.
    if (permanent) {
      trashedPath = await this.vault.moveToTrash(filePath);
    }

    try {
      await this.dayStateService.updateDay(dateKey, state => {
        if (isRoutine) {
          // Add hidden routine entry
          state.hiddenRoutines.push({
            path: filePath,
            instanceId: null,
            hiddenAt: Date.now(),
          });
        }

        // Add deleted instance entry
        const deleteEntry: DayState['deletedInstances'][number] = {
          path: filePath,
          deletionType: permanent ? 'permanent' : 'temporary',
          deletedAt: Date.now(),
          taskId,
        };

        if (!permanent) {
          deleteEntry.instanceId = instanceId;
        }

        state.deletedInstances.push(deleteEntry);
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

  /**
   * Put back the days that nobody but the move changed since, the day it left first: what the move carried over must not
   * go from the day it moved to while the day it left has not got it back. Returns the days not put back, with the reason.
   */
  private async putDaysBack(saved: Map<string, SavedDay>): Promise<string[]> {
    const left: string[] = [];
    for (const [dateKey, { before, after, onlyOurs }] of [...saved].reverse()) {
      if (left.length > 0) {
        left.push(`${dateKey} (left as moved, so that nothing is on neither day)`);
        continue;
      }
      try {
        await this.dayStateService.updateDay(dateKey, state => {
          if (!onlyOurs || !isDeepStrictEqual(state, after)) throw new Error('another writer changed that day meanwhile');
          return before;
        });
      } catch (error) {
        left.push(`${dateKey} (${classifyError(error).message})`);
      }
    }
    return left;
  }
}
