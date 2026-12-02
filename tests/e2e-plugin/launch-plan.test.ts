import { ALLOW_LOCAL_DISPLAY_ENV, type LaunchHost, type LaunchInput, planLaunch } from '../../e2e-plugin/obsidian/launch-plan';

// e2e-plugin/obsidian/launch-plan.ts は obsidian-plugin-harness からの写し。この試験も同じ物を jest に移した。

// 実機 E2E が起動する Obsidian の引数と環境変数。本物の HOME で起動すると、
// Obsidian が ~/.obsidian-cli.sock を作り直して終わるときに消し、オーナーの Obsidian の CLI が切れた（2026-11-29）。

const REAL_HOME = '/home/owner';
const WORK_DIR = '/home/owner/repo/e2e-results/output/t/run';
const OWN_HOME = '/home/owner/repo/e2e-results/output/t/home';

const input = (overrides: Partial<LaunchInput> = {}): LaunchInput => ({
  configDir: `${WORK_DIR}/config`,
  home: OWN_HOME,
  port: 9222,
  ldLibraryPath: '/opt/obsidian-libs',
  ...overrides,
});

// ランナーの環境は、本物の HOME を指す変数を一通り持っている。
const runnerEnv = (realHome: string): LaunchHost['env'] => ({
  PATH: `${realHome}/.local/bin:/usr/bin`,
  HOME: realHome,
  USERPROFILE: realHome,
  XDG_CONFIG_HOME: `${realHome}/.config`,
  XDG_DATA_HOME: `${realHome}/.local/share`,
  XDG_CACHE_HOME: `${realHome}/.cache`,
  XDG_STATE_HOME: `${realHome}/.local/state`,
  APPDATA: `${realHome}/AppData/Roaming`,
  LOCALAPPDATA: `${realHome}/AppData/Local`,
  CLAUDE_CONFIG_DIR: `${realHome}/.claude`,
  SSH_AUTH_SOCK: `${realHome}/.ssh/agent.sock`,
  XDG_RUNTIME_DIR: '/run/user/1000',
  DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
  DISPLAY: ':99',
  ELECTRON_ENABLE_LOGGING: '1',
  ELECTRON_RUN_AS_NODE: '1',
  LANG: 'ja_JP.UTF-8',
  LC_ALL: 'ja_JP.UTF-8',
});

const host = (overrides: Partial<LaunchHost> = {}): LaunchHost => ({
  realHome: REAL_HOME,
  platform: 'linux',
  env: runnerEnv(REAL_HOME),
  ...overrides,
});

describe('planLaunch', () => {
  it('points HOME and every other home variable at the folder of its own', () => {
    const { env } = planLaunch(input(), host());

    expect(env.HOME).toBe(OWN_HOME);
    expect(env.HOME).not.toBe(REAL_HOME);
    expect(env.USERPROFILE).toBe(OWN_HOME);
    expect(env.XDG_CONFIG_HOME).toBe(`${OWN_HOME}/.config`);
    expect(env.XDG_DATA_HOME).toBe(`${OWN_HOME}/.local/share`);
    expect(env.XDG_CACHE_HOME).toBe(`${OWN_HOME}/.cache`);
    expect(env.XDG_STATE_HOME).toBe(`${OWN_HOME}/.local/state`);
    expect(env.APPDATA).toBe(`${OWN_HOME}/AppData/Roaming`);
    expect(env.LOCALAPPDATA).toBe(`${OWN_HOME}/AppData/Local`);
  });

  it('gives Obsidian a user-data-dir of the run, not the real one', () => {
    const { args } = planLaunch(input(), host());

    expect(args).toContain(`--user-data-dir=${WORK_DIR}/config`);
    expect(args.some(arg => arg.includes('.config/obsidian') || arg.includes('Application Support/obsidian'))).toBe(false);
  });

  it('uses a mock keychain on macOS', () => {
    const allowed = host({ platform: 'darwin', env: { ...runnerEnv(REAL_HOME), [ALLOW_LOCAL_DISPLAY_ENV]: '1' } });

    expect(planLaunch(input(), allowed).args).toContain('--use-mock-keychain');
    expect(planLaunch(input(), host()).args).not.toContain('--use-mock-keychain');
  });

  it('refuses to start without a home folder of its own', () => {
    expect(() => planLaunch(input({ home: '' }), host())).toThrow(/home folder of its own/);
    expect(() => planLaunch(input({ home: 'relative/home' }), host())).toThrow(/home folder of its own/);
  });

  it('refuses the real home and the folders above it', () => {
    expect(() => planLaunch(input({ home: REAL_HOME }), host())).toThrow(/real home/);
    expect(() => planLaunch(input({ home: `${REAL_HOME}/` }), host())).toThrow(/real home/);
    expect(() => planLaunch(input({ home: '/home' }), host())).toThrow(/real home/);
    expect(() => planLaunch(input({ home: '/' }), host())).toThrow(/real home/);
    // 「..」で始まる名前のフォルダは、上に出る道ではない。
    expect(() => planLaunch(input({ home: '/home' }), host({ realHome: '/home/..owner' }))).toThrow(/real home/);
    expect(planLaunch(input({ home: '/home/owner-e2e' }), host()).env.HOME).toBe('/home/owner-e2e');
  });

  it('refuses the owner\'s Obsidian config as the user-data-dir', () => {
    for (const configDir of [
      `${REAL_HOME}/.config/obsidian`,
      `${REAL_HOME}/Library/Application Support/obsidian`,
      `${REAL_HOME}/AppData/Roaming/obsidian/sub`,
      REAL_HOME,
      '/home',
      'relative/config',
    ]) {
      expect(() => planLaunch(input({ configDir }), host())).toThrow(/user-data-dir/);
    }
  });

  it('passes on only the runner variables Obsidian needs', () => {
    const { env } = planLaunch(input(), host());

    expect(env).toMatchObject({ PATH: `${REAL_HOME}/.local/bin:/usr/bin`, DISPLAY: ':99', ELECTRON_ENABLE_LOGGING: '1', XDG_RUNTIME_DIR: '/run/user/1000', LANG: 'ja_JP.UTF-8', LC_ALL: 'ja_JP.UTF-8' });
    for (const name of ['CLAUDE_CONFIG_DIR', 'SSH_AUTH_SOCK', 'DBUS_SESSION_BUS_ADDRESS', 'ELECTRON_RUN_AS_NODE']) {
      expect(env).not.toHaveProperty(name);
    }
  });

  it('compares homes without case on macOS and Windows', () => {
    const mac = host({ realHome: '/Users/Owner', platform: 'darwin', env: { [ALLOW_LOCAL_DISPLAY_ENV]: '1' } });
    expect(() => planLaunch(input({ home: '/users/owner' }), mac)).toThrow(/real home/);

    const windows = host({ realHome: 'C:\\Users\\Owner', platform: 'win32', env: { [ALLOW_LOCAL_DISPLAY_ENV]: '1' } });
    expect(() => planLaunch(input({ home: 'c:\\users\\owner' }), windows)).toThrow(/real home/);
    expect(planLaunch(input({ home: 'C:\\Users\\Owner\\repo\\home' }), windows).env.APPDATA).toBe('C:\\Users\\Owner\\repo\\home\\AppData\\Roaming');
  });

  it('refuses to start on macOS and Windows unless explicitly allowed', () => {
    for (const platform of ['darwin', 'win32'] as const) {
      expect(() => planLaunch(input(), host({ platform }))).toThrow(new RegExp(`${ALLOW_LOCAL_DISPLAY_ENV}=1`));
      expect(() => planLaunch(input(), host({ platform, env: { [ALLOW_LOCAL_DISPLAY_ENV]: 'true' } }))).toThrow(/CI/);
    }
    expect(() => planLaunch(input(), host({ platform: 'linux' }))).not.toThrow();
  });

  it('names the real home in no argument and no variable but PATH', () => {
    // 総当たり：プログラムを探すために受け継ぐ PATH を除き、引数にも環境変数にも本物の HOME が現れない。
    // 専用の置き場を HOME の外にして、文字列の包含だけで見る。
    const { args, env } = planLaunch(input({ configDir: '/tmp/e2e/run/config', home: '/tmp/e2e/home' }), host());

    const leaked = [
      ...args.filter(arg => arg.includes(REAL_HOME)),
      ...Object.entries(env)
        .filter(([key, value]) => key !== 'PATH' && value?.includes(REAL_HOME))
        .map(([key, value]) => `${key}=${value}`),
    ];
    expect(leaked).toEqual([]);
  });
});
