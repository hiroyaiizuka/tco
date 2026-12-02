import os from 'node:os';
import path from 'node:path';

/**
 * The Obsidian desktop build the suite runs against. Pinned so a run is
 * reproducible; bump it deliberately. Only releases that ship an AppImage
 * qualify — some tags (v1.13.8) are Android-only.
 */
export const OBSIDIAN_VERSION = '1.13.7';
/** sha256 of Obsidian-<OBSIDIAN_VERSION>.AppImage; bump it with the version (`gh release view v<version> -R obsidianmd/obsidian-releases --json assets`). */
export const OBSIDIAN_APPIMAGE_SHA256 = 'e0d8e0a611624de8c9c7dcd8a9e648279fb0a0d552faa1312b7e4f3a5fa72663';

/**
 * The TaskChute plugin release the suite installs: the build the owner runs in
 * their own vault. A GitHub release of hiroyaiizuka/taskchute-for-obsidian;
 * bump the tag and the digests together (`gh release view <tag> --json assets`).
 */
export const PLUGIN_RELEASE = {
  repo: 'hiroyaiizuka/taskchute-for-obsidian',
  tag: '3.0.9-beta.7',
  sha256: {
    'main.js': 'c4790a3336ace3ab3c483081beb8cbf61ce594d3593047766b3fc3f112ba4c2b',
    'manifest.json': '3f847dabaab69cd74be6075854e66ea649556a9913e55a0842a82867505bafdd',
    'styles.css': '9eab00ea6693f5d6f81319df62daaefe41674eddbdc719fadf9931dc235990a2',
  },
} as const;

export type PluginFile = keyof typeof PLUGIN_RELEASE.sha256;
export const PLUGIN_FILES = Object.keys(PLUGIN_RELEASE.sha256) as PluginFile[];
export const PLUGIN_ID = 'taskchute-plus';

export const REPO_ROOT = path.resolve(__dirname, '../..');

/** The vault every test starts from: tco's own sample vault. */
export const FIXTURE_VAULT = path.join(REPO_ROOT, 'tests', 'fixtures', 'vault');

/** Downloads and extracted libraries live here, shared across runs. */
export function cacheRoot(): string {
  const base = process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache');
  return process.env.PLUGIN_E2E_CACHE ?? path.join(base, 'obsidian-plugin-e2e');
}

/** Where the pinned plugin release is kept once downloaded. */
export function pluginReleaseDir(): string {
  return path.join(cacheRoot(), `${PLUGIN_ID}-${PLUGIN_RELEASE.tag}`);
}
