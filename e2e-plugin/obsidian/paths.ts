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
 * The TaskChute plugin release the suite installs: the beta of 3.2.0 tco's
 * prompt is written to match (LEV-597), until 3.2.0 itself is out. A GitHub release of hiroyaiizuka/taskchute-for-obsidian;
 * bump the tag and the digests together (`gh release view <tag> --json assets`).
 */
export const PLUGIN_RELEASE = {
  repo: 'hiroyaiizuka/taskchute-for-obsidian',
  tag: '3.2.0-beta.15',
  sha256: {
    'main.js': '7cbec99ab77b9cfdcc3989058d8a22855b4bcb8374dc5832fdcb0cd558c661d4',
    'manifest.json': 'b7bd326a3469ac16f45eb411c0b2a75f10edea55de8da4d22492afacea9e1d54',
    'styles.css': 'f816854a131f318b2c8348dc7af614473608236cc3902dbfa466240a36bfa747',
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
