import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

function media(files, pr) {
  const labels = (pr.labels ?? []).map(label => label.name);
  const body = (pr.body ?? '').replace(/<!--[\s\S]*?-->|```[\s\S]*?```|~~~[\s\S]*?~~~/g, '');
  const interactive = labels.includes('interactive') || /^UI\s*[:：]\s*(interactive|操作あり)\s*$/im.test(body)
    || files.some(path => /(^|\/)(ui|views|components)\/.*(drag|click|gesture|controls)/i.test(path));
  const ui = interactive || labels.includes('ui') || /\(ui\)/i.test(pr.title)
    || /^UI\s*[:：]\s*(static|表示のみ)\s*$/im.test(body)
    || files.some(path => /(^|\/)(ui|views|components)\/|\.(css|tsx|jsx|vue|svelte)$/i.test(path));
  if (!ui) {
    if (!files.length || files.some(path => !/^(docs|tests|e2e|e2e-plugin|\.github|\.agents|scripts|skills)\//.test(path) && !path.endsWith('.md'))) {
      return 'warning';
    }
    return 'unrelated';
  }

  const images = new Set();
  for (const match of body.matchAll(/!\[[^\]\n]*\]\((https?:\/\/[^\s)]+)\)|<img\b[^>]*\bsrc=["'](https?:\/\/[^"']+)["']/gi)) {
    const image = (match[1] ?? match[2]).split(/[?#]/)[0];
    if (!/\.(gif|mp4|mov|webm)$/i.test(image)) images.add(image);
  }
  if (images.size < 2) return 'missing before/after';
  if (interactive && !/https?:\/\/[^\s<>"')]+\.(gif|mp4|mov|webm)(?=[?#\s<>"')]|$)/i.test(body)) {
    if (/<video\b[^>]*src=["']https:\/\//i.test(body)) return 'pass';
    if (/^https:\/\/github\.com\/user-attachments\/assets\/[\da-f-]+\s*$/im.test(body)) return 'warning';
    return 'missing recording';
  }
  return 'pass';
}

const images = '![before](https://example.org/a.png) ![after](https://example.org/b.png)';
const demo = '![demo](https://example.org/demo.gif)';
const interactive = 'UI: interactive\n';
const relative = 'UI: static\n![before](imgs/before.png) ![after](imgs/after.png)';
const inline = [...images.split(' '), demo].map(example => '`' + example + '`').join(' ');
assert.equal(media([], { body: interactive + inline }), 'missing before/after');
assert.equal(media([], { body: interactive + images + ' ``' + demo + '``' }), 'missing recording');
assert.equal(media([], { body: interactive + images + ' ' + demo }), 'pass');
assert.equal(media([], { body: relative }), 'warning');
assert.equal(media([], { body: relative }, new Set(['imgs/before.png', 'imgs/after.png'])), 'pass');
assert.equal(media([], { body: 'UI: static\n![before][a] ![after][b]\n\n[a]: imgs/a.png\n[b]: imgs/b.png' }), 'warning');
assert.equal(media([], { body: 'UI: static\n![before](imgs/before.png)' }), 'missing before/after');
console.log('Media controls passed: inline examples rejected, real recording accepted, tracked pair accepted, uncertain paths and references warned, single image rejected');
const ui = ['src/ui/Board.ts'];
const controls = ['src/ui/Drag.ts'];
assert.equal(media(ui, { body: '<!-- ' + images + ' -->' }), 'missing before/after');
assert.equal(media(ui, { body: images.replace('b.png', 'a.png') }), 'missing before/after');
assert.equal(media(ui, { body: images }), 'pass');
assert.equal(media(controls, { body: images }), 'missing recording');
assert.equal(media(controls, { body: images.replace('b.png', 'move.gif') }), 'missing before/after');
assert.equal(media(ui, { body: images + '\nUI: interactive' }), 'missing recording');
assert.equal(media(controls, { body: images + '\nhttps://github.com/user-attachments/assets/abcdef' }), 'warning');
assert.equal(media(controls, { body: images + '\n![move](https://example.org/move.gif)' }), 'pass');
assert.equal(media(['src/cli.ts'], {}), 'warning');
assert.equal(media(['docs/harness.md'], {}), 'unrelated');
console.log('Media controls passed: missing pair, duplicate, pair, missing recording, GIF, uncertain, unrelated');

if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
  const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const paths = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD'], { encoding: 'utf8' });
  const result = media(paths.split('\0').filter(Boolean), pr);
  console.log('PR media:', result);
  if (result === 'warning') {
    console.log('::warning::Confirm UI scope, before/after images and interaction video or GIF on GitHub.');
  } else if (result.startsWith('missing')) {
    console.log('::error::Attach before/after images and, for interactions, a GIF or video in the PR body.');
    process.exitCode = 1;
  }
}
