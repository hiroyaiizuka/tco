import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const REPO_FILE = /^https:\/\/github\.com\/hiroyaiizuka\/tco\/(?:blob|tree)\/main\/([^#?]*)(?:#(.*))?$/;
const FILES = ['README.md', 'AGENTS.md', ...['docs', 'skills'].flatMap(dir => readdirSync(join(ROOT, dir))
  .filter(name => name.endsWith('.md')).map(name => `${dir}/${name}`))];

const read = (path: string) => readFileSync(join(ROOT, path), 'utf-8');

function outsideFences(markdown: string): string[] {
  let fence: string | undefined;
  return markdown.split('\n').map(line => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (fence !== undefined) {
      if (marker !== undefined && line.trim() === marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      return '';
    }
    if (marker !== undefined) fence = marker;
    return marker === undefined ? line : '';
  });
}

/**
 * GitHub's heading id: the rendered text lowercased, every character but a word character
 * (letters, marks, decimal digits, `_`), a space or `-` dropped, each space turned into `-`.
 */
function slug(heading: string): string {
  return heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .toLowerCase()
    .replace(/[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');
}

/** Heading ids in order. A taken id gets the next `-<n>` for its base, as github-slugger numbers them. */
function anchors(markdown: string): Set<string> {
  const ids = new Set<string>();
  const counts = new Map<string, number>();
  for (const line of outsideFences(markdown)) {
    const text = line.match(/^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/)?.[1];
    if (text === undefined) continue;
    const base = slug(text);
    let id = base;
    while (ids.has(id)) {
      const count = (counts.get(base) ?? 0) + 1;
      counts.set(base, count);
      id = `${base}-${count}`;
    }
    ids.add(id);
  }
  return ids;
}

/** Inline links and images, and the destinations of reference definitions (`[name]: url`). */
function links(markdown: string): string[] {
  return outsideFences(markdown).flatMap(line => {
    const prose = line.replace(/(`+).+?\1/g, '``');
    const inline = [...prose.matchAll(/!?\[(?:[^\]\\]|\\.)*\]\(\s*<?([^\s<>)]+)>?(?:\s+"[^"]*")?\s*\)/g)].map(match => match[1]);
    const definition = prose.match(/^ {0,3}\[[^\]]+\]:\s*<?([^\s<>]+)>?/)?.[1];
    return definition === undefined ? inline : [...inline, definition];
  });
}

/** The repository file a link points at, or `undefined` for a page outside this repository. */
function target(from: string, href: string): { path: string; anchor?: string } | undefined {
  const repo = href.match(REPO_FILE);
  if (repo) return { path: posix.normalize(decodeURIComponent(repo[1]) || '.'), anchor: repo[2] };
  if (/^[a-z][a-z\d+.-]*:/i.test(href)) return undefined;
  const [path, anchor] = href.split('#');
  return { path: path === '' ? from : posix.join(posix.dirname(from), decodeURIComponent(path)), anchor };
}

function brokenLinks(file: string): string[] {
  return links(read(file)).flatMap(href => {
    const to = target(file, href);
    if (to === undefined) return [];
    if (to.path.startsWith('..') || !existsSync(join(ROOT, to.path))) return [`${href}: no such file`];
    if (to.anchor === undefined) return [];
    if (!to.path.endsWith('.md')) return [`${href}: a heading in a file that is not Markdown`];
    return anchors(read(to.path)).has(decodeURIComponent(to.anchor)) ? [] : [`${href}: no such heading in ${to.path}`];
  });
}

describe('Markdown links in README.md, AGENTS.md, docs/ and skills/', () => {
  it.each(FILES)('%s links only to files and headings that exist', file => {
    expect(brokenLinks(file)).toEqual([]);
  });

  it('README.md has no relative link, since npm shows it on the package page away from the repository', () => {
    expect(links(read('README.md')).filter(href => !href.startsWith('https://'))).toEqual([]);
  });

  it('README.md reaches each guide in docs/ through a GitHub URL', () => {
    const guides = links(read('README.md')).flatMap(href => {
      const to = href.match(REPO_FILE) ? target('README.md', href) : undefined;
      return to ? [to.path] : [];
    });
    expect([...new Set(guides)].filter(path => path.startsWith('docs/')).sort())
      .toEqual(['docs/commands-ai-goals.md', 'docs/commands.md', 'docs/development.md']);
  });

  it('builds heading ids the way GitHub rendered them', () => {
    expect([...anchors([
      '# tco - TaskChute for Obsidian CLI',
      '### 書かずに試す：`--dry-run` と `TCO_READONLY=1`',
      '### `tco ai link` / `tco ai unlink` - AI タスクを人間タスクに連動させる',
      '  ## 手順① x² Ⓐ',
      '```bash',
      '# 今日のタスクを表示',
      '```',
      '````markdown',
      '```bash',
      '# まだコードブロックの中',
      '````',
      '## Setup',
      '## Setup-1',
      '## Setup',
      '## Setup',
    ].join('\n'))]).toEqual([
      'tco---taskchute-for-obsidian-cli',
      '書かずに試す--dry-run-と-tco_readonly1',
      'tco-ai-link--tco-ai-unlink---ai-タスクを人間タスクに連動させる',
      '手順-x-ⓐ',
      'setup',
      'setup-1',
      'setup-2',
      'setup-3',
    ]);
  });
});
