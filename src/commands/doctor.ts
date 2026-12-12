import { diagnose, FATAL_CHECKS, type DoctorCheckId, type DoctorReport } from '../services/DoctorService.js';
import { resolveSkillFilePath } from '../services/doctorSkillCheck.js';
import { formatOutput } from '../utils/output.js';
import { exitCli, failCommand, TcoError, type ErrorCode } from '../utils/tcoError.js';
import { TCO_VERSION } from '../utils/version.js';

const FATAL_ERROR_CODES: Partial<Record<DoctorCheckId, ErrorCode>> = {
  'vault-exists': 'not_found',
  'obsidian-vault': 'invalid_argument',
  'paths-inside-vault': 'invalid_argument',
};

interface DoctorOptions {
  json: boolean;
  vault?: string;
  skillFile?: string;
}

function formatDoctor(report: DoctorReport): string {
  const { vault, plugin, device, log, tco } = report;
  const lines = [
    `Vault:   ${vault.path ?? '(not configured)'}${vault.source ? ` (from ${vault.source})` : ''}`,
    `Config:  ${vault.configPath}`,
  ];
  if (plugin) {
    lines.push(`Plugin:  ${plugin.installed ? `TaskChute ${plugin.version ?? '(version unknown)'}` : 'not installed'}, ` +
      `locationMode ${plugin.locationMode}${plugin.specifiedFolder ? ` (${plugin.specifiedFolder})` : ''}`);
    lines.push(`Tasks:   ${plugin.taskFolder.path}${plugin.taskFolder.exists ? '' : ' (missing)'}`);
    lines.push(`Log:     ${plugin.logDataPath.path}${plugin.logDataPath.exists ? '' : ' (missing)'}`);
  }
  const inbox = device.inbox ? `, inbox ${device.inbox.lines} lines` : '';
  const unfolded = log?.unfoldedLines != null ? `, ${log.unfoldedLines} not folded` : '';
  lines.push(`Device:  ${device.deviceId ?? '(none yet)'}${inbox}${unfolded}`);
  if (log) {
    lines.push(`Month:   ${log.month}, running timers ${log.runningRecords ?? '?'}`);
  }
  lines.push(`tco:     ${tco.version} on node ${tco.node}${tco.readonly ? ', TCO_READONLY set (writes refused)' : ''}`);
  lines.push('');

  const checks = [...report.checks.filter(c => !c.ok), ...report.checks.filter(c => c.ok)];
  const width = Math.max(...checks.map(c => c.id.length));
  lines.push(`${'Status'.padEnd(6)}  ${'Check'.padEnd(width)}  Message`);
  for (const c of checks) {
    lines.push(`${(c.ok ? 'ok' : 'NG').padEnd(6)}  ${c.id.padEnd(width)}  ${c.message}`);
  }
  return lines.join('\n');
}

/** Show which vault tco would use, where it reads and writes, and what looks wrong. Writes nothing. */
export async function doctorCommand(options: DoctorOptions, now: Date = new Date()): Promise<void> {
  let resolvedSkillFile: string | undefined;
  if (options.skillFile !== undefined) {
    try {
      resolvedSkillFile = resolveSkillFilePath(options.skillFile);
    } catch (err) {
      if (err instanceof TcoError) {
        failCommand(err, { json: options.json });
        return;
      }
      throw err;
    }
  }
  const report = await diagnose({
    vault: options.vault,
    skillFile: resolvedSkillFile,
    version: TCO_VERSION,
    readonlyEnv: process.env.TCO_READONLY,
    now,
  });
  const fatal = report.checks.find(c => !c.ok && FATAL_CHECKS.has(c.id));
  if (options.json) {
    const code: ErrorCode = fatal ? (FATAL_ERROR_CODES[fatal.id] ?? 'internal_error') : 'internal_error';
    console.log(formatOutput(fatal ? { success: false, error: fatal.message, code, ...report } : { success: true, ...report }, true));
  } else {
    console.log(formatDoctor(report));
    if (fatal) console.error(`Error: ${fatal.message}`);
  }
  if (fatal) exitCli(1);
}
