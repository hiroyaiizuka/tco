import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TCO_VERSION } from '../../src/utils/version';

describe('TCO_VERSION', () => {
  it('is the version in package.json', () => {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf-8')) as { version: string };

    expect(TCO_VERSION).toBe(pkg.version);
  });
});
