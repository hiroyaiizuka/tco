# tco - TaskChute for Obsidian CLI

AIエージェント（Claude Code、Cline、Codex、Antigravity 等）がCLI経由で [TaskChute for Obsidian](https://github.com/hiroyaiizuka/taskchute-for-obsidian) (Obsidian プラグイン) のタスクデータを操作するためのCLIツールです。

完全ローカル動作。ネットワーク通信なし。Obsidian Vault 内のファイルを直接読み書きします。

## 何ができるか

- Obsidian を開かずに、TaskChute のタスクを見る・足す・直す・動かす・消す（`tco today` `tco list` `tco show` `tco add` `tco edit` `tco move` `tco delete`）。ルーチンにする、リマインダーを付ける
- タスクを始める・止める（`tco start` `tco stop`）。実行中・完了は Obsidian の TaskChute の画面にも同じに出る
- 実行ログと日次サマリーを見る（`tco log`）。AI タスクの実行ログを見る（`tco ai logs`）
- ゴールとプロジェクトを読み、タスクが何のためにあるかを AI に渡す（`tco goal` `tco project` `tco context`）。ゴール・プロジェクトのノートを作って直し、ゴールへ進捗を記録する（`tco goal add` `tco goal edit` `tco goal log` `tco project add` `tco project edit`）
- カレンダーなどの予定を、その日のタスクとして二重にならずに取り込む（`tco add --source --source-id`）。AI 向けの手順は `tco skills get calendar`
- コネクター（MCP）でつないだタスク管理などのツールから今日やる作業を選び、目印付きで二重にならずに取り込む。AI 向けの手順は `tco skills get import`
- 間違えた操作を戻す。実行を未実行に（`tco reset`）、一時削除を元に（`tco restore`）
- AI のための安全弁。使う Vault の確認（`tco doctor`）、書かずに試す（`--dry-run`）、書きを止める（`TCO_READONLY=1`）、全コマンドの JSON 出力（`--json`）
- アトミック操作による安全なデータ変更（失敗時ロールバック）
- AI 向けの使い方の手引きを同梱（`tco skills get tco`）。手引きは tco の版と一緒に配られるので、使えるコマンドとずれない

自分で tco を打つのは、入れる・Vault を指定する・確かめるの 3 回だけです。あとは Claude Code が tco を呼びます。

## インストール

コマンドは、Mac は「ターミナル」、Windows は「コマンドプロンプト」に 1 行ずつ打ちます。Windows で PowerShell に打つ人は、この節の最後の「Windows で PowerShell を使う人へ」も読んでください。

### 1. Node.js を入れる

[Node.js の公式サイト](https://nodejs.org/ja) から LTS（推奨版）をダウンロードして入れます。入ったらターミナルを開き直し、版を確かめます。`v18` 以上が出れば大丈夫です。

```bash
node -v
```

### 2. tco を入れる

```bash
npm install -g @hiroyaiizuka/tco
tco --version
```

版（`0.1.0` など）が出れば入っています。新しい版に上げる時も、同じ `npm install -g @hiroyaiizuka/tco` を打ちます。前に `git clone` と `npm link` で tco を入れていた人は、先に `npm rm -g tco` を打ってから入れます（古い `tco` が残っていると `EEXIST` で止まります）。

Mac で `EACCES`（permission denied）と出て止まった時は、Node.js の入れ物のフォルダに書けていません。次の 3 行を打ってターミナルを開き直し、もう一度 `npm install -g @hiroyaiizuka/tco` を打ちます（npm の入れ先を自分のホームの `~/.npm-global` に変えます）。

```bash
mkdir -p ~/.npm-global
npm config set prefix ~/.npm-global
echo 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.zprofile
```

### Windows で PowerShell を使う人へ

コマンドプロンプトで打てば、次の 3 つはどれも起きません。PowerShell で打つ人だけ読んでください。

**1. `npm`・`tco` が止まる。** `npm` や `tco` が「このシステムではスクリプトの実行が無効になっているため、ファイル …\npm.ps1 を読み込むことができません」（`tco` なら `tco.ps1`）で止まる時は、`npm.cmd`・`tco.cmd` と、後ろに `.cmd` を付けて打ちます。毎回そう打ちたくない時は、次の 1 行を 1 回だけ打ちます。今の Windows のユーザーだけ、署名の無いスクリプトも動かせるようにします（`npm.ps1`・`tco.ps1` はこれで動きます）。ブラウザやメールで受け取ったスクリプトは、署名が無ければ止まったままです。

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

「実行ポリシーを変更しますか?」と聞かれたら、`Y` を打って Enter を押します（Enter だけでは「いいえ」になり、変わりません）。会社の PC などでこの 1 行がエラーになる時や、打った後も止まる時は、`npm.cmd`・`tco.cmd` と打ち続けます。元に戻す時は `Set-ExecutionPolicy -Scope CurrentUser Undefined` を打ちます。

**2. tco にパイプで渡した日本語が、`?` に変わってノートに書かれる。** `"日本語の本文" | tco edit <taskId> --body-file -` のように渡した時です（`--prompt-file -`・`--instructions-file -` も同じ）。Windows に初めから入っている Windows PowerShell 5.1 で起き、PowerShell 7 では起きません。エラーは出ず、`?` になったノートから元の文は戻せません。

**3. tco の出力を PowerShell が受け取ると、日本語が化ける。** `tco list --json | Out-String | ConvertFrom-Json` のように使う時です。ノートは壊れません。画面にそのまま出す時は化けません。

2 と 3 は、先に次の 1 行を打てばどちらも防げます。そのウィンドウを閉じるまで効きます。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new()
```

長い本文は、UTF-8 のファイルに保存して `tco edit <taskId> --body-file body.md` とパスで渡せば、この 1 行が無くても 2 は起きません。そのファイルを Windows PowerShell で作る時は、`Out-File -Encoding UTF8 body.md` のように `-Encoding UTF8` を付けます（`Set-Content` も同じ）。付けない時や `>` で作った時は UTF-8 にならず、tco が `is not UTF-8 text` で断るか、ファイルの中でもう `?` に変わっています。

## Vault を指定する

### Vault のフォルダを見つける

Obsidian の左下の保管庫の名前から「保管庫を管理」を開き、使う保管庫の「…」→「Finder で表示」（Windows は「システムエクスプローラーで表示」）で、Vault のフォルダが開きます。

### `tco init` で指定する

Mac は `tco init ` と打ち（最後に空白を 1 つ）、開いた Vault のフォルダをターミナルへドラッグしてから Enter を押します。パスが入り、空白を含むパスもそのまま通ります。Windows は、エクスプローラーのアドレス欄からコピーしたパスを `"` で囲んで渡します。

```bash
tco init "C:\Users\あなた\Documents\MyVault"
```

`tco init` は Vault のパスを `~/.tcorc` に書き、次に打つ `tco doctor` と TaskChute for Obsidian の公式ページを案内します。

## `tco doctor` で確かめる

```bash
tco doctor
```

`tco doctor` は何も書かずに、使う Vault と TaskChute プラグインの状態を表で出します。`Status` が `NG` の行（表の先頭に並びます）があれば、その `Message` を読んでください（`--json` では `checks` の `ok: false` の `message`）。`~/.claude/skills/tco/SKILL.md`（または `~/.agents/skills/tco/SKILL.md`）を置いてある場合は、手引きの版（`skill-version`）も合わせて確かめます（`CLAUDE.md` など別のファイルを見る時は `tco doctor --skill-file <path>`）。

## 最初の操作

### 今日のタスクを見る

```bash
tco list
tco list tomorrow
```

その日のタスク（ルーチン込み）が、予定時刻・時間帯・状態（`idle` 未着手、`running` 実行中、`done` 終了）と `TaskId` つきで出ます。ほかのコマンドは、この `TaskId`（`tc-task-<id>`）のほか、実行中タスクを指す `running` や表示名で指す `title:<表示名>` でも指定できます。`--json` を付けると、AI が読む JSON で出ます。

```
Tasks for 2026-02-27 (3 tasks):

#     Time    Name                              Slot              State                     TaskId
------------------------------------------------------------------------------------------------------------------
1     09:00   朝のメールチェック                  8:00-12:00        done 09:02-09:17 (15m)    tc-task-abc12345...
2     10:30   プロジェクトMTG                     8:00-12:00        running 10:31             tc-task-def67890...
3     --:--   買い物リスト作成                     -                 idle                      tc-task-ghi24680...
```

### 足したタスクや直した所が Obsidian の画面に出ない時

TaskChute Plus 3.1.10 では、`tco add` で足したタスクや `tco edit` で変えた表示名・予定時刻が、該当の日を開いたままの一覧に自動で反映されます。行のドラッグ中は、手を離してから少し待ちます。

3.1.9 以前を使っている時や、待っても出ない時は、足し直す前に `tco list <日付>` で確かめます。一覧にあれば、次の方法で画面を更新します。

- コマンドパレット（Mac は `Cmd`+`P`、Windows は `Ctrl`+`P`）を開いて「今日のタスクを表示」と打ち（英語の画面では `Show today` と打ち）、出てきた「TaskChute Plus: 今日のタスクを表示」（英語の画面では「TaskChute Plus: Show today's tasks」）を選ぶ。
- TaskChute のタブを閉じて開き直す。
- ほかの日に足したタスクは、TaskChute の画面でその日を開き直す（ほかの日に移ってから戻る）。

### Claude Code に使い方を教える

tco には、AI 向けの使い方の手引き（使えるコマンド、出力の読み方、本物の Vault を壊さないための安全弁、ゴールに沿った動き方）が入っています。手引きは tco の版と一緒に配られるので、tco を上げれば手引きも同じ版になります。Claude Code には「使う前に `tco skills get tco` を読む」とだけ教え、本文は tco から読ませます。

推奨は、ユーザーのスキルとして入れる形です（どのプロジェクトでも効きます）。`~/.claude/skills/tco/SKILL.md` に次をそのまま書きます。自分で書く代わりに、このブロックを Claude Code に貼って「この中身で `~/.claude/skills/tco/SKILL.md` を作って」と頼んでも作れます。Claude Code がファイルを作ってよいかを聞いてきたら、許可します。

```markdown
---
name: tco
description: TaskChute for Obsidian のタスクを tco（CLI）で読む・足す・始める・止める時、タスクが何のためにあるかを読む時、ほかのツールの項目を今日のタスクとして取り込む時に使う。
---
<!-- tco-skill 0.1.0 -->

tco を使う前に `tco skills get tco` を読む。ゴールのあるタスクなら `tco skills get goals` も読む。

コネクター（MCP）でつないだツールの項目を今日のタスクとして取り込む時は `tco skills get import` も読む（カレンダーの予定は `tco skills get calendar`）。

手引きは tco の版と一緒に配られるので、ここに写さない。
```

プロジェクトごとに教えるなら、そのプロジェクトの `CLAUDE.md`（Codex なら `AGENTS.md`）に 1 行足す形もあります。

```markdown
- tco を使う前に `tco skills get tco` を読む（ゴールのあるタスクなら `tco skills get goals` も読む。コネクター（MCP）でつないだツールの項目を今日のタスクとして取り込む時は `tco skills get import` も読む）。
```

手引きの中身は `tco skills get tco` で、そのまま見られます（[`tco skills list` / `tco skills get`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-skills-list--tco-skills-get---ai-向けの使い方の手引き)）。

## ゴール機能を使うには

ゴールのコマンド（`tco goal`・`--goal`）は、TaskChute プラグイン 3.0.9 以上でゴール機能をオンにした Vault で使えます。`tco today`・`tco project`・`tco context` はオフでも動き、ゴールなしで返ります。

## コマンド早見表

全コマンドに `--json`（JSON で出す）・`--vault <path>`（使う Vault を指す）・`--dry-run`（書かずに、書く予定を出す）があります。環境変数 `TCO_READONLY=1` を立てると、書くコマンドは何も書かずに止まります（[書かずに試す](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#書かずに試す--dry-run-と-tco_readonly1)）。コマンド名から、使い方と出力例に飛べます。

`<taskId>`（または `tco ai logs --task`・`tco goal log --task`）を取る全コマンドは、`tc-task-<id>` に加えて **`running`**（実行中のタスクが 1 件のとき解決）と **`title:<表示名>`**（全部のタスクノートと対象日の一覧から、表示名が完全に同じタスクを探す。2 つ以上あれば `ambiguous` で止まる）を受け付けます（[タスクの指し方とエラーコード](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#タスクの指し方とエラーコード)）。

`--json` で失敗した時は `{ "success": false, "error": "...", "code": "<種類>" }`（候補がある曖昧一致時は `candidates` 付き）を返して exit 1 になります。`code` は次の 9 種類です：`not_found`・`ambiguous`・`readonly`・`invalid_argument`・`ai_task`・`goal_feature_off`・`conflict`・`io_error`・`internal_error`。

| コマンド | 何をするか |
| --- | --- |
| [`tco init <Vault>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#vault-の初期化) | 使う Vault のパスを `~/.tcorc` に保存する |
| [`tco doctor`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-doctor---使う-vault-と書き先の確認) | 使う Vault・プラグインのフォルダ・書き先と手引きの版（`--skill-file`）を確かめる。読むだけ |
| [`tco today`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-today---今日の全体像) | 今日のタスク（効くゴール → プロジェクト別）・実行中・予約 AI・昨日のやり残しを 1 回で出す。読むだけ |
| [`tco list [date]`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-list---タスク一覧) | その日のタスクを時間帯と順番つきで出す |
| [`tco show <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-show---タスク-1-つの全容) | タスク 1 つの全容（frontmatter・本文・ルーチン・開始時アクション・親子タスク・その日の状態）を出す |
| [`tco log [date]`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-log---実行ログと日次サマリー) | その日の実行記録と日次サマリーを出す（`--month` で 1 か月） |
| [`tco add <name>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-add---タスク追加) | タスクを足す（`--date` `--time` `--estimate` `--project` `--goal` `--parent` `--action-url` `--open-in` `--action-ai`。`--ai` で AI タスク。`--source` `--source-id` で外の予定の目印を付け、同じ日には 1 つだけ作る） |
| [`tco edit <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-edit---タスクを直す) | 表示名・予定時刻・見積・プロジェクト・ゴール・親タスク（`--parent` `--no-parent`）・開始時アクション（`--action-url` `--open-in` `--action-ai` `--no-action`）・本文・AI の設定を直す |
| [`tco move <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-move---タスク移動) | 別の日・別の時間帯へ動かす |
| [`tco delete <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-delete---タスク削除) | その日から外す（`--permanent` でノートごと消す） |
| [`tco routinize <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-routinize---ルーチン化) | ルーチン（繰り返しタスク）にする |
| [`tco remind <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-remind---リマインダー設定) | リマインダーの時刻を付ける・外す |
| [`tco duplicate <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-duplicate---同じ日にもう-1-回やる) | 同じ日にもう 1 回やるための複製を作る |
| [`tco start <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-start---タスクを開始) | タスクを始める。プラグインの画面にも実行中で出る |
| [`tco stop <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-stop---タスクを終了) | 実行中のタスクを止め、実績を残す |
| [`tco comment <taskId> <text>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-comment---実行中コメント今日のコメント) | 実行中のタスク（`--day` ならその日）にコメントを残す |
| [`tco review <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-review---実行後コメント) | 終えた実行にコメントと集中度・元気度を残す |
| [`tco reset <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-reset---未実行に戻す) | その日の実行を取り消して未実行に戻す |
| [`tco restore <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md#tco-restore---一時削除を戻す) | その日の一時削除を戻す |
| [`tco ai start <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-ai-start---ai-タスクを今すぐ始める) | 起動中の Obsidian で AI タスクを今すぐ始める（`obsidian://taskchute`） |
| [`tco ai stop [taskId]`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-ai-stop---実行中の-ai-タスクを止める) | 実行中の AI タスクを止める（`--run` で実行指定、`--timer` でタイマーも停止） |
| [`tco ai close [taskId]`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-ai-close---終了した-ai-タスクのタブを閉じる) | 終了した AI タスクのタブを閉じる（`--run` / `--scope task\|all`） |
| [`tco ai schedule <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-ai-schedule---ai-タスクを今日の時刻に予約する) | AI タスクを今日の時刻に予約し、プラグインの自動実行に走らせる |
| [`tco ai link` / `tco ai unlink`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-ai-link--tco-ai-unlink---ai-タスクを人間タスクに連動させる) | AI タスクを人間タスクに連動させる・外す |
| [`tco ai logs`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-ai-logs---ai-の実行ログを一覧する) | AI の実行ログを新しい順に出す。読むだけ |
| [`tco ask`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-ask---人に質問する) | タスクや Bot が選択肢付きの質問を置き、質問の ID を受け取る |
| [`tco ai report [taskId]`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-ai-report---ai-の実行の終わりを-1-回だけ報告する) | 作業した AI が、実行の終わり（`--outcome succeeded\|failed`）と要約を 1 回だけ残す（`--run` `--summary` `--artifact`） |
| [`tco ai wait <taskId>...`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-ai-wait---ai-の実行が終わるまで待つ) | AI の実行が終わるまで待ち、終わり方・報告・時間・費用を返す（`--timeout` は必須、`--run` `--any`）。読むだけ。時間切れと置き換わりは exit 2 |
| [`tco goal list` / `tco goal tree`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-goal-list--tco-goal-tree---ゴールの一覧と親子ツリーを読む) | ゴールの一覧と親子のツリーを出す。読むだけ |
| [`tco goal show <ゴール>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-goal-show-ゴール---ゴール-1-つとつながるプロジェクトタスクを読む) | ゴール 1 つと、つながるプロジェクト・タスクを出す。読むだけ |
| [`tco goal add <名前>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-goal-add-名前---ゴールを作る) | ゴールノートを作る（`--parent` `--due` `--purpose` `--success-line`） |
| [`tco goal edit <ゴール>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-goal-edit-ゴール---ゴールを直す) | ゴールの親・状態・期限・目的・達成ライン・兄弟の並び順を直す（`--parent`/`--no-parent` `--status` `--due`/`--no-due` `--purpose` `--success-line` `--order`） |
| [`tco goal log <ゴール> <内容>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-goal-log-ゴール-内容---ゴールの記録に日付つきで追記する) | ゴールの記録末尾に日付つきで 1 行追記する（`--task <taskId>` でタスクへリンク） |
| [`tco goal talk <ゴール>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-goal-talk-ゴール---ゴールの壁打ち進める依頼文を出す) | ゴールの壁打ち・進める用 AI 依頼文を出す（`--mode brainstorm\|advance`）。添える `tco` コマンドは依頼文を作った Vault に `--vault` で固定。読むだけ |
| [`tco project list` / `tco project show`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-project-list--tco-project-show---プロジェクトの状態ゴールai-への指示を読む) | プロジェクトの状態・ゴール・AI への指示を出す（`show` はメモリも）。読むだけ |
| [`tco project add <名前>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-project-add-名前---プロジェクトのノートを作りタスクをつなぐ) | プロジェクトのノートと AI の部屋（`AGENTS.md` に指示を書く）を作る（`--status` `--goal`）。タスクは `project.linkValue` を `tco edit <taskId> --project` に渡してつなぐ |
| [`tco project edit <プロジェクト>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-project-edit-プロジェクト---プロジェクトの状態ゴールai-への指示を直す) | プロジェクトの状態・ゴール・AI への指示を直す（`--status` `--goal`/`--no-goal` `--instructions`/`--instructions-file`） |
| [`tco project talk <プロジェクト>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-project-talk-プロジェクト---プロジェクトの壁打ち進める依頼文を出す) | プロジェクトの壁打ち・進める用 AI 依頼文を出す（`--mode brainstorm\|advance`）。添える `tco` コマンドは依頼文を作った Vault に `--vault` で固定。読むだけ |
| [`tco context <taskId>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-context-taskid---このタスクは何のためゴールの道筋と-ai-への指示) | タスクが何のためにあるか（ゴールの道筋と AI への指示・メモリ）を出す。読むだけ |
| [`tco skills list` / `tco skills get <name>`](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md#tco-skills-list--tco-skills-get---ai-向けの使い方の手引き) | AI 向けの使い方の手引き（`tco`・`goals`・`calendar`・`import`）を出す。Vault を使わない |

## もっと詳しく

- [コマンドの使い方と出力例](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands.md)。全体のオプション、Vault の指定の優先順位、書かずに試す（`--dry-run`・`TCO_READONLY=1`）、タスクを扱うコマンドと戻す操作（`tco reset`・`tco restore`）、AI エージェントからの使い方、tco が読み書きする Vault のファイル
- [AI タスク・ゴール・プロジェクト・手引きのコマンド](https://github.com/hiroyaiizuka/tco/blob/main/docs/commands-ai-goals.md)。`tco ai`・`tco goal`・`tco project`・`tco context`・`tco skills`
- [開発者向け：ソースから入れる・開発する](https://github.com/hiroyaiizuka/tco/blob/main/docs/development.md)。clone → `npm install` → `npm run build` → `npm link` と、開発の流れ
- TaskChute for Obsidian の入れ方と使い方は、公式ページ <https://obsidian.levers.co.jp/ja/taskchute-for-obsidian> にあります

## License

MIT
