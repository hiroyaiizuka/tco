import fsp from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { ask } from '../../src/services/ask';
import { identify } from '../../src/services/questionNote';
import { processFrontMatter, readFrontMatter } from '../../src/utils/obsidianFrontmatter';
import { composeLedger, ledgerRun, placeLedger } from '../runLedger';
import { ExecutionSandbox } from './execution-sandbox';

const folder = 'TaskChute/AI/Items';
const request = { taskId: 'tc-task-daily-001', runId: 'ai-run-42', question: 'Format?', options: ['CSV', 'Table'] };

describe('publishing a question', () => {
  const box = new ExecutionSandbox();
  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  if (process.platform !== 'win32') {
    it('keeps a dangling item link placed during the check of the current task', async () => {
      const services = await box.services();
      const path = box.path(`${folder}/${identify(request).itemId}.md`);
      const tasks = services.taskMutationService;
      const find = tasks.findTasksByTaskId.bind(tasks);
      jest.spyOn(tasks, 'findTasksByTaskId').mockImplementation(async id => {
        if (existsSync(box.path(`${folder}/.tco-ask.lock`))) await fsp.symlink('absent.md', path);
        return find(id);
      });
      await expect(ask(services, request)).rejects.toMatchObject({ code: 'conflict' });
      expect(await fsp.readlink(path)).toBe('absent.md');
    });
  }

  it('reads an answer that arrived during the temporary write without replacing it', async () => {
    const services = await box.services();
    const write = fsp.writeFile;
    let arrived = '';
    jest.spyOn(fsp, 'writeFile').mockImplementation(async (file, data, options) => {
      await write(file, data, options);
      if (typeof file !== 'string' || !basename(file).startsWith('.q-')) return;
      const pending = readFileSync(file, 'utf8');
      const path = box.path(`${folder}/${readFrontMatter(pending).itemId}.md`);
      expect(existsSync(path)).toBe(false);
      expect(existsSync(box.path(`${folder}/.tco-ask.lock`))).toBe(true);
      arrived = processFrontMatter(pending, note => Object.assign(note, {
        status: 'done', answer: 'CSV', answeredAt: '2026-12-21T00:00:00Z', answeredVia: 'ui',
      })) + 'Keep this body\n';
      writeFileSync(path, arrived);
    });
    const result = await ask(services, request);
    expect(result).toMatchObject({ changed: false, status: 'done', answer: 'CSV' });
    expect(readFileSync(box.path(`${folder}/${result.itemId}.md`), 'utf8')).toEqual(arrived);
    expect(readdirSync(box.path(folder))).toEqual([`${result.itemId}.md`]);
  });

  it('leaves no partial question or lock after a failed rename', async () => {
    const services = await box.services();
    jest.spyOn(fsp, 'rename').mockRejectedValueOnce(Object.assign(new Error('rename failed'), { code: 'EIO' }));
    await expect(ask(services, request)).rejects.toMatchObject({ code: 'EIO' });
    expect(readdirSync(box.path(folder))).toEqual([]);
    expect(await ask(services, request)).toMatchObject({ status: 'needs_you', changed: true });
  });

  it('rechecks the run owner once it holds the lock', async () => {
    const services = await box.services();
    const ledger = services.runLedgerService;
    const read = ledger.read.bind(ledger);
    jest.spyOn(ledger, 'read').mockImplementation(async () => {
      if (existsSync(box.path(`${folder}/.tco-ask.lock`))) {
        const now = new Date().toISOString();
        placeLedger(box.vault, composeLedger(now, [ledgerRun(request.runId, 'tc-task-other', now)]));
      }
      return read();
    });
    await expect(ask(services, request)).rejects.toMatchObject({ code: 'conflict', details: { reason: 'run_task_mismatch' } });
    expect(readdirSync(box.path(folder))).toEqual([]);
  });
});
