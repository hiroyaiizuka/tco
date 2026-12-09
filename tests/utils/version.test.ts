import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { TCO_VERSION } from '../../src/utils/version';

const ROOT = resolve(__dirname, '../..');
const VERSION = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8')) as { version: string }).version;

describe('TCO_VERSION', () => {
  it('is the version in package.json', () => {
    expect(TCO_VERSION).toBe(VERSION);
  });

  it('is pinned by no test as a literal, so `npm version` is the only edit a release needs', () => {
    const literals = ['\'', '"', '`'].map(quote => `${quote}${VERSION}${quote}`);
    const tests = ['tests', 'e2e', 'e2e-plugin'].flatMap(dir => (readdirSync(join(ROOT, dir), { recursive: true }) as string[])
      .filter(path => path.endsWith('.ts'))
      .map(path => `${dir}/${path.split(sep).join('/')}`));

    expect(tests.filter(path => literals.some(literal => readFileSync(join(ROOT, path), 'utf-8').includes(literal)))).toEqual([]);
  });
});
