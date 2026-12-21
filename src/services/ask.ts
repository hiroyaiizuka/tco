import { setTimeout as pause } from 'node:timers/promises';
import { FolderChangedError, ForeignLockError, LockBusyError } from '../utils/fileLock.js';
import { TcoError } from '../utils/tcoError.js';
import { checkAskRun, creationTask, questionProject, type AskServices } from './askSource.js';
import { identify, questionText, readQuestion, type Question, type QuestionState } from './questionNote.js';

type Result = { itemId: string; changed: boolean } & QuestionState;

const ITEMS = 'TaskChute/AI/Items';

export async function ask(services: AskServices, request: Question, waitMs?: number): Promise<Result> {
  const { vault } = services;
  const item = identify(request);
  const { itemId } = item;
  const path = `${ITEMS}/${itemId}.md`;
  const read = () => readQuestion(vault, path, item);
  const required = async () => {
    const current = await read();
    if (!current) throw new TcoError('conflict', `Question ${itemId} disappeared.`);
    return current;
  };

  // Do not create Items for a rejected request. A retry only reads, even under TCO_READONLY.
  await checkAskRun(services, request);
  let state = await read();
  let changed = false;
  if (!state) {
    await creationTask(services, request);
    try {
      state = await vault.withLockIn(ITEMS, '.tco-ask.lock', async () => {
        await checkAskRun(services, request);
        const existing = await read();
        if (existing) return existing;
        const task = await creationTask(services, request);
        const project = await questionProject(vault, task);
        // The lookup can walk the vault. Check the target and its parents again before publishing.
        const arrived = await read();
        if (arrived) return arrived;
        try {
          await vault.writeFileIfUnchanged(path, questionText(item, project), null);
          changed = true;
        } catch (err) {
          // A note may have arrived after the last read. Validate it without retrying the write.
          if (!(err instanceof TcoError && err.code === 'conflict')) throw err;
        }
        return required();
      });
    } catch (err) {
      if (err instanceof LockBusyError || err instanceof FolderChangedError || err instanceof ForeignLockError) {
        throw new TcoError('conflict', `Could not lock ${ITEMS}: ${err.message}`, { cause: err });
      }
      throw err;
    }
  }

  // A responder can replace the note now. Never keep a lock or write again while waiting.
  if (waitMs !== undefined && !vault.planned) {
    const deadline = performance.now() + waitMs;
    while (state.status === 'needs_you') {
      const remaining = deadline - performance.now();
      if (remaining > 0) await pause(Math.min(250, remaining));
      state = await required();
      if (state.status === 'needs_you' && performance.now() >= deadline) {
        throw new TcoError('conflict', `Question ${itemId} is still unanswered.`, {
          exitCode: 2, details: { reason: 'wait_timed_out', timedOut: true, itemId },
        });
      }
    }
  }
  return { itemId, changed, ...state };
}
