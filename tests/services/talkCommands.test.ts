import { execFileSync } from 'node:child_process';

import {
  goalCommandLines,
  hasControlChars,
  projectCommandLines,
  shellQuote,
} from '../../src/services/talkCommands';

// Plan A (tco only): the `tco` commands in `goal talk` / `project talk`, and what is left out when a value cannot be used.

const HEADING = 'tco での書き方（先に `--dry-run` で見せて、私が OK したら `--dry-run` を外して実行）：';
const QUOTING = '# sh（bash・zsh）の書き方。\'<…>\' は外側の \' を残して中身だけ書き換える（中の \' は \'\\\'\' と書く。$ や ` をシェルに展開させないため）。-- より後ろは名前や文として読まれる（- で始まってもよい）';
const RETAKE = '名前を変えたら、この依頼文を出した tco のコマンドを新しい名前で打ち直して取り直してください。';
const GOAL_LINK_NOTE =
  `※ このゴールの [[リンク]] がこのゴールに戻らない（名前にリンクで使えない文字がある、同じ名前のノートがあるなど）ため、子ゴール・タスク・プロジェクトをこのゴールにつなぐコマンドは載せていません。つなぐ前にノート名の変更を私に相談し、${RETAKE}`;
const GOAL_CONTROL_NOTE =
  `※ このゴールのノートのパスに改行などの制御文字を含むため、このゴールを指すコマンドは載せていません。書き込む前にノート名やフォルダ名の変更を私に相談し、${RETAKE}`;
const PROJECT_LINK_NOTE =
  `※ このプロジェクトの [[リンク]] がこのプロジェクトに戻らない（名前にリンクで使えない文字がある、同じ名前のノートがあるなど）ため、タスクをこのプロジェクトにつなぐコマンドは載せていません。つなぐ前にノート名の変更を私に相談し、${RETAKE}`;
const PROJECT_PATH_CONTROL_NOTE =
  `※ このプロジェクトのノートのパスに改行などの制御文字を含むため、AI への指示を書くコマンドは載せていません。書き込む前にフォルダ名の変更を私に相談し、${RETAKE}`;
const PROJECT_INSTRUCTIONS_NOTE =
  '※ このプロジェクトの AI への指示（`ai_instructions` のリンク先）と、tco が指示を書き込むファイルが同じにならない（Markdown 以外のファイルを指している、古い形の指示ノートで新しい AI の部屋に移る、frontmatter の書き方がプラグインと違うなど）ため、AI への指示を書くコマンドは載せていません。指示を変える前に、どのファイルに書くかを私と確かめてください。';
const PROJECT_CONTROL_NOTE =
  `※ このプロジェクトのノートのパスに改行などの制御文字を含むため、このプロジェクトを指すコマンドは載せていません。書き込む前にノート名やフォルダ名の変更を私に相談し、${RETAKE}`;
const VAULT_CONTROL_NOTE =
  '※ Vault のフォルダのパスに改行などの制御文字を含むため、tco のコマンドは載せていません。書き込む前に、フォルダ名の変更を私に相談してください。';
const CONTENT_NOTE =
  '※ `update.content`（プロジェクトのノートの本文）はファイルを直接書き換えず、見出しに沿った本文案をこのターミナルに出して私に確認してください。';

const CONTROL_SAMPLES = ['\n', '\r', '\t', '\u0000', '\u001f', '\u007f', '\u0085', ' ', ' '];

describe('Plan A tco commands (talkCommands)', () => {
  it('shellQuote single-quotes for a POSIX shell', () => {
    expect(shellQuote('a\'b $(x) `y`')).toBe('\'a\'\\\'\'b $(x) `y`\'');
  });

  it('hasControlChars finds C0, DEL, NEL, LS and PS, and nothing else', () => {
    for (const char of CONTROL_SAMPLES) expect(hasControlChars(`a${char}b`)).toBe(true);
    for (const text of ['ゴール 名', ' ', '😀', '​', 'a\u0080b']) expect(hasControlChars(text)).toBe(false);
  });

  describe('goalCommandLines', () => {
    it('pins --vault on every command and puts ./ before a positional path that starts with -', () => {
      expect(goalCommandLines({ vaultRoot: '/v a/b\'c', goalVaultPath: '-Goals/-G.md', linkUnresolvable: false })).toEqual([
        HEADING,
        '```sh',
        QUOTING,
        '# 子ゴールを足す（`goals`。目的や `due` が未定ならそのオプションを省く）',
        'tco --vault \'/v a/b\'\\\'\'c\' goal add --parent=\'-Goals/-G.md\' --purpose=\'<目的>\' --success-line=\'<達成ライン>\' --due YYYY-MM-DD --dry-run --json -- \'<子ゴール名>\'',
        '# タスクを足す（`tasks`。`date` が null／未定なら `--date` を省く）',
        'tco --vault \'/v a/b\'\\\'\'c\' add --goal=\'-Goals/-G.md\' --date YYYY-MM-DD --dry-run --json -- \'<タスク名>\'',
        '# プロジェクトを作ってこのゴールにつなぐ（同じ名前でも番号を足して新しく作られるので、打ち直す前に次の行の `project list` で確かめる）',
        'tco --vault \'/v a/b\'\\\'\'c\' project add --goal=\'-Goals/-G.md\' --dry-run --json -- \'<プロジェクト名>\'',
        'tco --vault \'/v a/b\'\\\'\'c\' project list --json',
        '# 目的や達成ラインを直す（`update.purpose` / `update.successLine`。変えない方のオプションは省く）',
        'tco --vault \'/v a/b\'\\\'\'c\' goal edit \'./-Goals/-G.md\' --purpose=\'<目的>\' --success-line=\'<達成ライン>\' --dry-run --json',
        '# わかったこと・決めたことを記録する（`log`。tco が今日の日付を頭に付ける。日付は選べないので、別の日に決めたことなら本文にその日付を書く）',
        'tco --vault \'/v a/b\'\\\'\'c\' goal log \'./-Goals/-G.md\' --dry-run --json -- \'<記録の1行>\'',
        '```',
      ]);
    });

    it('leaves out the commands that write a [[link]] to an unlinkable goal, keeping edit and log', () => {
      expect(goalCommandLines({ vaultRoot: '/v', goalVaultPath: 'Goals/Goal - C#.md', linkUnresolvable: true })).toEqual([
        HEADING,
        '```sh',
        QUOTING,
        '# 目的や達成ラインを直す（`update.purpose` / `update.successLine`。変えない方のオプションは省く）',
        'tco --vault \'/v\' goal edit \'Goals/Goal - C#.md\' --purpose=\'<目的>\' --success-line=\'<達成ライン>\' --dry-run --json',
        '# わかったこと・決めたことを記録する（`log`。tco が今日の日付を頭に付ける。日付は選べないので、別の日に決めたことなら本文にその日付を書く）',
        'tco --vault \'/v\' goal log \'Goals/Goal - C#.md\' --dry-run --json -- \'<記録の1行>\'',
        '```',
        GOAL_LINK_NOTE,
      ]);
    });

    it('fences the block with more backticks than any run in a path, so ``` in a name does not close it', () => {
      const lines = goalCommandLines({ vaultRoot: '/v', goalVaultPath: 'Goals/A ```x````.md', linkUnresolvable: false });
      expect(lines[1]).toBe('`````sh');
      expect(lines.at(-1)).toBe('`````');
      expect(lines.slice(2, -1).filter(line => line.startsWith('```'))).toEqual([]);
    });

    it.each(CONTROL_SAMPLES)('gives no command for a goal path with %j, only the rename note', char => {
      expect(goalCommandLines({ vaultRoot: '/v', goalVaultPath: `Goals/A${char}\`\`\`.md`, linkUnresolvable: false }))
        .toEqual([GOAL_CONTROL_NOTE]);
    });

    it.each(CONTROL_SAMPLES)('gives no command for a vault path with %j, only the vault note', char => {
      expect(goalCommandLines({ vaultRoot: `/v${char}w`, goalVaultPath: 'Goals/G.md', linkUnresolvable: false }))
        .toEqual([VAULT_CONTROL_NOTE]);
    });
  });

  describe('projectCommandLines', () => {
    const target = {
      vaultRoot: '/v',
      projectVaultPath: '-Projects/-P.md',
      projectLinkValue: '[[-P]]',
      linkUnresolvable: false,
      instructionsElsewhere: false,
    };

    it('brainstorm: instructions then tasks, ./ before a path that starts with -, then the content note', () => {
      expect(projectCommandLines(target, 'brainstorm')).toEqual([
        HEADING,
        '```sh',
        QUOTING,
        '# このプロジェクトの AI への指示を書く（`update.instructions`）',
        'tco --vault \'/v\' project edit \'./-Projects/-P.md\' --instructions=\'<AIへの指示>\' --dry-run --json',
        '# タスクをこのプロジェクトにつないで足す（`tasks`。`date` が null／未定なら `--date` を省く。タスク名をプロジェクトのノート名と同じにしない）',
        'tco --vault \'/v\' add --project=\'[[-P]]\' --date YYYY-MM-DD --dry-run --json -- \'<タスク名>\'',
        '```',
        CONTENT_NOTE,
      ]);
    });

    it('brainstorm, when project edit would write other instructions than the prompt names: the task command and a note, no edit command', () => {
      const elsewhere = { ...target, instructionsElsewhere: true };
      expect(projectCommandLines(elsewhere, 'brainstorm')).toEqual([
        HEADING,
        '```sh',
        QUOTING,
        '# タスクをこのプロジェクトにつないで足す（`tasks`。`date` が null／未定なら `--date` を省く。タスク名をプロジェクトのノート名と同じにしない）',
        'tco --vault \'/v\' add --project=\'[[-P]]\' --date YYYY-MM-DD --dry-run --json -- \'<タスク名>\'',
        '```',
        CONTENT_NOTE,
        PROJECT_INSTRUCTIONS_NOTE,
      ]);
      expect(projectCommandLines(elsewhere, 'advance')).toEqual(projectCommandLines(target, 'advance'));
    });

    it('advance with an unlinkable name gives no command at all, only the rename note', () => {
      const lines = projectCommandLines({ ...target, projectLinkValue: '[[Project - C#]]', linkUnresolvable: true }, 'advance');
      expect(lines).toEqual([PROJECT_LINK_NOTE]);
      expect(lines.join('\n')).not.toContain('--project');
    });

    it('brainstorm with an unlinkable name keeps the instructions command and leaves out the task command', () => {
      expect(projectCommandLines({ ...target, projectLinkValue: '[[Project - C#]]', linkUnresolvable: true }, 'brainstorm')).toEqual([
        HEADING,
        '```sh',
        QUOTING,
        '# このプロジェクトの AI への指示を書く（`update.instructions`）',
        'tco --vault \'/v\' project edit \'./-Projects/-P.md\' --instructions=\'<AIへの指示>\' --dry-run --json',
        '```',
        CONTENT_NOTE,
        PROJECT_LINK_NOTE,
      ]);
    });

    it.each(CONTROL_SAMPLES)('a folder with %j drops the path command and keeps the link command', char => {
      const lines = projectCommandLines({ ...target, projectVaultPath: `P${char}/X.md`, projectLinkValue: '[[X]]' }, 'brainstorm');
      expect(lines).toEqual([
        HEADING,
        '```sh',
        QUOTING,
        '# タスクをこのプロジェクトにつないで足す（`tasks`。`date` が null／未定なら `--date` を省く。タスク名をプロジェクトのノート名と同じにしない）',
        'tco --vault \'/v\' add --project=\'[[X]]\' --date YYYY-MM-DD --dry-run --json -- \'<タスク名>\'',
        '```',
        CONTENT_NOTE,
        PROJECT_PATH_CONTROL_NOTE,
      ]);
    });

    it.each(CONTROL_SAMPLES)('a note name with %j gives no command in either mode', char => {
      const named = { ...target, projectVaultPath: `P/X${char}.md`, projectLinkValue: `[[X${char}]]` };
      expect(projectCommandLines(named, 'advance')).toEqual([PROJECT_CONTROL_NOTE]);
      expect(projectCommandLines(named, 'brainstorm')).toEqual([CONTENT_NOTE, PROJECT_CONTROL_NOTE]);
    });

    it('a vault path with a control character gives no command, only the vault note (and the content note)', () => {
      expect(projectCommandLines({ ...target, vaultRoot: '/v w' }, 'advance')).toEqual([VAULT_CONTROL_NOTE]);
      expect(projectCommandLines({ ...target, vaultRoot: '/v\nw' }, 'brainstorm')).toEqual([CONTENT_NOTE, VAULT_CONTROL_NOTE]);
    });
  });

  describe('filling in the slots as the sh block says', () => {
    const value = 'a "b" `printf x` $(printf y) $HOME it\'s \\ end';
    const slot = /<[^<>'"]+>/g;
    const posixIt = process.platform === 'win32' ? it.skip : it;

    posixIt('reaches tco as written: no $, ` or " is expanded by /bin/sh', () => {
      const lines = [
        ...goalCommandLines({ vaultRoot: '/v', goalVaultPath: 'Goals/G.md', linkUnresolvable: false }),
        ...projectCommandLines({ vaultRoot: '/v', projectVaultPath: 'P/X.md', projectLinkValue: '[[X]]', linkUnresolvable: false, instructionsElsewhere: false }, 'brainstorm'),
      ].filter(line => line.startsWith('tco --vault '));
      expect(lines).toHaveLength(8);
      for (const line of lines) {
        const slots = line.match(slot)?.length ?? 0;
        const filled = line.replace(slot, value.replace(/'/g, '\'\\\'\''));
        const out = execFileSync('/bin/sh', ['-c', `set -- ${filled.slice('tco '.length)}; printf '%s\\0' "$@"`], {
          encoding: 'utf8',
          env: { PATH: process.env.PATH, HOME: '/nowhere' },
        });
        // An option's value is joined with `=` (`--purpose=<value>`); a name or a line comes alone after `--`.
        expect(out.split('\0').filter(arg => arg === value || arg.endsWith(`=${value}`))).toHaveLength(slots);
      }
    });

    it('joins every option value with =, so a value such as --dry-run is not read as a global option', () => {
      const lines = [
        ...goalCommandLines({ vaultRoot: '/v', goalVaultPath: '-Vision/G.md', linkUnresolvable: false }),
        ...projectCommandLines({ vaultRoot: '/v', projectVaultPath: 'P/X.md', projectLinkValue: '[[X]]', linkUnresolvable: false, instructionsElsewhere: false }, 'brainstorm'),
      ].filter(line => line.startsWith('tco --vault '));
      expect(lines).toHaveLength(8);
      for (const line of lines) {
        expect({ line, spaced: line.match(/ --(?:parent|purpose|success-line|goal|instructions|project) /g) }).toEqual({ line, spaced: null });
      }
      expect(lines.join('\n')).toContain('--parent=\'-Vision/G.md\'');
    });
  });
});
