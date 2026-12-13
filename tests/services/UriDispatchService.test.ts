import { spawnSync } from 'node:child_process';
import {
  buildTaskchuteUri,
  encodeRfc3986,
  PlannedUriDispatchService,
  UriDispatchService,
  validateTaskchuteUri,
  type ProcessExecFileOptions,
  type ProcessExecResult,
  type ProcessRunner,
  type ProcessSpawnOptions,
} from '../../src/services/UriDispatchService';
import { TcoError } from '../../src/utils/tcoError';
import { PLANNED_REQUEST_ID, WritePlan } from '../../src/utils/writePlan';

interface RecordedCall {
  kind: 'execFile' | 'spawn';
  file: string;
  args: readonly string[];
  options?: ProcessExecFileOptions | ProcessSpawnOptions;
}

function createMockRunner(
  handler: (call: RecordedCall) => ProcessExecResult | Promise<ProcessExecResult>,
): { runner: ProcessRunner; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const runner: ProcessRunner = {
    async execFile(file, args, options) {
      const call: RecordedCall = { kind: 'execFile', file, args: [...args], options };
      calls.push(call);
      return handler(call);
    },
    async spawn(file, args, options) {
      const call: RecordedCall = { kind: 'spawn', file, args: [...args], options };
      calls.push(call);
      return handler(call);
    },
  };
  return { runner, calls };
}

describe('UriDispatchService', () => {
  describe('buildTaskchuteUri & encodeRfc3986', () => {
    it('encodes vault names with spaces, Japanese characters, and RFC 3986 / shell special characters', () => {
      const uri = buildTaskchuteUri('My Vault 日本語 !\'()*', {
        op: 'start-ai',
        requestId: 'tco-req-123',
        taskId: 'tc-task-abc',
        unused: undefined,
      });

      expect(uri).toBe(
        'obsidian://taskchute?vault=My%20Vault%20%E6%97%A5%E6%9C%AC%E8%AA%9E%20%21%27%28%29%2A&op=start-ai&requestId=tco-req-123&taskId=tc-task-abc',
      );
      expect(uri).not.toContain('+');
      expect(encodeRfc3986('a b!c\'d(e)f*g"&|<>^')).toBe('a%20b%21c%27d%28e%29f%2Ag%22%26%7C%3C%3E%5E');
    });

    it('puts vault first even if params also contains vault', () => {
      const uri = buildTaskchuteUri('Primary', { vault: 'Ignored', op: 'ai-status', requestId: 'req-1' });
      expect(uri).toBe('obsidian://taskchute?vault=Primary&op=ai-status&requestId=req-1');
    });

    it('rejects empty vault name or missing op', () => {
      expect(() => buildTaskchuteUri('', { op: 'start-ai' })).toThrow(TcoError);
      expect(() => buildTaskchuteUri('   ', { op: 'start-ai' })).toThrow(TcoError);
      expect(() => buildTaskchuteUri('Vault', {})).toThrow(TcoError);
      expect(() => buildTaskchuteUri('Vault', { op: '' })).toThrow(TcoError);
      expect(() => buildTaskchuteUri('Vault', { 'op': 'start-ai', 'bad key': '1' })).toThrow(TcoError);
    });

    it('rejects malformed or non-taskchute URIs in validateTaskchuteUri and dispatch', async () => {
      const { runner, calls } = createMockRunner(() => ({ exitCode: 0, stdout: '', stderr: '' }));
      const service = new UriDispatchService({ platform: 'darwin', runner });

      for (const bad of [
        'https://example.com',
        'obsidian://open?vault=x',
        'obsidian://taskchute',
        'obsidian://taskchute?vault=My Vault&op=start-ai',
        'obsidian://taskchute?vault=x&op=start-ai"$(whoami)',
      ]) {
        expect(() => validateTaskchuteUri(bad)).toThrow(TcoError);
        await expect(service.dispatch(bad)).rejects.toMatchObject({ code: 'invalid_argument' });
      }
      expect(calls).toHaveLength(0);
    });
  });

  describe('platform-specific Obsidian detection and URI dispatch', () => {
    const uri = 'obsidian://taskchute?vault=My%20Vault%20%E6%9C%9D&op=start-ai&requestId=tco-req-1&taskId=tc-task-1';

    it('darwin: checks pgrep -xi Obsidian and dispatches via open -g', async () => {
      const { runner, calls } = createMockRunner(() => ({ exitCode: 0, stdout: '1234\n', stderr: '' }));
      const service = new UriDispatchService({ platform: 'darwin', runner });

      await service.dispatch(uri);

      expect(calls).toEqual([
        { kind: 'execFile', file: 'pgrep', args: ['-xi', 'Obsidian'], options: undefined },
        { kind: 'execFile', file: 'open', args: ['-g', uri], options: undefined },
      ]);
    });

    it('linux: checks pgrep -xi obsidian and dispatches via xdg-open', async () => {
      const { runner, calls } = createMockRunner(() => ({ exitCode: 0, stdout: '4567\n', stderr: '' }));
      const service = new UriDispatchService({ platform: 'linux', runner });

      await service.dispatch(uri);

      expect(calls).toEqual([
        { kind: 'execFile', file: 'pgrep', args: ['-xi', 'obsidian'], options: undefined },
        { kind: 'execFile', file: 'xdg-open', args: [uri], options: undefined },
      ]);
    });

    it('win32: parses tasklist CSV and passes URI verbatim via TCO_TASKCHUTE_URI env var without %% mangling', async () => {
      const { runner, calls } = createMockRunner(call => {
        if (call.file === 'tasklist') {
          return { exitCode: 0, stdout: '"Obsidian.exe","9012","Console","1","128,000 K"\r\n', stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      });
      const service = new UriDispatchService({
        platform: 'win32',
        runner,
        env: { COMSPEC: 'C:\\Windows\\System32\\cmd.exe' },
      });

      await service.dispatch(uri);

      expect(calls).toEqual([
        {
          kind: 'execFile',
          file: 'tasklist',
          args: ['/FI', 'IMAGENAME eq Obsidian.exe', '/FO', 'CSV', '/NH'],
          options: { windowsHide: true },
        },
        {
          kind: 'spawn',
          file: 'C:\\Windows\\System32\\cmd.exe',
          args: [
            '/d',
            '/s',
            '/c',
            '"start "" "%TCO_TASKCHUTE_URI%""',
          ],
          options: {
            windowsVerbatimArguments: true,
            windowsHide: true,
            stdio: 'ignore',
            env: {
              COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
              TCO_TASKCHUTE_URI: uri,
            },
          },
        },
      ]);
    });

    const itOnWindows = process.platform === 'win32' ? it : it.skip;
    itOnWindows('win32 live cmd.exe: expands %TCO_TASKCHUTE_URI% in a single pass preserving %20, Japanese UTF-8, and %PATH% literals', () => {
      const complexUri = buildTaskchuteUri('My Vault 朝 %PATH%', {
        op: 'start-ai',
        requestId: 'tco-req-win',
        taskId: 'tc-task-1',
      });
      const comspec = process.env.COMSPEC || 'cmd.exe';
      const receiverScript = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))';
      const res = spawnSync(
        comspec,
        ['/d', '/s', '/c', `""${process.execPath}" -e "${receiverScript}" "" "%TCO_TASKCHUTE_URI%""`],
        {
          windowsVerbatimArguments: true,
          windowsHide: true,
          encoding: 'utf8',
          env: { ...process.env, TCO_TASKCHUTE_URI: complexUri },
        },
      );

      expect({ status: res.status, stderr: res.stderr }).toEqual({ status: 0, stderr: '' });
      expect(JSON.parse(res.stdout)).toEqual(['', complexUri]);
    });

    it.each([
      ['English INFO message', 'INFO: No tasks are running which match the specified criteria.\r\n'],
      ['Japanese message', '情報: 指定された条件に一致するタスクは実行されていません。\r\n'],
      ['empty output', ''],
    ])('win32: treats tasklist exit 0 with %s as Obsidian not running and never dispatches', async (_label, stdout) => {
      const { runner, calls } = createMockRunner(() => ({ exitCode: 0, stdout, stderr: '' }));
      const service = new UriDispatchService({ platform: 'win32', runner });

      await expect(service.dispatch(uri)).rejects.toMatchObject({
        code: 'conflict',
        details: { reason: 'obsidian_not_running' },
      });
      expect(calls).toHaveLength(1);
      expect(calls[0].file).toBe('tasklist');
    });

    it('refuses to dispatch when Obsidian is not running on darwin/linux', async () => {
      for (const platform of ['darwin', 'linux'] as const) {
        const { runner, calls } = createMockRunner(() => ({ exitCode: 1, stdout: '', stderr: '' }));
        const service = new UriDispatchService({ platform, runner });

        await expect(service.dispatch(uri)).rejects.toMatchObject({
          code: 'conflict',
          details: { reason: 'obsidian_not_running' },
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].file).toBe('pgrep');
      }
    });

    it('times out when Obsidian process check or URI launcher hangs', async () => {
      const hangingCheck = createMockRunner(() => new Promise(() => {}));
      const service1 = new UriDispatchService({ platform: 'darwin', runner: hangingCheck.runner });
      await expect(service1.dispatch(uri, { timeoutMs: 25 })).rejects.toMatchObject({
        code: 'io_error',
        details: { reason: 'timeout' },
      });

      const hangingLaunch = createMockRunner(call => (
        call.file === 'pgrep'
          ? { exitCode: 0, stdout: '123\n', stderr: '' }
          : new Promise(() => {})
      ));
      const service2 = new UriDispatchService({ platform: 'darwin', runner: hangingLaunch.runner });
      await expect(service2.dispatch(uri, { timeoutMs: 25 })).rejects.toMatchObject({
        code: 'io_error',
        details: { reason: 'timeout' },
      });
    });
  });

  describe('live-dispatch guards', () => {
    it('refuses to run the default OS ProcessRunner inside Jest', async () => {
      expect(process.env.JEST_WORKER_ID).toBeDefined();
      const service = new UriDispatchService({ platform: 'darwin' });

      await expect(service.isObsidianRunning()).rejects.toThrow(
        'Refusing to dispatch a live OS URI inside Jest without a mocked ProcessRunner',
      );
      await expect(
        service.dispatch('obsidian://taskchute?vault=Vault&op=ai-status&requestId=req-1'),
      ).rejects.toThrow('Refusing to dispatch a live OS URI inside Jest without a mocked ProcessRunner');
    });

    it('refuses to run the default OS ProcessRunner when TCO_DISABLE_LIVE_URI=1 is set', async () => {
      const prevWorkerId = process.env.JEST_WORKER_ID;
      delete process.env.JEST_WORKER_ID;
      try {
        const service = new UriDispatchService({
          platform: 'darwin',
          env: { TCO_DISABLE_LIVE_URI: '1' },
        });
        await expect(service.isObsidianRunning()).rejects.toThrow(
          'Refusing to dispatch a live OS URI because TCO_DISABLE_LIVE_URI=1 is set',
        );
      } finally {
        if (prevWorkerId !== undefined) process.env.JEST_WORKER_ID = prevWorkerId;
      }
    });
  });

  describe('PlannedUriDispatchService', () => {
    it('records uri in WritePlan with <new requestId> placeholder without invoking any OS process', async () => {
      const plan = new WritePlan(true);
      const service = new PlannedUriDispatchService(plan);
      const requestId = service.nextRequestId();
      expect(requestId).toBe(PLANNED_REQUEST_ID);
      expect(service.isPlanned).toBe(true);

      const uri = buildTaskchuteUri('My Vault', { op: 'start-ai', requestId, taskId: 'tc-task-1' });
      await service.dispatch(uri);

      expect(plan.writes).toEqual([
        {
          op: 'uri',
          path: 'obsidian://taskchute?vault=My%20Vault&op=start-ai&requestId=<new requestId>&taskId=tc-task-1',
        },
      ]);
    });
  });
});
