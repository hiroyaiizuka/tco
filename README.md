# tco - TaskChute for Obsidian CLI

AIエージェント（Claude Code、Cline、Codex 等）がCLI経由で [TaskChute for Obsidian](https://github.com/hiroyaiizuka/taskchute-for-obsidian) (Obsidian プラグイン) のタスクデータを操作するためのCLIツールです。

完全ローカル動作。ネットワーク通信なし。Obsidian Vault 内のファイルを直接読み書きします。

## はじめての人へ：入れ方

自分で tco を打つのは、入れる・初期化する・確かめるの 3 回だけです。あとは Claude Code が tco を呼びます。コマンドは、Mac は「ターミナル」、Windows は「コマンドプロンプト」に 1 行ずつ打ちます。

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

版（`0.1.0` など）が出れば入っています。新しい版に上げる時も、同じ `npm install -g @hiroyaiizuka/tco` を打ちます。

Mac で `EACCES`（permission denied）と出て止まった時は、Node.js の入れ物のフォルダに書けていません。次の 3 行を打ってターミナルを開き直し、もう一度 `npm install -g @hiroyaiizuka/tco` を打ちます（npm の入れ先を自分のホームの `~/.npm-global` に変えます）。

```bash
mkdir -p ~/.npm-global
npm config set prefix ~/.npm-global
echo 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.zprofile
```

### 3. Vault のフォルダを調べる

Obsidian の左下の保管庫の名前から「保管庫を管理」を開き、使う保管庫の「…」→「Finder で表示」（Windows は「システムエクスプローラーで表示」）で、Vault のフォルダが開きます。

### 4. 初期化して確かめる

Mac は `tco init ` と打ち（最後に空白を 1 つ）、開いた Vault のフォルダをターミナルへドラッグしてから Enter を押します。パスが入り、空白を含むパスもそのまま通ります。Windows は、エクスプローラーのアドレス欄からコピーしたパスを `"` で囲んで渡します。

```bash
tco init "C:\Users\あなた\Documents\MyVault"
```

続けて、確かめます。

```bash
tco doctor
```

`tco init` は Vault のパスを `~/.tcorc` に書き、次に打つ `tco doctor` を案内します。`tco doctor` は何も書かずに、使う Vault と TaskChute プラグインの状態を表で出します。`Status` が `NG` の行（表の先頭に並びます）があれば、その `Message` を読んでください（`--json` では `checks` の `ok: false` の `message`）。

### 5. Claude Code に使い方を教える

tco には、AI 向けの使い方の手引き（使えるコマンド、出力の読み方、本物の Vault を壊さないための安全弁、ゴールに沿った動き方）が入っています。手引きは tco の版と一緒に配られるので、tco を上げれば手引きも同じ版になります。Claude Code には「使う前に `tco skills get tco` を読む」とだけ教え、本文は tco から読ませます。

推奨は、ユーザーのスキルとして入れる形です（どのプロジェクトでも効きます）。`~/.claude/skills/tco/SKILL.md` に次をそのまま書きます。自分で書く代わりに、このブロックを Claude Code に貼って「この中身で `~/.claude/skills/tco/SKILL.md` を作って」と頼んでも作れます。

```markdown
---
name: tco
description: TaskChute for Obsidian のタスクを tco（CLI）で読む・足す・始める・止める時、タスクが何のためにあるかを読む時に使う。
---

tco を使う前に `tco skills get tco` を読む。ゴールのあるタスクなら `tco skills get goals` も読む。

手引きは tco の版と一緒に配られるので、ここに写さない。
```

プロジェクトごとに教えるなら、そのプロジェクトの `CLAUDE.md`（Codex なら `AGENTS.md`）に 1 行足す形もあります。

```markdown
- tco を使う前に `tco skills get tco` を読む（ゴールのあるタスクなら `tco skills get goals` も読む）。
```

手引きの中身は `tco skills get tco` で、そのまま見られます（下の「`tco skills list` / `tco skills get`」）。

### 6. 気をつけること

- ゴールのコマンド（`tco goal`・`--goal`）は、TaskChute プラグイン 3.0.9 以上（今は 3.1.1）でゴール機能をオンにした Vault で使えます。`tco project`・`tco context` はオフでも動き、ゴールの欄が空になります。

### 7. TaskChute for Obsidian の使い方

プラグインの入れ方と使い方は、公式ページ <https://obsidian.levers.co.jp/ja/taskchute-for-obsidian> にあります。

## Features

- Obsidian Vault 内の TaskChute Plus データをコマンドラインから操作
- JSON 出力モード (`--json`) によるAIエージェント連携
- タスクの一覧表示・1 つのタスクの全容（`tco show`）・追加・直す（`tco edit`）・移動・削除、タスクをゴールにつなぐ（`tco add` / `tco edit` の `--goal`）
- 実行ログと日次サマリーの表示（`tco log`。1 日・1 か月）、AI タスクの実行ログの一覧（`tco ai logs`）、ゴールの一覧と親子ツリー表示（`tco goal list` / `tco goal tree`）、ゴール 1 つの目的・達成ラインとつながるプロジェクト・タスクの表示（`tco goal show`）、プロジェクトの状態・ゴール・AI への指示（`tco project list` / `tco project show`）、タスク 1 つが何のためにあるか（ゴールの道筋とプロジェクトの AI への指示。`tco context`）
- タスクの開始・終了（実行中・完了は `tco list` にも出る。Obsidian の TaskChute ビューにも同じに出る）と、同じ日にもう 1 回やるための複製（`tco duplicate`）
- 間違えた操作の取り消し：実行を未実行に戻す（`tco reset`）、一時削除を戻す（`tco restore`）
- エージェントの安全弁：使う Vault と書き先の確認（`tco doctor`）、書かずに試す（`--dry-run`）、書きを止める（`TCO_READONLY=1`）
- AI 向けの使い方の手引きを同梱（`tco skills list` / `tco skills get`）。手引きは tco の版と一緒に配られるので、使えるコマンドとずれない
- ルーチン（繰り返しタスク）への変換
- リマインダーの設定・解除
- アトミック操作による安全なデータ変更（失敗時ロールバック）

## 開発者向け：ソースから入れる

tco そのものを直す人向けです。使うだけなら、上の「はじめての人へ：入れ方」で足ります。

### Prerequisites

- Node.js 18 以上（開発は 22。`.nvmrc`）
- npm
- [Obsidian](https://obsidian.md/) と [TaskChute for Obsidian](https://github.com/hiroyaiizuka/taskchute-for-obsidian) プラグインがインストール済みの Vault

### Install from source

```bash
git clone https://github.com/hiroyaiizuka/tco.git
cd tco
npm install
npm run build
```

### `npm link` でどこからでも打てるようにする

ビルド後、`npm link` でシステム全体から `tco` コマンドを利用可能にします。npm で入れた `@hiroyaiizuka/tco` は link に置き換わり、`npm install -g @hiroyaiizuka/tco` で npm の版に戻ります。

```bash
npm link
tco --help
```

Claude Code のスキルは、clone したフォルダから写せます（中身は上の「5. Claude Code に使い方を教える」と同じ）。

```bash
mkdir -p ~/.claude/skills/tco && cp skills/SKILL.md ~/.claude/skills/tco/SKILL.md
```

## Setup

### Vault の初期化

最初に `tco init` で Obsidian Vault のパスを設定します。

```bash
# 引数でパスを指定
tco init /path/to/your/obsidian-vault

# Vault パスは ~/.tcorc に保存され、以降のコマンドで自動的に使用されます
```

### Vault パスの指定方法

以下の優先順位で Vault パスが決定されます。

| 優先度 | 方法 | 例 |
|--------|------|----|
| 1 | `--vault` オプション | `tco --vault /path/to/vault list` |
| 2 | 環境変数 | `export TCO_VAULT_PATH=/path/to/vault` |
| 3 | 設定ファイル | `~/.tcorc` (`tco init` で保存) |

## Global Options

すべてのコマンドで使用可能なオプション：

| オプション | 説明 |
|-----------|------|
| `--vault <path>` | Obsidian Vault のパスを指定 |
| `--json` | 出力をJSON形式にする（AIエージェント連携向け） |
| `--dry-run` | 書くコマンドを、読みは全部行って書く直前で止める。書く予定のファイルを出す（下の「書かずに試す」） |
| `-h, --help` | ヘルプを表示 |

### 書かずに試す：`--dry-run` と `TCO_READONLY=1`

書くコマンド（`init` `add` `move` `delete` `routinize` `remind` `edit` `duplicate` `start` `stop` `comment` `review` `reset` `restore`）は、`--dry-run` を付けると Vault にも `~/.tcorc` にも何も書かず（フォルダも作らず）、いつもの成功の出力に `dryRun: true` と `plannedWrites` を足して exit 0 で返します。`plannedWrites` は書く予定の順の `{ op, path, bytes? }` で、`op` は `write`（丸ごと書く）・`append`（追記）・`create`（無い時だけ作る）・`trash`（`.trash/` へ移す）・`rename`、`path` は絶対パスです。deviceId がまだ無ければ作らず、inbox のパスには `<new deviceId>` と出ます。人向けの出力は各行の頭に `[dry-run]` が付き、最後に書く予定のファイルの一覧が出ます。書けないファイル・フォルダ（読み取り専用など）への書きは、本番と同じく `EACCES` で失敗します（`TCO_READONLY=1` は書けるかを見ずに拒否します）。

```bash
tco add "新しいタスク" --time 10:00 --dry-run --json
# {
#   "success": true, "taskId": "tc-task-...", ...,
#   "dryRun": true,
#   "plannedWrites": [{ "op": "create", "path": "/path/to/vault/TaskChute/Task/新しいタスク.md", "bytes": 120 }]
# }
```

環境変数 `TCO_READONLY=1` が立っていると、書くコマンドは読みまで行ってから、`{ "success": false, "error": "TCO_READONLY is set; refusing to write", "plannedWrites": [...] }` を出して exit 1 で止まります（書く物が 1 つも無い時、たとえば既に実行中の `start` は、いつもどおり成功します）。`--dry-run` と両方なら `--dry-run` の出力（exit 0）です。値は `1` を使ってください。綴りの違い（`true` など）で書きが通ってしまわないよう、空と `0` 以外の値はすべて `1` と同じに扱います。読むだけのコマンド（`list` `show` `log` `doctor`）は、どちらでもいつもどおり動きます（`TCO_READONLY=1` の下では、読むだけのコマンドも書きを止める側の Vault で動くので、万一書こうとしても拒否されます）。

## Commands

### `tco list` - タスク一覧

指定した日付のタスクを一覧表示します。

```bash
# 今日のタスクを表示
tco list

# 明日のタスクを表示
tco list tomorrow

# 日付を指定して表示
tco list 2026-03-01

# スロットでフィルタリング
tco list --slot "8:00-12:00"

# AI タスク（TaskChute Pro）だけ／それ以外だけ（プラグインのボード表示 AI / 人間と同じ）
tco list --ai
tco list --human

# JSON形式で出力
tco list --json
```

**出力例（テーブル形式）：**

```
Tasks for 2026-02-27 (3 tasks):

#     Time    Name                              Slot              State                     TaskId
------------------------------------------------------------------------------------------------------------------
1     09:00   朝のメールチェック                  8:00-12:00        done 09:02-09:17 (15m)    tc-task-abc12345...
2     10:30   プロジェクトMTG                     8:00-12:00        running 10:31             tc-task-def67890...
3     --:--   買い物リスト作成                     -                 idle                      tc-task-ghi24680...
```

`state` は `idle`（未着手）・`running`（実行中）・`done`（終了）。同じ日に 2 回実行したタスクは、実行ごとに 1 行ずつ出ます。

`name` はタスクノートのファイル名、`title` は TaskChute の表示名（frontmatter の `title`、無ければ `name`）です。人向けの表示と `start` / `stop` / `duplicate` のメッセージは `title` を出します。終えた行は、TaskChute の画面では実行ログに残った名前（終えた時の表示名）が出るので、後から title を変えると `title` と食い違います。

**JSON出力例：**

```json
{
  "date": "2026-02-27",
  "tasks": [
    {
      "taskId": "tc-task-abc12345",
      "instanceId": "tc-task-abc12345::2026-02-27",
      "name": "朝のメールチェック",
      "title": "朝のメールチェック",
      "scheduledTime": "09:00",
      "estimatedMinutes": 15,
      "slotKey": "8:00-12:00",
      "state": "done",
      "startTime": "09:02:10",
      "stopTime": "09:17:40",
      "actualMinutes": 15,
      "durationSec": 930,
      "project": "Daily",
      "comments": [
        { "id": "tc-comment-…", "at": 1772154000000, "text": "返信 3 件目まで" }
      ],
      "executionComment": "思ったより早く終わった",
      "focusLevel": 4,
      "energyLevel": 3,
      "isDuplicate": false,
      "isAiTask": false
    }
  ],
  "count": 3,
  "dayComments": [
    { "id": "tc-comment-…", "at": 1772150000000, "text": "今日は午前に集中する" }
  ]
}
```

`startTime`・`stopTime`（`HH:mm:ss`）・`actualMinutes`・`durationSec` は、`idle` では `null`、`running` では `startTime` だけが入ります。

`comments` はその行（instanceId）に付いた実行中コメント、`dayComments` はその日のコメント（どちらも消されていない物だけ、古い順。`at` はミリ秒の時刻）。`executionComment`・`focusLevel`・`energyLevel` は実行後コメント（`tco review`）で、付いていなければ `null`。`isDuplicate` は `tco duplicate`（プラグインの「Duplicate selected task」）で足した行なら `true`。`isAiTask` は frontmatter が `ai_task: true`（TaskChute Pro の AI タスク）のノートの行なら `true`（文字列の `"true"` などは `false`）で、表の形式では名前の前に `🤖` が付きます。`aiHost` は AI タスクの行にだけ付き、プラグインが動かす CLI（`claude`・`codex`・`cursor`。`ai_task_host` が無い・知らない値なら `claude`）です。表の形式では、コメントの件数だけを行末の `💬2` と `Comments for the day: 1` で出します。

---

### `tco show` - タスク 1 つの全容

1 つのタスクについて、ノートの frontmatter と本文、ルーチンの規則、その日の状態（`tco list` の行）とコメントを 1 回で出します。読むだけで、Vault にも `~/.tcorc` にも何も書きません。

```bash
# 今日の状態と一緒に表示
tco show tc-task-abc12345

# 日付を指定（その日に出ないタスクなら instances は空）
tco show tc-task-abc12345 --date 2026-03-01

# JSON形式で出力
tco show tc-task-abc12345 --json
```

**出力例（人向け）：**

```
weekly-routine
  taskId     tc-task-weekly-001
  path       TaskChute/Task/weekly-routine.md
  scheduled  14:00
  estimate   -
  project    -
  reminder   -
  target     -
  routine    Every week on Thu, from 2026-01-01

On 2026-02-26:
  idle  [12:00-16:00]

Body:
  # Weekly Routine (Thursday)
```

本文は先頭 20 行まで出し、残りは `… (+N lines)` と行数だけ出します。

**JSON出力例：**

```json
{
  "success": true,
  "taskId": "tc-task-weekly-001",
  "name": "weekly-routine",
  "title": "weekly-routine",
  "filePath": "TaskChute/Task/weekly-routine.md",
  "frontmatter": { "taskId": "tc-task-weekly-001", "isRoutine": true, "routine_type": "weekly", "routine_weekday": 4, "…": "…" },
  "body": "\n# Weekly Routine (Thursday)\n",
  "scheduledTime": "14:00",
  "estimatedMinutes": null,
  "project": null,
  "projectPath": null,
  "reminderTime": null,
  "isRoutine": true,
  "isAiTask": false,
  "routine": { "type": "weekly", "interval": 1, "start": "2026-01-01", "enabled": true, "weekday": 4 },
  "targetDate": null,
  "date": "2026-02-26",
  "instances": [
    { "taskId": "tc-task-weekly-001", "instanceId": "tc-task-weekly-001::2026-02-26", "state": "idle", "comments": [], "…": "…" }
  ],
  "shownOnDate": true
}
```

- `frontmatter` はノートの frontmatter を書いたままの値で出します（引用符なしの日付・時刻も `"2026-02-26"`・`"09:55"` のように書いた文字列のまま）。`body` は frontmatter を除いた本文で、改行は LF、末尾の改行は 1 つにそろえます（本文が無ければ `""`）。
- `routine` はルーチンの規則（`type`・`interval`・`start`・`end`・`enabled` と、種類に応じて `weekday`・`weekdaySet`・`week`・`monthWeekday`・`weekSet`・`monthWeekdaySet`・`monthDay`・`monthDaySet`）。使わないキーは出ません。ルーチンでなければ `null`。
- `instances` は `--date`（既定は今日）の `tco list --json` の行のうち、このタスクの物（同じ形）。ノートの名前を変える前の実行も入ります。`shownOnDate` はその日の一覧に出るかどうか。
- `ai` は AI タスク（`ai_task: true`）の時だけ出て、人間タスクは `null`。`{ host, args, cwd, recipe, prompt, promptMarkers, linked }` で、プラグインが読むのと同じ読み方です（`host` が無い・知らない値なら `claude`、`args` は文字列ならシェル風に区切った配列、`recipe` は Vault のパス、`prompt` は `## Prompt` 節のマーカーの間、`promptMarkers` はマーカーの間から読んだか、`linked` は `obsidian_sync` の `{ enabled, taskTitle, matchType }` で無い・壊れていれば `null`）。
- `lastAiRun` は `TaskChute/AI/Logs` にプラグインが残した実行ログのうち、このノートの一番新しい物（`{ logPath, status, mode, startedAt, endedAt, exitCode, costUsd, numTurns, error }`）。無ければ・AI タスクでなければ `null`。人向けの表示では、AI タスクなら host・cwd・連動先・最新の実行（状態と時刻）・プロンプトの先頭 5 行を出します。tco は AI を起動しません。
- 同じ taskId のノートが 2 つある時（Obsidian でノートを複製した時など）は、ほかのコマンドと同じく先に見つかった方を出します。
- 無い taskId は `{ "success": false, "error": "Task not found: …" }` で exit 1。

---

### `tco log` - 実行ログと日次サマリー

その日の実行記録（開始・終了・実績分・実行後コメント）と日次サマリーを出します。`--month` なら、月の各日のサマリーと月の合計です。読むだけで、Vault にも `~/.tcorc` にも何も書きません。

```bash
# 今日（today・yesterday・YYYY-MM-DD も可）
tco log
tco log 2026-02-26

# 月まとめ
tco log --month 2026-02

# JSON形式で出力
tco log 2026-02-26 --json
```

**出力例（人向け）：**

```
Log for 2026-02-26 (2 executions):

Time         Min    Task                            Comment
-----------  ---    ----                            -------
09:00-09:25  25     企画書を書く
10:00-10:30  30     クライアントMTG                       よく進んだ

Summary: 55m, 2/3 completed (67%), 1 procrastinated (snapshot)
```

**JSON出力例：**

```json
{
  "success": true,
  "date": "2026-02-26",
  "executions": [
    {
      "instanceId": "tc-task-abc12345::2026-02-26",
      "taskId": "tc-task-abc12345",
      "taskTitle": "企画書を書く",
      "taskPath": "TaskChute/Task/企画書を書く.md",
      "slotKey": "8:00-12:00",
      "startTime": "09:00:00",
      "stopTime": "09:25:00",
      "durationSec": 1500,
      "actualMinutes": 25,
      "isCompleted": true,
      "executionComment": null,
      "focusLevel": null,
      "energyLevel": null
    }
  ],
  "summary": { "totalMinutes": 55, "totalTasks": 3, "completedTasks": 2, "procrastinatedTasks": 1, "completionRate": 0.6666666666666666 },
  "summarySource": "snapshot"
}
```

`tco log --month 2026-02 --json` は `{ "success": true, "month": "2026-02", "days": [ { "date", "summary", "executionCount" } …日付順 ], "total": { "totalMinutes", "executionCount", "completedTasks" } }` です。

- 記録は `tco list` の done と同じ読み方です（プラグインの実行ログ `YYYY-MM-tasks.json` に、tco が止めてまだプラグインが取り込んでいない分を重ねる）。`executions` は開始時刻順で、`startTime`・`stopTime` は `HH:mm:ss`、無い値は `null`。
- `summary` は、プラグインが書いた日次サマリーがあればそれ（`summarySource: "snapshot"`）。無い時と、tco の取り込まれていない記録がその日を変えている時は、プラグインと同じ式で計算します（`"computed"`）。
- `totalTasks`（その日の一覧にあったタスク数）はプラグインが画面から書く値で、日次サマリーにある値をそのまま出し、無ければ `null`。プラグインは画面が書く前に計算し直すと「完了数と記録数の大きい方」を仮に入れて残すので、その値のこともあります（プラグインと同じく、その後に増えた完了で `completionRate` が 1 を超えることがあります）。`null` の時の `procrastinatedTasks`・`completionRate` は、プラグインと同じく「完了数と記録数の大きい方」を全体として数えた値です。
- `summary.totalMinutes` はプラグインと同じく、各記録の `durationSec`（無ければ旧形式の `duration`）を分に切り捨てて足した値です。どちらも無い記録は 0 分と数え、行の `actualMinutes` は開始〜終了から出すので、合計が合わないことがあります（tco の `stop` は必ず `durationSec` を書きます）。
- `--month` の `days` は、記録か日次サマリーがある日だけです。記録の無い日・月は `executions: []`・`days: []` と 0 で exit 0。
- 実行ログのファイルが壊れている時は、ファイル名を出して exit 1。日付と `--month` を両方付けても exit 1。

---

### `tco add` - タスク追加

新しいタスクを作成します。

```bash
# シンプルにタスクを追加
tco add "企画書を書く"

# 時刻・見積もり・プロジェクトを指定
tco add "クライアントMTG" --time 14:00 --estimate 60 --project "ProjectA"

# 明日のタスクとして追加
tco add "レポート提出" --date tomorrow --time 10:00

# リマインダー付きで追加（開始15分前に通知）
tco add "面接" --time 13:00 --remind 15

# JSON形式で結果を取得
tco add "資料準備" --json

# ゴールにつなぐ（ゴール機能がオンの Vault）。ゴールは表示名・ノート名・Vault からのパスで
tco add "講座の台本を書く" --goal "講座で見せる" --json

# AI タスク（TaskChute Pro）として追加。プロンプトは stdin から
cat prompt.md | tco add "受信箱の要約" --ai --host claude --args "--model sonnet" --time 07:30 --prompt-file - --json
```

**AI タスク（`--ai`）：** プラグインの「タスクを追加」の AI モードと同じ形のノート（frontmatter に `ai_task: true`・`ai_task_host`・`ai_task_args`・`ai_task_cwd`・`recipe`、本文に `## Prompt` とマーカーで囲んだプロンプト）を作ります。tco はノートを書くだけで、AI は起動しません。動かすのは Obsidian の TaskChute（Pro 設定で AI タスクを有効化）の ▶ か、`--time` の時刻にプラグインが行う自動実行です。

- `--host <claude|codex|cursor>`（既定 `claude`）、`--prompt <text>` か `--prompt-file <path|->`（`-` は stdin。ファイルの最後の改行 1 つは含めない）、`--args <text>`（シェル風の 1 本の文字列。引用符でまとめた単位ごとにリストへ書く）、`--cwd <path>`（相対パスはプラグインが Vault からの相対として読む）、`--recipe <path>`（プラグインのレシピのフォルダ（既定 `TaskChute/Recipes/`）の中の既存のノートを、Vault からのパスで。`[[Vault からのパス]]`・`.md` 省略も可。大文字小文字も合わせる。無ければ exit 1）。
- これらを `--ai` 無しで付けると exit 1。
- `--json` の出力に `isAiTask: true` と `ai: { host, args, cwd, recipe, promptLength }` が足されます。

**ゴールにつなぐ（`--goal`）：** プラグインがタスクをゴールにつなぐ時（`setNoteGoal`）と同じ形で、frontmatter の最後に `goal: "[[Goal - 講座で見せる]]"` を書きます。プラグインのゴールの木の、そのゴールの下にタスクが出ます。

- `<ゴール>` は `tco goal show` と同じ探し方（Vault からのパス・ノート名・表示名。`.md` は省略可）。無ければ exit 1、2 つ以上に合えば exit 1 で `candidates` に候補を出します。ゴール機能（`goalFeatureEnabled`）がオフの Vault も exit 1。どれも何も書きません。
- リンクの中身は、Vault の中にそのノート名（大文字小文字は問わない）の `.md` が 1 つならノート名だけ、2 つ以上なら Vault からのパス（`.md` なし）です（Obsidian の `fileToLinktext` の「最短」と同じ）。
- `--project` のプロジェクトのノートに別のゴールがあれば、書いた上で `warnings` に `project-goal-not-inherited` を出します（タスク自身のゴールが勝ち、プロジェクトのゴールは受け継がない。`tco edit --goal` でも、書き換えない 2 回目でも同じ warning が出ます）。プロジェクトのゴールが `--goal` と同じなら、プラグインの「タスクを追加」と同じく `goal` は書かず、タスクはプロジェクトから受け継ぎます。
- `--json` の出力に `goal: { path, name }` と `warnings` が足されます。

**JSON出力例：**

```json
{
  "success": true,
  "taskId": "tc-task-a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "filePath": "TaskChute/Task/企画書を書く.md",
  "action": "add"
}
```

---

### `tco edit` - タスクを直す

作ったタスクの表示名・予定時刻・見積・プロジェクト・本文と、AI タスクの設定を直します。表示名は frontmatter の `title`。ファイル名は変わりません（改名は後回し）。

```bash
# 表示名・時刻・見積・プロジェクトを直す
tco edit tc-task-abc12345 --title "企画書（第2版）" --time 10:30 --estimate 45 --project "ProjectA"

# 消す（--no-time / --no-estimate / --no-project）
tco edit tc-task-abc12345 --no-time

# ゴールを付け替える・外す（外すとプロジェクトのゴールを受け継ぐ）
tco edit tc-task-abc12345 --goal "講座で見せる"
tco edit tc-task-abc12345 --no-goal

# 本文を丸ごと置き換える（frontmatter はそのまま）
tco edit tc-task-abc12345 --body "# 手順"
tco edit tc-task-abc12345 --body-file notes.md
cat notes.md | tco edit tc-task-abc12345 --body-file -
```

- 書き換えるのは指定したキーの行（その行の末尾のコメントも）だけで、ほかのキー・順序・書き方（引用符の有無など）と本文はそのまま残します。
- `--time` は `scheduled_time` を書き、古い `開始時刻` があれば外します。`--no-time` は両方を外し、リマインダー（`reminder_time`）は残します（プラグインの「開始時刻を変更」と同じ）。
- `--project` は `tco add` と同じく名前をそのまま `project` に書き、`project_path` があれば外します（プラグインと同じ。古いパスが残ると前のプロジェクトを指したままになるため）。すでにそのプロジェクト（`[[名前]]` も含む）なら書き換えません。
- `--goal` はタスク自身の `goal` を `tco add --goal` と同じ形で書きます（行があればその場で、無ければ最後に足す）。今の `goal` がもうそのゴールに解けるなら、書き方が違っても書き換えません。プロジェクトに別のゴールがあれば `warnings` を出します（プラグインのゴールの選択と同じく、同じゴールでも書きます）。`--no-goal` は `goal` の行だけを外します。ゴール機能がオフの Vault ではどちらも exit 1。
- `--body` / `--body-file` は frontmatter の後ろを全部置き換えます。末尾に改行が無ければ 1 つ足し、改行はノートに合わせます（CRLF のノートなら CRLF）。`--body-file` は通常のファイルか `-`（パイプした stdin）だけで、1 MiB まで。空のファイル・空の stdin は exit 1（本文を空にするのは `--body ''` だけ）。
- 同じ項目の書く／消す（`--time` と `--no-time` など）を両方指定、何も指定しない、`--body` と `--body-file` の両方は exit 1。検査で落ちた時は何も書きません。
- 直した後にプラグインがそのノートをタスクと見なさなくなる変更（`task` タグも `#task` も無いノートの見積を消すなど）は exit 1。
- 値が今と同じなら書かず、`changed` は空。実行中・終えた実行とルーチンの規則には触りません。

**JSON出力例：**

```json
{
  "success": true,
  "action": "edit",
  "taskId": "tc-task-abc12345",
  "filePath": "TaskChute/Task/企画書を書く.md",
  "changed": ["title", "scheduled_time", "body"],
  "before": { "title": null, "scheduledTime": "09:00", "estimatedMinutes": 30, "project": null, "goal": null, "bodyLength": 12, "bodyHead": ["# 企画書を書く"] },
  "after": { "title": "企画書（第2版）", "scheduledTime": "10:30", "estimatedMinutes": 30, "project": null, "goal": null, "bodyLength": 40, "bodyHead": ["# 手順", "1. 目次", "2. 本文"] }
}
```

- `changed` は値が変わった frontmatter のキー（`title`・`scheduled_time`・`開始時刻`・`estimatedMinutes`・`project`・`project_path`・`goal`、AI のキー `ai_task`・`ai_task_host`・`ai_task_args`・`ai_task_cwd`・`obsidian_sync`）と、本文が変わったら `body`（`--body` でも、プロンプトや Prompt 節を書いた時でも）。
- `before` / `after` の `bodyLength` は本文の文字数（`tco show` の `body` と同じ数え方）、`bodyHead` は先頭の空行を飛ばした最初の 3 行、`promptLength` はプラグインが読むプロンプトの文字数（無ければ 0）。人向けの表示は `title: 旧 → 新`、本文は `body: 12 chars → 40 chars`。
- `ai` は直した後の AI タスクの設定 `{ host, args, cwd, recipe, promptLength }`。人間タスクなら `null`。
- `before` / `after` の `goal` はタスク自身の `goal` の書かれたままの値（無ければ `null`。プロジェクトから受け継ぐゴールは入らない）。`--goal` / `--no-goal` を付けた時だけ、`goal`（`--goal` のゴールの `{ path, name }`、`--no-goal` なら `null`）と `warnings`（`[{ code, path, message }]`）が足されます。

**AI タスクの設定を直す：** プラグインの「AI タスクの設定を編集」「タスクの種類を変更」と同じ規則で、AI のキーの行とプロンプトのマーカーの間だけを書き換えます。tco は書くだけで、AI は起動しません。

```bash
# 人間タスクを AI タスクにする（ai_task: true と ai_task_host。本文に Prompt 節が無ければ最後に足す）
tco edit tc-task-abc12345 --ai --host codex --prompt "受信箱を要約して"

# AI タスクの設定を直す（AI タスクでなければ exit 1）
tco edit tc-task-abc12345 --args '--model "o 3"' --cwd repo
cat prompt.md | tco edit tc-task-abc12345 --prompt-file -
tco edit tc-task-abc12345 --args '' --cwd ''   # 外す

# 人間タスクに戻す（本文の Prompt 節・予定時刻・ルーチン・レシピは残る）
tco edit tc-task-abc12345 --no-ai
```

- `--host <claude|codex|cursor>`・`--args <text>`（シェル風の 1 本。`''` で外す。空白だけは exit 1）・`--cwd <path>`（`''` で外す。空白だけは exit 1）・`--prompt <text>`（`''` で空にする）・`--prompt-file <path|->`（ファイルの最後の改行 1 つは含めない。空のファイルは exit 1）は、そのキーの行かマーカーの間だけを書き換えます。人間タスクには `--ai` と一緒の時だけ使えます。
- `--prompt` は、マーカーが無く `## Prompt` 見出しだけのノートなら見出しのすぐ下にマーカー付きで入れ、前からの文はその下に残します（プラグインと同じ）。マーカーが片方だけ・順が逆、終了マーカーが 2 つ以上ある（`--body` で Prompt 節を書き直してください）、マーカーが `## Prompt` 節の外にあってプラグインが読めない、プロンプトにマーカーと同じ行がある、はどれも exit 1 で何も書きません。`--prompt-file` の中身が空白と改行だけでも exit 1（空にするのは `--prompt ''`）。
- `--ai` はすでに AI タスクなら何もしません。`--no-ai` は `ai_task`・`ai_task_host`・`ai_task_args`・`ai_task_cwd`・`obsidian_sync` だけを外し、すでに人間タスクなら何もしません。
- `--ai` と `--no-ai` の両方、`--no-ai` と AI のオプションの両方は exit 1。計測中のタスクの種類を変える（`--ai` / `--no-ai`）のも exit 1（プラグインも実行中は種類を変えません）。
- プラグインは人間→AI の変更の時、その日の自動実行を飛ばします（その印は Obsidian の端末ごとの保存場所にあり、tco は付けられません）。そのため `--ai` で AI にしたノートに予定時刻があり、今日の盤面に出ている時は、出力に `warning` が付きます。時刻が過ぎていれば「Obsidian が開いて Pro が有効なら 60 秒以内に AI の実行が始まりうる」、まだなら「その時刻に始まる」と、避け方（`--no-time` で時刻を消すか `--time HH:mm` で動かす）です。`--ai --no-time` のように一緒に渡せば起きません。

---

### `tco move` - タスク移動

タスクを別の日付やスロットに移動します。

```bash
# タスクを明日に移動
tco move tc-task-abc12345 --date 2026-03-01

# タスクのスロットを変更
tco move tc-task-abc12345 --slot "12:00-16:00"

# 日付とスロットを同時に変更
tco move tc-task-abc12345 --date 2026-03-01 --slot "8:00-12:00"

# ソース日付を指定して移動（デフォルトは今日）
tco move tc-task-abc12345 --date 2026-03-01 --from 2026-02-27
```

---

### `tco delete` - タスク削除

タスクを削除します。デフォルトでは一時削除（復元可能）です。

```bash
# 一時削除（DayStateに記録、復元可能）
tco delete tc-task-abc12345

# 完全削除（.trash/ に移動）
tco delete tc-task-abc12345 --permanent

# 日付を指定して削除
tco delete tc-task-abc12345 --date 2026-02-28
```

---

### `tco routinize` - ルーチン化

単発タスクをルーチン（繰り返しタスク）に変換します。

```bash
# 毎日繰り返し
tco routinize tc-task-abc12345 --type daily

# 2日おきに繰り返し（開始日が必要）
tco routinize tc-task-abc12345 --type daily --interval 2 --start 2026-03-01

# 毎週月曜日に繰り返し
tco routinize tc-task-abc12345 --type weekly --weekday 1

# 毎月第2火曜日に繰り返し
tco routinize tc-task-abc12345 --type monthly --week 2 --weekday 2

# 毎月15日に繰り返し
tco routinize tc-task-abc12345 --type monthly_date --monthday 15

# 毎月末日に繰り返し
tco routinize tc-task-abc12345 --type monthly_date --monthday last

# 終了日を指定
tco routinize tc-task-abc12345 --type daily --end 2026-12-31
```

**ルーチンタイプ一覧：**

| タイプ | 説明 | 必須オプション |
|-------|------|---------------|
| `daily` | 毎日（または N日おき） | `--start`（interval > 1 の場合） |
| `weekly` | 毎週の特定曜日 | `--weekday` |
| `monthly` | 毎月の第N週・曜日 | `--week`, `--weekday` |
| `monthly_date` | 毎月の特定日 | `--monthday` |

**曜日の指定（`--weekday`）：**

| 値 | 曜日 |
|----|------|
| 0 | 日曜日 |
| 1 | 月曜日 |
| 2 | 火曜日 |
| 3 | 水曜日 |
| 4 | 木曜日 |
| 5 | 金曜日 |
| 6 | 土曜日 |

---

### `tco remind` - リマインダー設定

タスクにリマインダーを設定・解除します。

```bash
# リマインダーを設定（9:00に通知）
tco remind tc-task-abc12345 --time 09:00

# リマインダーを解除
tco remind tc-task-abc12345 --clear
```

---

### `tco start` - タスクを開始

タスクのタイマーを始めます。Obsidian の TaskChute ビューを開いていれば、0.5 秒ほどで実行中として表示されます。

```bash
# 今日のタスクを開始
tco start tc-task-abc12345

# 過去の日に残っているタスクを開始（プラグインと同じく、今日に移してから開始）
tco start tc-task-abc12345 --date 2026-02-26

# tco duplicate で足した複製を開始
tco start tc-task-abc12345 --instance tc-task-abc12345_2026-02-27_dup-mm2ran40-e4235ae2
```

- 実行中のタイマーは今の時刻の時間帯（slot）に入ります。
- もう実行中なら（日付をまたいで動いているタイマーも含む）何も足さず、`alreadyRunning: true` で成功します。
- `startTime` は `stop`・`list` と同じ現地時刻の `HH:mm:ss` です（日付は `date`）。
- 未来の日は開始できません（exit 1）。同じ日に終えたタスクをもう一度開始すると exit 1 で、`tco duplicate <taskId>` と `tco start <taskId> --instance <複製の instanceId>` の 2 行を案内します。
- `--instance` を付けなければ、タスクそのものの行（複製でない方）を開始します。複製を開始するときは、`tco duplicate` が出した `instanceId` を `--instance` に渡します。複製はその日のうちだけ開始できます（過去の日の複製は exit 1）。

**AI タスクの注意**：frontmatter が `ai_task: true` のノート（TaskChute Pro の AI タスク）は、既定では開始しません。何も書かずに exit 1 で、`--json` なら `reason: "ai-task"` と `isAiTask: true` が付きます。計測だけ始めると、プラグインがその行を idle に戻し、その日の AI の自動実行も止まるためです。AI を動かすのは Obsidian の ▶ か、`tco ai schedule` の予約です。計測だけでよければ `--timer-only` を付けます。

```bash
# AI タスクの計測だけを始める（AI は動かない。出力に timerOnly: true と warning が付く）
tco start tc-task-abc12345 --timer-only
```

**JSON出力例：**

```json
{
  "success": true,
  "action": "start",
  "taskId": "tc-task-abc12345",
  "title": "朝のメールチェック",
  "instanceId": "tc-task-abc12345::2026-02-27",
  "date": "2026-02-27",
  "startTime": "10:02:10",
  "slotKey": "8:00-12:00",
  "alreadyRunning": false
}
```

---

### `tco stop` - タスクを終了

実行中のタスクを止めて、実績時間を実行ログに残します。

```bash
# 今日のタイマーを止める
tco stop tc-task-abc12345

# 日付を指定（日付をまたいで動いているタイマーは、開始した日を指定）
tco stop tc-task-abc12345 --date 2026-02-26

# 止めると同時に実行後コメントと集中度・元気度（0〜5）を残す
tco stop tc-task-abc12345 --comment "思ったより早く終わった" --focus 4 --energy 3
```

- 実行中でなければ exit 1（`not running`）。別の日に動いているなら、その日付をエラーに出します。
- `--instance <instanceId>` でその行のタイマーを止めます。付けなければタスクそのもののタイマー（複製でない方）で、複製だけが動いているときは exit 1 でその `instanceId` を案内します。
- 日付をまたいだ実行も、開始から終了までの時間で数えます。
- `--comment`・`--focus`・`--energy` は `tco review` と同じ物を、止める行に一緒に書きます（実行ログの 1 行）。出力の `executionComment`・`focusLevel`・`energyLevel` は、付けなければ `null`。
- AI タスク（`ai_task: true`）でも計測はいつもどおり止めますが、AI の実行（ペインのターミナル）は止まりません。出力に `warning`（人向けは `Warning:` の 1 行）が付きます。止めるのは Obsidian の ■ かタブの × です。

**JSON出力例：**

```json
{
  "success": true,
  "action": "stop",
  "taskId": "tc-task-abc12345",
  "title": "朝のメールチェック",
  "instanceId": "tc-task-abc12345::2026-02-27",
  "date": "2026-02-27",
  "startTime": "10:02:10",
  "stopTime": "10:17:40",
  "durationSec": 930,
  "actualMinutes": 15,
  "executionComment": null,
  "focusLevel": null,
  "energyLevel": null
}
```

---

### `tco comment` - 実行中コメント・今日のコメント

実行中のタスクに、やりながらのメモを残します（プラグインの「実行中のタスクにコメントを残す」）。`--day` ならタスクではなくその日のコメント（プラグインの「今日のコメント」）です。

```bash
# 実行中のタスクにコメント
tco comment tc-task-abc12345 "返信 3 件目まで"

# 今日のコメント（送った時刻の日に残る）
tco comment --day "今日は午前に集中する"

# 日を指定（実行中コメントはタイマーが動いている日、--day は残す日）
tco comment --day "前日の振り返り" --date 2026-02-26
```

- 実行中でなければ exit 1（プラグインも実行中のタスクにしか付けられません）。複製の実行中タスクには `--instance <instanceId>` を付けます。その日に消した・隠した実行中タスクと、AI タスク（`ai_task: true`）も exit 1 です。
- 空のコメントは exit 1。前後の空白は取ります。`<taskId>` の後に引用符なしで続けた語は、空白でつないで 1 つのコメントにします（`--day` のコメントは引用符で囲みます）。`-` で始まるコメントは、`tco --json comment -- tc-task-abc12345 "-5分で終わりそう"` のように `--` の後に置きます（オプションは `--` より前に）。
- 日次状態（`YYYY-MM-state.json`）のその日の `comments` に 1 件足します。ほかのコメントと、tco が知らないプラグインの項目もそのまま保ちます（書く直前にファイルを読み直します）。

**JSON出力例：**

```json
{
  "success": true,
  "action": "comment",
  "taskId": "tc-task-abc12345",
  "instanceId": "tc-task-abc12345::2026-02-27",
  "date": "2026-02-27",
  "comment": { "id": "tc-comment-…", "at": 1772154000000, "text": "返信 3 件目まで" }
}
```

`--day` では `taskId`・`instanceId` が付きません。

---

### `tco review` - 実行後コメント

終えた実行に、振り返りのコメントと集中度・元気度（0〜5 の整数）を残します（プラグインの「コメントを残す」）。

```bash
# 今日いちばん最後に終えた実行に
tco review tc-task-abc12345 --comment "次は先にテストを書く" --focus 4 --energy 3

# 日と実行を指定（同じ日に何度か実行したとき）
tco review tc-task-abc12345 --date 2026-02-26 --instance tc-task-abc12345::2026-02-26 --energy 2
```

- `--comment`・`--focus`・`--energy` のどれか 1 つは必須。指定した物だけ書き換え、指定しない物は今の値を保ちます。`--comment ""` でコメントを空にできます。
- 0〜5 の整数以外（`6`・`-1`・`1.5` など）は exit 1 で、何も書きません。
- その日に終えた実行が無ければ exit 1。対象は `tco list` に done で出る実行だけです（Obsidian で消した・隠した実行には付けません）。
- 実行ログには自分の inbox に 1 行足すだけで、プラグインが次に読み込んだときに取り込みます。プロジェクトノートへの書き写し（プラグインが行う物）は、まだしません。

**JSON出力例：**

```json
{
  "success": true,
  "action": "review",
  "taskId": "tc-task-abc12345",
  "instanceId": "tc-task-abc12345::2026-02-27",
  "date": "2026-02-27",
  "executionComment": "次は先にテストを書く",
  "focusLevel": 4,
  "energyLevel": 3
}
```

---

### `tco reset` - 未実行に戻す

間違えて始めた・終えたタスクを、その日の未実行（idle）に戻します（プラグインの「Reset selected task」）。

```bash
# 今日の実行を取り消す
tco reset tc-task-abc12345

# 日と実行を指定（同じ日に何度か実行したとき）
tco reset tc-task-abc12345 --date 2026-02-26 --instance tc-task-abc12345::2026-02-26
```

- 実行中なら `running-task.json` の記録を外し、終えた実行なら自分の inbox に `op: "delete"` の 1 行を足します。プラグインは次に読み込んだとき、その実行を実行ログから外します。
- 実行中と終えた実行が 1 つずつあれば両方を戻します。終えた実行（または実行中）が 2 つ以上あれば `--instance` が必要で、無ければ exit 1 で候補の instanceId を出します。
- 未実行しか無ければ何もせず exit 0（`was: "idle"`）。何度打っても同じです。
- その日に削除・非表示にされたタスクは戻さず exit 1（先に `tco restore`）。
- その日は未実行で、ほかの日（日付をまたいだ実行中）に走っているときは exit 1 でその日付を案内します（`--date` で指定）。
- 過去の日から `tco start` して今日へ動いたタスクは、reset しても今日に残ります（プラグインと同じ）。元の日へは `tco move` で戻します。

**JSON出力例：**

```json
{
  "success": true,
  "action": "reset",
  "taskId": "tc-task-abc12345",
  "instanceId": "tc-task-abc12345::2026-02-27",
  "date": "2026-02-27",
  "was": "done",
  "resetInstances": [
    { "instanceId": "tc-task-abc12345::2026-02-27", "was": "done" }
  ]
}
```

`instanceId` と `was` は戻した中の実行中だった方（無ければ終えた方）、`resetInstances` は戻した全部（未実行なら `[]`）。未実行のとき `instanceId` はその日の行の instanceId で、その日の一覧に出ないタスク（その日が対象でないルーチンなど）では `null`。

---

### `tco restore` - 一時削除を戻す

`tco delete`（`--permanent` なし）やプラグインでその日から外したタスクを、その日に戻します。

```bash
tco restore tc-task-abc12345
tco restore tc-task-abc12345 --date 2026-02-26
```

- 日次状態の `deletedInstances` の削除の記録と、ルーチンの `hiddenRoutines`（その日まるごと非表示にした物）に `restoredAt` を立てます。記録は消さないので、ほかの端末にも同期で伝わります。
- 完全削除（`--permanent`、プラグインでの通常タスクの削除）はノートが `.trash/` にあるので戻さず、exit 1 で場所を案内します。ノートを手で戻した後に打てば、その日の削除の記録も戻します。
- 戻す物が無ければ何もせず exit 0（`restored` が両方 0）。

**JSON出力例：**

```json
{
  "success": true,
  "action": "restore",
  "taskId": "tc-task-abc12345",
  "date": "2026-02-27",
  "restored": { "deletedInstances": 1, "hiddenRoutines": 0 }
}
```

### `tco doctor` - 使う Vault と書き先の確認

tco がどの Vault を使い、どこを読み書きするかを、何も書かずに出します（deviceId も作りません）。

```bash
tco doctor
tco doctor --json
```

出す物：

| キー | 中身 |
| --- | --- |
| `vault` | 使う Vault の絶対パス `path`、どこから来たか `source`（`--vault` / `TCO_VAULT_PATH` / `~/.tcorc`）、`~/.tcorc` のパス `configPath` |
| `plugin` | `installed`、`manifest.json` の `version`（無ければ `null`）、`data.json` の `locationMode` / `specifiedFolder`、タスクのフォルダ `taskFolder` とログのフォルダ `logDataPath`（それぞれ `{ path, exists }`） |
| `device` | `~/.tcorc` の `deviceId`（無ければ `null`）と、その `inbox`（`{ path, exists, monthFile, lines }`。今月のファイルの行数） |
| `log` | 今月 `month` の `stateJson` / `tasksJson` / `runningTaskJson`（それぞれ `{ path, exists }`）、`runningRecords`（`running-task.json` の記録の数）、`processedCursor`（スナップショットの `meta.processedCursor[自分の deviceId]`）、`unfoldedLines`（プラグインがまだ畳んでいない行の数） |
| `checks` | `[{ id, ok, message }]`。`vault-exists` `obsidian-vault` `paths-inside-vault` `plugin-installed` `plugin-settings` `task-folder` `frontmatter-dates`（`target_date`・`routine_start`・`routine_end` が `YYYY-MM-DDT…` の日時になっているノートの数。読むだけ） `log-writable` `running-task-json` `state-json` `tasks-json` `device-id` `inbox`（deviceId がある時だけ） `readonly`、AI タスクの `ai-setting`（`aiTaskEnabled` の値。情報） `ai-logs`（`TaskChute/AI/Logs` の月とノートの数） `ai-tasks`（AI タスク・連動・自動実行の候補の数） `ai-prompt-markers`（プラグインがプロンプトを書き換えられないマーカーの壊れたノートの数。0 でなければ ok: false） `ai-host`（`ai_task_host` が無い・知らない値のノートの数。情報）、ゴール機能の `goals`（`goalFeatureEnabled` の on/off、`goalsFolder` の有無、ゴール数、親が見つからない・不正・循環の数）。`frontmatter-dates` と `ai-tasks` `ai-prompt-markers` `ai-host` はタスクのフォルダがある時だけ（読めなければ `frontmatter-dates` だけが NG）。AI の check はライセンスを見ず、AI も起動しません |
| `tco` | `version`、`node`（Node.js の版）、`readonly`（`TCO_READONLY=1` か） |

人向けの出力は、上の要約と、ok でない check を先頭にした表です。Vault が無い・Obsidian の Vault でない・プラグインの設定やフォルダが Vault の外を指す（どのコマンドも動かない）時は `success: false` と `error` を付けて exit 1、それ以外（プラグインが無い、ログのフォルダに書けない、JSON が壊れている等）は check に出して exit 0 です。Vault が無い時は `plugin` と `log` が `null` です。

---

### `tco duplicate` - 同じ日にもう 1 回やる

その日にタスクのインスタンスをもう 1 つ作ります（プラグインの「Duplicate selected task」）。同じ日に終えたタスクをもう一度やるときに使います。

```bash
# 今日の一覧にあるタスクを複製し、その複製を開始・終了する
tco duplicate tc-task-abc12345 --json
tco start tc-task-abc12345 --instance <instanceId>
tco stop tc-task-abc12345 --instance <instanceId>

# 複製の予定時刻（その時刻の時間帯に入る）や時間帯を指定
tco duplicate tc-task-abc12345 --time 15:30
tco duplicate tc-task-abc12345 --date 2026-02-26 --slot "16:00-0:00"
```

- その日の `tco list` にそのタスクが出ていなければ exit 1。元にするのは、タスクそのものの行（無ければ複製の行）です。
- 日次状態（`YYYY-MM-state.json`）のその日の `duplicatedInstances` に 1 件と、元のすぐ後ろに来る並び順（`orders`・`ordersMeta`）を足します。ほかの項目はそのまま保ちます。Obsidian を開いていれば、画面に 2 行目が出ます。
- 時間帯は `--slot`、無ければ `--time` の時刻の時間帯、どちらも無ければ元の行の時間帯です。
- 打つたびに複製が 1 つ増えます（プラグインと同じ）。

**JSON出力例：**

```json
{
  "success": true,
  "action": "duplicate",
  "taskId": "tc-task-abc12345",
  "title": "朝のメールチェック",
  "instanceId": "tc-task-abc12345_2026-02-27_dup-mm2ran40-e4235ae2",
  "sourceInstanceId": "tc-task-abc12345::2026-02-27",
  "date": "2026-02-27",
  "slotKey": "8:00-12:00",
  "scheduledTime": "09:00"
}
```

`scheduledTime` は複製の予定時刻（`--time` が無ければ元のタスクの物、無ければ `null`）。

---

### `tco ai schedule` - AI タスクを今日の時刻に予約する

AI タスク（`ai_task: true`）を今日の指定の時刻に予約し、プラグインの自動実行に走らせます。tco は起動しません。書くのはノートの `scheduled_time` と、ルーチンでなければ `target_date`（今日にする）だけです。

```bash
# 今日の 14:30 に予約
tco ai schedule tc-task-abc12345 --at 14:30 --json

# 今すぐ（今の時刻に予約。次の見回りで走る）
tco ai schedule tc-task-abc12345
```

- 走らせるのはプラグインです。Obsidian が開いていて Pro が有効なら、予定時刻を過ぎた次の見回り（60 秒ごと）で始まります。1 日 1 回だけで、その日に一度走った（または済みになった）タスクは、予約し直してもその日はもう走りません。
- 日付は選べません（今日だけ）。`--at` を省けば今の時刻（秒は切り捨て）です。
- ルーチンでないタスクは `target_date` を今日にします。別の日（未来の日も）に置いていたタスクは今日へ移り、元の日の一覧からは消えます。
- ルーチンは予定時刻を 1 つしか持たないので、書き換えた時刻は今日だけでなく、以後の実行日すべてに効きます。そのためルーチンには `--at` が必須で（無ければ exit 1 で何も書きません）、書いた時は `--json` に `warning`、人向けに `Warning:` の 1 行が付きます。ルーチンを今日だけ動かす方法は、プラグインの入口（LEV-459）が入るまでありません。
- 次の時は exit 1 で何も書きません：AI タスクでない、`obsidian_sync` で人間タスクに連動している（連動先が始まった時に走るので予約できない）、今日すでに実行中か終わった行がある、今日が実行日でないルーチン、今日の一覧から消した・隠した（一時削除なら `tco restore` で戻してから）。
- 同じ時刻でもう一度打つと、何も書かずに `changed: false` を返します。
- Evergreens のメンテナー bot の見回り（× → ■）の直前の時刻には予約しないでください。走り出したばかりのタブを、終わったと見誤って閉じる恐れがあります。

**JSON出力例：**

```json
{
  "success": true,
  "action": "ai-schedule",
  "taskId": "tc-task-abc12345",
  "date": "2026-12-02",
  "scheduledTime": "14:30",
  "changed": true,
  "note": "If Obsidian is open and Pro is enabled, the plugin starts it within 60 seconds, once a day. tco does not start it."
}
```

---

### `tco ai link` / `tco ai unlink` - AI タスクを人間タスクに連動させる

AI タスク（`ai_task: true`）を、表示名の合う人間タスクに連動させます。Obsidian でその人間タスクを始めると、プラグインが AI を起動し、以後の停止・未実行に戻す・削除・日付の移動も両方に伝わります。tco は起動しません。書くのはノートの frontmatter の `obsidian_sync` だけで、ほかの行はそのままです。

```bash
# 「朝のレビュー」という名前の人間タスクが始まったら AI を動かす（全体が同じ名前。大文字小文字も区別）
tco ai link tc-task-abc12345 --to "朝のレビュー" --json

# 名前に「レビュー」を含む人間タスクで動かす
tco ai link tc-task-abc12345 --to "レビュー" --match contains

# 連動を外す（無ければ何もしない）
tco ai unlink tc-task-abc12345
```

ノートにはプラグインのルーチン編集画面と同じ形で入ります。

```yaml
obsidian_sync:
  enabled: true
  taskTitle: 朝のレビュー
  matchType: exact
```

- 人間タスクは、タスクのフォルダにあってプラグインがタスクと見るノート（`#task`・tags の `task`・`estimatedMinutes` のどれか）で、`ai_task: true` でない物です。表示名は frontmatter の `title`、無ければファイル名です。`--to` の前後の空白は落とします。
- プラグインが連動で起動するのは、有効な AI ルーチンだけです。ルーチンでない AI タスクや無効のルーチンにも書きますが、`warning` が付きます。予定時刻（`scheduled_time`）のある AI ルーチンは、その時刻の自動実行が止まるので、これも `warning` で知らせます。
- 連動したノートは、予定時刻の自動実行（`tco ai schedule`）の対象から外れます。人間タスクの開始で起動するためです。
- タスクのフォルダに合う人間タスクが無い時、2 つ以上ある時（どれが始まっても AI は起動し、停止などはその日の一覧で最初に合う 1 つと組にします）、同じ人間タスクに別の AI ルーチンが既に連動している時（プラグインは最初の 1 つだけを起動します）、前の連動を置き換えた時も `warning` が付きます。書くことは書きます。
- 人間タスク・空の `--to`・`exact` / `contains` 以外の `--match` は exit 1 で、何も書きません。同じ値でもう一度打つと `changed: false` で何も書きません。

**JSON出力例：**

```json
{
  "success": true,
  "action": "ai-link",
  "taskId": "tc-task-abc12345",
  "linked": { "enabled": true, "taskTitle": "朝のレビュー", "matchType": "exact" },
  "matchedHumanTasks": [{ "taskId": "tc-task-def67890", "title": "朝のレビュー" }],
  "changed": true
}
```

`tco ai unlink` は同じ形で `action: "ai-unlink"`、`linked: null`、`matchedHumanTasks: []` を返します。予定時刻のあるノートの連動を外すと、プラグインの自動実行の対象に戻る（その時刻を過ぎていれば 60 秒以内に始まりうる）ので、`warning` が付きます。

---

### `tco ai logs` - AI の実行ログを一覧する

プラグインが AI タスクを 1 回動かすごとに書く実行ログ（`TaskChute/AI/Logs/YYYY-MM/YYYYMMDD-HHmmss-<名前>.md`）を、新しい順に一覧し、合計を出します。読むだけで、何も書きません。

```bash
# 今月の実行（新しい順に 50 件まで）と合計
tco ai logs --json

# ある日・ある月
tco ai logs --date yesterday
tco ai logs --month 2026-11

# 1 つのタスクの今月の実行だけ、5 件まで（前の月は --month で）
tco ai logs --task tc-task-abc12345 --limit 5
```

- 対象は 1 か月分のフォルダです。`--month YYYY-MM`、`--date` ならその日の月、どちらも無ければ今月。`--date` はその日（現地時刻）に始まった実行だけです。`--date` と `--month` を両方付けると exit 1。月のフォルダは Obsidian の現地時刻で決まるので、tco は Obsidian と同じ時間帯で動かしてください。
- `--task` は、そのタスクのノートの実行だけです。`tco show` の `lastAiRun` と同じく、ログの `task_path` がノートの今のパスの物（`task_path` の無いログは `task_name` がノートの名前の物）。ノートを移した・改名した後は、前のパスでの実行は出ません。各行の `taskId` は渡した taskId です。
- `--limit`（既定 50）は返す件数だけを切ります。`total` はいつも絞った全件の合計です。
- `costUsd` と `durationSec` の合計は、値のある実行だけを足します。1 件も無ければ `null`。
- frontmatter が壊れたログは飛ばし、stderr に 1 行出します（exit 0）。フォルダが無ければ `runs: []` です。
- プラグインは保持日数（既定 30 日）を過ぎたログをゴミ箱へ送るので、古い月は空になりえます。

**JSON出力例：**

```json
{
  "success": true,
  "month": "2026-12",
  "runs": [
    {
      "logPath": "TaskChute/AI/Logs/2026-12/20261202-090000-Inbox-digest.md",
      "taskPath": "TaskChute/Task/Inbox digest.md",
      "taskName": "Inbox digest",
      "taskId": "tc-task-abc12345",
      "host": "codex",
      "status": "succeeded",
      "mode": "headless",
      "startedAt": "2026-12-02T00:00:00.000Z",
      "endedAt": "2026-12-02T00:05:30.000Z",
      "durationSec": 330,
      "exitCode": 0,
      "costUsd": 0.12,
      "numTurns": 3,
      "error": null,
      "recipePath": null
    }
  ],
  "count": 1,
  "total": { "runs": 1, "succeeded": 1, "failed": 0, "stopped": 0, "interrupted": 0, "costUsd": 0.12, "durationSec": 330 }
}
```

`--date` を付けた時は `month`（読んだ月）に加えて `date` が出ます。`taskId` は、ログの `task_path` のノートが今あればその taskId（`task_path` の無いログは、名前が `task_name` のノートが 1 つだけならその taskId）、無ければ `null` です。`--task` を付けた時は渡した taskId です。

---

### `tco goal list` / `tco goal tree` - ゴールの一覧と親子ツリーを読む

Obsidian を開かずに、TaskChute プラグインのゴール一覧と親子ツリーを読みます。読むだけで、Vault にも `~/.tcorc` にも何も書きません。

```bash
# ゴールの一覧（表形式 / JSON）
tco goal list
tco goal list --json

# 親子の木（字下げの木 / JSON）
tco goal tree
tco goal tree --json
```

- `goalsFolder` 配下（サブフォルダ含む）のゴールノートを、プラグインの `compareGoals` と同じ順（`order` がある方が先・昇順、無いものは表示名の `localeCompare(..., 'ja')`）で返します。
- 表示名 `name` はノート名から `goalTitlePrefix`（既定 `"Goal - "`）を外したものです（外して空になるなら元のノート名）。
- `projectCount` はプロジェクトのノートの `goal` がこのゴールを指す数（`taskchute_kind: project-instructions` は除く）、`taskCount` は**効くゴール**（タスク自身の `goal` が `goalsFolder` 内の `.md` に解けるならそれ、無ければタスクのプロジェクトの `goal` を受け継ぐ）がこのゴールのタスク数です。
- ゴール機能（`goalFeatureEnabled`）がオフなら空の一覧と `goalFeature: "off"` で exit 0。オンでも `goalsFolder` が未設定または未作成なら空の一覧と `warnings` で exit 0。
- `parent_goal` が見つからない・`goalsFolder` の外を指す・自分を指す・循環している場合は、プラグインと同じく木の根（`parent: null`）に置き、`warnings` に出します。

**JSON出力例（`tco goal tree --json`）：**

```json
{
  "success": true,
  "goalFeature": "on",
  "goalsFolder": "TaskChute/Goals",
  "goals": [
    {
      "path": "TaskChute/Goals/Goal - 事業成長.md",
      "name": "事業成長",
      "parent": null,
      "status": "in-progress",
      "due": "2026-12-31",
      "order": 1,
      "projectCount": 1,
      "taskCount": 3,
      "children": [
        {
          "path": "TaskChute/Goals/Goal - 新機能公開.md",
          "name": "新機能公開",
          "parent": { "path": "TaskChute/Goals/Goal - 事業成長.md", "name": "事業成長" },
          "status": "todo",
          "due": null,
          "order": 1,
          "projectCount": 0,
          "taskCount": 2,
          "children": []
        }
      ]
    }
  ],
  "warnings": []
}
```

`tco goal list --json` は `children` 無しのフラットな `goals` 配列を返します。

### `tco goal show <ゴール>` - ゴール 1 つと、つながるプロジェクト・タスクを読む

1 つのゴールの「何をめざすか（目的・達成ライン）」と「その下で動いている仕事（子のゴール・プロジェクト・タスク）」を 1 回で読みます。読むだけで、Vault にも `~/.tcorc` にも何も書きません。

```bash
# 表示名・ノート名・Vault からのパス（.md は省略可）のどれでも
tco goal show 新機能公開
tco goal show "Goal - 新機能公開" --json
tco goal show "TaskChute/Goals/Goal - 新機能公開.md" --json
```

- `goal` は `tco goal list` の 1 件から `projectCount`・`taskCount` を除いた形（`path`・`name`・`parent`・`status`・`due`・`order`）です。
- `body` は frontmatter の後の本文全体です。`purpose` / `successLine` は見出し「目的」/「purpose」と「達成ライン」/「success line」（大文字小文字は問わない）の節で、プラグインの `extractSection` と同じく見出しの深さを問わず、同じか浅い見出しの手前までを読みます（無ければ `""`）。
- `ancestors` は上のゴールの道筋を、根から直近の親の順に並べます（`goal tree` と同じ親子で辿り、循環で切れた所で止まります）。
- `children` は直下の子のゴールを `compareGoals` 順に並べます。
- `projects` は `goal` がこのゴールのプロジェクトです（`taskchute_kind: project-instructions` は除く）。`name` は `title`、無ければノート名から `projectTitlePrefix` を外したもの、`status` は書かれたまま（無ければ `todo`）です。
- `tasks` は**効くゴール**がこのゴールのタスクです。`source: "task"` はタスク自身の `goal`、`source: "project"` はプロジェクトの `goal` を受け継いだもので、`task` を先に並べます。`taskId` は frontmatter の `taskId` です（ほかのコマンドと同じく、古いキー `taskchuteId` は読みません）。`name` は `title`、無ければノート名です。
- `warnings` は、このゴールと上のゴールについての警告だけを出します。
- `<ゴール>` は Vault からのパス・ノート名（どちらも `.md` は省略可）・表示名のどれでも指定できます。書いたとおりに一致するゴールが無い時だけ、大文字小文字を区別せずに探し直します（Obsidian のリンクと同じ）。
- 2 つ以上のゴールに一致したら exit 1 で `candidates` を出します（パスで指定し直してください）。見つからない時、ゴール機能がオフの時も exit 1 です。

**JSON出力例（`tco goal show 新機能公開 --json`）：**

```json
{
  "success": true,
  "goal": {
    "path": "TaskChute/Goals/Goal - 新機能公開.md",
    "name": "新機能公開",
    "parent": { "path": "TaskChute/Goals/Goal - 事業成長.md", "name": "事業成長" },
    "status": "in-progress",
    "due": "2026-12-31",
    "order": 1
  },
  "purpose": "新しい顧客に届ける",
  "successLine": "月 100 件の申し込み",
  "body": "## 目的\n新しい顧客に届ける\n\n## 達成ライン\n月 100 件の申し込み\n\n## メモ\n",
  "ancestors": [{ "path": "TaskChute/Goals/Goal - 事業成長.md", "name": "事業成長" }],
  "children": [],
  "projects": [{ "path": "Projects/Project - Web刷新.md", "name": "Web刷新", "status": "in-progress" }],
  "tasks": [
    { "taskId": "tc-task-1", "path": "TaskChute/Task/LP を直す.md", "name": "LP を直す", "source": "task", "projectPath": null },
    { "taskId": "tc-task-2", "path": "TaskChute/Task/文言.md", "name": "文言を決める", "source": "project", "projectPath": "Projects/Project - Web刷新.md" }
  ],
  "warnings": []
}
```

2 つ以上一致した時の出力（exit 1）：

```json
{
  "success": false,
  "error": "\"G\" matches 2 goals; pass one of their paths: TaskChute/Goals/Goal - G.md, TaskChute/Goals/Other/Goal - G.md",
  "candidates": [
    { "path": "TaskChute/Goals/Goal - G.md", "name": "G" },
    { "path": "TaskChute/Goals/Other/Goal - G.md", "name": "G" }
  ]
}
```

---

### `tco project list` / `tco project show` - プロジェクトの状態・ゴール・AI への指示を読む

Obsidian を開かずに、プロジェクトのノート（状態・ゴール・AI への指示・つながるタスク）を読みます。読むだけで、Vault にも `~/.tcorc` にも何も書きません。

```bash
# プロジェクトの一覧（表形式 / JSON）。--status で 1 つの状態に絞る
tco project list
tco project list --json
tco project list --status in-progress --json

# 1 つのプロジェクトの全容。<プロジェクト> は Vault からのパス・ノート名（どちらも .md は省略可）・表示名のどれでもよい
tco project show "Launch" --json
tco project show "TaskChute/Projects/Project - Launch.md" --json
```

- プロジェクトのフォルダは設定 `projectsFolder`、無ければ `TaskChute/Projects`（古い Vault は `Project`）。下のフォルダも含めて読み、`taskchute_kind: project-instructions` のノート（古い形の指示ノート）は外します。並びは表示名の順です。
- 表示名 `name` は frontmatter の `title`、無ければノート名で、どちらも頭の `projectTitlePrefix`（既定 `"Project - "`）を外したもの。`status` は書いてあるとおりの文字列で、無ければ `todo`。`--status` は、この値と完全に一致するものだけを残します。
- `goal` はプロジェクトの `goal` が `goalsFolder` の中の `.md` に解けるときだけ `{ path, name }`。ゴール機能がオフなら `null`。解けないリンクは `warnings` の `goal-not-found`。ゴール機能がオンなのに `goalsFolder` が未設定・無いときは、`list` も `show` も `warnings` に `goals-folder-unset`／`goals-folder-missing` を出します。
- AI への指示は `ai_instructions` のリンク先（今の形は AI の部屋 `TaskChute/AI/Projects/<名前>/AGENTS.md`、古い形はプロジェクトの隣の「〈名前〉 の指示」ノート）。ファイル名やフォルダ名では探しません。本文は frontmatter を外して前後の空白を除いたもの（プラグインが AI の実行に渡すのと同じ）。リンクが無い・本文が空なら `instructions: null`・`hasInstructions: false`。リンク先が無いときは `warnings` の `instructions-not-found` を出して exit 0。
- つながるタスクは、タスクのフォルダのノートのうち、`project_path` があればそのパス（大文字小文字まで同じファイルがある時だけ。プラグインと同じ）、無ければ `project` のリンクがこのプロジェクトに解けるもの。並びは `goal_order`、次に表示名の順です。`taskId` は frontmatter の `taskId` の前後の空白を除いた値で、無ければ `null` です（ほかのコマンドと同じく、古いキー `taskchuteId` は読みません）。
- `linkValue` は、タスクの `project` に書けばこのプロジェクトにつながる値です。プラグインと同じ `[[<ノート名>]]` で、Vault に同じノート名がほかにあるときは `[[<パス（.md なし）>]]`。
- `show` の `ancestors` は、`goal` の上のゴールを根から順に並べたもの（`goal` 自身は含みません）。輪になっていたら止め、その `warnings` を出します。
- `<プロジェクト>` は大文字小文字まで合うものを先に探し、無ければ大文字小文字を無視して探します。2 つ以上合うと exit 1 で `candidates`（`[{ path, name }]`）を出します。パスで指し直してください。無ければ exit 1。プロジェクトのフォルダが無ければ空の一覧と `warnings` の `projects-folder-missing` で exit 0。

**JSON出力例（`tco project show Launch --json`）：**

```json
{
  "success": true,
  "project": {
    "path": "TaskChute/Projects/Project - Launch.md",
    "name": "Launch",
    "status": "in-progress",
    "goal": { "path": "TaskChute/Goals/Goal - 新機能公開.md", "name": "新機能公開" },
    "hasInstructions": true,
    "taskCount": 2,
    "linkValue": "[[Project - Launch]]",
    "frontmatter": {
      "status": "in-progress",
      "goal": "[[Goal - 新機能公開]]",
      "ai_instructions": "[[TaskChute/AI/Projects/Project - Launch/AGENTS]]"
    }
  },
  "body": "# Launch\n",
  "goal": { "path": "TaskChute/Goals/Goal - 新機能公開.md", "name": "新機能公開" },
  "ancestors": [{ "path": "TaskChute/Goals/Goal - 事業成長.md", "name": "事業成長" }],
  "tasks": [
    { "taskId": "tc-task-…", "path": "TaskChute/Tasks/README を直す.md", "name": "README を直す" }
  ],
  "instructions": {
    "path": "TaskChute/AI/Projects/Project - Launch/AGENTS.md",
    "body": "日本語で答える。\n\nnpm に出す前に必ず聞く。"
  },
  "warnings": []
}
```

`tco project list --json` は `{ success, projectsFolder, projects: [{ path, name, status, goal, hasInstructions, taskCount, linkValue }], warnings }` を返します。

### `tco context <taskId>` - このタスクは何のため？（ゴールの道筋と AI への指示）

AI タスクを TaskChute で ▶ すると、プラグインは AI への最初の依頼文の頭に「ゴールの道筋」（タスクの効くゴールと、その上のゴール。最大 3 段）と「プロジェクトの AI への指示」を付けます。ターミナルで tco を使う AI（Claude Code・Codex など）にはそれが届かないので、「このタスクは何のため？」と聞かれたら、まずこれを打ちます。読むだけで、Vault にも `~/.tcorc` にも何も書きません。

```bash
# プラグイン（Obsidian の言語が日本語の時）が依頼文の頭に付けるのと 1 文字ずつ同じ文面（それだけを出す）
tco context tc-task-xxx --format prompt

# 中身を JSON で
tco context tc-task-xxx --json

# 人向けの要約
tco context tc-task-xxx
```

- `--format prompt` は「ゴールの道筋」と「Project instructions」を `---` の行でつないだ文字列だけを出します（片方しか無ければ片方）。ゴールのノートと指示のノートは、Vault のフォルダからの絶対パスで書きます。文面はプラグイン（3.1.1）の日本語のもので、Obsidian を英語などで使っている時のプラグインの文面とは違います。長い時の縮め方（道筋は 3000 字を超えたら上のゴールから目的・達成ラインを 160 字に縮め、まだ超えれば外す。指示は 4000 字で切る）はプラグインと同じです。プラグインが自分の実行で足すもの（タスク自身の依頼・レシピの実行契約・終わったら進み具合を書く 1 行）は入りません。ただし進み具合の 1 行は、プラグインと同じく 3000 字に数えてから外します（レシピの機能がオフか、タスクに `recipe` が無い時。プラグインがこの 1 行を足す時と同じ）。どちらも無ければ空の行を 1 つ出し、標準エラーにその旨を 1 行出して exit 0。警告（リンク切れ・フォルダが無いなど）があれば、標準エラーにその数を 1 行で添えます（中身は `--format` を外すと見られます）。
- 効くゴールは、タスク自身の `goal`、無ければプロジェクトの `goal`（`source` が `task` / `project`）。ゴール機能がオフ、またはゴールが無ければ `goal: null`・`goalPath: []` で、指示だけを返します。
- `goalPath` は効くゴールから親へ最大 3 段を、いちばん上のゴールから順に並べたもの。`purpose`・`successLine` はノートの見出し `目的`／`Purpose` と `達成ライン`／`Success line` の節（縮めない）、`notePath` は Vault からのパスです。`parent_goal` が輪になっていたら、そこで止めます。
- `project` はタスクの `project_path`、無ければ `project` のリンク先（`name` は `tco project list` と同じく `title` から）。依頼文の中のプロジェクト名は、プラグインと同じくノート名から `projectTitlePrefix` を外したものです。`instructions` は `tco project show` と同じ読み方の `{ path, body }`、`recipe` は AI タスクのレシピのノートのパス。無いものは `null`。
- `--json` と `--format prompt` は一緒に使えません（exit 1）。`--format` は `prompt` だけ。無い taskId は exit 1。

**JSON出力例（`tco context tc-task-xxx --json`）：**

```json
{
  "success": true,
  "task": { "taskId": "tc-task-xxx", "path": "TaskChute/Tasks/広告文.md", "name": "広告文を書く", "targetDate": "2026-12-09", "isAiTask": true },
  "project": { "path": "TaskChute/Projects/Project - 配布.md", "name": "配布の準備", "status": "in-progress" },
  "goal": { "path": "TaskChute/Goals/Goal - 集客する.md", "name": "集客する", "source": "project" },
  "goalPath": [
    { "name": "会社を伸ばす", "purpose": "売上を倍にする", "successLine": "年商 2 億", "notePath": "TaskChute/Goals/Goal - 会社を伸ばす.md" },
    { "name": "講座を出す", "purpose": "受講者に tco を配る", "successLine": "", "notePath": "TaskChute/Goals/Goal - 講座を出す.md" },
    { "name": "集客する", "purpose": "Fill the seats", "successLine": "100 people by 12/23", "notePath": "TaskChute/Goals/Goal - 集客する.md" }
  ],
  "instructions": { "path": "TaskChute/AI/Projects/Project - 配布/AGENTS.md", "body": "日本語で答える。" },
  "recipe": { "path": "TaskChute/Recipes/告知.md" },
  "warnings": []
}
```

---

### `tco skills list` / `tco skills get` - AI 向けの使い方の手引き

tco に同梱の手引き（Markdown）を出します。AI（Claude Code・Codex など）が tco を使う前に読む物で、その版の tco で使えるコマンドと正しい使い方・安全弁が書いてあります。手引きはビルドで `dist/tco.js` の中に入るので、tco の版と必ず一致し、実行時にほかのファイルを読みません。Vault を使わないので、`tco init` の前でも、`--vault` が無くても動きます。読むだけで、何も書きません（`--dry-run` と `TCO_READONLY=1` は関係しません）。

```bash
# 手引きの一覧（名前と 1 行の説明）
tco skills list

# 全体の使い方と安全弁（Vault の確かめ方・--json の読み方・--dry-run・打たない操作・一日の流れ・コマンド早見表）
tco skills get tco

# ゴールに沿って動く手順（tco context の読み方・--goal でのつなぎ方・ゴールが無い時）
tco skills get goals

# JSON で（name・version・description・body）
tco skills get tco --json
```

- `tco skills get <名前>` は本文をそのまま標準出力に出します。1 行目は版の目印 `<!-- tco-skill <名前> <tco の版> -->` です。
- `--json` は、`skills list` が `{ "success": true, "skills": [{ "name", "description" }] }`、`skills get` が `{ "success": true, "name", "version", "description", "body" }` です。`version` は tco の版、`body` は `--json` 無しで出る本文と同じです。
- 無い名前は exit 1 で、`{ "success": false, "error": "unknown skill: <名前>", "skills": ["tco", "goals"] }` を出します（人向けは標準エラーに `Error: ...` と一覧）。

---

## AI Agent Integration

`tco` は AIエージェントからの利用を想定して設計されています。

### JSON モード

`--json` フラグを付けると、すべてのコマンドが機械可読なJSON形式で出力します。

```bash
# AIエージェントが今日のタスクを取得
tco list --json

# タスクを追加して結果をパース
tco add "新しいタスク" --time 10:00 --json

# エラー時もJSON形式
tco move invalid-id --date 2026-03-01 --json
# => { "success": false, "error": "Task not found: invalid-id" }
```

### 環境変数でのセットアップ

AIエージェントの設定ファイルに環境変数を追加することで、`--vault` オプションを省略できます。

```bash
export TCO_VAULT_PATH=/path/to/your/obsidian-vault
```

### ワークフロー例

```bash
# 0. この版の tco の使い方と安全弁を読む
tco skills get tco

# 1. 今日のタスクを確認
tco list --json

# 2. 新しいタスクを追加
tco add "議事録を書く" --time 15:00 --estimate 30 --project "会議" --json

# 3. タスクを明日に延期
tco move tc-task-xxx --date tomorrow --json

# 4. このタスクが何のためかを読む（プラグインが AI への依頼文の頭に付ける文面）
tco context tc-task-www --format prompt

# 5. タスクを始めて、終えたら止める
tco start tc-task-www --json
tco comment tc-task-www "ここまでで半分" --json
tco stop tc-task-www --comment "見積もりより 10 分長かった" --focus 4 --energy 3 --json

# 6. 完了したタスクをルーチン化
tco routinize tc-task-yyy --type daily --json

# 7. 不要なタスクを削除
tco delete tc-task-zzz --json

# 8. 間違えたら戻す（実行を未実行に、一時削除を元に）
tco reset tc-task-www --json
tco restore tc-task-zzz --json
```

## Data Structure

tco は以下の Vault 内データを操作します。

```
YourVault/
├── .obsidian/
│   └── plugins/
│       └── taskchute-plus/
│           └── data.json              # プラグイン設定
├── TaskChute/
│   ├── Task/
│   │   ├── 朝のメールチェック.md       # タスクファイル（frontmatter + 本文）
│   │   ├── プロジェクトMTG.md
│   │   └── ...
│   └── Log/
│       ├── 2026-02-state.json          # DayState（月次の日別状態）
│       ├── running-task.json           # 実行中のタイマー（start が足し、stop が外す）
│       ├── 2026-02-tasks.json          # 実行ログ（プラグインが書く。tco は読むだけ）
│       ├── inbox/<deviceId>/2026-02.jsonl  # 実行ログの差分（stop が 1 行足し、プラグインが取り込む）
│       └── ...
```

`deviceId` は初めての `tco stop` のときに `tc-dev-tco-<uuid>` を作って `~/.tcorc` に保存します。

## Development

開発者向けの決まりは `AGENTS.md` と `docs/` にあります。Node は 22 以上（`.nvmrc`）。

```bash
# 依存関係のインストールと、コミット前フックの有効化
npm ci
npm run hooks:install

# 開発モード（ファイル変更を監視して自動ビルド）
npm run dev

# まとめて確かめる（lint → 型チェック → テスト → ビルド）
npm run check

# CLI E2E（ビルドしてから、一時フォルダに複製した見本 Vault に対して dist/tco.js を動かす）
npm run test:e2e

# 整形（eslint --fix）
npm run format
```

試すときは本物の Vault を使わず、`--vault` に一時フォルダの見本 Vault を渡してください（手順は `docs/harness.md`）。

## License

MIT
