import fs from 'node:fs';
import path from 'node:path';
import { CLI } from '../../e2e/tco';

// A stand-in for Claude Code (its CLI, and the adapter that speaks ACP for it),
// put where the plugin looks for them in the home folder of the test. No AI is
// called. The plugin starts it, and it does what files in `control` tell it to:
//   <taskId>.report   run `tco ai report` with the TCO_TASK_ID and TCO_RUN_ID the plugin gave it
//   <taskId>.finish   end its process: { "exit": 0, "cost": 0.12 }
//   <taskId>.again    answer the second message of a chat
// The protocol follows the plugin's own stand-in (tests/e2e/helpers/fakeAgent.ts of 3.2.0-beta.15).

/** What every part of it shares; runs in the stand-in's own process. */
const COMMON = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const task = process.env.TCO_TASK_ID;
const run = process.env.TCO_RUN_ID;
const fileOf = name => path.join(control, task + '.' + name);
const told = async name => {
  while (!fs.existsSync(fileOf(name))) await new Promise(resolve => setTimeout(resolve, 100));
  return JSON.parse(fs.readFileSync(fileOf(name), 'utf8') || 'null');
};
const report = async () => {
  await told('report');
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [tco, 'ai', 'report', '--outcome', 'succeeded', '--summary', 'Work of ' + task + ' is done', '--json', '--vault', vault],
    { encoding: 'utf8' },
  );
  fs.writeFileSync(fileOf('reported.part'), JSON.stringify({ task, run, home: process.env.HOME, status, stdout, stderr }));
  fs.renameSync(fileOf('reported.part'), fileOf('reported'));
};
`;

/** `claude`: version and sign-in, else a headless run (-p) or a terminal one. */
const CLI_SOURCE = String.raw`
const args = process.argv.slice(2);
if (args[0] === '--version') console.log('2.9.0');
else if (args[0] === 'auth') console.log(JSON.stringify({ loggedIn: true }));
else void (async () => {
  const isHeadless = args.includes('-p');
  const line = value => { if (isHeadless) console.log(JSON.stringify(value)); };
  line({ type: 'system', subtype: 'init', session_id: 'stand-in-' + run, model: 'stand-in' });
  void report();
  const { exit, cost } = await told('finish');
  line({
    type: 'result', subtype: exit === 0 ? 'success' : 'error_during_execution', is_error: exit !== 0,
    result: 'done', session_id: 'stand-in-' + run, total_cost_usd: cost, num_turns: 1,
  });
  process.exit(exit);
})();
`;

/** `claude-agent-acp`: one conversation, which stays open after its answers. */
const AGENT_SOURCE = String.raw`
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const option = (id, category, values) => ({
  id, category, name: id, type: 'select', currentValue: values[0], options: values.map(value => ({ value, name: value })),
});
const config = [
  option('model', 'model', ['opus']),
  option('effort', 'thought_level', ['high']),
  option('mode', 'mode', ['default', 'auto', 'bypassPermissions']),
];
let prompts = 0;
const answer = async ({ method, params }) => {
  if (method === 'initialize') return {
    protocolVersion: 1,
    agentInfo: { name: 'stand-in', version: '0.119.0' },
    agentCapabilities: {
      loadSession: true, promptCapabilities: { image: true, embeddedContext: true }, sessionCapabilities: { close: {} }, auth: { status: {} },
    },
    authMethods: [],
  };
  if (method === 'auth/status') return { state: 'authenticated' };
  if (method === 'session/new' || method === 'session/load') {
    return { sessionId: params.sessionId || require('node:crypto').randomUUID(), configOptions: config };
  }
  if (method === 'session/set_config_option') {
    config.find(({ id }) => id === params.configId).currentValue = params.value;
    return { configOptions: config };
  }
  if (method === 'session/prompt') {
    prompts += 1;
    if (prompts === 1) await report();
    else await told('again');
    send({ method: 'session/update', params: {
      sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Answer ' + prompts } },
    } });
    return { stopReason: 'end_turn' };
  }
  return {};
};
let buffer = '';
process.stdin.on('data', chunk => {
  buffer += chunk;
  const lines = buffer.split('\n');
  buffer = lines.pop();
  for (const line of lines.filter(Boolean)) {
    const message = JSON.parse(line);
    if (message.method !== undefined && message.id !== undefined) void answer(message).then(result => send({ id: message.id, result }));
  }
});
process.stdin.on('end', () => process.exit(0));
`;

/** What `tco ai report` said when the stand-in ran it. */
export interface StandInReport {
  task: string;
  run: string;
  home: string;
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface StandInClaude {
  /** The CLI's path, for the plugin's settings. */
  cli: string;
  tell(taskId: string, what: 'report' | 'again'): void;
  finish(taskId: string, end: { exit: number; cost: number }): void;
  /** Null until it ran `tco ai report`. */
  reported(taskId: string): StandInReport | null;
}

export function installStandInClaude(home: string, vault: string): StandInClaude {
  const control = path.join(home, '.stand-in-claude');
  const bin = path.join(home, '.local', 'bin');
  fs.mkdirSync(control, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  const known = `const { control, tco, vault } = ${JSON.stringify({ control, tco: CLI, vault })};\n`;
  const install = (name: string, source: string): string => {
    const script = path.join(control, `${name}.js`);
    fs.writeFileSync(script, `${known}${COMMON}${source}`);
    const launcher = path.join(bin, name);
    fs.writeFileSync(launcher, `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`, { mode: 0o755 });
    return launcher;
  };
  install('claude-agent-acp', AGENT_SOURCE);
  const put = (name: string, value: unknown): void => {
    const file = path.join(control, name);
    fs.writeFileSync(`${file}.part`, JSON.stringify(value));
    fs.renameSync(`${file}.part`, file);
  };
  return {
    cli: install('claude', CLI_SOURCE),
    tell: (taskId, what) => put(`${taskId}.${what}`, null),
    finish: (taskId, end) => put(`${taskId}.finish`, end),
    reported: taskId => {
      const file = path.join(control, `${taskId}.reported`);
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as StandInReport : null;
    },
  };
}
