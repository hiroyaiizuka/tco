import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { DoctorCheckId } from './DoctorService.js';
import { SETTINGS_PATH } from './SettingsService.js';
import { aiLogsInventory } from './AiRunLogService.js';
import { AI_TASK_HOSTS } from '../utils/aiTaskNote.js';
import { errorMessage, firstPaths, type TaskNoteScan } from './doctorProbes.js';
import { isObject } from '../utils/object.js';

// tco doctor's AI checks. They read only: tco never runs an AI task, and never reads or judges the plugin's license.

type Check = (id: DoctorCheckId, ok: boolean, message: string) => void;

/** `aiTaskEnabled` in the plugin's data.json, in words. */
async function aiTaskEnabled(vault: VaultService): Promise<string> {
  if (!vault.fileExists(SETTINGS_PATH)) return `not set (no ${SETTINGS_PATH}; the plugin's default is off)`;
  let text: string;
  try {
    text = await vault.readFile(SETTINGS_PATH);
  } catch (err) {
    return `unknown (cannot read ${SETTINGS_PATH}: ${errorMessage(err)})`;
  }
  let settings: unknown;
  try {
    settings = JSON.parse(text);
  } catch {
    return `unknown (${SETTINGS_PATH} does not parse; see plugin-settings)`;
  }
  if (!isObject(settings) || typeof settings.aiTaskEnabled !== 'boolean') return `not set in ${SETTINGS_PATH} (the plugin's default is off)`;
  return `${settings.aiTaskEnabled ? 'on' : 'off'} in ${SETTINGS_PATH}`;
}

/** ai-setting and ai-logs: information only, except a log folder that cannot be listed. */
export async function checkAiSettingAndLogs(vault: VaultService, pathService: PathService, check: Check): Promise<void> {
  check('ai-setting', true,
    `aiTaskEnabled is ${await aiTaskEnabled(vault)}. AI tasks run only in the plugin, with its Pro AI setting on; tco never starts them`);
  try {
    const logs = await aiLogsInventory(vault, pathService.getAiLogsPath());
    check('ai-logs', true, logs.exists
      ? `${logs.path}: ${logs.months} month folder(s), ${logs.notes} run note(s)`
      : `${logs.path} not present (the plugin creates it on the first AI run)`);
  } catch (err) {
    check('ai-logs', false, `Cannot list ${pathService.getAiLogsPath()}: ${errorMessage(err)}`);
  }
}

/** ai-tasks, ai-prompt-markers and ai-host, from one scan of the task folder. */
export function checkAiNotes(ai: TaskNoteScan['ai'], check: Check): void {
  check('ai-tasks', true, `${ai.tasks} AI task note(s): ${ai.linked} linked to a task by obsidian_sync, ` +
  `${ai.scheduled} with a scheduled_time and no link (the plugin's automatic run may start these)`);
  const { brokenMarkers, unknownHost } = ai;
  check('ai-prompt-markers', brokenMarkers.length === 0, brokenMarkers.length === 0
    ? 'No AI task note has incomplete prompt markers'
    : `${brokenMarkers.length} AI task note(s) have a prompt start marker with no end marker after it, ` +
      `or an end marker with no start marker before it; the plugin refuses to edit their prompt: ${firstPaths(brokenMarkers)}`);
  check('ai-host', true, unknownHost.length === 0
    ? `No AI task note lacks a known ai_task_host (${AI_TASK_HOSTS.join(', ')})`
    : `${unknownHost.length} AI task note(s) have no ai_task_host or one other than ${AI_TASK_HOSTS.join('/')}; ` +
      `the plugin runs them with claude: ${firstPaths(unknownHost)}`);
}
