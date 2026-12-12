# tco の使い方（全体と安全弁）

TaskChute for Obsidian のタスクを tco で読み書きする手順と、本人の Vault を壊さないための安全弁。

tco は、Obsidian を開かずに TaskChute プラグインのデータ（Vault の中のタスクノートと日次状態の JSON）を直接読み書きする CLI です。書いた物は Obsidian の TaskChute の画面にもそのまま出ます。この手引きは、いま入っている tco の版と同じ版のものです（1 行目の目印）。

## 1. 最初にやること：使う Vault を確かめる

何かを打つ前に、どの Vault を使うかを確かめます。読むだけで、何も書きません。

```sh
tco doctor --json
```

- `vault.path` が使う Vault、`vault.source` がその出どころです。`--vault`（その場の指定）・`TCO_VAULT_PATH`（環境変数）・`~/.tcorc`（`tco init` で保存した物）の順に優先します。
- 本人が使うつもりの Vault か、`vault.path` を本人に見せて確かめます。違う Vault なら、その先は打ちません。
- `success: false` で `error` が `Vault path not configured` で始まるなら、まだ `tco init` されていません。Vault のパスを本人に聞き、答えをもらってから `tco init <vaultPath>` を打ちます。パスを自分で探して決めません。
- `checks` に `ok: false` の項目があれば、その `message` を本人に伝えます。

## 2. 出力の読み方

- 全コマンドに `--json` があります。AI は必ず `--json` を付けて、JSON だけを読みます。人向けの出力（表や文）は形が変わるので解析しません。
- 成功は exit 0、失敗は exit 1 で `{ "success": false, "error": "..." }` です。成否は exit code で判断します。成功の JSON はたいてい `{ "success": true, ... }` ですが、`tco list --json` だけは `{ "date", "tasks", "count", "dayComments" }` で `success` を持ちません。
- `warnings`（または `warning`）があれば、中身を本人に伝えます。成功していても、本人の判断が要ることがあります。
- 例外は 2 つ。`tco skills get <名前>` は `--json` が無ければ Markdown をそのまま出し、`tco context <taskId> --format prompt` は文面だけを出します。

```sh
tco move tc-task-xxx --date tomorrow --json
# => exit 1、{ "success": false, "error": "Task not found: tc-task-xxx" }
```

## 3. 試し方の安全弁

本人の Vault は毎日使われている本物のデータです。試しに書くことはしません。

- `--dry-run`：書くコマンドを、読みまで行って書く直前で止めます。exit 0 で、いつもの成功の出力に `dryRun: true` と `plannedWrites`（書く予定の `{ op, path, bytes }` の配列）が足されます。何も書きません。
- 環境変数 `TCO_READONLY=1`：書くコマンドは、書く物があれば何も書かずに exit 1 で止まり、`{ "success": false, "error": "TCO_READONLY is set; refusing to write", "plannedWrites": [...] }` を出します。書く物が無い時（既に同じ値・既に実行中など）は、いつもどおり成功します。読むだけのコマンドもいつもどおり動きます。

```sh
tco add "企画書を書く" --time 10:00 --dry-run --json
TCO_READONLY=1 tco stop <taskId> --json
```

- 動きを確かめたいだけなら、一時フォルダに複製した Vault に `--vault` を向けます。本人の Vault では試しません。tco は `~/.tcorc`（端末の deviceId）にも書くので、`HOME` と `TCO_VAULT_PATH` も一時フォルダに向けます。

```sh
tmp=$(mktemp -d)
cp -R "<本人の Vault>" "$tmp/vault"
mkdir "$tmp/home"
HOME="$tmp/home" TCO_VAULT_PATH="$tmp/vault" tco --vault "$tmp/vault" add "試し" --json
```

- 複製には本人のノートが丸ごと入っています。試し終わったら `rm -r "$tmp"` で消します。

## 4. 本人の明示の指示が無いと打たない操作

次のコマンドは、記録を消したり、今の値を置き換えたりします。本人が「これをやって」とはっきり言った時だけ打ちます。

| コマンド | 何が起きるか |
| --- | --- |
| `tco delete <taskId>` | その日の一覧から外す（`tco restore` で戻せる） |
| `tco delete <taskId> --permanent` | ノートごと `.trash/` へ移す。`tco restore` では戻らない |
| `tco reset <taskId>` | その日の実行の記録を取り消して、未実行に戻す |
| `tco restore <taskId>` | その日の一時削除を戻す |
| `tco move <taskId> --date <日付>` | 別の日・別の時間帯（`--slot`）へ動かす |
| `tco edit <taskId> --body-file <path>` | 本文を丸ごと置き換える。ほかのオプションも今の値を上書きし、`--no-time` `--no-estimate` `--no-project` `--no-goal` は消し、`--no-ai` は AI の設定を外す |
| `tco routinize <taskId>` | ルーチンの設定を書き換える |
| `tco remind <taskId> --clear` | リマインダーを外す |
| `tco ai link <aiTaskId> --to <名前>` | 既にある連動（`obsidian_sync`）を置き換える |
| `tco ai unlink <aiTaskId>` | 連動を外す |
| `tco goal edit <goal>` | ゴールの親（`--parent` / `--no-parent`）・状態（`--status`）・期限（`--due` / `--no-due`）・目的（`--purpose`）・達成ライン（`--success-line`）・兄弟の並び順（`--order`）を書き換える（`--order` は必要に応じて同じ親の兄弟ゴールの `order` も振り直す） |
| `tco project edit <project>` | プロジェクトの状態（`--status`）・ゴール（`--goal` / `--no-goal`）・AI への指示（`--instructions` / `--instructions-file`）を書き換える（古い形の指示ノートがあれば AI の部屋へ移し、旧ノートを `.trash/` へ移す） |

表に無いコマンドでも、今ある値を消す・置き換える時は同じに扱います。

打つ前に、同じコマンドに `--dry-run --json` を付けて打ち、`plannedWrites` を本人に見せます。OK をもらってから、`--dry-run` を外して打ちます。

```sh
tco delete tc-task-xxx --dry-run --json
```

## 5. 一日の流れの型

今日のタスクを読み、1 つ選んで、始めて、途中のメモを残し、止める。

```sh
tco list --json
tco show <taskId> --json
tco context <taskId> --json
tco start <taskId> --json
tco comment <taskId> "ここまでで半分" --json
tco stop <taskId> --comment "見積もりより 10 分長かった" --focus 4 --energy 3 --json
```

- `tco list --json` の各行の `state` は `idle`（未実行）・`running`（実行中）・`done`（終えた）です。日付を付けると別の日（`tco list tomorrow --json`）。
- `tco context` は、そのタスクが何のためにあるか（ゴールの道筋とプロジェクトの指示）を出します。読み方は `tco skills get goals`。
- `--focus` と `--energy` は 0〜5 の整数です。止めた後に直すなら `tco review <taskId> --comment "..." --focus 3 --json`。
- 実行中でないタスクへの `tco comment` は exit 1 です。その日全体へのメモは `tco comment --day "今日は会議が多い" --json`。
- タスクにプロジェクトがつながっていれば、`tco comment`・`tco stop --comment`・`tco review --comment` のコメントは、プラグインと同じ形でそのプロジェクトノートの `## ログ` 節にも書き写されます（リンク先が見つからないときは `warnings` が出ます）。
- AI タスク（`tco list --json` の `isAiTask: true`）への `tco start` は、何も書かずに exit 1（`reason: "ai-task"`）です。AI を動かすのは Obsidian の TaskChute の ▶ か `tco ai schedule <taskId> --at 14:30` の予約で、tco は AI を起動しません。時間だけ計るなら `tco start <taskId> --timer-only --json`（AI は動きません）。
- AI タスクを追加・編集する時の `--host` は `claude` / `codex` / `cursor` / `antigravity`（既定 `claude`）です（`tco add <name> --ai --host antigravity --json`、`tco edit <taskId> --host antigravity --json`）。

タスクを足すとき：

```sh
tco add "議事録を書く" --time 15:00 --estimate 30 --json
tco add "レポート提出" --date tomorrow --json
```

## 6. コマンド早見表

「書く」の列が ○ のコマンドは Vault（`tco init` は `~/.tcorc`）に書きます。`--dry-run` と `TCO_READONLY=1` が効くのは ○ のコマンドです。

| コマンド | 何をするか | 書く |
| --- | --- | --- |
| `tco doctor` | 使う Vault とその出どころ、プラグインのフォルダ、おかしな所（`checks`） | |
| `tco init <vaultPath>` | 使う Vault のパスを `~/.tcorc` に保存する | ○ |
| `tco list [date]` | その日のタスク（`--slot`、`--ai` / `--human`） | |
| `tco show <taskId>` | 1 つのタスクの全容（frontmatter・本文・その日の状態、`--date`） | |
| `tco context <taskId>` | タスクが何のためにあるか（ゴールの道筋・プロジェクトの指示、`--format prompt`） | |
| `tco log [date]` | その日の実行記録とサマリー（`--month <YYYY-MM>` で月） | |
| `tco add <name>` | タスクを足す（`--date` `--time` `--estimate` `--project` `--goal` `--remind`、`--ai` `--host`） | ○ |
| `tco edit <taskId>` | 表示名・時刻・見積・プロジェクト・ゴール・本文・AI の設定を直す（`--ai` `--no-ai` `--host` など） | ○ |
| `tco move <taskId>` | 別の日・時間帯へ動かす（`--date` `--slot` `--from`） | ○ |
| `tco delete <taskId>` | その日から外す（`--permanent` でノートごと） | ○ |
| `tco restore <taskId>` | その日の一時削除を戻す（`--date`） | ○ |
| `tco routinize <taskId>` | ルーチンにする（`--type` `--interval` `--weekday` など） | ○ |
| `tco remind <taskId>` | リマインダーを付ける・外す（`--time` / `--clear`） | ○ |
| `tco duplicate <taskId>` | その日にもう 1 回やる行を足す（`--date` `--time` `--slot`） | ○ |
| `tco start <taskId>` | 始める（`--date` `--instance` `--timer-only`） | ○ |
| `tco stop <taskId>` | 止める（`--comment` `--focus` `--energy`） | ○ |
| `tco comment <taskId> <text>` | 実行中のタスクにメモ（`--day <text>` で日のメモ） | ○ |
| `tco review <taskId>` | 終えた実行に感想と集中度・元気度 | ○ |
| `tco reset <taskId>` | その日の実行を取り消して未実行に戻す | ○ |
| `tco ai schedule <taskId>` | AI タスクを今日の時刻に予約する（`--at <HH:mm>`） | ○ |
| `tco ai logs` | AI の実行ログ（`--task` `--date` `--month` `--limit`） | |
| `tco ai link <aiTaskId>` | AI タスクを人間タスクに連動させる（`--to` `--match`） | ○ |
| `tco ai unlink <aiTaskId>` | その連動を外す | ○ |
| `tco goal list` | ゴールの一覧 | |
| `tco goal tree` | ゴールの親子の木 | |
| `tco goal show <goal>` | ゴール 1 つの目的・達成ライン・つながるタスク | |
| `tco goal add <name>` | ゴールノートを作る（`--parent` `--due` `--purpose` `--success-line`） | ○ |
| `tco goal edit <goal>` | ゴールの親・状態・期限・目的・達成ライン・並び順を直す（`--parent`/`--no-parent` `--status` `--due`/`--no-due` `--purpose` `--success-line` `--order`） | ○ |
| `tco project list` | プロジェクトの一覧（`--status`） | |
| `tco project show <project>` | プロジェクト 1 つのゴール・タスク・AI への指示 | |
| `tco project add <name>` | プロジェクトのノートと AI の部屋を作る（`--status` `--goal`）。タスクは `tco edit <taskId> --project <linkValue>` でつなぐ | ○ |
| `tco project edit <project>` | プロジェクトの状態・ゴール・AI への指示を直す（`--status` `--goal`/`--no-goal` `--instructions`/`--instructions-file`） | ○ |
| `tco skills list` | tco に同梱の手引きの一覧 | |
| `tco skills get <name>` | 手引きを 1 つ出す | |

## 7. 困ったら

- 各コマンドのオプションと意味は `tco <コマンド> --help`（例：`tco stop --help`）。
- ゴールのあるタスクを進める時は `tco skills get goals`。
- 手引きの一覧は `tco skills list`。
- 失敗の `error` の文が分からない時は、打ったコマンドと `error` をそのまま本人に見せて聞きます。推測で別のコマンドを重ねて打ちません。
