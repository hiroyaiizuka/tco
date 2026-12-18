import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { CLI_ENDED_AT_KEY, endedAtOf, ENDS_WITH_PROCESS_KEY, parseRunLedger, RunLedgerService, standingInLedger, type LedgerRun } from '../../src/services/RunLedgerService';
import { runLedgerFile, runLedgerFolder } from '../../src/utils/security';
import { composeLedger, ledgerRun } from '../runLedger';

const AT = '2026-12-16T10:46:25.982Z';
const END = '2026-12-16T10:50:02.114Z';

describe('where the run ledger is', () => {
  afterEach(() => jest.restoreAllMocks());

  it('is in the plugin\'s folder under the HOME', () => {
    expect(runLedgerFolder()).toBe(join(os.homedir(), '.taskchute', 'runtime'));
    expect(runLedgerFolder('/Users/me')).toBe(join('/Users/me', '.taskchute', 'runtime'));
  });

  // The vector of the plugin's own test (PR 403, run-ledger-files.test.ts):
  // printf '%s' '/Users/me/ノート/がぎぐ Vault' | shasum -a 256 | cut -c1-24
  it.each(['NFC', 'NFD'] as const)('is named as the plugin names it, from the vault\'s real path in %s', form => {
    jest.spyOn(fs.realpathSync, 'native').mockReturnValue('/Users/me/ノート/がぎぐ Vault'.normalize(form));

    expect(runLedgerFile('/any/path', '/Users/me')).toBe(join('/Users/me', '.taskchute', 'runtime', '67817ffea6e4b67914c24f6a.json'));
  });

  it('is the same for a link to the vault', () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(join(os.tmpdir(), 'tco-ledger-place-')));
    try {
      fs.mkdirSync(join(root, 'vault'));
      fs.symlinkSync(join(root, 'vault'), join(root, 'link'), 'junction');

      expect(runLedgerFile(join(root, 'link'))).toBe(runLedgerFile(join(root, 'vault')));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('reading the run ledger', () => {
  const run: LedgerRun = ledgerRun('ai-run-1', 'tc-task-a', AT, { status: 'stopped', at: END, log: 'saved' });

  it('reads what the plugin writes, oldest first, with values it may add later kept as they are', () => {
    const later = { ...ledgerRun('ai-run-2', null, null), mode: 'cloud', status: 'paused', extra: true };

    expect(parseRunLedger(composeLedger(END, [run, later as LedgerRun]))).toEqual({
      kind: 'read', updatedAt: END,
      runs: [run, { runId: 'ai-run-2', taskId: null, mode: 'cloud', status: 'paused', startedAt: null, endedAt: null, log: null }],
    });
  });

  it('reads a blank taskId as none, as in a note', () => {
    expect(parseRunLedger(composeLedger(END, [{ ...run, taskId: ' ' }]))).toEqual({ kind: 'read', updatedAt: END, runs: [{ ...run, taskId: null }] });
  });

  it('reads a run with a key it does not know, as the plugin may add one', () => {
    const text = composeLedger(END, [{ ...run, pid: 4242 } as LedgerRun]);
    expect(text).toContain('"pid":4242');

    expect(parseRunLedger(text)).toEqual({ kind: 'read', updatedAt: END, runs: [run] });
  });

  it('reads a run that ends with its process (LEV-607), and only true as so', () => {
    const marked = (value: unknown): string => composeLedger(END, [{ ...run, [ENDS_WITH_PROCESS_KEY]: value } as LedgerRun]);
    expect(marked(true)).toContain('"endsWithProcess":true');

    expect(parseRunLedger(marked(true))).toEqual({ kind: 'read', updatedAt: END, runs: [{ ...run, endsWithProcess: true }] });
    expect([false, 'true', 1, null].map(value => parseRunLedger(marked(value))))
      .toEqual(Array(4).fill({ kind: 'read', updatedAt: END, runs: [run] }));
  });

  it('reads when the CLI of a run ended, and ends the run then (LEV-607)', () => {
    const going = ledgerRun('ai-run-2', 'tc-task-a', AT);
    const cliEnded = { ...going, cliEndedAt: END };
    const text = composeLedger(END, [cliEnded]);
    expect(text).toContain(`"${CLI_ENDED_AT_KEY}":"${END}"`);

    const read = parseRunLedger(text);
    expect(read).toEqual({ kind: 'read', updatedAt: END, runs: [cliEnded] });
    expect(read.kind === 'read' ? read.runs.map(endedAtOf) : []).toEqual([END]);
    expect([going, { ...run, cliEndedAt: AT }].map(endedAtOf)).toEqual([null, END]);
  });

  it.each([
    ['null', null], ['a time not as the plugin writes it', 'soon'], ['milliseconds, a form the plugin does not write', Date.parse(END)], ['true', true],
  ])('reads a run whose CLI end is %s as one without it', (_name, cliEndedAt) => {
    const going = ledgerRun('ai-run-2', 'tc-task-a', AT);
    const text = composeLedger(END, [going]).replace('"log":null', `"log":null,"${CLI_ENDED_AT_KEY}":${JSON.stringify(cliEndedAt)}`);
    expect(text).toContain(CLI_ENDED_AT_KEY);

    expect(parseRunLedger(text)).toEqual({ kind: 'read', updatedAt: END, runs: [going] });
  });

  it.each([
    ['no runId', { ...run, runId: '' }],
    ['a taskId of a number', { ...run, taskId: 1 }],
    ['no mode', { ...run, mode: undefined }],
    ['a start that is no time', { ...run, startedAt: '2026-12-16 10:46' }],
    ['an end that is no date', { ...run, endedAt: '2026-02-30T00:00:00.000Z' }],
    ['a log of a number', { ...run, log: 0 }],
    ['not an object', ['ai-run-1']],
  ])('leaves out a run with %s', (_name, broken) => {
    expect(parseRunLedger(composeLedger(END, [broken as unknown as LedgerRun, run]))).toEqual({ kind: 'read', updatedAt: END, runs: [run] });
  });

  it.each([
    ['not JSON', '{"schemaVersion":1,', { kind: 'broken' }],
    ['an array', '[]', { kind: 'broken' }],
    ['no version', JSON.stringify({ updatedAt: END, runs: [] }), { kind: 'broken' }],
    ['the version as text', JSON.stringify({ schemaVersion: '1', updatedAt: END, runs: [] }), { kind: 'broken' }],
    ['version 0', JSON.stringify({ schemaVersion: 0, updatedAt: END, runs: [] }), { kind: 'broken' }],
    ['no updatedAt', JSON.stringify({ schemaVersion: 1, runs: [] }), { kind: 'broken' }],
    ['runs that are no list', JSON.stringify({ schemaVersion: 1, updatedAt: END, runs: {} }), { kind: 'broken' }],
    ['a later version', JSON.stringify({ schemaVersion: 2, updatedAt: 'any', runs: 'any' }), { kind: 'unknown-version', version: 2 }],
    ['a later version that is no whole number, as the plugin reads it', JSON.stringify({ schemaVersion: 1.5, updatedAt: END, runs: [] }), { kind: 'unknown-version', version: 1.5 }],
  ])('tells %s from a ledger', (_name, text, reading) => {
    expect(parseRunLedger(text)).toEqual(reading);
  });

  describe('from its file', () => {
    let vault = '';
    beforeEach(() => {
      vault = fs.mkdtempSync(join(os.tmpdir(), 'tco-ledger-vault-'));
    });
    afterEach(() => fs.rmSync(vault, { recursive: true, force: true }));

    const place = (make: (path: string) => void): string => {
      const path = runLedgerFile(vault);
      fs.mkdirSync(join(path, '..'), { recursive: true });
      make(path);
      return path;
    };

    it('says where it looked when there is none', async () => {
      expect(await new RunLedgerService(vault).read()).toEqual({ kind: 'missing', path: runLedgerFile(vault) });
    });

    it('reads it, and tells what it cannot use with where it is', async () => {
      const path = place(file => fs.writeFileSync(file, composeLedger(END, [run])));
      expect(await new RunLedgerService(vault).read()).toEqual({ kind: 'read', path, updatedAt: END, runs: [run] });

      fs.writeFileSync(path, '{}');
      expect(await new RunLedgerService(vault).read()).toEqual({ kind: 'broken', path });
    });

    it('does not read a folder in its place, nor a file that is too large to be one', async () => {
      const path = place(file => fs.mkdirSync(file));
      expect(await new RunLedgerService(vault).read()).toEqual({ kind: 'unreadable', path, reason: expect.any(String) });

      fs.rmdirSync(path);
      fs.writeFileSync(path, '');
      fs.truncateSync(path, 8 * 1024 * 1024 + 1);
      expect(await new RunLedgerService(vault).read()).toEqual({ kind: 'unreadable', path, reason: `${path} is larger than 8388608 bytes` });
    });

    // Windows lets only an administrator make a link to a file.
    (process.platform === 'win32' ? it.skip : it)('does not follow a link in its place to a file elsewhere', async () => {
      const elsewhere = join(vault, 'elsewhere.json');
      fs.writeFileSync(elsewhere, composeLedger(END, [run]));
      const path = place(file => fs.symlinkSync(elsewhere, file));
      expect(await new RunLedgerService(vault).read()).toEqual({ kind: 'unreadable', path, reason: `${path} is not a regular file` });
    });

    it('cannot tell where it is when the vault is gone', async () => {
      expect(await new RunLedgerService(join(vault, 'gone')).read()).toEqual({ kind: 'unreadable', path: null, reason: expect.stringContaining('real path') });
    });
  });
});

describe('where a run stands in the ledger', () => {
  const A = 'tc-task-a';
  const runs = [
    ledgerRun('ai-run-1', A, AT, { status: 'succeeded', at: END, log: 'saved' }),
    ledgerRun('ai-run-2', 'tc-task-b', AT),
    ledgerRun('ai-run-3', A, AT),
    ledgerRun('ai-run-4', A, null),
    ledgerRun('ai-run-5', null, AT),
  ];

  it.each([
    ['not listed', 'ai-run-9', A, { kind: 'unlisted' }],
    ['of no task', 'ai-run-5', A, { kind: 'unlisted' }],
    ['another task\'s', 'ai-run-2', A, { kind: 'other-task', run: runs[1] }],
    ['listed as a run of its task', 'ai-run-1', A, { kind: 'listed', run: runs[0] }],
    ['listed as one waiting for its turn', 'ai-run-4', A, { kind: 'listed', run: runs[3] }],
  ])('is %s', (_name, runId, taskId, standing) => {
    expect(standingInLedger(runs, taskId, runId)).toEqual(standing);
  });
});
