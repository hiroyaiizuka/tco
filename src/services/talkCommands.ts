/**
 * Plan A (tco only, not in the plugin): the dry-run-first `tco` commands that
 * take the place of the plugin's proposal file in `tco goal talk` / `tco project talk`.
 *
 * Every command carries `--vault <the vault the prompt was made from>`, so a
 * write lands in that vault whatever TCO_VAULT_PATH or ~/.tcorc say later. A
 * command is left out, and a note says why, when a value it needs cannot be
 * written safely: a path with a control character (it would break the line or
 * the code block), or a note whose `[[link]]` would not lead back to it.
 */

const COMMAND_HEADING = 'tco での書き方（先に `--dry-run` で見せて、私が OK したら `--dry-run` を外して実行）：';
/**
 * First line of the sh block: the AI fills `'<…>'` in place, so `$`, `` ` `` and `"` in what it writes stay as
 * text; names and lines come after `--`, so one that starts with `-` is not read as an option.
 */
const QUOTING = '# sh（bash・zsh）の書き方。\'<…>\' は外側の \' を残して中身だけ書き換える（中の \' は \'\\\'\' と書く。$ や ` をシェルに展開させないため）。-- より後ろは名前や文として読まれる（- で始まってもよい）';
const RETAKE = '名前を変えたら、この依頼文を出した tco のコマンドを新しい名前で打ち直して取り直してください。';

const NOTES = {
  vaultControl:
    '※ Vault のフォルダのパスに改行などの制御文字を含むため、tco のコマンドは載せていません。書き込む前に、フォルダ名の変更を私に相談してください。',
  goalControl:
    `※ このゴールのノートのパスに改行などの制御文字を含むため、このゴールを指すコマンドは載せていません。書き込む前にノート名やフォルダ名の変更を私に相談し、${RETAKE}`,
  goalLink:
    `※ このゴールの [[リンク]] がこのゴールに戻らない（名前にリンクで使えない文字がある、同じ名前のノートがあるなど）ため、子ゴール・タスク・プロジェクトをこのゴールにつなぐコマンドは載せていません。つなぐ前にノート名の変更を私に相談し、${RETAKE}`,
  projectPathControl:
    `※ このプロジェクトのノートのパスに改行などの制御文字を含むため、AI への指示を書くコマンドは載せていません。書き込む前にフォルダ名の変更を私に相談し、${RETAKE}`,
  projectInstructions:
    '※ このプロジェクトの AI への指示（`ai_instructions` のリンク先）と、tco が指示を書き込むファイルが同じにならない（Markdown 以外のファイルを指している、古い形の指示ノートで新しい AI の部屋に移る、frontmatter の書き方がプラグインと違うなど）ため、AI への指示を書くコマンドは載せていません。指示を変える前に、どのファイルに書くかを私と確かめてください。',
  projectControl:
    `※ このプロジェクトのノートのパスに改行などの制御文字を含むため、このプロジェクトを指すコマンドは載せていません。書き込む前にノート名やフォルダ名の変更を私に相談し、${RETAKE}`,
  projectLink:
    `※ このプロジェクトの [[リンク]] がこのプロジェクトに戻らない（名前にリンクで使えない文字がある、同じ名前のノートがあるなど）ため、タスクをこのプロジェクトにつなぐコマンドは載せていません。つなぐ前にノート名の変更を私に相談し、${RETAKE}`,
  projectContent:
    '※ `update.content`（プロジェクトのノートの本文）はファイルを直接書き換えず、見出しに沿った本文案をこのターミナルに出して私に確認してください。',
} as const;

type NoteKey = keyof typeof NOTES;

export interface GoalCommandTarget {
  /** Absolute path of the vault the prompt was made from. */
  vaultRoot: string;
  /** Vault-relative path of the goal note. */
  goalVaultPath: string;
  /** True when `[[link]]` to the goal would not lead back to it. */
  linkUnresolvable: boolean;
}

export interface ProjectCommandTarget {
  /** Absolute path of the vault the prompt was made from. */
  vaultRoot: string;
  /** Vault-relative path of the project note. */
  projectVaultPath: string;
  /** The `[[...]]` value `tco add --project` writes as the task's `project`. */
  projectLinkValue: string;
  /** True when `projectLinkValue` would not lead back to the project note. */
  linkUnresolvable: boolean;
  /**
   * True when `tco project edit --instructions` would not write the AI instructions the prompt names (another
   * file, or a new AI room in place of the linked one), so its example is left out. Decided in brainstorm only, the
   * one mode with that example (false in advance).
   */
  instructionsElsewhere: boolean;
}

/** Single-quotes a value for a POSIX shell (`'` -> `'\''`). */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, '\'\\\'\'')}'`;
}

/** Whether `value` holds a character that would break a line of the prompt: C0, DEL, NEL, LS or PS. */
export function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f || code === 0x85 || code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}

/** A vault-relative path as a positional argument: `./` first when it starts with `-`, so it is not read as an option. */
function positional(path: string): string {
  return path.startsWith('-') ? `./${path}` : path;
}

function tcoIn(vaultRoot: string): string {
  return `tco --vault ${shellQuote(vaultRoot)}`;
}

/** A value for the AI to fill in, single-quoted like every other argument. */
function slot(label: string): string {
  return `'<${label}>'`;
}

/** A code fence longer than any run of backticks in `lines` (a path may hold ```), and at least 3. */
function fenceFor(lines: readonly string[]): string {
  const runs = lines.flatMap(line => line.match(/`+/g) ?? []).map(run => run.length);
  return '`'.repeat(Math.max(3, ...runs.map(length => length + 1)));
}

function commandBlock(examples: readonly string[], notes: ReadonlySet<NoteKey>): string[] {
  const fence = fenceFor(examples);
  const block = examples.length > 0 ? [COMMAND_HEADING, `${fence}sh`, QUOTING, ...examples, fence] : [];
  const order: NoteKey[] = [
    'projectContent', 'vaultControl', 'goalControl', 'goalLink', 'projectPathControl', 'projectInstructions', 'projectControl', 'projectLink',
  ];
  return [...block, ...order.filter(key => notes.has(key)).map(key => NOTES[key])];
}

/** The commands for `tco goal talk`: child goals, tasks and projects linked to the goal, then its own edit and log. */
export function goalCommandLines(target: GoalCommandTarget): string[] {
  if (hasControlChars(target.vaultRoot)) return commandBlock([], new Set(['vaultControl']));
  if (hasControlChars(target.goalVaultPath)) return commandBlock([], new Set(['goalControl']));
  const tco = tcoIn(target.vaultRoot);
  const goal = shellQuote(target.goalVaultPath);
  const goalArg = shellQuote(positional(target.goalVaultPath));
  const linked = target.linkUnresolvable
    ? []
    : [
        '# 子ゴールを足す（`goals`。目的や `due` が未定ならそのオプションを省く）',
        `${tco} goal add --parent=${goal} --purpose=${slot('目的')} --success-line=${slot('達成ライン')} --due YYYY-MM-DD --dry-run --json -- ${slot('子ゴール名')}`,
        '# タスクを足す（`tasks`。`date` が null／未定なら `--date` を省く）',
        `${tco} add --goal=${goal} --date YYYY-MM-DD --dry-run --json -- ${slot('タスク名')}`,
        '# プロジェクトを作ってこのゴールにつなぐ（同じ名前でも番号を足して新しく作られるので、打ち直す前に次の行の `project list` で確かめる）',
        `${tco} project add --goal=${goal} --dry-run --json -- ${slot('プロジェクト名')}`,
        `${tco} project list --json`,
      ];
  return commandBlock([
    ...linked,
    '# 目的や達成ラインを直す（`update.purpose` / `update.successLine`。変えない方のオプションは省く）',
    `${tco} goal edit ${goalArg} --purpose=${slot('目的')} --success-line=${slot('達成ライン')} --dry-run --json`,
    '# わかったこと・決めたことを記録する（`log`。tco が今日の日付を頭に付ける。日付は選べないので、別の日に決めたことなら本文にその日付を書く）',
    `${tco} goal log ${goalArg} --dry-run --json -- ${slot('記録の1行')}`,
  ], new Set(target.linkUnresolvable ? ['goalLink'] : []));
}

/** The commands for `tco project talk`: the AI instructions (brainstorm only), then tasks linked to the project. */
export function projectCommandLines(target: ProjectCommandTarget, mode: 'brainstorm' | 'advance'): string[] {
  const contentNote: NoteKey[] = mode === 'brainstorm' ? ['projectContent'] : [];
  if (hasControlChars(target.vaultRoot)) return commandBlock([], new Set(['vaultControl', ...contentNote]));
  const tco = tcoIn(target.vaultRoot);
  const notes = new Set<NoteKey>(contentNote);
  const examples: string[] = [];
  const linkControl = hasControlChars(target.projectLinkValue);
  if (mode === 'brainstorm') {
    if (hasControlChars(target.projectVaultPath)) {
      if (!linkControl) notes.add('projectPathControl');
    } else if (target.instructionsElsewhere) {
      notes.add('projectInstructions');
    } else {
      examples.push(
        '# このプロジェクトの AI への指示を書く（`update.instructions`）',
        `${tco} project edit ${shellQuote(positional(target.projectVaultPath))} --instructions=${slot('AIへの指示')} --dry-run --json`,
      );
    }
  }
  if (linkControl) {
    notes.add('projectControl');
  } else if (target.linkUnresolvable) {
    notes.add('projectLink');
  } else {
    examples.push(
      mode === 'brainstorm'
        ? '# タスクをこのプロジェクトにつないで足す（`tasks`。`date` が null／未定なら `--date` を省く。タスク名をプロジェクトのノート名と同じにしない）'
        : '# タスクをこのプロジェクトにつないで足す（`date` が null／未定なら `--date` を省く。タスク名をプロジェクトのノート名と同じにしない）',
      `${tco} add --project=${shellQuote(target.projectLinkValue)} --date YYYY-MM-DD --dry-run --json -- ${slot('タスク名')}`,
    );
  }
  return commandBlock(examples, notes);
}
