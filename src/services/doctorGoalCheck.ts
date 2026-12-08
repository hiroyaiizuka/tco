import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { SettingsService } from './SettingsService.js';
import type { DoctorCheckId } from './DoctorService.js';
import { FrontmatterService } from './FrontmatterService.js';
import { GoalService, type GoalWarningCode } from './GoalService.js';
import { SETTINGS_PATH } from './SettingsService.js';
import { errorMessage, firstPaths } from './doctorProbes.js';

type Check = (id: DoctorCheckId, ok: boolean, message: string) => void;

const PARENT_WARNING_CODES: ReadonlySet<GoalWarningCode> = new Set([
  'parent-not-found',
  'parent-outside-goals-folder',
  'parent-self',
  'parent-cycle',
]);

/**
 * `tco doctor`'s `goals` check: reports whether goalFeatureEnabled is on/off,
 * whether goalsFolder is configured and exists, how many goal notes exist,
 * and how many have missing/invalid/cyclic parent_goal links. Reads only.
 */
export async function checkGoals(
  vault: VaultService,
  pathService: PathService,
  settingsService: SettingsService,
  check: Check,
): Promise<void> {
  const goalService = new GoalService(vault, pathService, new FrontmatterService(vault), settingsService);
  const goalsFolder = goalService.getGoalsFolder();

  if (!goalService.isEnabled()) {
    if (!goalsFolder) {
      check('goals', true, 'goalFeatureEnabled is off; goalsFolder is not set');
      return;
    }
    try {
      const exists = vault.getFolderState(goalsFolder).exists;
      check('goals', true, `goalFeatureEnabled is off; goalsFolder "${goalsFolder}" (${exists ? 'found' : 'missing'})`);
    } catch (err) {
      check('goals', false, `goalFeatureEnabled is off; invalid goalsFolder "${goalsFolder}": ${errorMessage(err)}`);
    }
    return;
  }

  if (!goalsFolder) {
    check('goals', false, `goalFeatureEnabled is on, but goalsFolder is not set in ${SETTINGS_PATH}`);
    return;
  }

  try {
    const exists = vault.getFolderState(goalsFolder).exists;
    if (!exists) {
      check('goals', true, `goalFeatureEnabled is on; ${goalsFolder} does not exist yet (0 goal(s), 0 missing/invalid parent(s))`);
      return;
    }
    const loaded = await goalService.loadGoalNotes();
    const broken = loaded.warnings.filter(w => PARENT_WARNING_CODES.has(w.code));
    if (broken.length === 0) {
      check('goals', true,
        `goalFeatureEnabled is on; ${goalsFolder} found: ${loaded.goals.length} goal(s), 0 missing/invalid parent(s)`);
    } else {
      const brokenPaths = [...new Set(broken.map(w => w.path))];
      check('goals', false,
        `goalFeatureEnabled is on; ${goalsFolder} found: ${loaded.goals.length} goal(s), ` +
        `${broken.length} missing/invalid parent(s): ${firstPaths(brokenPaths)}`);
    }
  } catch (err) {
    check('goals', false, `Cannot read goals in "${goalsFolder}": ${errorMessage(err)}`);
  }
}
