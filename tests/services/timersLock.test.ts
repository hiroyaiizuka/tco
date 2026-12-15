import { withTimersLock } from '../../src/services/timersLock';
import { FolderChangedError } from '../../src/utils/fileLock';

const FOLDER = 'TaskChute/Log';

describe('withTimersLock', () => {
  it('answers with what was written, written once, when only letting go of the lock failed', async () => {
    const write = jest.fn(async () => 'saved');
    const vault = {
      withLockIn: async <T>(dir: string, _name: string, fn: () => Promise<T>): Promise<T> => {
        await fn();
        throw new FolderChangedError(dir, true);
      },
    };

    expect(await withTimersLock(vault, FOLDER, write)).toBe('saved');
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('writes without the lock, once, when the lock could not be made', async () => {
    const write = jest.fn(async () => 'saved');
    const vault = {
      withLockIn: async (): Promise<never> => {
        throw Object.assign(new Error('EROFS: read-only file system'), { code: 'EROFS' });
      },
    };

    expect(await withTimersLock(vault, FOLDER, write)).toBe('saved');
    expect(write).toHaveBeenCalledTimes(1);
  });
});
