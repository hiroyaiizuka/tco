import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

/** Real processes that hold, or held, a lock as another tco would. */

/** A process that runs until it is killed. */
export function sleeper(): ChildProcess {
  return spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
}

/** The pid of a process that has exited. */
export function exitedPid(): number {
  return spawnSync(process.execPath, ['-e', '']).pid as number;
}

/** Kill `child` and resolve once it has exited, so its pid no longer runs. */
export function ended(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise(resolve => {
    child.once('exit', () => resolve());
    child.kill();
  });
}

/**
 * Resolves once this process has asked whether `pid` runs (`process.kill(pid, 0)`, which still runs): a waiter
 * has seen the lock that `pid` holds. Spies on process.kill until jest restores the mocks.
 */
export function askedWhetherRuns(pid: number): Promise<void> {
  const realKill = process.kill.bind(process);
  return new Promise(resolve => {
    jest.spyOn(process, 'kill').mockImplementation((target, signal) => {
      const result = realKill(target, signal);
      if (target === pid && signal === 0) resolve();
      return result;
    });
  });
}
