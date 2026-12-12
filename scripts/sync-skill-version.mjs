import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION_RE = /^\d[0-9A-Za-z._+-]*$/;
const MARKER_LINE_RE = /^<!-- tco-skill \d[0-9A-Za-z._+-]* -->(?=\r?$)/gm;
const TARGET_FILES = ['skills/SKILL.md', 'README.md'];

/** Replace standalone `<!-- tco-skill <version> -->` marker line(s) with `version`. */
export function replaceSkillMarkerVersion(content, version) {
  if (typeof version !== 'string' || !VERSION_RE.test(version)) {
    throw new Error(`Invalid package version: ${String(version)}`);
  }
  let count = 0;
  const updated = content.replace(MARKER_LINE_RE, () => {
    count += 1;
    return `<!-- tco-skill ${version} -->`;
  });
  if (count === 0) {
    throw new Error('No standalone `<!-- tco-skill <version> -->` marker line found.');
  }
  return updated;
}

/** Synchronize `skills/SKILL.md` and `README.md` markers to `package.json`'s version. */
export function syncSkillVersion(rootDir) {
  const pkgPath = join(rootDir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
  const version = pkg?.version;
  for (const relPath of TARGET_FILES) {
    const filePath = join(rootDir, relPath);
    const before = readFileSync(filePath, 'utf-8');
    let after;
    try {
      after = replaceSkillMarkerVersion(before, version);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`${relPath}: ${reason}`);
    }
    if (after !== before) {
      writeFileSync(filePath, after, 'utf-8');
    }
  }
  return version;
}

function isMainModule() {
  if (process.argv[1] === undefined) return false;
  try {
    const argvPath = realpathSync(process.argv[1]);
    const selfPath = realpathSync(fileURLToPath(import.meta.url));
    return process.platform === 'win32'
      ? argvPath.toLowerCase() === selfPath.toLowerCase()
      : argvPath === selfPath;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const rootDir = process.argv[2] ? resolve(process.argv[2]) : resolve(dirname(fileURLToPath(import.meta.url)), '..');
  syncSkillVersion(rootDir);
}
