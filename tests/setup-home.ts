import os from 'node:os';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Keep every unit test away from the real ~/.tcorc (its vaultPath points at a
 * real vault). Jest gives each test file its own copy of process.env, which
 * os.homedir() never reads, so setting process.env.HOME alone still lands on
 * the real home. Here HOME starts at a throwaway folder and os.homedir()
 * follows whatever a test sets process.env.HOME to.
 */
const realHome = os.homedir();
process.env.HOME = mkdtempSync(join(os.tmpdir(), 'tco-test-home-'));
process.env.USERPROFILE = process.env.HOME;
delete process.env.TCO_TASK_ID;
delete process.env.TCO_RUN_ID;
delete process.env.TCO_BOT_ID;
os.homedir = (): string => {
  const home = process.env.HOME;
  if (!home || home === realHome) {
    throw new Error('A test reached the real home folder. Point process.env.HOME at a temp folder.');
  }
  return home;
};
