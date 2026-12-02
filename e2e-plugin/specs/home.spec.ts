import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '../fixtures';
import { PLUGIN_ID } from '../obsidian/paths';

test('loads the TaskChute release outside restricted mode', async ({ obsidian }) => {
  const state = await obsidian.page.evaluate(id => ({
    communityPluginsEnabled: window.app.plugins.isEnabled(),
    loaded: id in window.app.plugins.plugins,
  }), PLUGIN_ID);

  expect(state).toEqual({ communityPluginsEnabled: true, loaded: true });
  // The "Do you trust the author of this vault?" prompt must not be up.
  await expect(obsidian.page.locator('.modal-container')).toHaveCount(0);
});

// Obsidian creates ~/.obsidian-cli.sock in its home on start and deletes it on
// quit. Run with the real home, that cut the owner's Obsidian off from its CLI (2026-11-29).
test('runs Obsidian on a home folder of its own, not the runner\'s', async ({ obsidian, home }) => {
  const seen = await obsidian.page.evaluate(() => {
    const nodeRequire = (window as unknown as { require: (id: string) => { homedir(): string } }).require;
    return { env: process.env.HOME, homedir: nodeRequire('os').homedir() };
  });

  const ownHome = fs.realpathSync(home);
  expect(seen).toEqual({ env: ownHome, homedir: ownHome });
  expect(ownHome).not.toBe(fs.realpathSync(os.homedir()));
  expect(ownHome.startsWith(fs.realpathSync(os.tmpdir()))).toBe(true);

  // Whether the pinned Obsidian opens the CLI socket with no CLI configured is
  // not known, so report it rather than assert it.
  const ownSocket = path.join(ownHome, '.obsidian-cli.sock');
  test.info().annotations.push({ type: 'own-home CLI socket', description: String(fs.existsSync(ownSocket)) });
  // A CI runner has no Obsidian of its own, so a socket in its real home can
  // only come from the test Obsidian.
  if (process.env.CI) {
    expect(fs.existsSync(path.join(os.homedir(), '.obsidian-cli.sock')), 'socket in the runner\'s real home').toBe(false);
  }
});
