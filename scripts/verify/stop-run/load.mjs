import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const obsidian = { TFile: class {}, TFolder: class {}, ItemView: class {}, Notice: class {}, normalizePath: p => p };
const host = {
  HeatmapService: class { async updateDailyStats() {} },
  refreshTaskProject: async () => {},
};

// Load the real stop path without booting the UI or any AI provider.
export function loadStop(root, plugin) {
  const modules = new Map();
  const selected = new Set([
    'ai-task/uri/AiRequestHandler', 'ai-task/uri/aiRequestHost', 'ai-task/uri/parseAiRequest',
    'ai-task/uri/aiRequestProtocol', 'ai-task/services/AiTaskManager', 'ai-task/services/cliExit',
    'ai-task/services/aiRunTurns', 'ai-task/services/taskRunOwner', 'core/views/TaskChuteView',
    'core/services/TaskExecutionService', 'core/services/RunningTasksService',
  ].map(file => 'src/features/' + file));
  for (const file of ['src/utils/vaultFiles', 'src/utils/date', 'src/services/TaskIdManager', 'src/features/ai-task/types',
    'src/features/ai-task/services/AiTaskFrontmatterReader', 'src/app/taskchute/inBackgroundView',
    'src/features/estimate/estimateMinutes']) selected.add(file);
  function load(file) {
    if (modules.has(file)) return modules.get(file);
    if (plugin && !selected.has(file)) return host;
    const code = readFileSync(join(root, file + '.ts'), 'utf8');
    const js = ts.transpileModule(code, {
      fileName: file + '.ts',
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText;
    const exports = {};
    modules.set(file, exports);
    new Function('exports', 'require', js)(exports, id => {
      if (id.startsWith('.')) return load(join(dirname(file), id.replace(/\.js$/, '')));
      if (!plugin) return require(id);
      if (id.startsWith('@/')) return load('src/' + id.slice(2));
      return id === 'obsidian' ? obsidian : host;
    });
    return exports;
  }
  if (!plugin) return load('src/services/AiControlService').AiControlService;
  return {
    ...obsidian,
    ...load('src/features/ai-task/uri/AiRequestHandler'),
    ...load('src/features/ai-task/uri/aiRequestHost'),
    ...load('src/features/ai-task/services/AiTaskManager'),
    ...load('src/features/core/views/TaskChuteView'),
    ...load('src/features/core/services/TaskExecutionService'),
    ...load('src/features/core/services/RunningTasksService'),
  };
}
