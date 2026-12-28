import type { VaultService } from './VaultService.js';
import type { LockTiming } from '../utils/fileLock.js';

/**
 * In the folder of running-task.json: where a tco can write the timers it can make this file, and every tco on the
 * vault names the same one, whatever its home or temp folder. Hidden from Obsidian by its dot.
 */
export const TIMERS_LOCK_NAME = '.tco-timers.lock';

/**
 * One write of the timers holds the lock for milliseconds: it reads and writes one small file. A start that meets the
 * timer of a duplicate that was not moved reads one more, the state file of that day's month. Only one that meets the
 * timer of a moved duplicate, or one started in Obsidian, reads every month's state file while it holds the lock
 * (TaskExecutionService.timerOfRow). A lock that stays the same for 2 seconds was left by a tco that was killed, or came
 * from another machine through a sync. A holder that is that slow (a suspended process, a stalled disk) loses it, which
 * costs no more than having no lock: the file is still written only as it was read. The wait is longer than that, so the
 * command that meets an old lock removes it and the next ones do not wait, and short enough to go on without the lock
 * when it cannot be had.
 */
export const TIMERS_LOCK_TIMING: LockTiming = { waitMs: 5_000, pollMs: 20, staleMs: 2_000 };

/**
 * Run `write`, which reads the timers and writes them back, while no other tco on this machine does. The lock only
 * keeps them apart; what keeps a timer from being overwritten when there is none is that `write` writes the file only
 * as it read it. So a lock that cannot be had never stops the command: `write` runs without it when the wait is over,
 * when something tco did not make is at the path, and when the lock cannot be made (the write then fails by itself
 * where the folder refuses it too).
 */
export async function withTimersLock<T>(
  vault: Pick<VaultService, 'withLockIn'>,
  folder: string,
  write: () => Promise<T>,
  timing: LockTiming = TIMERS_LOCK_TIMING,
): Promise<T> {
  let started = false;
  let written: { result: T } | undefined;
  try {
    return await vault.withLockIn(folder, TIMERS_LOCK_NAME, async () => {
      started = true;
      written = { result: await write() };
      return written.result;
    }, timing);
  } catch (err) {
    // Only letting go of the lock failed: the timers are saved.
    if (written) return written.result;
    if (started) throw err;
    return write();
  }
}
