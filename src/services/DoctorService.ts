import { resolve } from 'node:path';
import { ConfigService, KEEP_BROKEN_TCORC, VAULT_NOT_CONFIGURED, vaultPathProblem, type VaultPathSource } from './ConfigService.js';
import type { VaultService } from './VaultService.js';
import { PlannedVaultService } from './PlannedVaultService.js';
import { PLANNED_DEVICE_ID, WritePlan, displayPlannedPath } from '../utils/writePlan.js';
import { PLUGIN_DIR, SETTINGS_PATH, SettingsService } from './SettingsService.js';
import { PathService } from './PathService.js';
import { RunningTaskService } from './RunningTaskService.js';
import { DayStateService } from './DayStateService.js';
import { ExecutionLogService } from './ExecutionLogService.js';
import { DATE_KEYS, errorMessage, fileStatus, firstPaths, jsonObjectProblem, pluginVersion, scanTaskNotes, type FileStatus } from './doctorProbes.js';
import { checkAiNotes, checkAiSettingAndLogs } from './doctorAiChecks.js';
import { checkGoals } from './doctorGoalCheck.js';
import { checkSkillVersion } from './doctorSkillCheck.js';
import { getMonthKeyFromDate } from '../utils/date.js';
import { isReadonlyEnv } from '../utils/writeGuard.js';

/** Every check, in the order doctor reports them. */
export const DOCTOR_CHECKS = [
  'vault-exists',
  'obsidian-vault',
  'paths-inside-vault',
  'plugin-installed',
  'plugin-settings',
  'task-folder',
  'frontmatter-dates',
  'log-writable',
  'running-task-json',
  'state-json',
  'tasks-json',
  'device-id',
  'inbox',
  'readonly',
  'ai-setting',
  'ai-logs',
  'ai-tasks',
  'ai-prompt-markers',
  'ai-host',
  'goals',
  'skill-version',
] as const;

export type DoctorCheckId = typeof DOCTOR_CHECKS[number];

export interface DoctorCheck {
  id: DoctorCheckId;
  ok: boolean;
  message: string;
}

/** The checks without which no command can run: exit 1. */
export const FATAL_CHECKS: ReadonlySet<DoctorCheckId> = new Set(['vault-exists', 'obsidian-vault', 'paths-inside-vault']);

export interface DoctorReport {
  vault: { path: string | null; source: VaultPathSource | null; configPath: string };
  plugin: {
    installed: boolean;
    version: string | null;
    locationMode: string;
    specifiedFolder: string | null;
    taskFolder: FileStatus;
    logDataPath: FileStatus;
  } | null;
  device: {
    deviceId: string | null;
    inbox: { path: string; exists: boolean; monthFile: string; lines: number } | null;
  };
  log: {
    month: string;
    stateJson: FileStatus;
    tasksJson: FileStatus;
    runningTaskJson: FileStatus;
    runningRecords: number | null;
    processedCursor: number | null;
    unfoldedLines: number | null;
  } | null;
  checks: DoctorCheck[];
  tco: { version: string; node: string; readonly: boolean };
}

/**
 * What tco would read and write, found by reading only: the vault and where
 * its path came from, the plugin's folders, this device's inbox and the
 * month's log files, each with a check. It never writes, and never issues a
 * device id.
 */
export async function diagnose(options: DiagnoseOptions): Promise<DoctorReport> {
  const report = await inspect(options);
  report.checks.sort((a, b) => DOCTOR_CHECKS.indexOf(a.id) - DOCTOR_CHECKS.indexOf(b.id));
  return report;
}

interface DiagnoseOptions {
  vault?: string;
  skillFile?: string;
  version: string;
  /** The value of TCO_READONLY, as utils/writeGuard.ts reads it. */
  readonlyEnv: string | undefined;
  now: Date;
}

async function inspect(options: DiagnoseOptions): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  const check = (id: DoctorCheckId, ok: boolean, message: string): void => {
    checks.push({ id, ok, message });
  };

  await checkSkillVersion({ skillFile: options.skillFile, version: options.version, check });

  const configService = new ConfigService();

  const found = await configService.findVaultPath(options.vault);
  const vaultPath = found ? resolve(found.path) : null;

  let deviceId: string | null = null;
  let configError: string | null = null;
  try {
    deviceId = await configService.loadDeviceId();
    check('device-id', true, deviceId
      ? `deviceId ${deviceId}`
      : `No deviceId in ${configService.configPath} yet; the first start/stop/comment/reset creates one`);
  } catch (err) {
    configError = errorMessage(err);
    check('device-id', false, `${configError} ${KEEP_BROKEN_TCORC}`);
  }
  const readonlyValue = options.readonlyEnv;
  const readonly = isReadonlyEnv({ TCO_READONLY: readonlyValue });
  check('readonly', true, readonly
    ? `TCO_READONLY=${readonlyValue}: write commands are refused`
    : `TCO_READONLY is ${readonlyValue === undefined ? 'not set' : `"${readonlyValue}"`}: write commands write`);

  const report: DoctorReport = {
    vault: { path: vaultPath, source: found?.source ?? null, configPath: configService.configPath },
    plugin: null,
    device: { deviceId, inbox: null },
    log: null,
    checks,
    tco: { version: options.version, node: process.version, readonly },
  };

  if (!vaultPath) {
    // tco init would rewrite a broken ~/.tcorc without its deviceId; point at the file instead.
    check('vault-exists', false, configError
      ? `${configError} It may hold your deviceId: fix it rather than running tco init, or pass --vault.`
      : VAULT_NOT_CONFIGURED);
    return report;
  }
  const problem = vaultPathProblem(vaultPath);
  if (problem?.kind === 'missing') {
    check('vault-exists', false, problem.message);
    return report;
  }
  check('vault-exists', true, `${vaultPath} (from ${found!.source})`);
  if (problem) {
    check('obsidian-vault', false, problem.message);
    return report;
  }
  check('obsidian-vault', true, '.obsidian found');

  // Doctor never writes; on the planned vault a read path that starts writing records instead of writing.
  const vault: VaultService = new PlannedVaultService(vaultPath, new WritePlan(false));
  const outsideVault = (err: unknown): DoctorReport => {
    check('paths-inside-vault', false, `${errorMessage(err)}; every tco command refuses this vault`);
    return report;
  };
  const settingsService = new SettingsService(vault);
  let settings: Awaited<ReturnType<SettingsService['loadSettings']>>;
  let installed: boolean;
  let settingsFileExists: boolean;
  try {
    settings = await settingsService.loadSettings();
    installed = vault.fileExists(PLUGIN_DIR);
    settingsFileExists = vault.fileExists(SETTINGS_PATH);
  } catch (err) {
    return outsideVault(err);
  }
  const pathService = new PathService(settings, vault);
  const month = getMonthKeyFromDate(options.now);
  const runningTaskService = new RunningTaskService(vault, pathService);
  const dayStateService = new DayStateService(vault, pathService);
  const executionLogService = new ExecutionLogService(vault, pathService, { configPath: configService.configPath, loadDeviceId: async () => deviceId });

  let plugin: NonNullable<DoctorReport['plugin']>;
  let log: NonNullable<DoctorReport['log']>;
  try {
    const taskFolderPath = pathService.getTaskFolderPath();
    const logDataPath = pathService.getLogDataPath();
    plugin = {
      installed,
      version: await pluginVersion(vault),
      locationMode: settings.locationMode ?? 'vaultRoot',
      specifiedFolder: settings.specifiedFolder ?? null,
      taskFolder: fileStatus(vault, taskFolderPath),
      logDataPath: fileStatus(vault, logDataPath),
    };
    report.plugin = plugin;
    log = {
      month,
      stateJson: fileStatus(vault, dayStateService.getStatePath(month)),
      tasksJson: fileStatus(vault, executionLogService.getSnapshotPath(month)),
      runningTaskJson: fileStatus(vault, runningTaskService.dataPath),
      runningRecords: null,
      processedCursor: null,
      unfoldedLines: null,
    };
  } catch (err) {
    return outsideVault(err);
  }
  report.log = log;
  check('paths-inside-vault', true, 'The plugin settings, the task and log folders and the log files resolve inside the vault');
  check('plugin-installed', installed, installed
    ? `TaskChute plugin ${plugin.version ?? '(version unknown)'} at ${PLUGIN_DIR}`
    : `TaskChute plugin not found at ${PLUGIN_DIR}; tco uses the default folders`);
  const defaults = `tco uses the default folders (${plugin.taskFolder.path}, ${plugin.logDataPath.path})`;
  const settingsProblem = settingsFileExists ? await jsonObjectProblem(vault, SETTINGS_PATH) : null;
  check('plugin-settings', settingsProblem === null, settingsProblem
    ? `${settingsProblem}; ${defaults}, which may not be the plugin's`
    : settingsFileExists ? `${SETTINGS_PATH} parses` : `No ${SETTINGS_PATH}; ${defaults}`);

  const { taskFolder, logDataPath } = plugin;
  const taskFolderWritable = await vault.canWrite(`${taskFolder.path}/.tco-probe.md`);
  check('task-folder', taskFolderWritable, !taskFolderWritable
    ? `${taskFolder.path} is not writable; tco add and the like fail`
    : taskFolder.exists ? `${taskFolder.path} found` : `${taskFolder.path} does not exist yet; tco add creates it`);
  if (taskFolder.exists) {
    try {
      const scan = await scanTaskNotes(vault, taskFolder.path);
      const broken = scan.dateTimes;
      check('frontmatter-dates', broken.length === 0, broken.length === 0
        ? `No note has ${DATE_KEYS.join('/')} as a date-time`
        : `${broken.length} note(s) have ${DATE_KEYS.join('/')} as a date-time (YYYY-MM-DDT... or with a time), not YYYY-MM-DD: ${firstPaths(broken)}`);
      checkAiNotes(scan.ai, check);
    } catch (err) {
      check('frontmatter-dates', false, `Cannot list the notes in ${taskFolder.path}: ${errorMessage(err)}`);
    }
  }
  const unwritable: string[] = [];
  for (const file of [log.runningTaskJson, log.stateJson]) {
    if (!(await vault.canWrite(file.path))) unwritable.push(file.path);
  }
  {
    const inboxFile = executionLogService.getDeltaPath(deviceId ?? PLANNED_DEVICE_ID, month);
    try {
      if (!(await vault.canAppend(inboxFile))) unwritable.push(displayPlannedPath(inboxFile));
    } catch (err) {
      // An inbox that resolves outside the vault. With a deviceId the inbox check below reports it.
      if (!deviceId) check('inbox', false, errorMessage(err));
    }
  }
  check('log-writable', unwritable.length === 0, unwritable.length === 0
    ? `${logDataPath.path} is writable${logDataPath.exists ? '' : ' (tco creates it on the first write)'}`
    : `Cannot write ${unwritable.join(', ')}`);

  const { runningTaskJson, stateJson, tasksJson } = log;
  try {
    log.runningRecords = (await runningTaskService.listAll()).length;
    check('running-task-json', true, runningTaskJson.exists
      ? `${runningTaskJson.path}: ${log.runningRecords} running`
      : `${runningTaskJson.path} not present (no timer running)`);
  } catch (err) {
    check('running-task-json', false, errorMessage(err));
  }

  try {
    const stateStatus = await dayStateService.inspectMonth(month);
    check('state-json', true, stateStatus === 'present' ? `${stateJson.path} parses` : `${stateJson.path} not present yet`);
  } catch (err) {
    check('state-json', false, errorMessage(err));
  }
  const tasksProblem = tasksJson.exists ? await jsonObjectProblem(vault, tasksJson.path) : null;
  check('tasks-json', tasksProblem === null, tasksProblem ?? (tasksJson.exists ? `${tasksJson.path} parses` : `${tasksJson.path} not present yet`));

  if (deviceId) {
    try {
      const inbox = await executionLogService.inboxStatus(deviceId, month);
      report.device.inbox = {
        path: inbox.folder,
        exists: vault.fileExists(inbox.folder),
        monthFile: inbox.path,
        lines: inbox.lines,
      };
      log.processedCursor = inbox.processedCursor;
      log.unfoldedLines = inbox.unfoldedLines;
      check('inbox', true, `${inbox.path}: ${inbox.lines} lines, ${inbox.unfoldedLines} not folded by the plugin yet`);
    } catch (err) {
      check('inbox', false, errorMessage(err));
    }
  }

  await checkAiSettingAndLogs(vault, pathService, check);
  await checkGoals(vault, pathService, settingsService, check);

  return report;
}
