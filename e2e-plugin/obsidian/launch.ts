import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type Browser, type Page, chromium } from '@playwright/test';
import { planLaunch } from './launch-plan';
import { FIXTURE_VAULT, PLUGIN_FILES, PLUGIN_ID } from './paths';

export type ObsidianLanguage = 'en' | 'ja';
export type VaultSeed = 'fixture' | 'fresh';

export interface LaunchOptions {
  /** Throwaway directory that receives the config dir and the vault. */
  workDir: string;
  language: ObsidianLanguage;
  /** 'fixture' copies tests/fixtures/vault (older singular folders); 'fresh' starts an empty new vault (plural folders). */
  vaultSeed?: VaultSeed;
  obsidianExecutable: string;
  ldLibraryPath: string;
  /** Folder with the plugin's main.js, manifest.json and styles.css. */
  pluginDir: string;
  /**
   * A home folder for Obsidian (and every CLI it spawns) other than the
   * user's, so a test never touches the real ~/.obsidian-cli.sock, ~/.claude
   * and the like. Required: planLaunch() refuses to start without one.
   */
  home: string;
}

export interface ObsidianSession {
  page: Page;
  vaultDir: string;
  /** Console errors and uncaught page errors seen since the plugin loaded. */
  errors: string[];
  /** Every console line, for attaching to a failed test. */
  consoleLines: string[];
  /** Kills Obsidian and its helpers with SIGKILL, as a crash does: nothing is saved. Resolves once it is gone. */
  crash(): Promise<void>;
  close(): Promise<void>;
}

// Fixed so the trust flag below can be keyed by it.
const VAULT_ID = 'e2e0000000000001';
const CONNECT_TIMEOUT_MS = 30_000;
const READY_TIMEOUT_MS = 30_000;
const PLUGIN_LOAD_TIMEOUT_MS = 5_000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

const configDirOf = (workDir: string) => path.join(workDir, 'config');

function prepareDirectories(
  workDir: string,
  pluginSourceDir: string,
  vaultSeed: VaultSeed = 'fixture',
): { configDir: string; vaultDir: string } {
  const configDir = configDirOf(workDir);
  const vaultDir = path.join(workDir, 'vault');
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(configDir, { recursive: true });
  if (vaultSeed === 'fresh') {
    fs.mkdirSync(vaultDir, { recursive: true });
  } else {
    fs.cpSync(FIXTURE_VAULT, vaultDir, { recursive: true });
  }

  const pluginDir = path.join(vaultDir, '.obsidian', 'plugins', PLUGIN_ID);
  fs.mkdirSync(pluginDir, { recursive: true });
  for (const file of PLUGIN_FILES) {
    const source = path.join(pluginSourceDir, file);
    if (!fs.existsSync(source)) {
      throw new Error(`${source} is missing; global-setup downloads the plugin release.`);
    }
    fs.copyFileSync(source, path.join(pluginDir, file));
  }
  fs.writeFileSync(
    path.join(vaultDir, '.obsidian', 'community-plugins.json'),
    JSON.stringify([PLUGIN_ID]),
  );

  // Opening a registered vault with open: true skips the vault picker, and
  // updateDisabled keeps Obsidian from swapping in a newer app.asar mid-run.
  fs.writeFileSync(
    path.join(configDir, 'obsidian.json'),
    JSON.stringify({
      updateDisabled: true,
      vaults: { [VAULT_ID]: { path: vaultDir, ts: Date.now(), open: true } },
    }),
  );
  return { configDir, vaultDir };
}

// Kill the whole process group: Obsidian forks GPU and renderer helpers, and a
// survivor keeps the debugging port, so a later run would attach to it.
function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    if (process.platform === 'win32') {
      // No process groups on Windows; taskkill /T takes the helpers with it.
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    // Already gone.
  }
}

// macOS reports /private/tmp for /tmp, and Windows paths differ in case.
function samePath(left: string, right: string): boolean {
  const real = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  const [a, b] = [real(left), real(right)];
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Retries until Obsidian listens, giving up at once with `gone()` if the process is no longer there. */
async function connect(port: number, gone: () => Error | undefined): Promise<Browser> {
  const deadline = Date.now() + CONNECT_TIMEOUT_MS;
  for (;;) {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch (error) {
      const reason = gone();
      if (reason) throw reason;
      if (Date.now() > deadline) throw error;
      await sleep(250);
    }
  }
}

async function findVaultWindow(browser: Browser, vaultDir: string): Promise<Page> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    for (const page of browser.contexts().flatMap(context => context.pages())) {
      const basePath = await page
        .evaluate(() => window.app?.vault?.adapter?.basePath ?? null)
        .catch(() => null);
      // Guard against attaching to some other Obsidian instance.
      if (basePath !== null && samePath(basePath, vaultDir)) return page;
    }
    await sleep(250);
  }
  throw new Error(`No Obsidian window opened the vault at ${vaultDir}`);
}

/**
 * Fonts installed for the user only (Linux: ~/.local/share/fonts, ~/.fonts)
 * are found through the home folder, so a home of Obsidian's own loses them
 * and Japanese text turns into boxes. Link them in.
 */
function linkUserFonts(home: string): void {
  if (process.platform !== 'linux') return;
  for (const relative of [path.join('.local', 'share', 'fonts'), '.fonts']) {
    const source = path.join(os.homedir(), relative);
    const target = path.join(home, relative);
    if (!fs.existsSync(source) || fs.existsSync(target)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(source, target, 'dir');
  }
}

/**
 * Starts Obsidian on a fresh config dir and a copy of tco's sample vault, with
 * the plugin release installed and trusted, in the requested language.
 *
 * Playwright's _electron.launch() cannot be used: Obsidian's Electron build
 * disables Node's --inspect, so the suite connects over the Chrome DevTools
 * protocol instead.
 */
export async function launchObsidian(options: LaunchOptions): Promise<ObsidianSession> {
  const port = await freePort();
  // Resolve symlinks first, so /tmp vs /private/tmp cannot hide the real home.
  const real = (p: string) => (fs.existsSync(p) ? fs.realpathSync(p) : p);
  // Throws before anything is created or spawned when the home is not
  // Obsidian's own or this machine needs an opt-in (planLaunch says why).
  const plan = planLaunch(
    {
      configDir: configDirOf(options.workDir),
      home: real(options.home),
      port,
      ldLibraryPath: options.ldLibraryPath,
    },
    { realHome: real(os.homedir()), platform: process.platform, env: process.env },
  );
  const { vaultDir } = prepareDirectories(options.workDir, options.pluginDir, options.vaultSeed);
  linkUserFonts(options.home);

  const child = spawn(options.obsidianExecutable, plan.args, {
    detached: true,
    stdio: 'ignore',
    env: plan.env,
  });
  const onExit = () => killGroup(child);
  process.once('exit', onExit);
  // A missing or non-executable binary is reported as an 'error' event (with no
  // listener it would crash the worker), and one that starts and dies at once
  // (a library loaded later is missing) as 'exit'. Either ends the wait.
  let gone: Error | undefined;
  child.once('error', error => {
    gone = new Error(`Could not start ${options.obsidianExecutable}: ${error.message}`);
  });
  child.once('exit', (code, signal) => {
    gone ??= new Error(`Obsidian exited before it could be driven (code ${code}, signal ${signal}).`);
  });

  let browser: Browser | undefined;
  const crash = async () => {
    const exited = child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve()
      : new Promise<void>(resolve => child.once('exit', () => resolve()));
    killGroup(child);
    await exited;
  };
  const close = async () => {
    await browser?.close().catch(() => undefined);
    killGroup(child);
    process.removeListener('exit', onExit);
  };

  try {
    browser = await connect(port, () => gone);
    const page = await findVaultWindow(browser, vaultDir);

    // Neither setting can be passed on the command line. Obsidian reads the
    // UI language from localStorage (getLanguage() returns it), and trusting
    // the vault is the enable-plugin-<vaultId> flag the "Trust author" button
    // sets. Both are read at load, hence the reload.
    await page.evaluate(
      ([vaultId, language]) => {
        localStorage.setItem(`enable-plugin-${vaultId}`, 'true');
        localStorage.setItem('language', language);
      },
      [VAULT_ID, options.language] as const,
    );

    const errors: string[] = [];
    const consoleLines: string[] = [];
    page.on('console', message => {
      const line = `[${message.type()}] ${message.text()}`;
      consoleLines.push(line);
      if (message.type() === 'error') errors.push(line);
    });
    page.on('pageerror', error => {
      consoleLines.push(`[pageerror] ${error.stack ?? error.message}`);
      errors.push(`[pageerror] ${error.message}`);
    });

    await page.reload();
    await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, {
      timeout: READY_TIMEOUT_MS,
    });
    // Community plugins load around layout-ready. One that throws while
    // loading never appears, so fail with the console output that says why
    // instead of a bare timeout.
    await page
      .waitForFunction(id => !!window.app.plugins.plugins[id], PLUGIN_ID, {
        timeout: PLUGIN_LOAD_TIMEOUT_MS,
      })
      .catch(() => {
        throw new Error(
          `${PLUGIN_ID} did not load. Console errors:\n${errors.join('\n') || '(none)'}`,
        );
      });

    return { page, vaultDir, errors, consoleLines, crash, close };
  } catch (error) {
    // Read before close(): killing Obsidian there fires 'exit' too.
    const reason = gone ?? error;
    await close();
    throw reason;
  }
}
