import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Command } from 'commander';
import { createProgram } from '../../src/cli';
import { SKILLS } from '../../src/services/skills';
import { TCO_VERSION } from '../../src/utils/version';

/** What a guide may write after `tco`: each command's options (with the ones above it) and its subcommands. */
interface CommandSpec {
  path: string;
  /** Option flag → whether it takes a value. */
  options: Map<string, boolean>;
  subcommands: Map<string, CommandSpec>;
}

const HELP_FLAGS: [string, boolean][] = [['--help', false], ['-h', false]];

function specOf(command: Command, path: string, inherited: Map<string, boolean>): CommandSpec {
  const options = new Map([...inherited, ...HELP_FLAGS]);
  for (const option of command.options) {
    const takesValue = option.required || option.optional;
    if (option.long) options.set(option.long, takesValue);
    if (option.short) options.set(option.short, takesValue);
  }
  const globals = path === 'tco' ? options : inherited;
  return {
    path,
    options,
    subcommands: new Map(command.commands.map(sub => [sub.name(), specOf(sub, `${path} ${sub.name()}`, globals)])),
  };
}

const PROGRAM = specOf(createProgram(), 'tco', new Map());

/** A guide's code, line by line: a line of a fenced block that is not a shell comment, or the code spans of a prose line. */
function codeLines(markdown: string): string[][] {
  const lines: string[][] = [];
  let fenced = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
    } else if (fenced) {
      if (!/^\s*#/.test(line)) lines.push([line]);
    } else {
      lines.push([...line.matchAll(/`([^`]+)`/g)].map(span => span[1]));
    }
  }
  return lines;
}

function codeIn(markdown: string): string[] {
  return codeLines(markdown).flat();
}

const SHELL_OPERATOR = /^(\|\||&&|[|;])$/;

/** Each `tco …` run in a piece of code (after environment variables, if any), as its words after `tco`. */
function invocationsIn(code: string): string[][] {
  const segments: string[][] = [[]];
  for (const token of code.match(/[A-Z_][A-Z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s"'|;]*)|"[^"]*"|'[^']*'|\|\||&&|[|;]|[^\s"'|;]+/g) ?? []) {
    if (SHELL_OPERATOR.test(token)) segments.push([]);
    else segments[segments.length - 1].push(token);
  }
  return segments.flatMap(words => {
    const start = words.findIndex(word => !/^[A-Z_][A-Z0-9_]*=/.test(word));
    return words[start] === 'tco' ? [words.slice(start + 1)] : [];
  });
}

const isPlaceholder = (word: string): boolean => /^["'<]/.test(word);

/** The command a run reaches, and the commands and options it names that tco does not have. */
function walk(words: string[]): { spec: CommandSpec; problems: string[] } {
  const problems: string[] = [];
  let spec = PROGRAM;
  let atCommand = true;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === '--') {
      if (atCommand && spec.subcommands.size > 0) problems.push(`${spec.path}: -- before a command`);
      problems.push(...words.slice(i + 1).filter(after => spec.options.has(after.split('=')[0])).map(after => `${spec.path}: option ${after} after --`));
      break;
    }
    if (word.startsWith('-') && word !== '-') {
      const flag = word.split('=')[0];
      const takesValue = spec.options.get(flag);
      if (takesValue === undefined) problems.push(`${spec.path}: no option ${flag}`);
      else if (takesValue && !word.includes('=')) i++;
    } else if (atCommand && spec.subcommands.size > 0) {
      const sub = spec.subcommands.get(word);
      if (sub) {
        spec = sub;
      } else {
        if (!isPlaceholder(word)) problems.push(`${spec.path}: no command ${word}`);
        atCommand = false;
      }
    } else {
      atCommand = false;
    }
  }
  return { spec, problems };
}

function allSpecs(spec: CommandSpec): CommandSpec[] {
  return [spec, ...[...spec.subcommands.values()].flatMap(allSpecs)];
}

/**
 * The problems of one line's runs, and of the options it names alone: beside
 * a run (`tco add <name>` … `--goal`) each must belong to one of the line's
 * commands, and on a line with no run, to some command.
 */
function problemsInLine(pieces: string[]): string[] {
  const runs = pieces.flatMap(invocationsIn).map(walk);
  const specs = runs.length > 0 ? runs.map(run => run.spec) : allSpecs(PROGRAM);
  const flags = pieces.filter(piece => /^--?[a-z]/i.test(piece))
    .flatMap(piece => piece.split(/\s+/).filter(word => word.startsWith('-')).map(word => word.split('=')[0]));
  const commands = runs.length > 0 ? runs.map(run => run.spec.path).join(', ') : 'any command';
  return [
    ...runs.flatMap(run => run.problems),
    ...flags.filter(flag => !specs.some(spec => spec.options.has(flag))).map(flag => `${commands}: no option ${flag}`),
  ];
}

function problemsInGuide(markdown: string): string[] {
  return codeLines(markdown).flatMap(problemsInLine);
}

/** The commands that only read. Leaving one out fails a guide that runs it; a write left out of a list of writes would pass unseen. */
const READ_COMMANDS = new Set([
  'tco doctor', 'tco today', 'tco list', 'tco show', 'tco context', 'tco log', 'tco ai logs', 'tco ai wait',
  'tco goal list', 'tco goal tree', 'tco goal show', 'tco goal talk',
  'tco project list', 'tco project show', 'tco project talk', 'tco skills list', 'tco skills get',
]);

/** The runs in a guide's code blocks that write with no earlier `--dry-run` of the same run to show the person. */
function writesWithoutPreview(markdown: string): string[] {
  const blocks = (markdown.match(/^```sh\n[\s\S]*?^```$/gm) ?? []).join('\n');
  const previewed = new Set<string>();
  const unseen: string[] = [];
  for (const words of codeIn(blocks).flatMap(invocationsIn)) {
    const run = words.filter(word => word !== '--dry-run').join(' ');
    if (words.includes('--dry-run')) previewed.add(run);
    else if (!READ_COMMANDS.has(walk(words).spec.path) && !previewed.has(run)) unseen.push(`tco ${run}`);
  }
  return unseen;
}

/** Every command a person can run: the ones without subcommands, by their full path. */
function leafCommands(spec: CommandSpec): string[] {
  if (spec.subcommands.size === 0) return [spec.path];
  return [...spec.subcommands.values()].flatMap(leafCommands);
}

describe('the bundled guides', () => {
  it.each(SKILLS.map(skill => [skill.name, skill.body]))('%s names only commands and options this tco has', (_name, body) => {
    expect(codeIn(body).flatMap(invocationsIn).length).toBeGreaterThan(10);
    expect(problemsInGuide(body)).toEqual([]);
  });

  it.each(['calendar', 'import'])('%s shows the --dry-run of every write in its code blocks before the write', name => {
    expect(writesWithoutPreview(SKILLS.find(skill => skill.name === name)!.body)).toEqual([]);
  });

  it('the tco guide names every command, so a new command shows up in it', () => {
    const tco = SKILLS.find(skill => skill.name === 'tco')!;
    const named = new Set(codeIn(tco.body).flatMap(invocationsIn).map(words => walk(words).spec.path));

    expect(leafCommands(PROGRAM).filter(path => !named.has(path))).toEqual([]);
  });

  it('the sample SKILL.md for Claude Code only points at the guides, with a name, description and version marker', () => {
    const sample = readFileSync(resolve(__dirname, '../../skills/SKILL.md'), 'utf-8').replace(/\r\n/g, '\n');

    expect(sample).toMatch(/^---\nname: tco\ndescription: \S.*\n---\n/);
    expect(sample).toContain(`---\n<!-- tco-skill ${TCO_VERSION} -->\n`);
    expect(codeIn(sample).flatMap(invocationsIn)).toEqual([['skills', 'get', 'tco'], ['skills', 'get', 'goals'], ['skills', 'get', 'import'], ['skills', 'get', 'calendar']]);
    expect(problemsInGuide(sample)).toEqual([]);
  });

  it('the README shows the sample SKILL.md as it is, for people to copy by hand', () => {
    const lf = (path: string): string => readFileSync(resolve(__dirname, '../..', path), 'utf-8').replace(/\r\n/g, '\n');

    expect(lf('README.md')).toContain(`\`\`\`markdown\n${lf('skills/SKILL.md')}\`\`\`\n`);
  });
});

describe('the guide check', () => {
  it('finds a command tco does not have, in a code span and in a code block', () => {
    expect(problemsInGuide('Run `tco frobnicate --json`.')).toEqual(['tco: no command frobnicate']);
    expect(problemsInGuide('```sh\ntco goal frob\n```')).toEqual(['tco goal: no command frob']);
  });

  it('finds an option the command does not have, also after a value', () => {
    expect(problemsInGuide('`tco add "x" --goal "目的" --colour red`')).toEqual(['tco add: no option --colour']);
    expect(problemsInGuide('`tco list --date today`')).toEqual(['tco list: no option --date']);
  });

  it('finds an option after a quoted value that holds a shell operator', () => {
    expect(problemsInGuide('`tco add "A; B && C | D" --colour red`')).toEqual(['tco add: no option --colour']);
  });

  it('checks a run after environment variables with quoted values', () => {
    expect(problemsInGuide('```sh\nHOME="$tmp/home" TCO_VAULT_PATH=\'/v x\' tco add "y" --colour\n```')).toEqual(['tco add: no option --colour']);
  });

  it('checks an option named alone against the commands on the same line, or any command', () => {
    expect(problemsInGuide('| `tco add <name>` | 足す（`--goal` `--remind`、`--colour`） |')).toEqual(['tco add: no option --colour']);
    expect(problemsInGuide('`--focus` は `tco review <taskId>` でも直せる。`--month <YYYY-MM>` は `tco log`')).toEqual([]);
    expect(problemsInGuide('`--dry-run` と `--energy` と `--colour` を付ける')).toEqual(['any command: no option --colour']);
  });

  it('accepts global options, placeholders, values, pipes and environment variables', () => {
    expect(problemsInGuide([
      '`tco --vault /tmp/v list today --json`',
      '`TCO_READONLY=1 tco stop <taskId> --comment "済んだ" --focus 4 --energy 3`',
      '`cat p.md | tco add "x" --ai --prompt-file - --dry-run`',
      '`tco <コマンド> --help`',
      '`tco edit <taskId> --no-goal`',
      '`tco skills get tco`',
      '```sh\n# tco nonsense in a comment\ntco ai logs --limit=5\n```',
    ].join('\n'))).toEqual([]);
  });

  it('reads a word after -- as a value, and finds an option of the command written after --', () => {
    expect(problemsInGuide('`tco add --date 2026-12-18 --json -- \'-x\'`')).toEqual([]);
    expect(problemsInGuide('`tco add --date 2026-12-18 --json -- -1日`')).toEqual([]);
    expect(problemsInGuide('`tco add --date 2026-12-18 -- \'-x\' --dry-run`')).toEqual(['tco add: option --dry-run after --']);
    expect(problemsInGuide('`tco add --colour -- \'-x\'`')).toEqual(['tco add: no option --colour']);
    expect(problemsInGuide('`tco project -- show \'-x\'`')).toEqual(['tco project: -- before a command']);
  });

  it('finds a write with no --dry-run of the same run before it', () => {
    const block = (...lines: string[]): string => ['```sh', ...lines, '```', ''].join('\n');
    const restore = 'tco restore <taskId> --date 2026-12-14';

    expect(writesWithoutPreview(block(`${restore} --json`))).toEqual([`${restore} --json`]);
    expect(writesWithoutPreview(block(`${restore} --json`, `${restore} --dry-run --json`))).toEqual([`${restore} --json`]);
    expect(writesWithoutPreview(block(`${restore} --dry-run --json`) + block('tco list --json', `${restore} --json`))).toEqual([]);
    expect(writesWithoutPreview(block('tco today --json', 'tco show <taskId>', 'tco context <taskId>', 'tco doctor', 'tco project list'))).toEqual([]);
  });

  it('skips words that only contain tco', () => {
    expect(problemsInGuide('`~/.tcorc`, `<!-- tco-skill tco 0.1.0 -->`, `node dist/tco.js nonsense`, `npm i -g tco`')).toEqual([]);
  });
});
