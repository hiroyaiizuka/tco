import { Command } from 'commander';
import { runCli } from '../src/cli';
import { keepVersionFlagOutOfValues } from '../src/cli/versionFlag';
import { TCO_VERSION } from '../src/utils/version';

describe('cli --json error output', () => {
  let mockExit: jest.SpyInstance;
  let mockConsoleLog: jest.SpyInstance;
  let mockConsoleError: jest.SpyInstance;
  let mockStdoutWrite: jest.SpyInstance;
  let mockStderrWrite: jest.SpyInstance;

  beforeEach(() => {
    mockExit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    mockConsoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
    mockConsoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockStdoutWrite = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    mockStderrWrite = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    mockExit.mockRestore();
    mockConsoleLog.mockRestore();
    mockConsoleError.mockRestore();
    mockStdoutWrite.mockRestore();
    mockStderrWrite.mockRestore();
  });

  it('should return JSON for commander parse errors in --json mode', async () => {
    await runCli(['node', 'tco', '--json', 'unknown-command']);

    expect(mockExit).toHaveBeenCalledWith(1);
    expect(mockConsoleLog).toHaveBeenCalled();

    const output = mockConsoleLog.mock.calls[0][0];
    const parsed = JSON.parse(output);
    expect(parsed.success).toBe(false);
    expect(parsed.error).toContain('unknown command');
    expect(mockConsoleError).not.toHaveBeenCalled();
  });

  it('should return JSON for subcommand missing required argument in --json mode', async () => {
    await runCli(['node', 'tco', '--json', 'move']);

    expect(mockExit).toHaveBeenCalledWith(1);
    expect(mockConsoleLog).toHaveBeenCalled();

    const output = mockConsoleLog.mock.calls[0][0];
    const parsed = JSON.parse(output);
    expect(parsed.success).toBe(false);
    expect(parsed.error).toContain('missing required argument');
    expect(mockConsoleError).not.toHaveBeenCalled();
  });

  it('should return JSON for subcommand option value missing in --json mode', async () => {
    await runCli(['node', 'tco', '--json', 'list', '--slot']);

    expect(mockExit).toHaveBeenCalledWith(1);
    expect(mockConsoleLog).toHaveBeenCalled();

    const output = mockConsoleLog.mock.calls[0][0];
    const parsed = JSON.parse(output);
    expect(parsed.success).toBe(false);
    expect(parsed.error).toContain('option');
    expect(mockConsoleError).not.toHaveBeenCalled();
  });

  it('should not output help text to stdout in --json mode', async () => {
    await runCli(['node', 'tco', '--json', 'move']);

    const stdout = mockStdoutWrite.mock.calls
      .map(args => String(args[0]))
      .join('');

    expect(mockExit).toHaveBeenCalledWith(1);
    expect(stdout).not.toContain('Usage:');
    expect(stdout).not.toContain('Options:');
    expect(stdout).not.toContain('Arguments:');
  });

  it('should not output help text to stderr when root command is missing in --json mode', async () => {
    await runCli(['node', 'tco', '--json']);

    const stderr = mockStderrWrite.mock.calls
      .map(args => String(args[0]))
      .join('');

    expect(mockExit).toHaveBeenCalledWith(1);
    expect(stderr).not.toContain('Usage:');
    expect(stderr).not.toContain('Options:');
    expect(stderr).not.toContain('Commands:');
    expect(mockConsoleLog).toHaveBeenCalled();
    const output = mockConsoleLog.mock.calls[0][0];
    const parsed = JSON.parse(output);
    expect(parsed.success).toBe(false);
  });

  it.each([
    [['--json', 'add', '-Vault was locked'], 'unknown option \'-Vault was locked\''],
    [['add', '--vault', 'ai', '--version', '--json'], 'unknown option \'--version\''],
    [['--json', '--vault', '--version', 'add', '-V'], 'unknown option \'-V\''],
    [['--json', 'doctor', '-Vault was locked'], 'unknown option \'-Vault was locked\''],
    [['--json', '-Vault was locked'], 'unknown option \'-Vault was locked\''],
    [['--json', 'goal', '-Vision/G.md'], 'unknown option \'-Vision/G.md\''],
    [['--json', 'ai', 'report', '--summary', '-V', '--outcome'], 'option \'--outcome <outcome>\' argument missing'],
  ])('should not read a version flag after the command as the version: %j', async (args, error) => {
    await runCli(['node', 'tco', ...args]);

    expect(mockExit).toHaveBeenCalledWith(1);
    expect(JSON.parse(String(mockConsoleLog.mock.calls[0][0]))).toEqual({ success: false, error, code: 'invalid_argument' });
  });

  it.each([
    [['--version']],
    [['--vault', 'add', '-V']],
    [['--vault=x', 'goal', '--version']],
    [['doctor', '--vault', 'x', '--version']],
  ])('should still print the version for %j', async args => {
    await runCli(['node', 'tco', ...args]);

    expect(mockStdoutWrite.mock.calls).toEqual([[`${TCO_VERSION}\n`]]);
    expect(mockExit).not.toHaveBeenCalled();
  });

  it('should leave the other options of a program that has no version', () => {
    const program = new Command().option('--vault <path>').option('--json');
    keepVersionFlagOutOfValues(program, ['add', '-V']);
    expect(program.options.map(({ long }) => long)).toEqual(['--vault', '--json']);
  });

  it.each([
    [['list', '--slot', '--json'], '--slot <key>', '--json'],
    [['list', '--slot', '--json', 'none'], '--slot <key>', '--json'],
    [['--vault', 'x', 'list', '--vault', '--slot', '--slot', '--dry-run', '--json'], '--slot <key>', '--dry-run'],
    [['ai', '--json', 'report', 't', '--summary', '-Vault', '--artifact', '--vault', 'B'], '--artifact <pathOrUrl>', '--vault'],
    [['edit', 't', '--title', '--title', '--body', '--vault=B', '--json'], '--body <text>', '--vault=B'],
  ])('should refuse a global option where an option of a command needs its value: %j', async (args, flags, word) => {
    await runCli(['node', 'tco', ...args]);

    expect(mockExit).toHaveBeenCalledWith(1);
    expect(JSON.parse(String(mockConsoleLog.mock.calls[0][0]))).toEqual({
      success: false,
      error: `option '${flags}' needs a value, but tco reads the '${word}' after it as its own option. Write that option after the value, or join the value with =, as in ${flags.replace(' ', '=')}, to pass that text.`,
      code: 'invalid_argument',
    });
  });

  it.each([
    // The text after a --, a value that only starts like a global option, and the words of no command of tco.
    [['add', '--no-such', '--json', '--', '--time', '--dry-run'], 'unknown option \'--no-such\''],
    [['add', '--no-such', '--time', '--', '--time', '--json'], 'unknown option \'--no-such\''],
    [['add', 'x', '--time', '--json=x', '--no-such', '--json'], 'unknown option \'--no-such\''],
    [['add', 'x', '--time=--dry-run', '--no-such', '--json'], 'unknown option \'--no-such\''],
    [['no-such', '--slot', '--json'], 'unknown command \'no-such\''],
  ])('should leave %j to commander', async (args, error) => {
    await runCli(['node', 'tco', ...args]);

    expect(JSON.parse(String(mockConsoleLog.mock.calls[0][0]))).toEqual({ success: false, error, code: 'invalid_argument' });
  });
});
