import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import os from 'node:os';
import { join, resolve } from 'node:path';
import type { DoctorCheckId } from './DoctorService.js';
import { errorMessage } from './doctorProbes.js';
import { checkQuery } from '../utils/security.js';
import { nodeErrnoOf } from '../utils/tcoError.js';
import { MAX_TEXT_INPUT_BYTES } from '../utils/textInput.js';

type Check = (id: DoctorCheckId, ok: boolean, message: string) => void;

export interface SkillMarker {
  name: string | null;
  version: string;
}

/**
 * Matches standalone HTML comment markers:
 * - `<!-- tco-skill <version> -->` (skills/SKILL.md)
 * - `<!-- tco-skill <name> <version> -->` (`tco skills get <name>`)
 * Requires the version to start with a digit so a broken marker like
 * `<!-- tco-skill tco -->` is not misread as version "tco".
 */
const SKILL_MARKER_LINE_RE = /^\s*<!--\s*tco-skill(?:\s+([a-z][a-z0-9_-]*))?\s+(\d[0-9A-Za-z._+-]*)\s*-->\s*$/gm;

/**
 * Resolve the user's home directory safely.
 * Calls `os.homedir()` first so `tests/setup-home.ts`'s real-home guard can fire
 * before consulting `HOME` / `USERPROFILE`. Never catches `os.homedir()` errors.
 */
export function resolveHomeDir(): string {
  const osHome = os.homedir();
  return process.env.HOME?.trim() || process.env.USERPROFILE?.trim() || osHome;
}

/** Validate and resolve `--skill-file <path>`, expanding a leading `~` via `resolveHomeDir()`. */
export function resolveSkillFilePath(skillFile: string): string {
  checkQuery('--skill-file', skillFile);
  if (skillFile === '~') return resolve(resolveHomeDir());
  if (skillFile.startsWith('~/') || skillFile.startsWith('~\\')) {
    return resolve(join(resolveHomeDir(), skillFile.slice(2)));
  }
  return resolve(skillFile);
}

/** Default skill guide paths checked when `--skill-file` is omitted. */
export function defaultSkillFilePaths(): string[] {
  const home = resolveHomeDir();
  return [
    join(home, '.claude', 'skills', 'tco', 'SKILL.md'),
    join(home, '.agents', 'skills', 'tco', 'SKILL.md'),
  ];
}

/** Extract all standalone `<!-- tco-skill ... -->` version markers from text. */
export function extractSkillMarkers(content: string): SkillMarker[] {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const markers: SkillMarker[] = [];
  for (const match of normalized.matchAll(SKILL_MARKER_LINE_RE)) {
    markers.push({ name: match[1] ?? null, version: match[2] });
  }
  return markers;
}

type ReadSkillResult = { kind: 'ok'; content: string } |
  { kind: 'missing' } |
  { kind: 'error'; reason: string };

/** Read a regular UTF-8 text file up to MAX_TEXT_INPUT_BYTES without blocking on FIFOs. */
async function readSkillFile(filePath: string): Promise<ReadSkillResult> {
  let handle;
  try {
    handle = await open(filePath, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (err) {
    if (nodeErrnoOf(err) === 'ENOENT') return { kind: 'missing' };
    return { kind: 'error', reason: errorMessage(err) };
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { kind: 'error', reason: 'not a regular file' };
    const buffer = Buffer.allocUnsafe(MAX_TEXT_INPUT_BYTES + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
      if (length > MAX_TEXT_INPUT_BYTES) {
        return { kind: 'error', reason: `larger than ${MAX_TEXT_INPUT_BYTES} bytes` };
      }
    }
    try {
      const content = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
      return { kind: 'ok', content };
    } catch {
      return { kind: 'error', reason: 'not UTF-8 text' };
    }
  } catch (err) {
    return { kind: 'error', reason: errorMessage(err) };
  } finally {
    await handle.close();
  }
}

interface FileCheckResult {
  path: string;
  ok: boolean;
  message: string;
}

function evaluateMarkers(filePath: string, content: string, currentVersion: string): FileCheckResult {
  const markers = extractSkillMarkers(content);
  if (markers.length === 0) {
    return {
      path: filePath,
      ok: false,
      message: `${filePath} has no \`<!-- tco-skill ... -->\` version marker. Refresh with \`tco skills get tco\`.`,
    };
  }
  const mismatched = markers.filter(m => m.version !== currentVersion);
  if (mismatched.length > 0) {
    const found = [...new Set(mismatched.map(m => (m.name ? `${m.name} ${m.version}` : m.version)))].join(', ');
    return {
      path: filePath,
      ok: false,
      message: `${filePath} is out of sync with tco ${currentVersion} (found ${found}). Refresh with \`tco skills get tco\`.`,
    };
  }
  return {
    path: filePath,
    ok: true,
    message: `${filePath} matches tco ${currentVersion}`,
  };
}

export interface CheckSkillVersionOptions {
  skillFile?: string;
  version: string;
  check: Check;
}

/**
 * `tco doctor`'s `skill-version` check: reads the explicit `--skill-file` (or any
 * existing standard skill guide under HOME) and verifies its `<!-- tco-skill ... -->`
 * version marker(s) match the running `tco` version. Reads only.
 */
export async function checkSkillVersion(options: CheckSkillVersionOptions): Promise<void> {
  const { skillFile, version, check } = options;

  if (skillFile !== undefined) {
    const filePath = resolveSkillFilePath(skillFile);
    const read = await readSkillFile(filePath);
    if (read.kind === 'missing') {
      check('skill-version', false, `${filePath} not found. Run \`tco skills get tco\` to print the current guide.`);
      return;
    }
    if (read.kind === 'error') {
      check('skill-version', false, `Cannot read ${filePath}: ${read.reason}. Run \`tco skills get tco\` to print the current guide.`);
      return;
    }
    const evaluated = evaluateMarkers(filePath, read.content, version);
    check('skill-version', evaluated.ok, evaluated.message);
    return;
  }

  const results: FileCheckResult[] = [];
  for (const filePath of defaultSkillFilePaths()) {
    const read = await readSkillFile(filePath);
    if (read.kind === 'missing') continue;
    if (read.kind === 'error') {
      results.push({
        path: filePath,
        ok: false,
        message: `Cannot read ${filePath}: ${read.reason}. Run \`tco skills get tco\` to print the current guide.`,
      });
      continue;
    }
    results.push(evaluateMarkers(filePath, read.content, version));
  }

  if (results.length === 0) return;
  if (results.length === 1) {
    check('skill-version', results[0].ok, results[0].message);
    return;
  }
  const failures = results.filter(r => !r.ok);
  if (failures.length === 0) {
    check('skill-version', true, `${results.map(r => r.path).join(', ')} match tco ${version}`);
    return;
  }
  check('skill-version', false, failures.map(r => r.message).join('; '));
}
