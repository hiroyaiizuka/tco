import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PLUGIN_FILES, PLUGIN_RELEASE, pluginReleaseDir } from './paths';

const sha256 = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * Returns the folder holding main.js, manifest.json and styles.css of the
 * pinned plugin release, downloading them on first use. Each file must match
 * its pinned digest, so a re-uploaded asset fails the run instead of being tested.
 */
export async function ensurePluginRelease(): Promise<string> {
  const dir = pluginReleaseDir();
  fs.mkdirSync(dir, { recursive: true });
  for (const name of PLUGIN_FILES) {
    const file = path.join(dir, name);
    const expected = PLUGIN_RELEASE.sha256[name];
    if (fs.existsSync(file) && sha256(file) === expected) continue;

    const url = `https://github.com/${PLUGIN_RELEASE.repo}/releases/download/${PLUGIN_RELEASE.tag}/${name}`;
    console.log(`[plugin-e2e] Downloading ${url}`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
    const partial = `${file}.part`;
    fs.writeFileSync(partial, Buffer.from(await response.arrayBuffer()));
    const actual = sha256(partial);
    if (actual !== expected) {
      fs.rmSync(partial);
      throw new Error(`${url} has sha256 ${actual}, not the pinned ${expected}. Bump PLUGIN_RELEASE in e2e-plugin/obsidian/paths.ts on purpose.`);
    }
    fs.renameSync(partial, file);
  }
  return dir;
}
