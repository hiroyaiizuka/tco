import { version } from '../../package.json';

/**
 * tco's version, as `tco --version` and `tco doctor` show it. esbuild inlines only this
 * field of package.json, so `npm version` is the one place a release changes it.
 */
export const TCO_VERSION = version;
