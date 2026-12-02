import { resolve } from 'node:path';
import { ConfigService, VAULT_NOT_CONFIGURED, vaultPathProblem, type VaultPathSource } from './ConfigService.js';
import { VaultService } from './VaultService.js';
import { PLUGIN_DIR, SettingsService } from './SettingsService.js';
import { PathService } from './PathService.js';
import { RunningTaskService } from './RunningTaskService.js';
import { DayStateService } from './DayStateService.js';
import { ExecutionLogService, isObject } from './ExecutionLogService.js';
import { getMonthKeyFromDate } from '../utils/date.js';

/** Every check, in the order doctor reports them. */
export const DOCTOR_CHECKS = [
  'vault-exists',
  'obsidian-vault',
  'paths-inside-vault',
  'plugin-installed',
  'task-folder',
  'log-writable',
  'running-task-json',
  'state-json',
  'tasks-json',
  'device-id',
  'inbox',
  'readonly',
] as const;

export type DoctorCheckId = typeof DOCTOR_CHECKS[number];

export interface DoctorCheck {
  id: DoctorCheckId;
  ok: boolean;
  message: string;
}

/** The checks without which no command can run: exit 1. */
export const FATAL_CHECKS: ReadonlySet<DoctorCheckId> = new Set(['vault-exists', 'obsidian-vault', 'paths-inside-vault']);

export interface FileStatus {
  path: string;
  exists: boolean;
}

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

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function fileStatus(vault: VaultService, path: string): FileStatus {
  return { path, exists: vault.fileExists(path) };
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
  version: string;
  readonly: boolean;
  now: Date;
}

async function inspect(options: DiagnoseOptions): Promise<DoctorReport> {
  const configService = new ConfigService();
  const checks: DoctorCheck[] = [];
  const check = (id: DoctorCheckId, ok: boolean, message: string): void => {
    checks.push({ id, ok, message });
  };

  const found = await configService.findVaultPath(options.vault);
  const vaultPath = found ? resolve(found.path) : null;

  let deviceId: string | null = null;
  try {
    deviceId = await configService.loadDeviceId();
    check('device-id', true, deviceId
      ? `deviceId ${deviceId}`
      : `No deviceId in ${configService.configPath} yet; the first start/stop/comment/reset creates one`);
  } catch (err) {
    check('device-id', false, errorMessage(err));
  }
  check('readonly', true, options.readonly ? 'TCO_READONLY=1: write commands are refused' : 'TCO_READONLY is not set: write commands write');

  const report: DoctorReport = {
    vault: { path: vaultPath, source: found?.source ?? null, configPath: configService.configPath },
    plugin: null,
    device: { deviceId, inbox: null },
    log: null,
    checks,
    tco: { version: options.version, node: process.version, readonly: options.readonly },
  };

  if (!vaultPath) {
    check('vault-exists', false, VAULT_NOT_CONFIGURED);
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

  const vault = new VaultService(vaultPath);
  const outsideVault = (err: unknown): DoctorReport => {
    check('paths-inside-vault', false, `${errorMessage(err)}; every tco command refuses this vault`);
    return report;
  };
  let settings: Awaited<ReturnType<SettingsService['loadSettings']>>;
  let installed: boolean;
  try {
    settings = await new SettingsService(vault).loadSettings();
    installed = vault.fileExists(PLUGIN_DIR);
  } catch (err) {
    return outsideVault(err);
  }
  const pathService = new PathService(settings);
  let version: string | null = null;
  try {
    const manifest: unknown = JSON.parse(await vault.readFile(`${PLUGIN_DIR}/manifest.json`));
    const raw = (manifest as Record<string, unknown> | null)?.version;
    version = typeof raw === 'string' ? raw : null;
  } catch {
    version = null;
  }

  const plugin: NonNullable<DoctorReport['plugin']> = {
    installed,
    version,
    locationMode: settings.locationMode ?? 'vaultRoot',
    specifiedFolder: settings.specifiedFolder ?? null,
    taskFolder: { path: pathService.getTaskFolderPath(), exists: false },
    logDataPath: { path: pathService.getLogDataPath(), exists: false },
  };
  report.plugin = plugin;
  try {
    plugin.taskFolder = fileStatus(vault, plugin.taskFolder.path);
    plugin.logDataPath = fileStatus(vault, plugin.logDataPath.path);
  } catch (err) {
    return outsideVault(err);
  }
  check('paths-inside-vault', true, 'The plugin settings and the task and log folders resolve inside the vault');
  check('plugin-installed', installed, installed
    ? `TaskChute plugin ${version ?? '(version unknown)'} at ${PLUGIN_DIR}`
    : `TaskChute plugin not found at ${PLUGIN_DIR}; tco uses the default folders`);

  const { taskFolder, logDataPath } = plugin;
  check('task-folder', taskFolder.exists, taskFolder.exists
    ? `${taskFolder.path} found`
    : `${taskFolder.path} does not exist; tco list shows no tasks`);
  const runningTaskService = new RunningTaskService(vault, pathService);
  const writable = await vault.canWrite(runningTaskService.dataPath);
  check('log-writable', writable, writable
    ? `${logDataPath.path} is writable${logDataPath.exists ? '' : ' (tco creates it on the first write)'}`
    : `${logDataPath.path} is not writable (${runningTaskService.dataPath} cannot be written)`);

  const month = getMonthKeyFromDate(options.now);
  const executionLogService = new ExecutionLogService(vault, pathService, async () => deviceId);
  const runningTaskJson = fileStatus(vault, runningTaskService.dataPath);
  const stateJson = fileStatus(vault, new DayStateService(vault, pathService).getStatePath(month));
  const tasksJson = fileStatus(vault, executionLogService.getSnapshotPath(month));
  const log: NonNullable<DoctorReport['log']> = {
    month,
    stateJson,
    tasksJson,
    runningTaskJson,
    runningRecords: null,
    processedCursor: null,
    unfoldedLines: null,
  };
  report.log = log;

  try {
    log.runningRecords = (await runningTaskService.listAll()).length;
    check('running-task-json', true, runningTaskJson.exists
      ? `${runningTaskJson.path}: ${log.runningRecords} running`
      : `${runningTaskJson.path} not present (no timer running)`);
  } catch (err) {
    check('running-task-json', false, errorMessage(err));
  }

  for (const [id, file] of [['state-json', stateJson], ['tasks-json', tasksJson]] as const) {
    try {
      if (file.exists && !isObject(JSON.parse(await vault.readFile(file.path)))) throw new Error('not a JSON object');
      check(id, true, file.exists ? `${file.path} parses` : `${file.path} not present yet`);
    } catch (err) {
      check(id, false, `Failed to parse ${file.path}: ${errorMessage(err)}`);
    }
  }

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

  return report;
}
