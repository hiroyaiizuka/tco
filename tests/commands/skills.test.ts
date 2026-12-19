import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runCli } from '../../src/cli';
import { TCO_VERSION } from '../../src/utils/version';

const NAMES = ['tco', 'goals', 'calendar', 'import'];

function guideFile(name: string): string {
  return readFileSync(resolve(__dirname, '../../skills', `${name}.md`), 'utf-8');
}

/** What `tco skills get <name>` prints: the version marker, then the guide file without its trailing newline. */
function printedGuide(name: string): string {
  return `<!-- tco-skill ${name} ${TCO_VERSION} -->\n${guideFile(name).trimEnd()}`;
}

describe('tco skills', () => {
  let exit: jest.SpyInstance;
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    exit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
    error = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function tco(...args: string[]): Promise<void> {
    await runCli(['node', 'tco', ...args]);
  }

  function printed(): string {
    expect(log).toHaveBeenCalledTimes(1);
    return log.mock.calls[0][0] as string;
  }

  it('lists the four guides, tco first, each with a one-line description', async () => {
    await tco('skills', 'list', '--json');

    expect(exit).not.toHaveBeenCalled();
    const out = JSON.parse(printed()) as { success: boolean; skills: { name: string; description: string }[] };
    expect(Object.keys(out)).toEqual(['success', 'skills']);
    expect(out.success).toBe(true);
    expect(out.skills.map(skill => skill.name)).toEqual(NAMES);
    for (const skill of out.skills) {
      expect(Object.keys(skill)).toEqual(['name', 'description']);
      expect(skill.description).not.toBe('');
      const [title, blank, line] = guideFile(skill.name).split('\n');
      expect(title).toMatch(/^# \S/);
      expect([blank, line]).toEqual(['', skill.description]);
    }
  });

  it('lists the guides for people as a name and its description on each line', async () => {
    await tco('skills', 'list', '--json');
    const { skills } = JSON.parse(printed()) as { skills: { name: string; description: string }[] };
    log.mockClear();

    await tco('skills', 'list');

    expect(printed()).toBe([
      `tco       ${skills[0].description}`,
      `goals     ${skills[1].description}`,
      `calendar  ${skills[2].description}`,
      `import    ${skills[3].description}`,
    ].join('\n'));
  });

  it.each(NAMES)('gets the %s guide as JSON with this tco version and the bundled text', async name => {
    await tco('skills', 'get', name, '--json');

    expect(exit).not.toHaveBeenCalled();
    const out = JSON.parse(printed()) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(['success', 'name', 'version', 'description', 'body']);
    expect(out).toMatchObject({ success: true, name, version: TCO_VERSION });
    expect(out.body).toBe(printedGuide(name));
  });

  it.each(NAMES)('prints the %s guide as is, in one write, without --json', async name => {
    await tco('skills', 'get', name);

    expect(exit).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(printed()).toBe(printedGuide(name));
  });

  it.each(NAMES)('starts the %s guide with the version marker line', async name => {
    await tco('skills', 'get', name);

    expect(printed().split('\n')[0]).toBe(`<!-- tco-skill ${name} ${TCO_VERSION} -->`);
  });

  it('refuses an unknown name with exit 1 and the names it has', async () => {
    await tco('skills', 'get', 'nope', '--json');

    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(printed())).toEqual({ success: false, error: 'unknown skill: nope', code: 'not_found', skills: NAMES });
  });

  it('tells people about an unknown name on stderr, with the list', async () => {
    await tco('skills', 'get', 'nope');

    expect(exit).toHaveBeenCalledWith(1);
    expect(log).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    const message = error.mock.calls[0][0] as string;
    expect(message.split('\n')[0]).toBe('Error: unknown skill: nope');
    for (const name of NAMES) expect(message).toMatch(new RegExp(`^ {2}${name} `, 'm'));
  });

  it('needs no vault: no --vault, no TCO_VAULT_PATH and no ~/.tcorc', async () => {
    const vaultPath = process.env.TCO_VAULT_PATH;
    delete process.env.TCO_VAULT_PATH;
    try {
      await tco('skills', 'get', 'tco', '--json');
      expect(exit).not.toHaveBeenCalled();
      expect(JSON.parse(printed())).toMatchObject({ success: true, name: 'tco' });

      log.mockClear();
      await tco('list', '--json');
      expect(exit).toHaveBeenCalledWith(1);
      expect(JSON.parse(printed())).toMatchObject({ success: false, error: expect.stringContaining('Vault path not configured') });
    } finally {
      if (vaultPath !== undefined) process.env.TCO_VAULT_PATH = vaultPath;
    }
  });
});
