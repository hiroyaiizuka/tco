import * as esbuild from 'esbuild';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const isWatch = process.argv.includes('--watch');

const buildOptions = {
  entryPoints: ['src/cli.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: 'dist/tco.js',
  // The guides in skills/ become strings inside dist/tco.js (tco skills get); nothing is read from disk at run time.
  loader: { '.md': 'text' },
  banner: {
    js: '#!/usr/bin/env node',
  },
  external: [],
  sourcemap: true,
  minify: false,
};

/**
 * npm installs nothing beside tco (its dependencies are bundled), so the license notice
 * of every package bundled into dist/tco.js goes at the end of that file. Each bundled
 * package must be the version package-lock.json pins, the one CI tested: users cannot
 * `npm update` a stale copy out of the bundle.
 */
async function thirdPartyNotices() {
  const { metafile } = await esbuild.build({ ...buildOptions, write: false, metafile: true, sourcemap: false });
  const packageDirs = new Set(Object.keys(metafile.inputs).flatMap(input => input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.slice(1) ?? []));
  if (packageDirs.size === 0) throw new Error('found no bundled package in the esbuild metafile; the license notices would be empty');
  const locked = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages;
  const notices = [...packageDirs].sort().map(dir => {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const lockedVersion = locked[dir]?.version;
    if (pkg.version !== lockedVersion) throw new Error(`${dir} is ${pkg.version} but package-lock.json pins ${lockedVersion ?? 'nothing'}; run npm ci`);
    const licenseFile = readdirSync(dir).find(name => /^licen[cs]e/i.test(name));
    if (!licenseFile) throw new Error(`${pkg.name} is bundled into dist/tco.js but has no license file to carry`);
    if (typeof pkg.license !== 'string') throw new Error(`${pkg.name} is bundled into dist/tco.js but its package.json has no license string to name`);
    return `${pkg.name}@${pkg.version} (${pkg.license})\n\n${readFileSync(join(dir, licenseFile), 'utf8').trim()}`;
  });
  const text = notices.join('\n\n---\n\n').replaceAll('*/', '*\\/');
  return `/*!\nThird-party software bundled into this file, with its license notices:\n\n${text}\n*/`;
}

if (isWatch) {
  // Development only: no notices, so a syntax error at startup does not stop the watch.
  const ctx = await esbuild.context(buildOptions);
  await ctx.watch();
  console.log('Watching for changes...');
} else {
  await esbuild.build({ ...buildOptions, footer: { js: await thirdPartyNotices() } });
  console.log('Build complete.');
}
