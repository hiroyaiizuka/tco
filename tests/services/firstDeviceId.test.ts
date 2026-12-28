import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '../../src/services/ConfigService';
import { WritePlan } from '../../src/utils/writePlan';
import { ISSUED_ID } from '../brokenTcorc';
import { itWithPosixPermissions } from '../permissions';

/** The first deviceId from two at once is in e2e/first-device-id.test.ts; here is when tco takes no lock for it (LEV-735). */
describe('the lock beside ~/.tcorc (LEV-735)', () => {
  let home: string;
  let originalHome: string | undefined;
  /** A lock whose holder is gone: a tco that takes the lock removes it, so it stays only while none does. */
  let left: string;

  beforeEach(() => {
    home = fs.mkdtempSync(join(tmpdir(), 'tco-first-id-'));
    originalHome = process.env.HOME;
    process.env.HOME = home;
    left = join(home, '.tcorc.lock');
    fs.writeFileSync(left, `${2 ** 31 - 1} ${'0'.repeat(24)}`);
  });

  afterEach(() => {
    process.env.HOME = originalHome;
    fs.chmodSync(home, 0o755);
    fs.rmSync(home, { recursive: true, force: true });
  });

  const put = (config: object): void => fs.writeFileSync(join(home, '.tcorc'), JSON.stringify(config));

  it.each([
    ['tco stop', async () => { await new ConfigService().getOrCreateDeviceId(); }],
    ['tco init', async () => { await new ConfigService().saveConfig({ vaultPath: '/new' }); }],
  ])('is taken by %s while there is no deviceId, and not once there is one', async (_name, write) => {
    put({ vaultPath: '/old', deviceId: ISSUED_ID });
    await write();
    expect(fs.existsSync(left)).toBe(true);

    put({ vaultPath: '/old' });
    await write();
    expect(fs.existsSync(left)).toBe(false);
  });

  it('is waited for by a tco stop that finds the file another tco is making, still empty', async () => {
    fs.writeFileSync(join(home, '.tcorc'), '');
    fs.writeFileSync(left, `${process.pid} ${'0'.repeat(24)}`);
    const other = setTimeout(() => {
      put({ deviceId: ISSUED_ID });
      fs.rmSync(left);
    }, 200);
    try {
      expect(await new ConfigService().getOrCreateDeviceId()).toBe(ISSUED_ID);
    } finally {
      clearTimeout(other);
    }
  });

  it.each([['--dry-run', true], ['TCO_READONLY=1', false]])('is not taken under %s', async (_name, checkAccess) => {
    put({ vaultPath: '/old' });
    const service = new ConfigService(new WritePlan(checkAccess));

    await service.getOrCreateDeviceId();
    await service.saveConfig({ vaultPath: '/new' });

    expect(fs.readdirSync(home).sort()).toEqual(['.tcorc', '.tcorc.lock']);
  });

  itWithPosixPermissions('is not needed: a home folder where it cannot be made still gets the deviceId', async () => {
    put({ vaultPath: '/old' });
    fs.rmSync(left);
    fs.chmodSync(home, 0o555);

    const deviceId = await new ConfigService().getOrCreateDeviceId();

    expect(JSON.parse(fs.readFileSync(join(home, '.tcorc'), 'utf-8'))).toEqual({ vaultPath: '/old', deviceId });
  });
});
