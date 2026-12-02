import { defineConfig } from '@playwright/test';
import { TCO_TZ } from '../e2e/tco';

// tco runs in this zone (e2e/tco.ts); Obsidian inherits TZ (launch-plan.ts), so
// both call the same day "today" whatever zone the runner is in.
process.env.TZ = TCO_TZ;

export default defineConfig({
  testDir: './specs',
  outputDir: '../e2e-results/plugin/output',
  globalSetup: './global-setup.ts',
  // Each test starts its own Obsidian; running them side by side just
  // competes for the display and the GPU process.
  workers: 1,
  fullyParallel: false,
  // A cold start is a few seconds; the first run also downloads Obsidian and
  // the plugin inside globalSetup, which has no timeout of its own.
  timeout: 90_000,
  // The plugin reloads its board 500 ms after a state-file change (debounced),
  // so whatever tco wrote must be on screen well within this.
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  reporter: [
    ['list'],
    ['html', { outputFolder: '../e2e-results/plugin/report', open: 'never' }],
  ],
});
