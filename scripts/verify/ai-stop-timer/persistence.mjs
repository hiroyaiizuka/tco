import assert from 'node:assert/strict';
import { TFile } from './sources.mjs';

export const day = '1970-01-01';
export const ids = rows => rows.map(t => t.instanceId);

export function memoryVault(saved, steps) {
  const file = new TFile();
  const path = 'Log/running-task.json';
  const adapter = {
    exists: async name => name === path,
    async read(name) {
      assert.equal(name, path);
      return JSON.stringify([...saved.values()]);
    },
    async write(name, json) {
      assert.equal(name, path);
      const rows = JSON.parse(json);
      saved.clear();
      for (const row of rows) saved.set(row.instanceId, row);
      steps.push(['write', rows.map(r => [r.instanceId, r.date])]);
    },
  };
  return {
    adapter,
    getAbstractFileByPath: name => name === path ? file : null,
    read: entry => adapter.read(entry === file ? path : ''),
  };
}
