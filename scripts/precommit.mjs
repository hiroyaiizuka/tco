#!/usr/bin/env node
// コミット前：ステージしたファイルを eslint --fix で整えてから、もう一度チェックする。
// 一部だけステージしたファイルは直さない（ステージしていない変更までコミットに入るため）。チェックだけする。
import { spawnSync } from 'node:child_process';

const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...opts });
const list = (args) => run('git', args).stdout.split('\0').filter(Boolean);
const target = /\.(ts|tsx|js|mjs)$/;

const staged = list(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']).filter((f) => target.test(f));
if (staged.length === 0) process.exit(0);

const unstaged = new Set(list(['diff', '--name-only', '-z']));
const fixable = staged.filter((f) => !unstaged.has(f));
const eslint = ['node_modules/eslint/bin/eslint.js', '--no-warn-ignored'];

if (fixable.length > 0) {
	run(process.execPath, [...eslint, '--fix', ...fixable], { stdio: 'ignore' });
	run('git', ['add', '--', ...fixable]);
}

const check = run(process.execPath, [...eslint, ...staged], { stdio: 'inherit' });
process.exit(check.status ?? 1);
