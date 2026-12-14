import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type TestInfo, test as base, expect } from '@playwright/test';
import { type RunResult, assertBuilt, runTco, runTcoAsWritten } from '../e2e/tco';
import { type ObsidianLanguage, type ObsidianSession, type VaultSeed, launchObsidian } from './obsidian/launch';

export { expect };

/** tco, run as a child process against the vault the test's Obsidian has open. */
export interface Tco {
  /** tco's own home folder (its ~/.tcorc and deviceId live here). */
  home: string;
  run(...args: string[]): RunResult;
  /** Run `args` exactly as given (they carry their own --vault, and may end in `-- <operand>`). */
  runAsWritten(...args: string[]): RunResult;
  /** Run with --json; fails the test unless tco exits 0. */
  json<T = Record<string, unknown>>(...args: string[]): T;
}

interface Fixtures {
  /** Obsidian's UI language for the test; override with test.use(). */
  language: ObsidianLanguage;
  /** Which vault to open: 'fixture' (older singular folders) or 'fresh' (empty new vault); override with test.use(). */
  vaultSeed: VaultSeed;
  /**
   * A fresh, empty home folder of Obsidian's own. There is no way to hand it
   * the real one: Obsidian recreates ~/.obsidian-cli.sock in its home on start
   * and deletes it on quit, which cut the owner's Obsidian off from its CLI.
   */
  home: string;
  /** A fresh Obsidian with the TaskChute release loaded on a copy of tests/fixtures/vault, closed after the test. */
  obsidian: ObsidianSession;
  tco: Tco;
}

// Under the system temp folder rather than the test's output folder: a UNIX
// socket path is capped at 104–108 bytes, and <home>/.obsidian-cli.sock under
// e2e-results/plugin/output/<test>/ would pass that on CI.
function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * A test reads "today" once and expects tco and the plugin to keep using it.
 * One that would run across midnight (local time is TZ=Asia/Tokyo, 15:00 UTC)
 * waits for the new day instead of failing for the date change.
 */
async function waitPastMidnight(testInfo: TestInfo): Promise<void> {
  const now = new Date();
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  const wait = nextMidnight - now.getTime() + 1_000;
  if (wait > testInfo.timeout) return;
  testInfo.setTimeout(testInfo.timeout + wait);
  await new Promise(resolve => setTimeout(resolve, wait));
}

function removeDir(dir: string): void {
  // Helpers killed with the process group may still be writing caches here.
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

export const test = base.extend<Fixtures>({
  language: ['en', { option: true }],
  vaultSeed: ['fixture', { option: true }],

  // eslint-disable-next-line no-empty-pattern -- Playwright reads a fixture's dependencies from this pattern and requires one.
  home: async ({}, use) => {
    const dir = tempDir('tco-plugin-e2e-home-');
    try {
      await use(dir);
    } finally {
      removeDir(dir);
    }
  },

  obsidian: async ({ language, vaultSeed, home }, use, testInfo) => {
    const obsidianExecutable = process.env.PLUGIN_E2E_OBSIDIAN;
    const pluginDir = process.env.PLUGIN_E2E_PLUGIN_DIR;
    if (!obsidianExecutable || !pluginDir) throw new Error('global-setup did not locate Obsidian and the plugin');

    await waitPastMidnight(testInfo);
    const workDir = tempDir('tco-plugin-e2e-run-');
    try {
      const session = await launchObsidian({
        workDir,
        language,
        vaultSeed,
        obsidianExecutable,
        ldLibraryPath: process.env.PLUGIN_E2E_LD_LIBRARY_PATH ?? '',
        pluginDir,
        home,
      });
      try {
        await use(session);

        // Every test also asserts the plugin logged no errors while it ran.
        expect(session.errors, 'console errors / uncaught exceptions in Obsidian').toEqual([]);
      } finally {
        // The errors check above fails the test while its status still reads "passed".
        if (testInfo.status !== testInfo.expectedStatus || session.errors.length > 0) {
          await testInfo.attach('screenshot', {
            body: await session.page.screenshot().catch(() => Buffer.alloc(0)),
            contentType: 'image/png',
          });
          await testInfo.attach('console', {
            body: session.consoleLines.join('\n'),
            contentType: 'text/plain',
          });
          // The files tco and the plugin wrote, for reading the failure afterwards.
          for (const name of ['Log', 'Logs']) {
            const logDir = path.join(session.vaultDir, 'TaskChute', name);
            if (fs.existsSync(logDir)) fs.cpSync(logDir, testInfo.outputPath(`vault-${name.toLowerCase()}`), { recursive: true });
          }
        }
        await session.close();
      }
    } finally {
      removeDir(workDir);
    }
  },

  tco: async ({ obsidian }, use) => {
    assertBuilt();
    const tcoHome = tempDir('tco-plugin-e2e-tco-home-');
    const target = { vault: obsidian.vaultDir, home: tcoHome };
    const tco: Tco = {
      home: tcoHome,
      run: (...args) => runTco(target, args),
      runAsWritten: (...args) => runTcoAsWritten(target, args),
      json: <T>(...args: string[]) => {
        const result = runTco(target, [...args, '--json']);
        expect(result.status, `tco ${args.join(' ')}\n${result.stdout}${result.stderr}`).toBe(0);
        return JSON.parse(result.stdout) as T;
      },
    };
    try {
      await use(tco);
    } finally {
      removeDir(tcoHome);
    }
  },
});
