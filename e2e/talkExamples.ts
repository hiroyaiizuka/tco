/**
 * Taking the Plan A `tco` commands out of a `goal talk` / `project talk` prompt
 * so a test can run them as written (the CLI E2E and the plugin E2E share it).
 */

/** What the tests put in place of the prompt's placeholders. */
export const EXAMPLE_VALUES: Readonly<Record<string, string>> = {
  '<子ゴール名>': '子ゴール案',
  '<達成ライン>': '達成の線',
  '<タスク名>': 'タスク案',
  '<目的>': '目的の案',
  '<記録の1行>': '記録の案',
  '<プロジェクト名>': 'プロジェクト案',
  '<AIへの指示>': '指示の案',
  'YYYY-MM-DD': '2027-01-15',
};

/** The words of one sh command line as the examples write them: '…' (with '\'' inside), "…" and bare words. */
export function shellWords(line: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === ' ') {
      if (word !== null) words.push(word);
      word = null;
      continue;
    }
    word ??= '';
    if (char === '\'' || char === '"') {
      const end = line.indexOf(char, i + 1);
      if (end < 0) throw new Error(`Unclosed ${char} in: ${line}`);
      word += line.slice(i + 1, end);
      i = end;
    } else if (char === '\\') {
      word += line[i + 1];
      i += 1;
    } else {
      word += char;
    }
  }
  if (word !== null) words.push(word);
  return words;
}

/** The `tco …` lines of the prompt's sh block. */
export function exampleLines(prompt: string): string[] {
  const block = prompt.match(/(`{3,})sh\n([\s\S]*?)\n\1(?!`)/)?.[2] ?? '';
  return block.split('\n').filter(line => line.startsWith('tco '));
}

const DATE_OPTIONS: ReadonlySet<string> = new Set(['--date', '--due']);

/**
 * The arguments after `tco` of one example line, placeholders filled in (`values` over EXAMPLE_VALUES):
 * `YYYY-MM-DD` only as the value of `--date` / `--due`, a `<…>` slot only as a whole word or a whole
 * `--option=<…>` value. The vault root and note paths stay as written, even when they hold the same text.
 */
export function exampleArgs(line: string, values: Readonly<Record<string, string>> = {}): string[] {
  const filled: Readonly<Record<string, string>> = { ...EXAMPLE_VALUES, ...values };
  const words = shellWords(line).slice(1);
  return words.map((word, i) => {
    if (word === 'YYYY-MM-DD') return i > 0 && DATE_OPTIONS.has(words[i - 1]) ? filled[word] : word;
    const slot = /^(--[a-z-]+=)?(<[^<>]+>)$/.exec(word);
    return slot ? `${slot[1] ?? ''}${filled[slot[2]] ?? slot[2]}` : word;
  });
}

/** The task names the prompt lists under "このプロジェクトにある今のタスク：". */
export function listedTasks(prompt: string): string[] {
  const lines = prompt.split('\n');
  const start = lines.indexOf('このプロジェクトにある今のタスク：');
  if (start < 0) return [];
  const names: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith('  - ')) break;
    names.push(line.slice(4));
  }
  return names;
}
