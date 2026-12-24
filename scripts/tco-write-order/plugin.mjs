import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { archive, bundle, git } from './sandbox.mjs';

export const revisions = [
  '0edb7751a54a7ed994716b9c9e2fc229692d8968',
  'a929e6f137242f56aa3a87bfef2b995879132eec',
];

export function loadPlugin(repo, revision) {
  assert(revisions.includes(revision));
  assert.equal(git(repo, 'rev-parse', revision + '^{commit}'), revision);
  const dir = archive(repo, revision);
  const file = 'src/features/core/views/TaskChuteView.ts';
  const tree = ts.createSourceFile(file, readFileSync(join(dir, file), 'utf8'), ts.ScriptTarget.Latest, true);
  const view = tree.statements.find(s => ts.isClassDeclaration(s) && s.name?.text === 'TaskChuteView');
  const methods = ['setupEventListeners', 'scheduleExternalStateChangeProcessing', 'isPathWithinDirectory',
    'getDayState', 'ensureDayStateForDate', 'parseDateString'].map(name => {
    const matches = view.members.filter(m => ts.isMethodDeclaration(m) && m.name.getText() === name);
    assert.equal(matches.length, 1, name);
    return matches[0].getText();
  });
  const shim = join(dir, 'obsidian.ts');
  writeFileSync(shim, `
    export class TFile { constructor(public path: string) {} }
    export class TFolder {}
    export class Notice {}
    export const normalizePath = path => path
    export const getLanguage = () => 'en'
  `);
  return bundle(dir, `
    import { TFile } from 'obsidian'
    export { TFile }
    export { DayStateStoreService as Store } from './src/services/DayStateStoreService'
    export { DayStatePersistenceService as Files } from './src/services/DayStatePersistenceService'
    class TaskNoteWatcher { start() {} }
    export class View { ${methods.join('\n')} }
  `, { '@': join(dir, 'src'), obsidian: shim });
}

export function open({ TFile, Store, Files, View }, box, day, path, events) {
  const handlers = new Map();
  const vault = {
    on: (name, fn) => handlers.set(name, fn),
    getAbstractFileByPath: key => existsSync(box.path(key)) ? new TFile(key) : null,
    read: async file => box.read(file.path),
    modify: async (file, text) => {
      assert.equal(file.path, path);
      box.write(file.path, text);
      events.push('plugin.modify');
    },
    create: async (key, text) => {
      assert.equal(key, path);
      box.write(key, text, 'wx');
      events.push('plugin.create');
    },
  };
  const plugin = { app: { vault }, settings: {},
    pathManager: { getLogDataPath: () => 'TaskChute/Log', ensureFolderExists: async () => {} } };
  plugin.dayStateService = new Files(plugin);
  const files = plugin.dayStateService.forView?.() ?? plugin.dayStateService;
  const view = new View();
  const getCurrentDateString = () => day;
  const store = new Store({ dayStateService: files, getCurrentDateString,
    parseDateString: key => view.parseDateString(key) });
  Object.assign(view, {
    app: plugin.app, plugin, dayStateFiles: files, dayStateManager: store, getCurrentDateString,
    taskKeyboardController: { initialize() {} }, registerManagedEvent() {}, registerManagedDisposer() {},
    stateFileModifyPendingMonthKeys: new Set(),
  });
  view.setupEventListeners();
  const read = async () => structuredClone((await view.getDayState(day)).comments ?? []);
  async function append() {
    let saving;
    const persist = store.persist.bind(store);
    store.persist = key => (saving = persist(key));
    const comment = await store.addCommentTo(day, { text: '別日の記録', at: Date.parse(day + 'T10:00:00+09:00') });
    assert(saving && comment?.id && comment.text === '別日の記録');
    await saving;
    events.push('plugin.persisted');
    return comment;
  }
  async function notify(event = 'modify') {
    const merge = files.mergeExternalChange.bind(files);
    const months = [];
    files.mergeExternalChange = async key => {
      const result = await merge(key);
      months.push(key);
      events.push('merge:' + key);
      return result;
    };
    const reload = Promise.withResolvers();
    view.reloadTasksAndRestore = async options => reload.resolve(options.clearDayStateCache);
    events.push('notify.' + event);
    handlers.get(event)(new TFile(path));
    let timer;
    try {
      const limit = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('UNREACHED reload')), 2000);
      });
      assert.equal(await Promise.race([reload.promise, limit]), 'none');
      assert.deepEqual(months, [day.slice(0, 7)]);
      events.push('reload');
    } finally {
      clearTimeout(timer);
    }
  }
  return { read, append, notify };
}
