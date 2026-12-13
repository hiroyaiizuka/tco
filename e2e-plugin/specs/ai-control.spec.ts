import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { CLI, TCO_TZ } from '../../e2e/tco';
import { expect, test } from '../fixtures';
import { todayKey } from '../helpers/taskchute';

/**
 * Hands an obsidian://taskchute URI directly to the test Obsidian window via
 * `window.OBS_ACT` (matching the plugin's `ai-uri-requests.spec.ts`), verifying
 * the vault name matches this test's vault so nothing can reach another vault.
 */
async function deliverUriToObsidian(page: Page, uri: string): Promise<void> {
  const match = uri.match(/^obsidian:\/\/([^?]*)\??(.*)$/);
  if (!match) throw new Error(`Not an obsidian:// URI: ${uri}`);
  const params: Record<string, string> = {};
  for (const pair of match[2].split('&')) {
    if (!pair) continue;
    const at = pair.indexOf('=');
    params[decodeURIComponent(at < 0 ? pair : pair.slice(0, at))] =
      at < 0 ? 'true' : decodeURIComponent(pair.slice(at + 1));
  }
  params.action = match[1].replace(/\/+$/, '');
  const vaultName = await page.evaluate(() => window.app.vault.getName());
  expect(params.vault, 'the URI names this test vault').toBe(vaultName);
  delete params.vault;
  await page.evaluate(
    p => (window as unknown as { OBS_ACT(data: Record<string, string>): void }).OBS_ACT(p),
    params,
  );
}

test('tco ai start round-trips URI -> plugin ai-requests/<requestId>.json -> consumes & deletes answer', async ({ obsidian, tco }, testInfo) => {
  test.skip(process.platform !== 'linux', 'Uses Linux pgrep/xdg-open shim');

  const { page, vaultDir } = obsidian;
  const today = await todayKey(page);
  const taskId = 'tc-task-e2e-ai-control';
  const filePath = 'TaskChute/Task/AI Control Roundtrip.md';

  fs.writeFileSync(path.join(vaultDir, filePath), [
    '---',
    `target_date: "${today}"`,
    `taskId: "${taskId}"`,
    'tags:',
    '  - task',
    'ai_task: true',
    'ai_task_host: claude',
    '---',
    '',
    '# AI Control Roundtrip',
    '',
    '## Prompt',
    '',
    '<!-- taskchute-ai-prompt:start -->',
    'Verify URI round-trip.',
    '<!-- taskchute-ai-prompt:end -->',
    '',
  ].join('\n'));

  await page.waitForFunction(p => {
    const app = window.app as unknown as {
      metadataCache: { getCache(filePath: string): { frontmatter?: Record<string, unknown> } | null };
    };
    return app.metadataCache.getCache(p)?.frontmatter?.ai_task === true;
  }, filePath);

  // Stub pgrep and xdg-open in an isolated temp bin/ and restrict PATH strictly to binDir
  // so tco can never fall back to the host OS xdg-open or pgrep.
  const binDir = testInfo.outputPath('bin');
  const uriFile = testInfo.outputPath('dispatched-uri.txt');
  fs.mkdirSync(binDir, { recursive: true });

  const pgrepPath = path.join(binDir, 'pgrep');
  fs.writeFileSync(pgrepPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const xdgOpenPath = path.join(binDir, 'xdg-open');
  fs.writeFileSync(
    xdgOpenPath,
    `#!/bin/sh\nprintf '%s' "$1" > "${uriFile}.tmp" && /bin/mv "${uriFile}.tmp" "${uriFile}"\nexit 0\n`,
    { mode: 0o755 },
  );

  // Launch tco ai start asynchronously; it dispatches the URI and polls for the plugin's JSON answer.
  const child = spawn(process.execPath, [CLI, 'ai', 'start', taskId, '--json', '--vault', vaultDir], {
    cwd: tco.home,
    env: {
      PATH: binDir,
      HOME: tco.home,
      USERPROFILE: tco.home,
      TCO_VAULT_PATH: vaultDir,
      TZ: TCO_TZ,
    },
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  const finished = new Promise<number | null>(resolve => {
    child.once('close', code => resolve(code));
  });

  try {
    // Wait for stub xdg-open to record the URI, then hand it to the test Obsidian window.
    await expect.poll(() => (fs.existsSync(uriFile) ? fs.readFileSync(uriFile, 'utf8').trim() : ''), {
      timeout: 10_000,
    }).toMatch(/^obsidian:\/\/taskchute\?/);

    const dispatchedUri = fs.readFileSync(uriFile, 'utf8').trim();
    await deliverUriToObsidian(page, dispatchedUri);

    // Wait for tco to read the plugin's answer, delete it, and exit.
    const exitCode = await finished;
    expect(exitCode, `stdout=${stdout}\nstderr=${stderr}`).toBe(1);

    const parsed = JSON.parse(stdout) as {
      success: boolean;
      code: string;
      reason: string;
      requestId: string;
    };
    expect(parsed).toMatchObject({
      success: false,
      code: 'conflict',
      reason: 'unlicensed',
    });
    expect(parsed.requestId).toMatch(/^tco-req-/);

    // Verify tco consumed and deleted the plugin's response file.
    const answerPath = path.join(vaultDir, 'TaskChute', 'Log', 'ai-requests', `${parsed.requestId}.json`);
    expect(fs.existsSync(answerPath)).toBe(false);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
  }
});
