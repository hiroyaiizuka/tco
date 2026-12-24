import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import ts from 'typescript';

const require = createRequire(import.meta.url);

export function evaluate(file, code, imports) {
  const js = ts.transpileModule(code, {
    fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const exports = {};
  new Function('exports', 'require', js)(exports, imports);
  return exports;
}

export function loadFrom(root, host = {}) {
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file);
    const source = readFileSync(join(root, file + '.ts'), 'utf8');
    const exports = evaluate(file + '.ts', source, id => {
      if (Object.hasOwn(host, id)) return host[id];
      if (!id.startsWith('.')) return require(id);
      return load(join(dirname(file), id.replace(/\.js$/, '')));
    });
    cache.set(file, exports);
    return exports;
  }
  return load;
}
