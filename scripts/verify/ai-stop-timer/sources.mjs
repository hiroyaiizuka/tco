import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const plugin = process.argv[2];
const skill = readFileSync('.agents/skills/ai-stop-timer/SKILL.md', 'utf8');
const sync = name => skill.match(new RegExp('^' + name + ': ([a-f0-9]{40})$', 'm'))[1];
const git = (dir, revision, file) => execFileSync('git', ['-C', dir, 'show', revision + ':' + file], { encoding: 'utf8' });
const cache = new Map();
function source(file) {
  if (!cache.has(file)) {
    const external = file.startsWith('src/features/');
    const value = external ? git(plugin, sync('plugin'), file) : readFileSync(file, 'utf8');
    if (!external) assert.ok(git('.', sync('sync'), file) === value, 'Recheck sync for ' + file);
    cache.set(file, value);
  }
  return cache.get(file);
}

// Transpile in memory. Keep imports inside the selected slice and inject only its host services.
function evaluate(file, code, imports) {
  const js = ts.transpileModule(code, {
    fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', js)(exports, imports);
  return exports;
}

export function control(fault) {
  const modules = new Map();
  function load(file) {
    if (modules.has(file)) return modules.get(file);
    let code = source(file);
    if (file === 'src/services/aiControlExchange.ts' && fault === 'newer') {
      const line = "if (left.length < timers.length) return { kind: 'newer', timers };";
      assert.ok(code.includes(line));
      code = code.replace(line, '');
    }
    if (file === 'src/services/AiControlService.ts') {
      const mutation = {
        disable: ['if (!ACTIVE_AI_RUN_STATUSES.has(matched.status))', 'if (true)'],
        bypass: ["if (typeof matched.cliEndedAt === 'string')", 'if (false)'],
        ignore: ['if (replacedError !== null)', 'if (false)'],
      }[fault];
      if (mutation) {
        assert.ok(code.includes(mutation[0]));
        code = code.replace(...mutation);
      }
    }
    const result = evaluate(file, code, id => id.startsWith('.')
      ? load(join(dirname(file), id.replace(/\.js$/, '.ts'))) : require(id));
    modules.set(file, result);
    return result;
  }
  return load('src/services/AiControlService.ts').AiControlService;
}

const files = new Map();
function slice(path, methods, bindings = []) {
  const file = 'src/features/' + path + '.ts';
  if (files.has(file)) return files.get(file);
  const code = source(file);
  const ast = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const selected = [];
  for (const node of ast.statements) {
    if (ts.isVariableStatement(node) && bindings.includes(node.declarationList.declarations[0].name.getText())) {
      selected.push(node.getText());
    }
    if (ts.isFunctionDeclaration(node) && methods.includes(node.name.text)) selected.push(node.getText());
    if (ts.isClassDeclaration(node)) {
      const members = node.members.filter(m => ts.isMethodDeclaration(m) && methods.includes(m.name.getText()));
      if (members.length) selected.push('class ' + node.name.text + '{\n' + members.map(m => m.getText()).join('\n') + '\n}');
    }
  }
  const result = selected.join('\n');
  files.set(file, result);
  return result;
}

const ai = 'ai-task/';
const services = ai + 'services/';
const uri = ai + 'uri/';
const whole = path => source('src/features/' + path + '.ts');
const cli = evaluate('cliExit.ts', whole(services + 'cliExit'), require);
const protocol = evaluate('aiRequestProtocol.ts', whole(uri + 'aiRequestProtocol'), () => cli);
const parse = evaluate('parseAiRequest.ts', whole(uri + 'parseAiRequest'), () => protocol);
const turns = evaluate('aiRunTurns.ts', whole(services + 'aiRunTurns'), require);
const owner = evaluate('taskRunOwner.ts', 'const { CLI_ENDED_AT } = require("cli");\n' +
  slice(services + 'taskRunOwner', ['holdsTask', 'isOwnedByTaskNote'], ['ACTIVE_STATUSES']), () => cli);
const dependencies = { ...cli, ...protocol, ...parse, ...turns, ...owner };
export const { AiRequestHandler } = evaluate('AiRequestHandler.ts', whole(uri + 'AiRequestHandler'), () => dependencies);

export class TFile {}
const storage = evaluate('RunningTasksService.ts', whole('core/services/RunningTasksService'), () => ({ TFile }));
export const { RunningTasksService } = storage;

export function parts(broken = false) {
  const view = slice('core/views/TaskChuteView', [
    'hasRunningTimerOnScreen', 'stopTaskTimersForRequest', 'stopInstance', 'stopInstanceFor', 'maybeStopAiRunForInstance',
    'saveRunningTasksState', 'removeRunningTaskRecord', 'createRunningInstanceFromRecord',
  ]);
  const execution = slice('core/services/TaskExecutionService', ['stopInstance']);
  let manager = slice(services + 'AiTaskManager', [
    'getRuns', 'getRun', 'getActiveRunForTask', 'requestStopForTask', 'stopRun',
  ], ['ACTIVE_STATUSES']);
  if (broken) {
    assert.ok(manager.includes('internal.handle.stop()'));
    manager = manager.replace('internal.handle.stop()', 'void 0');
  }
  const host = slice(uri + 'aiRequestHost', ['createAiRequestHost', 'inView'], ['BACKGROUND_VIEW_METHODS']);
  const code = [
    'const { holdsTask, isOwnedByTaskNote, RunningTasksService, Notice, HeatmapService } = require("host")',
    'const { taskFromRunningRecord, refreshTaskProject } = require("host")',
    host, manager, view, execution,
    'export { createAiRequestHost, AiTaskManager, TaskChuteView, TaskExecutionService }',
  ].join('\n');
  return evaluate('parts.ts', code, () => ({
    ...owner, ...storage, refreshTaskProject: async () => {},
    Notice: class {}, HeatmapService: class { async updateDailyStats() {} },
  }));
}
