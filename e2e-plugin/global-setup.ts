import { execFileSync } from 'node:child_process';
import { ensureObsidian } from './obsidian/install';
import { assertLocalRunAllowed } from './obsidian/launch-plan';
import { ensureSharedLibraries } from './obsidian/libs';
import { REPO_ROOT } from './obsidian/paths';
import { ensurePluginRelease } from './obsidian/plugin-release';

/**
 * Runs once before the suite. Values handed to the tests travel through
 * process.env, which Playwright's workers inherit.
 */
export default async function globalSetup(): Promise<void> {
  // Stop before anything is built or downloaded on a Mac or Windows box someone
  // is using; each launch checks again (planLaunch).
  assertLocalRunAllowed(process.platform, process.env);
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new Error(
      'Obsidian needs a display. Run under WSLg or a desktop session, or wrap the command in `xvfb-run -a`.',
    );
  }

  // The tests drive the tco the source says now, not whatever dist/ was last built.
  execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'inherit' });

  process.env.PLUGIN_E2E_PLUGIN_DIR = await ensurePluginRelease();
  const executable = await ensureObsidian();
  process.env.PLUGIN_E2E_OBSIDIAN = executable;
  process.env.PLUGIN_E2E_LD_LIBRARY_PATH = ensureSharedLibraries(executable);
}
