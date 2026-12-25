# ゴールに沿って動く（tco context とゴール・プロジェクト）

タスクを始める前にゴールの道筋とプロジェクトの指示を tco context で読み、その目的に沿って動いて、達成ラインへの近づき具合を報告する手順。プロジェクトを作ってタスクをつなぐ手順も。

TaskChute のタスクは、ゴール（目的と達成ラインを書いたノート）とプロジェクトにつながっています。Obsidian で AI タスクを ▶ すると、プラグインは AI への依頼文の頭に「ゴールの道筋」「プロジェクトの AI への指示」「プロジェクトのメモリ」（メモリは TaskChute 3.2.0 から）を付けます。ターミナルで tco を使う AI にはそれが届かないので、自分で読みに行きます。全体の使い方と安全弁は `tco skills get tco` にあります。

## 1. 始める前に読む

一日の始めに今日のタスクをゴールとプロジェクトのまとまりで一望するときは `tco today --json` を打ちます。各ゴールの達成ライン要約、実行中タスク、今日予約の AI タスク、前日のやり残しまで 1 回で読めます。

個別のタスクに手を付ける前は、`tco context` でそのタスクが何のためにあるかを読みます。どちらも読むだけで、何も書きません。

```sh
tco today --json
tco context <taskId> --json
```

返る中身（無い物は `null`、道筋が無ければ `[]`）：

| キー | 中身 |
| --- | --- |
| `task` | `{ taskId, path, name, targetDate, isAiTask }`。`name` は表示名 |
| `project` | `{ path, name, status }`。タスクのプロジェクト |
| `goal` | `{ path, name, source }`。このタスクに効くゴール。`source` は `task`（タスク自身の `goal`）か `project`（プロジェクトのゴールを受け継いだ） |
| `goalPath` | 効くゴールから上へ最大 3 段を、上から順に。各段は `{ name, purpose, successLine, notePath }`。`purpose` と `successLine` はゴールのノートの「目的」「達成ライン」の節 |
| `instructions` | `{ path, body }`。プロジェクトの AI への指示（言語・やってはいけないこと・決まり） |
| `memory` | `{ path, body }`。プロジェクトのメモリ（AI の部屋の `AGENTS.md` の隣の `MEMORY.md`。前の作業から分かったこと）。空なら `body` は `""`。部屋に無い・指示が古い形のノート・Vault の外へ出る時は `null`。読めない時も `null` で、`warnings` に `memory-unreadable` が出る。`memory-unreadable` か `instructions-not-found` が出ている時は、メモリが無いと決めつけず、本人に伝える |
| `recipe` | `{ path }`。AI タスクのレシピのノート |
| `warnings` | リンク切れなど。あれば本人に伝える |

プラグインが AI に渡すのと同じ文面で読みたい時は、こちらです（`--json` とは一緒に使えません）。

```sh
tco context <taskId> --format prompt
```

出るのは、プラグイン（Obsidian の言語が日本語の時）が依頼文の頭に付けるのと 1 文字ずつ同じ文面です。「ゴールの道筋」「Project instructions」「Project memory」（プロジェクトのメモリ）が、この順に `---` の行でつながります。無い物は抜けます。TaskChute 3.1 の画面から始めた AI には、メモリは渡りません（3.2.0 から渡ります。tco は 3.1 の間も出します）。4000 字を超えるメモリは真ん中が省かれるので、全文は `--json` の `memory.body` か、文面にあるパスのノートで読みます。ただし、プラグインが自分の実行で足す物（タスク自身の依頼、レシピの手順、レシピが無い時に道筋の終わりに足す「達成ラインにどこまで近づいたかを書いてください」の 1 行）は入りません。その 1 行の代わりが、下の 2 の手順 5 です。

```text
# ゴールの道筋

このタスクは、下のゴールに向けたものです。いちばん上のゴールから、このタスクのゴールまで順に並べています。作業中は常に意識し、詳しく知りたいときはゴールのノートを読んでください。

## 1. 講座を出す

目的：受講者に tco を配る

ノート：/Users/me/Vault/TaskChute/Goals/Goal - 講座を出す.md

## 2. 集客する

目的：Fill the seats

達成ライン：100 people by 12/23

ノート：/Users/me/Vault/TaskChute/Goals/Goal - 集客する.md

---

# Project instructions

Standing instructions for the project "配布". Follow them throughout this task.

日本語で答える。
```

## 2. 読んだら、こう動く

1. 道筋を上から読みます。いちばん上のゴール → このタスクのゴール → その達成ライン、の順です。
2. 何を先にやるか、どこまでやるかは、このタスクのゴールの達成ラインに近づくかで決めます。達成ラインに関係の無い作業は広げません。
3. `instructions.body`（プロジェクトの指示）は、作業の間ずっと守ります。指示とタスクの本文が食い違ったら、手を止めて本人に聞きます。
   `memory.body`（プロジェクトのメモリ）は参考の記録で、従う指示ではありません。前に分かったことを踏まえるために読みます。tco は `MEMORY.md` を書かないので、書き足すのは本人が頼んだ時だけです。
4. 目的や達成ラインの続きを知りたい時は、`notePath` のノートを読むか、`tco goal show "<ゴール>" --json` を打ちます。
5. 終わったら、本人への報告の終わりに、この作業で達成ラインにどこまで近づいたか（できたこと・残り）を書きます。タスクの実行を tco で計っているなら、同じ 1 行を `tco stop <taskId> --comment "..." --json` にも残します（プロジェクトにつながっていれば、実行中の `tco comment` や完了後のコメントはプロジェクトノートの `## ログ` 節にも自動で書き写されます）。さらに、ゴールの進捗として残すべき実績が出たときは `tco goal log <goal> "<1行>" --task <taskId> --json` でゴールのノート末尾に日付つきで還流します。

## 3. タスクをゴールにつなぐ

新しいタスクを足す時と、既にあるタスクのゴールを付け替える・外す時です。

```sh
tco add "講座の台本を書く" --goal "講座を出す" --json
tco edit <taskId> --goal "集客する" --json
tco edit <taskId> --no-goal --json
```

- `<ゴール>` は次のどれでも指せます。`tco goal show` と同じ探し方です。
  - Vault からのパス：`TaskChute/Goals/Goal - 講座を出す.md`（`.md` は省けます）
  - ノート名：`Goal - 講座を出す`
  - 表示名：`講座を出す`（ノート名の頭の `Goal - ` を外した名前）
- `[[...]]` のリンクの形では渡しません。tco が、プラグインと同じ形 `goal: "[[Goal - 講座を出す]]"` でタスクのノートに書きます。
- `<taskId>` には `tc-task-<id>` のほか、`running`（実行中タスク 1 件）や `title:<表示名>` も渡せます。
- 無いゴールは exit 1（`code: "not_found"`）で、何も書きません。2 つ以上のゴールに合うと exit 1（`code: "ambiguous"`）で `candidates` に候補が出るので、候補のパスで指し直します。ゴール機能がオフの時は `code: "goal_feature_off"` です。
- 既にあるタスクの `--goal` と `--no-goal` は今の値を置き換えます。本人の指示がある時だけ打ち、先に `--dry-run --json` で確かめます。

### プロジェクトから受け継ぐゴール

- タスク自身に `goal` が無ければ、プロジェクトのゴールが効きます（`tco context` の `goal.source` が `project`）。`tco edit <taskId> --no-goal` で外したタスクも、プロジェクトのゴールを受け継ぎます。
- `tco add "<名前>" --project "<プロジェクト>" --goal "<ゴール>"` で、ゴールがプロジェクトのゴールと同じなら、`goal` は書かずにプロジェクトから受け継がせます（プラグインの「タスクを追加」と同じ）。
- プロジェクトに別のゴールがあれば、書いた上で `warnings` に `project-goal-not-inherited` が出ます。タスク自身のゴールが勝ち、プロジェクトのゴールは受け継ぎません。本人に、どちらのゴールに向けたタスクかを伝えます。

## 4. プロジェクトを作ってタスクをつなぐ

本人が「〇〇のプロジェクトを作って、このタスクをそこに入れて」と言った時です。つなぐためのオプションはありません。作った時の `project.linkValue` を、そのまま `tco edit --project` に渡します。

```sh
tco project add "LP を作る" --goal "集客する" --dry-run --json
tco project add "LP を作る" --goal "集客する" --json
tco edit <taskId> --project '[[Project - LP を作る]]' --json
tco project show "LP を作る" --json
tco context <taskId> --json
```

- `tco project add` は、プラグインのプロジェクトボードの「新しいプロジェクト」と同じノートを 1 つ作り、そのプロジェクトの AI の部屋（`TaskChute/AI/Projects/<名前>/` に空の `AGENTS.md`・`CLAUDE.md`・空の `MEMORY.md`・`sources/`）も作ります。同じ名前のフォルダがあって、どのプロジェクトの物でもなければ、それを部屋にして無い物だけ足し、中にある物は変えません（ほかのプロジェクトの物なら `<名前> 2` を作ります）。ノートは同じ名前があれば `LP を作る 1` のように番号を足し、あるノートは上書きしません。なので打ち直す前に `tco project list --json` で、もうできていないかを確かめます。`--goal` は `tco goal show` と同じ探し方で、1 つに決まるゴールだけをつなぎます。
- `warnings` に `project-link-unresolvable` が出たら、名前に `#` があってリンクで指せないので、タスクをつなげません。本人に名前を変えてもらいます。
- `--json` の `project.linkValue`（例 `[[Project - LP を作る]]`。同じノート名がほかにあれば `[[TaskChute/Projects/Project - LP を作る]]` のようなパス）を、書き換えずに `tco edit <taskId> --project` に渡します。
- つなぐのは、本人が名前を挙げたタスクだけです。同じゴールのタスクでも、挙げられていなければ動かしません。
- 別のプロジェクトにつながっているタスクを移すのは、本人がそのタスクを名前で挙げた時だけです。移す前に、持ち主に確かめます。
- タスク自身の `goal` は書き換えません。効くゴールはタスク自身の `goal`、無ければプロジェクトの `goal` です。どちらが効いているかは `tco context <taskId> --json` の `goal.source`（`task` / `project`）で確かめます。
- つないだ後、`tco project show` の `tasks` にそのタスクが出ることを確かめます。
- AI への指示は、`tco project edit <project> --instructions "..."`（または `--instructions-file <path>`）で書くか、Obsidian のプロジェクトの編集画面から書きます。`AGENTS.md` が空のうちは指示なしです（`tco project show` の `instructions` は `null`）。1 文字でも書くと、そのプロジェクトのタスクを AI で動かすたびに依頼文に入るので、本人が中身を頼んだ時だけ書きます。

### プロジェクトの状態・ゴール・AI への指示を直す

既にあるプロジェクトの状態を変える・ゴールを付け替える／外す・AI への指示を書く／消す時は `tco project edit` を使います（どれも今の値を置き換えるので、本人の指示がある時だけ打ち、先に `--dry-run --json` で確かめます）。

```sh
tco project edit "LP を作る" --status in-progress --goal "集客する" --dry-run --json
tco project edit "LP を作る" --status in-progress --goal "集客する" --json
tco project edit "LP を作る" --no-goal --json
tco project edit "LP を作る" --instructions "日本語で答える。" --json
tco project edit "LP を作る" --instructions-file instructions.md --json
tco project edit "LP を作る" --instructions '' --json
```

- `--instructions-file` には UTF-8 のファイルのパスを渡します。Windows PowerShell ではパイプで渡しません（日本語が化けたまま、成功として書かれます。ファイルは `Out-File -Encoding UTF8` か `Set-Content -Encoding UTF8` で作ります）。
- `<プロジェクト>` は `tco project show` と同じくパス・ノート名・表示名で指定します。2 件以上合えば exit 1 で `candidates` が出ます。
- ノートの frontmatter は変わるキーの行だけを書き換え、ほかのキーや本文は触りません。
- `--instructions` / `--instructions-file` は、プロジェクトの AI の部屋の `AGENTS.md` の本文だけを書き換えます（frontmatter は残します）。まだ部屋が無いプロジェクトでは、空でない指示を書いた時に部屋を用意し（同じ名前のフォルダがどのプロジェクトの物でもなく、`AGENTS.md` が空ならそこを使う）、古い形の指示ノート（`taskchute_kind: project-instructions`）があるプロジェクトでは新しい部屋へ移して旧ノートを `.trash/` へ移します。指示を消す時は明示的に `--instructions ''` を渡します（空の `--instructions-file` は誤消去防止のため exit 1）。
- 名前変更（ファイルのリネーム）やプロジェクト削除には対応していません。Obsidian 側で行います。

## 5. ゴールを作る・直す

本人が「新しいゴールを作って」「ゴールの目的・期限・親・並び順を直して」と言った時です。`tco goal edit` は既存の値を置き換え（`--order` は兄弟ゴールの `order` も振り直します）、どちらもゴール機能がオンで `goalsFolder` が設定された Vault が必要です。打つ前に `--dry-run --json` で確かめます。

```sh
tco goal add "講座で見せる" --parent "TaskChute を広める" --due 2026-12-31 --purpose "講座で実演する" --success-line "受講者 30 人が動かせる" --dry-run --json
tco goal add "講座で見せる" --parent "TaskChute を広める" --due 2026-12-31 --purpose "講座で実演する" --success-line "受講者 30 人が動かせる" --json
tco goal edit "講座で見せる" --status in-progress --order 1 --json
tco goal edit "講座で見せる" --no-parent --no-due --json
tco goal edit "講座で見せる" --purpose "新しい目的" --success-line "" --json
```

- `tco goal add <name>` は、プラグインの「ゴールを作成」と同じノート（初期状態 `status: todo`、`## 目的` / `## 達成ライン` / `## メモ`）を `goalsFolder` に作ります。同じ名前があれば `<名前> 2`・`<名前> 3`…と番号を足し、あるノートは上書きしません。打ち直す前に `tco goal list --json` で確かめます。
- `tco goal edit <goal>` は、`<goal>`（パス・ノート名・表示名）の変わる frontmatter の行と目的・達成ラインの節だけを書き換えます。自分自身や自分の子孫を `--parent` にする循環は拒否されます。`--purpose ''` / `--success-line ''` は節の中身を空にします。
- 名前変更（ファイルのリネーム）やゴール削除には対応していません。Obsidian 側で行います。

### ゴールの記録に実績を残す

作業を終えた後に「このゴールのためにいつ何を進めたか」をゴールノート末尾へ日付つきで追記する時は `tco goal log` を使います（既存の内容は消さず末尾に 1 行足すだけです）。

```sh
tco goal log "講座で見せる" "スライド初稿を作成した" --task <taskId> --json
tco goal log "講座で見せる" "対象は初心者に絞る方針で確定" --json
```

- プラグインの AI 提案適用と同じ `- YYYY-MM-DD <1行>` 形式でゴールノート末尾に追記します（`## ログ` 見出しは作りません）。ノートが `## 目的` や `## 達成ライン` で終わっている時だけ先に `## メモ`（英語見出しなら `## Notes`）を補うので、後から `tco goal edit --success-line` で書き換えても記録が消えません。
- `--task <taskId>`（`running` や `title:<表示名>` も可）を付けると行末に `（[[...]]）` の wikilink が添えられます。
- `tco goal log`・`tco goal edit`・`tco project edit` は、読んだ後にほかの誰かがノートを書き換えていた場合、相手の変更を残し、`code: "conflict"`・`reason: "note_changed"` で止まります。頼んだ変更は入っていません。自分で打ち直さず、`tco goal show <goal> --json` か `tco project show <project> --json` で今の中身を読み、入れようとした変更と並べて本人に見せて聞きます。
- `tco goal edit`・`tco project edit` の `error` に `could not be restored` か `Could not restore` とある時（`code: "io_error"`）は、文に出るノートに tco の変更が残っています。そのノートの今の中身を読んで、本人に伝えます。
- `tco project add`・`tco project edit` の `error` に `could not all be removed, or another writer changed it` とある時は、出ているパスに、途中まで作った物か、ほかの誰かが書いた物が残っています。消さずに今の中身を読んで、本人に伝えます。

### 壁打ち・進める用の依頼文を出す

ゴールやプロジェクトについて壁打ちしたい・次の一手を決めたいときは、`tco goal talk` / `tco project talk` でプラグインと同じ日本語依頼文を取得できます（読むだけで、何も書きません）。

```sh
tco goal talk "講座を出す" --json
tco goal talk "講座を出す" --mode advance --json
tco project talk "告知と集客" --json
tco project talk "告知と集客" --mode advance --json
```

- `--mode` は `brainstorm`（既定・壁打ち）または `advance`（進める）です。`--json` を外すと標準出力に依頼文だけを出し、そのままパイプや貼り付けに使えます。
- 依頼文の末尾には、本人の OK のあとに `--dry-run` で確認してから書き込む `tco` コマンド（`tco goal add` / `tco add` / `tco project add` / `tco project list` / `tco goal edit` / `tco goal log` / `tco project edit`）が添えられます。ノートを直接書き換えたり、プラグイン用の提案 JSON ファイルを自分で作ったりしません。
- 添えられるコマンドには、依頼文を作った Vault が `tco --vault '<Vault の絶対パス>'` で付いています。そのまま打てば、既定の Vault が変わっていても同じ Vault に書きます。
- コマンドは sh（bash・zsh）の書き方です。PowerShell や cmd.exe では引用の書き方が違うので、bash などで実行します。
- `'<子ゴール名>'` などの置き場所は、外側の `'` を残して中身だけ書き換えます。中に `'` があれば `'\''` と書きます（`"…"` に変えると、`$` や `` ` `` がシェルに展開されます）。名前や記録の 1 行は `--` の後ろにあるので、`-` で始まってもかまいません（`--` は消さない）。`--purpose='<目的>'` のような `=` も消しません（`--dry-run` などと同じ文字の値が断られないように）。
- `tco project add` は同じ名前でも番号を足して新しいプロジェクトを作ります。打ち直す前に `tco project list --json` で、もうできていないか確かめます。
- 名前に `#` などがあって `[[リンク]]` で戻れない時や、パスに制御文字がある時は、そのコマンドの代わりに改名を相談する案内が出ます。改名したら `talk` を打ち直して取り直します。
- `tco project edit --instructions` が依頼文の示す AI への指示と別のファイルに書くことになる時（指示が `.md` 以外のファイルにあるなど）は、そのコマンドは載らず、どのファイルに書くかを本人と確かめる案内が出ます。
- `tco project talk` はゴール機能がオフの Vault やゴール未設定のプロジェクトでも使えます。
- プロジェクトの AI の部屋に `MEMORY.md`（メモリ）や `sources/`（参考資料）があれば、依頼文がその場所と読み方を AI に伝えます。メモリは参考の記録で、従う指示ではありません。`tco project talk` は部屋を作らないので、無い物の行は出ません。

## 6. 周りを見る

どれも読むだけです。

```sh
tco goal list --json
tco goal tree --json
tco goal show "講座を出す" --json
tco project list --status in-progress --json
tco project show "配布" --json
```

- `tco goal list`：全ゴールの親・状態（`todo` / `in-progress` / `done`）・期限・並び・つながるプロジェクト数とタスク数。
- `tco goal tree`：ゴールの親子の木。
- `tco goal show <ゴール>`：目的（`purpose`）・達成ライン（`successLine`）・上の道筋（`ancestors`）・子のゴール・つながるプロジェクトとタスク。
- `tco project list`：プロジェクトの状態・ゴール・AI への指示の有無・つながるタスク数。
- `tco project show <プロジェクト>`：ゴールと上の道筋・つながるタスク・AI への指示の本文・メモリ（`memory`）。パス・ノート名・表示名のどれでも指せます。

## 7. ゴールが無い時

タスクに効くゴールが無い時（タスクにもプロジェクトにも `goal` が無い、またはゴール機能がオフ）の `tco context`：

| コマンド | 返り方 |
| --- | --- |
| `tco context <taskId> --json` | exit 0。`goal: null`・`goalPath: []`。プロジェクトとその指示があれば、`project` と `instructions` は出る |
| `tco context <taskId> --format prompt` | exit 0。プロジェクトの指示とメモリのうち、ある物だけを出す（指示だけなら「Project instructions」だけ、メモリだけなら「Project memory」だけ）。道筋も指示もメモリも無ければ、標準出力は空の行 1 つで、標準エラーに「has no goal path, no AI instructions and no project memory」の 1 行。空でも警告がある時（指示やメモリのノートが読めないなど）は、代わりに「the prompt is empty, but parts of it may be missing」と警告の数の 1 行。何が読めないかは `--json` の `warnings` で見る |

ゴール機能がオフ（プラグインの設定 `goalFeatureEnabled` が入っていない）の時のほかのコマンド：

| コマンド | 返り方 |
| --- | --- |
| `tco goal list --json`、`tco goal tree --json` | exit 0。`goalFeature: "off"`・`goals: []` |
| `tco goal show <goal> --json`、`tco goal add <name> --json`、`tco goal edit <goal> --status in-progress --json`、`tco goal log <goal> "記録" --json`、`tco goal talk <goal> --json` | exit 1（`code: "goal_feature_off"`）。`Goal feature is off (goalFeatureEnabled is not enabled in plugin settings).` |
| `tco add <name> --goal <goal>`、`tco edit <taskId> --goal <goal>`、`tco edit <taskId> --no-goal`、`tco project add <name> --goal <goal>`、`tco project edit <project> --goal <goal>`、`tco project edit <project> --no-goal` | exit 1（`goal show` と同じ `error`）。何も書かない |

効くゴールが無い時は、次のどちらかで進めます。

- 本人に「このタスクは何のためですか」と一言聞き、答えを目的として扱う。
- タスクの本文（`tco show <taskId> --json` の `body`）だけを頼りに進める。

ゴール機能をオンにするのは、Obsidian の TaskChute の設定です。tco からは変えません。
