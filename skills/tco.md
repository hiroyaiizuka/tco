# tco の使い方（全体と安全弁）

TaskChute for Obsidian のタスクを tco で読み書きする手順と、本人の Vault を壊さないための安全弁。

tco は、Obsidian を開かずに TaskChute プラグインのデータ（Vault の中のタスクノートと日次状態の JSON）を直接読み書きする CLI です。`tco start`・`tco stop` などで書いた物は、Obsidian の TaskChute の画面にもそのまま出ます。この手引きは、いま入っている tco の版と同じ版のものです（1 行目の目印）。

TaskChute Plus 3.1.10 では、`tco add` で足したタスクや `tco edit` で変えた表示名・予定時刻は、該当の日を開いたままの一覧に自動で反映されます。行をドラッグ中なら手を離して少し待ちます。3.1.9 以前や、待っても出ない時は、足し直さず `tco list <日付>` で確かめます。一覧にあれば、本人にその日を開き直してもらいます。今日ならコマンドパレットの「TaskChute Plus: 今日のタスクを表示」（英語では「TaskChute Plus: Show today's tasks」）も使えます。

## 1. 最初にやること：使う Vault を確かめる

何かを打つ前に、どの Vault を使うかを確かめます。読むだけで、何も書きません。

```sh
tco doctor --json
```

- `vault.path` が使う Vault、`vault.source` がその出どころです。`--vault`（その場の指定）・`TCO_VAULT_PATH`（環境変数）・`~/.tcorc`（`tco init` で保存した物）の順に優先します。
- 本人が使うつもりの Vault か、`vault.path` を本人に見せて確かめます。違う Vault なら、その先は打ちません。
- `success: false` で `error` が `Vault path not configured` で始まるなら、まだ `tco init` されていません。Vault のパスを本人に聞き、答えをもらってから `tco init <vaultPath>` を打ちます。パスを自分で探して決めません。
- `success: false` で `error` が `~/.tcorc` のパスで始まる時（`is not valid JSON`・`must contain a JSON object`・`cannot be read`）と、`Invalid deviceId in <~/.tcorc のパス>` で始まる時（`tco stop` などが出します）は、`~/.tcorc` が壊れているか、読めません。`tco init` を打たず、消しもせず、すぐ本人に伝えます。直し方は 2 章の「実行ログを読めない時」の `~/.tcorc` の項目と同じです。`could not be written` とある時は、2 章の「`~/.tcorc` に書き込めない時」に従います。
- `checks` に `ok: false` の項目があれば、その `message` を本人に伝えます。`~/.claude/skills/tco/SKILL.md` 等がある時は手引きの版（`skill-version`）も検査します（別のファイルを見る時は `tco doctor --skill-file <path> --json`）。`skill-version` が `ok: false` なら `tco skills get tco` で最新の手引きを取り直します。

## 2. 出力の読み方

- 全コマンドに `--json` があります。AI は必ず `--json` を付けて、JSON だけを読みます。人向けの出力（表や文）は形が変わるので解析しません。
- 成功は exit 0、失敗は exit 1 で `{ "success": false, "error": "...", "code": "<種類>" }` です（候補がある曖昧一致時は `candidates` も付きます）。例外は `tco ai wait` の時間切れと置き換わり、`tco ask --wait` の時間切れで、exit 2 です（5 章の「AI の実行が終わるまで待つ」）。成否は exit code で判断し、失敗理由の分岐には `code` を使います（英文の `error` を文字列解析しません。`running-task.json` のエラーは例外で、下の表の前に書いた手順に従います。目印付きの `tco add`（`--source`）も例外で、すぐ下の箇条書きに従います）。成功の JSON はたいてい `{ "success": true, ... }` ですが、`tco list --json` だけは `{ "date", "tasks", "count", "dayComments" }` で `success` を持ちません。
- 目印付きの `tco add`（`--source`）の失敗は、取り込みの手引きごとに次のとおり分けます。`error` の中の `--source <出どころ> --source-id <ID>` の部分と、パスの中の語は、見分けに数えません（元のツールから来た ID や名前に、同じ語が入っていることがあるため）。
  - 予定の取り込み（`tco skills get calendar`）だけ：ロックとタスクのフォルダの `conflict` と、その 4 節が挙げるパス（プラグインの設定・タスクのフォルダ・ノート・リンク）を示す `io_error` は、その 4 節に従います。ただし `error` に `ENAMETOOLONG` とある `io_error` は、この表に従います。
  - `import` の取り込み（`tco skills get import`）だけ：目印付きの `tco add` が返した `io_error`・`conflict` と、新しいノートかその一時ファイルのパスに `ENOENT` が出た `not_found` は、その 10 節に従います。
  - 両方に共通：`error` に `Execution log`、`Day state file` / `day state file`（大文字小文字を問わない）とある `io_error` は、この表に従います。上の 2 つに当たらない失敗も、この表に従います。
- `warnings`（または `warning`）があれば、中身を本人に伝えます。成功していても、本人の判断が要ることがあります。伝えなくてよいのは 1 つだけで、自分の実行の途中で打った `tco ai report` に付く、「この実行のログがまだ無い」の `warning` です（見分け方は 5 章の「AI の実行の終わりを報告する」）。
- `warnings` の `target-date-written`（Windows と Linux の `tco edit`・`tco remind`・`tco ai link`・`tco ai unlink`）は、予定日の無いタスクが今日の一覧へ移らないように、tco がそれまで出ていた日（`targetDate`）を予定日として書いた印です。本人が予定日を消したタスクにも付くので、その日付で予定日が付いた事を伝えます。`--dry-run` の答えにも同じ `code` が付きますが、その時はまだ書いていません。
- `tco comment`・`tco stop`・`tco review` の `warnings` の `invalid-frontmatter` は、成功していて、コメントは保存済みなので、打ち直しません。`path` のノートの frontmatter が壊れていて、プロジェクトのノートには書き写していません（前の回で書き写し済みのことはあります。`tco review` では、前のコメントが残っていることがあります）。`message` にある、手で直すことと合わせて本人に伝えます。`--dry-run` では、まだ何も保存していません。
- 例外は 3 つ。`tco skills get <名前>` は `--json` が無ければ Markdown をそのまま出し、`tco context <taskId> --format prompt` と `tco goal talk <goal>` / `tco project talk <project>` は `--json` 無しで依頼文だけを出します。

```sh
tco move tc-task-xxx --date tomorrow --json
# => exit 1、{ "success": false, "error": "Task not found: tc-task-xxx", "code": "not_found" }
```

### 失敗 JSON の `code`（9 種類）と次の手

`error` に `running-task.json` とある時は、`code` が何でも、この表より先に 5. の「エラーに `running-task.json` とある時」に従います。ただし `reason: "note_changed"` が付いていれば、どの文でも打ち直さず、先に下の「ノートが途中で変わった時」に従います。`error` に `is saved` とある時は、`code` が何でも、`running-task.json` とあっても、先に下の「コメントを書き写せなかった時」に従います。

| `code` | 意味 | AI の次の手 |
| --- | --- | --- |
| `not_found` | 対象タスク・ゴール・プロジェクト・ファイル・Vault 等が見つからない | `tco list --json` / `tco goal list --json` / `tco project list --json` / `tco doctor --json` で実在を確かめる |
| `ambiguous` | 複数件に一致した（`candidates` 配列が付く） | `title:` で指した時は、下の「`title:` に当たるタスクが 2 つ以上ある時」に従う。ほかは、`candidates` を見て 1 件に絞るか（`running` でタスクを変える時は、下の「`running` が計測中のノートに当たらない時」も見る）、候補を本人に見せてどれか聞く（`taskId`・パス・`--instance` で再指定）。`error` が `The run of` で始まる時は、候補の `taskId` で打ち直さず、下の「終えた実行が、どのタスクの物か決められない時」に従う |
| `readonly` | `TCO_READONLY=1` で書き込みが拒否された（`plannedWrites` 付き） | 書き込みを諦め、読み取りだけで進めるか本人に確認する |
| `invalid_argument` | 引数・オプションの形式や組合せが不正 | `tco <コマンド> --help` を見て引数やオプションを直して再実行する |
| `invalid_argument`（`tco ai stop --run <runId> --timer` の `reason: "unknown_op"`） | 入っている TaskChute が、回を指定して計測も止める要求に対応していない（3.2.0 以降が必要。3.1.x は未対応で、3.2.0 は 2026-12-24 の時点で未公開）。AI も計測も、何も止まっていない | 本人に、Obsidian で、止めたい回がまだ動いているのを見てから、そのタスクの ■ を押してもらう（新しい回に替わっていると、■ はその回を止める）。`taskId` の指定でも打ち直さない（同じく新しい回を止めることがある）。3.2.0 が公開されたら、動いている AI が無い時に本人に更新してもらう（更新すると、動いている AI が全部止まることがある） |
| `ai_task` | AI タスク／人間タスクの種別ミスマッチ（`tco start` 拒否時は `reason: "ai-task"`, `isAiTask: true` 付き） | AI を動かしたいなら `tco ai schedule <taskId>`（先に `isRoutine` を見る。4 章）か Obsidian の ▶ を案内する（時間だけ計るなら `--timer-only`） |
| `goal_feature_off` | プラグインのゴール機能がオフ、または `goalsFolder` 未設定 | 本人に Obsidian の TaskChute 設定でゴール機能を有効化してもらう（tco からは変えない） |
| `conflict`（`reason: "note_changed"`） | tco が読んでから書くまでの間に、ほかの誰か（本人・Obsidian・同期・別の tco）がノートを変えた。相手の変更は残り、頼んだ変更は入っていない。**`tco comment`・`tco stop --comment`・`tco review --comment` は違い、コメントは保存済みで、プロジェクトのノートへの書き写しだけが無い。`tco stop` はタイマーも止まり、実行の記録も保存済み** | 打ち直さずに、下の「ノートが途中で変わった時」に従う |
| `conflict`・`io_error`（`error` に `The running timer points at` とある） | `running` で指したが、計測しているノートと別のノートに当たる（同じ `taskId` のノートが 2 枚ある時など）か、計測の場所のノートの `taskId` がタイマーと違う。`tco comment` は `taskId` で指した時も出る。何もしていない | `taskId` でも `title:` でも打ち直さず、下の「`running` が計測中のノートに当たらない時」に従う |
| `conflict`（`tco ai stop` の `reason: "run_replaced"`。exit 1） | 同じタスクの新しい回と入れ替わったか、どの計測を止めるか決められないか、AI が終わって計測だけが残っている。`error` に `No stop request was sent` か `nothing was stopped` があれば、何も止めていない。無ければ、もう止めた回や計測があるかもしれない（`runs` と `timers` が空でも「分からない」という意味で、「何も止めていない」ではない） | 打ち直さない。`error` に次の手（`--timer` を外す、Obsidian の ■）があっても、自分では打たず、本人に決めてもらう。`tco today --json` の `runningTasks` で計測を見て（`tco list` には、前の日に始めた計測が出ない）、`error` と一緒に本人に伝える。`tco ai wait` の `run_replaced`（exit 2。何も止めていない）は別で、5 章の「AI の実行が終わるまで待つ」に従う |
| `conflict`（`tco ai start` の `reason: "ai_not_running"`） | 計測は残っているが、AI は動いていない。待っても始まらない | 待たない。Obsidian でその会話に「続ける」が出ていれば、本人に押してもらう（tco は打ち直さない）。出ていなければ、本人に ■ で計測を終えてもらい、終えたと聞いてから `tco ai start` を打つ |
| `conflict`（`error` に `another task than the timer's` とある） | `tco delete`・`tco move --date`・`tco reset` の相手の計測か、`running` で指して「計測の場所のノートの `taskId` が、タイマーと違う時」に当たった計測と、別のタスクの実行の `instanceId` が同じ。止めると片方の記録が消えるので、何もしていない | `tco stop` も `tco reset` も打たず、`error` に出るコマンドで両方の時刻とコメントを控えて本人に見せてから、本人に Obsidian でやってもらう |
| `conflict`（`error` に `running names a timer of` とある） | `tco move running --date` の行き先が計測の日。計測中の行はもうその日にあり、計測していない今日の行を代わりに動かさないように、何もしていない | 計測を止めも取り消しもしない。下の「計測中・終えた行の `tco move`」に従う |
| `conflict`（ほか） | 対象はあるが今の状態では実行できない（未実行の `stop`、既に完了の `start`、計測中の `tco delete` / `tco move --date`、複製だけが計測中の `tco delete running` / `tco move running`、終えた行の `tco move --slot`、循環親ゴール等） | `tco show <taskId> --json` 等で現在状態を確認し、必要なら別操作（`tco duplicate` / `tco restore` 等）を案内する |
| `io_error` | ファイルの読み書き・JSON/frontmatter パース・権限（`EACCES` 等）の失敗 | `error` に `Execution log` とあれば下の「実行ログを読めない時」、`Day state file` / `day state file`（大文字小文字を問わない）とあれば下の「日の状態ファイルを読めない・形が違う時」、`could not be written` とあれば下の「`~/.tcorc` に書き込めない時」に従う。ほかは、対象ファイルの状態や権限を本人に伝え、修復後に再実行する |
| `internal_error` | 上記以外の予期しない内部エラー | 打ったコマンドと `error` をそのまま本人に伝える |

**`tco review`・`tco reset` が `io_error` で止まったら、打ち直しません（どう指した時も、下のどの節でも、原因が直った後も）。** `error` を本人に見せ、原因が直ったら、感想や取り消しは本人に Obsidian でやってもらいます。待つ間に計測や記録が変わると、同じコマンドが別の実行に効き、感想や記録が消えるためです。

### 実行ログを読めない時（`error` に `Execution log` とある `io_error`）

次の 6 つで出ます。同期や Obsidian の書きかけを読んだだけのことがあります（`YYYY-MM-tasks.json` が JSON として切れている時は、tco は 1 回だけ読み直してから止めます。`tco log` も同じ `error` を出します。読むだけなので、少し待って打ち直し、まだ止まるなら `error` を本人に伝えます）。

- `title:<表示名>` で指した全部のコマンド。読むだけの物も、`--parent`・`--action-ai`・`--task` の値に渡した時も同じです。同じ名前のタスクがほかに無いかを確かめられないためです。
- `tco review`・`tco start`・`tco reset`・`tco ai schedule`（どう指した時も）。もう終えた実行か・今日もう動いたかを確かめられないためです。
- 複製のあるタスクの `tco move --date` と、`tco move --slot`（どう指した時も）。どの複製がもう動いたか、もう終えた行かを確かめられないためです。
- 計測中のタスクの `tco delete`（`--permanent` も）と `tco move --date`。先に止めてよいか（別のタスクの記録を上書きしないか）を確かめられないためです。
- `running` で指したタスクを変えるコマンド（`tco ai start`・`tco ai stop`・`tco ai close` を除く）で、計測の場所のノートの `taskId` がタイマーと違う時。理由は 1 つ上と同じです。`taskId` が違う事は、読めるようになった後の `error` に出ます。
- `tco list`・`tco today`・`tco show`（読むだけ。`tco show` は `taskId`・`running` で指した時も）。終えたタスクを「終えていない」と出さないためです。少し待って打ち直し、まだ止まるなら、その日の仕事を決める前に `error` を本人に伝えます。読めない間は、終えていないタスクを推して始めたり、持ち越したりしません。

どれも、何も書かずに止まっています。`tco list`・`tco today`・`tco show` は上の項目のとおりにし、ほかは次のとおりにします。

- `error` に出たファイルを消しません。終えた実行の記録がそこにあります。
- **`title:` で指していた時は、少し待って、`title:` のまま 1 回だけ打ち直します（`tco review`・`tco reset` を除く）。まだ止まるなら、`error` を本人に伝えます。** 何も書かずに止まった後なので、書くコマンドでも二重にはなりません。打ち直す前に、次の 2 つを確かめます。
  - 待つ間に日付が変わっていたら、打ち直さずに本人に聞きます。ノートを消したタスクは、「今日」の終えた実行の記録でしか見つかりません。日付が変わると候補から抜けて、同じ名前の別のタスクに決まることがあります。探す日を `--date`（`tco move` は `--from`）に `2026-12-17` の形で渡していた時は、変わらないので打ち直せます。`tomorrow` などは、指す日が変わります。`tco move`・`tco add` の `--date` は、探す日ではありません。
  - 今ある値を置き換える・消すコマンド（`tco edit` の本文など、4 章の物）は、`tco show title:… --json` で、指すタスクと今の値を見ます（探す日を渡していたら、`show` の `--date` に同じ日を付けます。`--parent`・`--action-ai` の値で指していたら、書き換える方のタスクも見ます）。頼まれた時と違う・比べられない時は、打ち直さずに本人に聞きます。違わなければ、出た `taskId` に替えず、`title:` のまま打ち直します。`show` は読むだけなので、1 回に数えません。`show` でも同じ `error` が出たら、まだ止まっているので、本人に伝えます。
  - 前に見た `taskId` を思い出して打ち直しません。同じ名前の別のタスクのことがあります。`taskId` で指してよいのは、その場で本人に確かめた時か、終えた実行が欠けていない一覧で確かめた時だけです。
  - `title:` が止まる間は、同じ月の `tco list` も同じ `error` で止まるので、`taskId` を確かめるのに使えません。この間に `taskId` を確かめられる相手は、本人だけです。
- `taskId` か `running` で指した `tco start`・`tco ai schedule`・`tco move`・`tco delete` は、少し待って `tco log <日付> --json` を打ちます。exit 0 になったら、同じコマンドを 1 回だけ打ち直します。待っても exit 1 のままの時と、打ち直しても同じ `error` の時は、`error` を本人に見せます。
- 同じ `error` が出る間は、どこにも終えた実行が見えなくても、「終えていない」と決めません。
- `error` に `the last line is cut short or broken` とある時は、自分の inbox（`TaskChute/Log/inbox/<deviceId>/YYYY-MM.jsonl`）の、空でない最後の行が切れているか壊れています（改行で終わっていることもあります。tco は 1 回だけ読み直してから止めます）。直前の `tco stop` が失敗していたなら、同じ `tco stop` を打ち直します（同じ実行が書き直され、何も失いません）。ほかの時は、少し待って打ち直し、まだ止まるなら、ファイルを自分では直さずに本人に伝えます。本人への伝え方：そのファイルをエディタで開き、空でない最後の行（後ろに空の行があれば、その手前の行）だけを直します。切れていない行は `}` が 2 つ続く `}}` で終わります。行の中に `}}` があり、その後ろに見えない文字（NUL）だけが続く時は、行は残して、最後の `}}` より後ろだけを行の終わりまで消します（`}}` で終わって見える時も、まずこれを試します）。ほかの時と、それでも同じ `error` の時は、その 1 行だけを丸ごと消します（`}` 1 つで終わる行は切れているので、消してかまいません）。まだ同じ `error` なら、新しく最後になった行も同じに直します。ファイルと、ほかの行は消しません（ほかの行に、まだ Obsidian に入っていない実行があります）。Obsidian が畳む前に切れた行の実行は Obsidian にも入らないので、要るなら Obsidian で記録し直します。切れている間も `tco stop <taskId>` と `tco stop running` は動いているタイマーを止められます（`title:` で指すと、名前を決めるのに実行ログを厳しく読むので止まります。足すと切れた行は飛ばされ、その実行は終えていないと出ます）。ただし `tco stop` が足すのは止める実行の日の月の inbox だけなので、前の月の inbox が切れている時は、その行を消すまで止まり続けます。
- `error` が `Execution log inbox cannot be read: <~/.tcorc のパス>` か `Invalid deviceId in <~/.tcorc のパス>` で始まる時は、`~/.tcorc` が壊れているか読めず、自分の inbox がどれか分かりません。打ち直しても直らないので、すぐ本人に伝えます。`error` に `~/.tcorc` の `cannot be read (` がある時（権限が無いなど）は、先にファイルとフォルダの権限を直してもらって打ち直し、中身は直しません。ほかの時は、`~/.tcorc` を JSON として直し、`deviceId` を前の値にします（新しい値にすると、前の inbox を tco が読めなくなります）。見えている `deviceId` を残すのは、この PC の物で、切れていない時だけです。この PC の tco が書いた Vault の `TaskChute/Log/inbox/`（新しい Vault は `Logs`。設定でログのフォルダを替えていれば、その下の `inbox/`）に、まったく同じ名前のフォルダがあれば、切れていません。同じ名前のフォルダが無いか、この PC の物でなければ、残さずに、そこにあるこの PC の tco のフォルダ名を使います（`tc-dev-tco-…` か、手で付けた名前。`tc-dev-<UUID>` は TaskChute プラグインの物なので使いません）。ほかの PC の物もあるので、どれがこの PC の物かは本人に確かめます。この PC の tco のフォルダがどの Vault にも無ければ、`deviceId` は書きません。`~/.tcorc` を消しません（`deviceId` を失い、まだ Obsidian に入っていない実行を tco が読めなくなります）。`tco init` で直そうともしません（`deviceId` が 1 つに決まる時は引き継ぎますが、決まらない時は何も書かずに止まり、空のファイルなどは `deviceId` 無しで書き直します）。

### `~/.tcorc` に書き込めない時（`error` が `~/.tcorc` のパスで始まり、`could not be written` とある `io_error`）

計測と実行ログには何も書かずに止まっています。`~/.tcorc` は消さず、`error` の括弧の中の原因（空き容量の不足や、ファイルとフォルダの権限など）を本人に直してもらいます。`~/.tcorc` の中身を直すかは、`error` の文で決まります。

- `It is unchanged` か `Nothing was written` とある時：`~/.tcorc` は前のままです。中身は直しません。
- `It may be empty or cut short now` とある時だけ：空か途中までになっていることがあるので、中身を直します。原因を直した後、ほかの `tco` を打つ前に、`~/.tcorc` の中身を全部、`error` の `replace everything in ~/.tcorc with` の後に出る JSON（`{` から `}` まで）のとおりに、本人に直してもらいます。JSON は 1 文字も変えずに渡します（`deviceId` が入っています。`--json` の出力をそのまま見ると `"` が `\"` になっているので、`error` を JSON として読んだ後の文から写します）。直す前に `tco init` を打つと、成功と返っても `deviceId` が消えていることがあります。

ここまで済んだら、`tco init` はそのまま打ち直します。

- `tco stop` は、どう指した時も（`running`・`title:` でも）、エラーの直後（`~/.tcorc` の中身を直す時は、直した直後）と打ち直す前に `tco today --json` の `runningTasks` を見て、止める計測の `instanceId` と `startTime` が同じ時だけ打ち直し、終わりの時刻が打ち直した時まで後ろにずれることを本人に伝えます。相手が変わった・比べられない時と、`--date` を付けずに打つか、`today`・`yesterday`・`tomorrow` で渡していて、待つ間に日付が変わった時は、指す日が変わるので、打ち直さずに本人に聞きます。

### 日の状態ファイルを読めない・形が違う時（`error` に `Day state file` / `day state file`（大文字小文字を問わない）とある `io_error`）

その月の `YYYY-MM-state.json` が壊れている・形が違う・読めないため、何も書かずに止まっています。

- `error` に出た状態ファイルを消したり、自分で書き直したりしません。一時削除・複製・コメント・時間帯の上書きがそこにあります。
- 同期や Obsidian の書きかけを読んだだけなら、少し待って `tco doctor --json` で `state-json` が `ok: true` に戻ったか確かめます。戻らなければ、`error` のファイルパスと箇所を本人に伝えて修復を待ちます。
- `tco doctor` が見るのは今月のファイルだけです。`error` の `YYYY-MM-state.json` が今月の物でない時は、壊れたままでも `ok: true` と出ます。その時は、読むだけの `tco list <その月の日付> --json`（例：`2026-02-state.json` なら `tco list 2026-02-01 --json`）で確かめます。exit 0 になれば直っています。`error` に `Execution log` とある `io_error` が出た時は、上の「実行ログを読めない時」に従います。
- `tco stop <taskId>` が `Cannot tell whether a running timer` で止まった時は、動いているタイマーがタスクそのものの計測か、複製の計測かを見分けられない状態です。`error` に並ぶ各候補の表示名・`instanceId`・開始時刻を本人に見せ、どれを止めるか確認できたら `tco stop <taskId> --instance <instanceId> --json`（動いているのがその 1 件だけなら `tco stop running --json`）で止められます（状態ファイルが読めないままでも止まり、壊れたファイルには触れません）。

### 終えた実行が、どのタスクの物か決められない時（`error` が `The run of` で始まる `ambiguous`）

`tco review`・`tco reset`・`tco start`・`tco ai schedule` で出ます。`taskId` も場所も残っていない古い記録があり、同じ名前のタスクが 2 つ以上ある（または、ノートを消した・改名した同じ名前のタスクがその日に終えている）ので、どのタスクが終えた物か分かりません。`candidates` が 1 つだけでも同じです。何も書かずに止まっています。

- 候補の `taskId` で打ち直しません。どれで打っても同じ理由で止まります。`tco list --json` の各タスクに出ている `taskId` も、見せるために付けただけなので、その実行の持ち主の印にはなりません。
- `error` にある実行の時刻と、候補ごとの場所・予定日を本人に見せて、どのタスクの物かを聞きます。その記録を直す・取り消すのは、本人に Obsidian の画面でしてもらいます。
- そのタスクのほかの実行を直したい時は、一覧の JSON でその実行の `instanceId` を見て、`--instance` に渡します。
- `tco start` で、本人がまだ終えていないと言った時だけ、`error` に出るコマンド（`tco duplicate` と `tco start --instance`。過去の日から始める時は、先に `tco move`）を順に打ちます。

### ノートが途中で変わった時（`reason: "note_changed"`）

- `tco comment`・`tco stop --comment`・`tco review --comment` を実際に打った時は、下の「コメントを書き写せなかった時」に従います（この 3 つの `--dry-run` は、ノートが変わっていても計画を出します）。ほかのコマンドは、次のとおりにします。
- 同じコマンドを自分で打ち直しません。変わった後のノートに、頼まれた変更がまだ合うとは限りません。
- 今の中身を読みます。タスクは `tco show <taskId> --json`、ゴールは `tco goal show <ゴール> --json`、プロジェクトは `tco project show <プロジェクト> --json` です。`tco show` が `error` に `Execution log` とある `io_error` で止まった時は、今の中身を読めていないので、上の「実行ログを読めない時」のとおり少し待って `show` を打ち直し、まだ止まるなら、元のコマンドは打ち直さずに本人に伝えます。
- 今の中身と、入れようとした変更を本人に見せて、入れるかを聞きます。入れると言われたら、同じコマンドを打ちます。
- `tco move` の `error` に `part of it may still be there` とある時は、一部が残っていて、ルーチンがどちらの日にも出ないことがあります。出ている日付を `tco list <日付> --json` で見て、それも伝えます。`time slot of the timer` ともある時は、計測の時間帯も変わったままかもしれないので、その行の `state` と `slotKey` も伝えます。動かしてよいと言われたら、同じコマンドを打てば移動が終わります。
- 過去の日からの `tco start` で、`error` に `that this start did not add` とある時は、ほかにタイマーが残っています。5. の「エラーに `running-task.json` とある時」の B にも従います。

#### コメントを書き写せなかった時

`tco comment`・`tco stop`・`tco review` で、`error` に `is saved` とある時です。コメントや実行の記録は保存済みです。その後の手順（プロジェクトのノートへの書き写し・`running-task.json`・月の状態ファイルなど）で止まっています。

- 次の「タイマーが動いたまま」で打ってよい時のほかは、原因が直った後も打ち直しません。`tco comment` は 2 件になり、`tco review` はノートを直しません。感想は保存済みなので、本人に Obsidian で入れ直してもらうこともしません（前と同じコメントを保存しても、ノートは直りません）。
- **`tco stop` の `error` に `did not stop its timer` とある時は、タイマーが動いたままです。** エラーの直後に `tco today --json` の `runningTasks` で、その計測の `instanceId` と `startTime` を見ておきます。原因を本人に直してもらった後でもう一度見て、両方とも同じなら、`error` に出た `tco stop …` を、前と同じ `--comment`・`--focus`・`--energy` を付けて打ちます。違う・比べられない時は、打たずに本人に聞きます（取り消して始め直した計測も、`instanceId` は同じことがあります）。`--comment` などを付けないと、記録から消えることがあります。`--instance <instanceId>` には、`error` の終わりの `instanceId: ` より後ろの全部を、引用符で囲んで入れます（Obsidian で始めた計測の `instanceId` はノートのパスを含むので、空白があることがあります。ID の中に `'` がある時は、その 1 つずつを、bash と zsh では `'\''`、PowerShell では `''` と書きます。Windows の cmd.exe では、二重引用符 `"` で囲みます）。終わりの時刻は、打ち直した時になります。打ち直しがノートにも書き写すので、先に手で足しません（2 件になります）。
- **`did not stop its timer` の後に `Do not run the same command again` とある時は、同じコマンドを打ちません。** 前の `tco stop` がノートに書き写したかを、tco が決められません（同じコマンドを打っても、ふつうはまた止まります）。記録は保存済みで、タイマーは動いたままです。本人に伝え、どうするかを聞きます。`error` に出る `.tco-stop-…` のファイルは消しません（消して打ち直すと、2 件になることがあります）。本人が tco で止めると決めた時は、上と同じく `instanceId` と `startTime` を比べてから、次の順にします。
  1. `tco log <計測を始めた日> --json` で、同じコメントの実行を数えます（このタスクと複製のほか、同じプロジェクトの同じ題のタスクも。ノートは題でまとまるためです。今回の分も入っています）。ノートのその日・その題（題を変えた日は、前の題も）の下がそれより少なければ、本人の OK をもらって、1 件だけ手で足します。わざと消したかもしれないなど、決められなければ、足さずに本人に聞きます。終わりに、ノートの件数を控えます。形は tco と同じ（`✓` の付いた行）で、見出し（`## ログ` か `## Log`）・日付（計測を始めた日）・タスクの行がもうあれば、その下に足します。先に足すのは、途中でやめてもコメントがどこかに残るようにするためです。

     ```markdown
     ## ログ

     - [[2026-02-26]]
         - タスクの名前
             - ✓ コメントの 1 行目
                 - コメントの 2 行目
     ```

  2. `tco stop <taskId> --date <日付> --instance '<instanceId>' --json` を、`--comment` を付けずに打ちます。`error` に `The timer is stopped` と出て exit 1 になっても、タイマーは止まっているので、次に進みます。`running-task.json` に書けずに失敗した時は、原因を本人に直してもらってから、`--comment` を付けずに同じ物を打ちます（`error` が同じ `--comment` を付けるよう言っていても、この時は付けません）。
  3. すぐに `tco review <taskId> --date <計測を始めた日> --instance '<instanceId>' --comment "…" --focus … --energy … --json` で、前と同じ物を付け直します。付け直さないと、記録からコメントが消えることがあります。
  4. もう一度ノートを見て、控えた件数より増えていれば、本人の OK をもらって、増えた分だけ外します。`tco log` とは比べません。
- **`tco stop --comment` は、`note_changed` の時と、`error` に `timer is stopped` とある時は、タイマーはもう止まっています。** 実行の記録・コメント・集中度・元気度も保存済みです。確かめるための `tco stop` も打ちません（ほかに計測が動いていれば、それを止めてしまいます）。止まったかは `tco today --json` の `runningTasks` で見ます。`error` に `project note does not have the comment` とあれば、残っているのは、プロジェクトのノートにコメントを手で足すことだけです。この文が無ければ、足す前にノートを見ます。もうあれば足しません（ふつうは書き写してあります。書き写す先のノートが見つからなかった時は、ありません）。
- 書き写せなかった時は、プロジェクトのノートに書き写しが無いこと（`tco review` なら、前のコメントが残っているかもしれないこと）を、本人に伝えます。コメントは、`tco comment` は `error` に出る `tco list <日付> --json`、`tco review` は `tco log <日付> --json` で見られます。`tco stop` は、付けたコメントをそのまま伝えます。
- `tco review` が成功しても、`warnings` に `comment-not-in-project-note` があれば、前と同じコメントを渡したのに、プロジェクトのノートにそれがありません。tco は足していないので、本人に伝えます（本人がわざと消したのかもしれません）。

### `running` が計測中のノートに当たらない時（`error` に `The running timer points at` とある時）

`running` は、計測中のタイマーから `taskId` を取り、その `taskId` のノートを相手にします。ノートを複製して同じ `taskId` が 2 枚になると（`error` に `notes have the same taskId` と出ます）、計測しているノートとは別のノートに当たることがあるので、何もせずに止まります。計測しているノートから `taskId` の行が消えている時と、そのノートを読めない時（`which tco could not read`。`code` は `io_error`）も同じです。`tco ai start`・`tco ai stop`・`tco ai close` は、ノートを探すのが Obsidian で、どちらに当たるか tco には分からないので、同じ `taskId` のノートが 2 枚あれば、いつも止まります。

`error` に `the note there now has another taskId than the timer's` とある時は、この節の終わりの「計測の場所のノートの `taskId` が、タイマーと違う時」に従います。ほかの時は、次のとおりです。

- **`taskId` でも `title:` でも打ち直しません。** 別のノートを書き換えたり、消したりします。`tco show` も、選ばれる 1 枚しか出さないので、確かめるのに使いません。
- `error` に出たノートの場所を全部本人に伝えて、止まります。どれを直すかは本人が決めます。ノートを AI が直しません。
- `tco ai start` は、本人に Obsidian で目当てのノートの ▶ を押してもらいます。
- `tco ai stop`・`tco ai close` だけは、打ち直せることがあります。実行の `runId`（`tco ai start` の返事などに出る物）が分かっていれば、`tco ai stop --run <runId> --json`・`tco ai close --run <runId> --json` で、その実行だけを指せます。同じ `taskId` のノートが複数ある時は `--timer` を付けず、計測は本人に任せます（`tco doctor --json` の `plugin-installed` で TaskChute 3.2.0 以降と確かめた時だけは、`--run` と一緒に付けられます）。`tco ai logs --task` で探した `runId` は使いません（別のノートの実行のことがあります）。`runId` が分からなければ、Obsidian の画面で止めてもらいます。

同じ `taskId` のノートが 2 枚ある時に、本人に頼む直し方です。この順に頼みます。

1. 先に計測を止めます。Obsidian の ■ で止めます（人間タスクなら `tco stop running --json` でも、計測しているノートの記録として止まります）。動かしたまま次へ進むと、タイマーとノートの結び付きが切れ、`tco stop running` も失敗するようになります。
2. 複製した方のノートから、`taskId` の行を消します。消す前に、その値を控えてもらいます（消す方を間違えても戻せます）。古い `taskchuteId` の行があれば、それも消します（残すと、同じ ID がまた使われます）。どちらが複製かは、本人に決めてもらいます。計測しているノートが複製とも、`error` で先に出るノートが元とも限りません。この `taskId` で AI タスクを指す設定（`--action-ai`）は、残した方のノートを始めるようになります。
3. Obsidian を開き直します。プラグインが、行を消したノートに新しい `taskId` を付けます。

違うタスクの計測が 2 件以上動いていると、`running` は（計測の場所のノートの `taskId` がタイマーと違う時を除いて）先に `ambiguous` で止まり、同じ `taskId` のノートが 2 枚あることは `error` に出ません。タスクを変えるコマンドを候補の `taskId` で打ち直す前に、`tco today --json` の `runningTasks` から同じ `taskId` の物を探し、その `taskPath`（計測しているノートの、記録のままの場所）を `tco show <taskId> --json` の `filePath` と比べます。違う時、同じ `taskId` の物が `runningTasks` に 2 件以上ある時、見つからない時は、打ち直さずに、出てきた場所を全部本人に伝えて止まります。候補の `filePath` とは比べません（計測しているノートの名前が変わった時や読めない時は、別のノートの場所が出ます）。

`tco duplicate`・`tco ai start`・`tco ai stop`・`tco ai close` は、比べた 2 つが同じでも、もう 1 枚の方に当たることがあります。`tco ai stop`・`tco ai close` は、`runId` が分かっていれば、先に上の `--run` で指します。それ以外は、打ち直す前に `tco list --json`（`tco duplicate` に `--date` を付けるなら `tco list <日付> --json`）も見ます。同じ `taskId` の `filePath` が 2 種類以上あれば、打ち直さずに、場所を全部本人に伝えて止まります。1 種類なら打ち直せます。

それまでの実行の記録（AI の実行と報告も）や、その日だけの変更（時間帯の移動・一時削除など）には古い `taskId` が残るので、どちらのノートの物でも、`taskId` を残した方の物として扱われることがあります。このことも伝えます。

計測しているノートから `taskId` の行が消えている時も、同じ `taskId` のノートがもう 1 枚あります（`error` の `would take` の後の場所）。どちらが元かを本人に決めてもらい、先に計測を止めます。計測しているノートが元なら、開き直す前に、消えた `taskId` の行を戻し、もう 1 枚の方から消してもらいます。それから Obsidian を開き直してもらいます。計測しているノートがタスクのフォルダの外（`Archive/` など）にある時も同じ `error` ですが、開き直しても直りません。

ノートを読めない時は、複製した物とは限りません。`error` の終わりの理由（壊れた frontmatter・権限など）に合わせて、そのノートを読めるように直してもらいます。

**計測の場所のノートの `taskId` が、タイマーと違う時**（`error` に `the note there now has another taskId than the timer's` とある時）は、別のタスクのノートが同じ名前を取ったのか、計測しているノートの `taskId` が付け直されたのか、tco には見分けられません。何も書き換えていません。**AI が相手のノートを選ばず、本人に決めてもらってから打ちます。**

1. 2 つのノートを本人に見せます。1 つは `error` に出た場所に今あるノート、もう 1 つはタイマーの `taskId`（`error` の `tco stop` か `than the timer's (` の後の値）のノートです。場所のノートの `taskId` は、`tco today --json` の `runningTasks` で、`taskPath` が同じ物にあります（この時に出るのはノートの `taskId` で、タイマーの物ではありません）。どちらも `tco show <taskId> --json` で見て、`not_found` なら、もう無いと伝えます。`tco ai start`・`tco ai stop`・`tco ai close` の `error` にはタイマーの `taskId` が出ないので、場所のノートだけを見せ、上の ▶ か `--run` の行のとおりにします。
2. どちらのノートの事かと、計測を止めてよいかを本人に聞きます。決まるまで、どちらの `taskId` でも打ちません。`tco stop` は計測だけを止め、動いている AI は残ります。タイマーの `taskId` のノートだけが AI タスクの時は `warning` も出ないので、どちらかの `frontmatter` の `ai_task` が `true` なら、AI をどうするかも止める前に聞きます。
3. 止めてよければ、`error` に出た `tco stop` の `<instanceId>` を、`error` の終わりの `instanceId:` の後ろの値（引用符で囲む）に置き換え、`--json` を付けて打ちます。`tco stop running` は、この時は失敗します。`error` に `tco stop` が無い時は、止めずに、`error` のとおり両方の時刻とコメントを控えて、Obsidian で直してもらいます。
4. 同じ `taskId` のノートが 2 枚ある時（`tco list --json` で、同じ `taskId` の `filePath` が 2 種類以上ある時など）は、先に上の直し方の 2 と 3 で、ID の重なりを直してもらいます。
5. 本人が決めたノートの `taskId` を、`running` の代わりに渡して打ち直します。`tco delete` には `--date <計測の日>`、`tco move` には `--from <計測の日>` も付けます（日付は `error` に出ます）。付けないと、今日の行が相手になります。

この時は、`tco review` を `running` で指しません。`tco review` は断らず、場所のノートのタスクの終えた実行のコメントを書き換えて、成功と返すことがあります。

### タスクの短い呼び名（`running`・`title:<表示名>`）

`<taskId>`（および `tco ai logs --task`・`tco goal log --task`）を取る全コマンドは、`tc-task-<id>` に加えて次の短い呼び名も受け付けます。

- `running`：実行中のタスクが 1 件のとき、そのタスクに解決します（`tco stop running --json`・`tco comment running "途中メモ" --json`・`tco show running --json` など）。複製だけ 1 件実行中や前日開始の日付跨ぎタイマー 1 件でもそのまま操作できます（複製だけの時の `tco delete`・`tco move` と、`date` が今日でない時に打たないコマンドは、下にあります）。0 件なら `not_found`、2 件以上なら `ambiguous`（`candidates` 付き）ですが、同じタスクの複製だけなら、`tco stop`・`tco comment`・`tco reset` のほかはそのタスクに解決します。タスクを変えるコマンドは、計測中のノートと別のノートに当たる時と、計測の場所のノートの `taskId` がタイマーと違う時は、何もせずに止まります（上の「`running` が計測中のノートに当たらない時」）。
  - `tco show running --json` は、今日の日付のタイマーが無ければ、タイマーの日付（計測が載っている日）のタスクを出します。`date` がその日です。標準エラーに `Warning: The running row of` と出たら、計測中の行は `instances` にありません（画面で消した・隠した時や、同じ `taskId` のノートが 2 枚ある時）。`state` が `running` の行が出ていても計測中の物と見ずに、文を本人に伝えます。
  - `tco delete running` は、いつも `conflict` で止まります。`tco move running --date` も、計測中のタスクを別の日へは動かさず、いつも `conflict` で止まります（`error` に `running names a timer of` とある時は、計測を止めずに、下の「計測中・終えた行の `tco move`」に従います）。`tco move running --slot` は、複製だけが計測中の時に止まります。
  - `tco delete` と `tco move` は、タスク自身の行に効くコマンドで、複製の行は消せず、動かせません。複製を消す・動かす頼みなら、本人に Obsidian でやってもらいます。
  - `date` が今日でない時に、`tco stop`・`tco comment`・`tco show` を `taskId` で打つなら、`--date <date>` を付けます。付けないと、今日の分の実行が相手になります。動いているのが複製なら、`tco stop`・`tco comment` には `--instance <instanceId>` も付けます（`instances` の、`state` が `running` の物）。
  - 日をまたいだ計測では、`tco review` を計測中に打ちません（途中のメモは、`--date` を付けた `tco comment`）。止めた後に打つなら、`--date <計測を始めた日>`（現地の日付。`runningTasks` の `startTime` は UTC。止めると `runningTasks` から消えるので、止める前に見ておきます）と、`tco stop` の答えの `instanceId` を `--instance` に付けます。付けないと、今日の実行や、その日の別の実行のコメントを上書きすることがあります。
  - `tco today --json` の `runningTasks` の `taskPath` と、`tco show running --json` の `filePath` が違うのは、同じ `taskId` のノートが 2 枚ある時か、Obsidian の外でノートの名前を変えた時です。2 枚ある時は、`--date` を付けても `tco show` が別のノートに当たることがあります（`tco comment` は、別のノートのプロジェクトに書き写すことになる時は止まります）。違う時は、上の「`running` が計測中のノートに当たらない時」に従います。
  - `date` が今日でない時、その計測中のタスクには `tco delete`・`tco move`・`tco duplicate`・`tco restore`・`tco reset` を、`taskId` でも `running` でも打たず、本人に Obsidian でやってもらいます。`running` で指しても、今日の分や、別の実行に効くことがあり、`tco reset` を `taskId` で打つと、終えた記録も一緒に外すことがあるためです。過去の日からの開始が途中で切れた時の直し（下の `alreadyRunning: true` の所の `tco move`・`tco reset`。本人がはっきり言った時だけ）と、失敗した時の直し（下の `tco reset <taskId> --date <エラーに出た日付>` の所）と、`error` に `running names a timer of` とある時に、計測していない今日の行を動かす `tco move`（下の「計測中・終えた行の `tco move`」）は別です。
- `title:<表示名>`：全部のタスクノートと対象日の一覧に出るタスクから、表示名（frontmatter の `title`、無ければファイル名）が完全に同じタスクを探します（`tco edit "title:議事録を書く" --estimate 30 --json`・`tco restore "title:朝のレビュー" --json` など）。同じタスクが一覧に複数あっても、1 つと数えます。当たるタスクが 2 つ以上あると、予定日が別の日でも、`tco show` でも、`ambiguous`（`candidates` 付き）で止まります（下の節）。0 件なら `not_found` です。対象日の月の実行ログが、あるのに読めない間は、どのコマンドでも `io_error` で止まります（上の「実行ログを読めない時」）。

```sh
tco stop running --comment "完了" --json
tco show "title:議事録を書く" --json
```

### `title:` に当たるタスクが 2 つ以上ある時（`error` が `Multiple tasks match title` で始まる `ambiguous`）

何も書かずに止まっています。`error` に、当たったタスクが 1 つずつ、`taskId`・場所・予定日（`planned for 2026-03-10`。ルーチンは `a routine`、無ければ `no planned day`）の順に出ます。

- 候補の予定日と場所を見て、頼まれたタスクがどれか分かれば、その `taskId` で指し直します。分からなければ、候補の場所と予定日を本人に見せて聞きます。今日の物だから、先に出たから、という理由では決めません。
- **`candidates` が 1 つだけでも、それに決めません。** `taskId` の無いノートがもう 1 つ当たっています。`candidates` には入らず、`error` に `no taskId` と出ます。`error` の場所を見て、分からなければ本人に聞きます。頼まれたのが `taskId` の無い方なら、`taskId` が付くまで（Obsidian を開くとプラグインが付けます）tco では直しません。
- 実行ログを読めない時の `io_error` は、これとは別です。その時は同じ名前のタスクが全部見えていないので、`taskId` に替えずに、上の「実行ログを読めない時」に従います。

## 3. 試し方の安全弁

本人の Vault は毎日使われている本物のデータです。試しに書くことはしません。

- `--dry-run`：書くコマンドを、読みまで行って書く直前で止めます。exit 0 で、いつもの成功の出力に `dryRun: true` と `plannedWrites`（書く予定の `{ op, path, bytes }` の配列）が足されます。何も書きません。
- 環境変数 `TCO_READONLY=1`：書くコマンドは、書く物があれば何も書かずに exit 1 で止まり、`{ "success": false, "error": "TCO_READONLY is set; refusing to write", "code": "readonly", "plannedWrites": [...] }` を出します。書く物が無い時（既に同じ値・既に実行中など）は、いつもどおり成功します。読むだけのコマンドもいつもどおり動きます。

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

次のコマンドは、記録を消したり、今の値を置き換えたりします。本人が「これをやって」とはっきり言った時だけ打ちます。取り込みの手引き（`tco skills get calendar`・`tco skills get import`）の手順で、打つコマンドと `--dry-run` の結果を表で見せ、本人が OK した物は、はっきり言った物として扱います。ただし、その手引きが打つと書いたコマンドに限ります（手引きに無いコマンドは、表に入れて OK をもらっても、本人が別にはっきり言うまで打ちません）。

| コマンド | 何が起きるか |
| --- | --- |
| `tco delete <taskId>` | その日の一覧から外す（`tco restore` で戻せる） |
| `tco delete <taskId> --permanent` | ノートごと `.trash/` へ移す。`tco restore` では戻らない |
| `tco reset <taskId>` | その日の実行の記録を取り消して、未実行に戻す |
| `tco restore <taskId>` | その日の一時削除を戻す |
| `tco move <taskId> --date <日付>` | 別の日・別の時間帯（`--slot`）へ動かす。計測中の行は別の日へ動かせない（下の「計測中・終えた行の `tco move`」） |
| `tco edit <taskId> --body-file <path>` | 本文を丸ごと置き換える。ほかのオプションも今の値を上書きし（`--action-url` / `--action-ai` は `task_actions` を丸ごと置換）、`--no-time` `--no-estimate` `--no-project` `--no-goal` `--no-parent` `--no-action` は消し、`--no-ai` は AI の設定を外す。ルーチンでは全部の日が変わる（下） |
| `tco routinize <taskId>` | ルーチンの設定を書き換える |
| `tco remind <taskId> --clear` | リマインダーを外す。ルーチンでは全部の日が変わる（下） |
| `tco ai start <taskId>` | 起動中の Obsidian で AI タスクを今すぐ始める（外部 AI CLI が動き、課金・副作用が起きうる） |
| `tco ai stop <taskId>` | 実行中の AI タスクを止める（`--run <runId>` で実行指定、`--timer` でタイマーも停止） |
| `tco ai close` | 終了した AI タスクのタブを閉じる（`--run <runId>` / `--scope` で範囲指定） |
| `tco ai link <aiTaskId> --to <名前>` | 既にある連動（`obsidian_sync`）を置き換える |
| `tco ai unlink <aiTaskId>` | 連動を外す |
| `tco goal edit <goal>` | ゴールの親（`--parent` / `--no-parent`）・状態（`--status`）・期限（`--due` / `--no-due`）・目的（`--purpose`）・達成ライン（`--success-line`）・兄弟の並び順（`--order`）を書き換える（`--order` は必要に応じて同じ親の兄弟ゴールの `order` も振り直す） |
| `tco project edit <project>` | プロジェクトの状態（`--status`）・ゴール（`--goal` / `--no-goal`）・AI への指示（`--instructions` / `--instructions-file`）を書き換える（古い形の指示ノートがあれば AI の部屋へ移し、旧ノートを `.trash/` へ移す） |

表に無いコマンドでも、今ある値を消す・置き換える時は同じに扱います。

打つ前に、同じコマンドに `--dry-run --json` を付けて打ち、`plannedWrites` を本人に見せます。OK をもらってから、`--dry-run` を外して打ちます。

計測中・終えた行の `tco move`（計測中の行は、計測の `date` が今日の時だけ。今日でない時は、上の「`running`」の決まりどおり、`tco move` を打たずに本人に Obsidian でやってもらいます）：

- 計測中の行への `tco move --date` は、何も書かずに `conflict` で止まります（`tco delete` と同じ）。記録を残して止めるか（`tco stop`）、計測を取り消すか（`tco reset`。計測の時間は残りません）を本人に聞き、選んだ方を `error` に出るとおりに打ちます（`<instanceId>` の所には、文の終わりの `instanceId:` の後ろを引用符で囲んで入れます）。その後で、同じ `tco move` を打ちます。`running` で指していた時は、もう `running` では指せないので、`error` に出た `taskId` と `--from` に替えます。ただし、計測中なのが複製だけだった時（文の `--from` が `<date>` の時）、これで動くのはタスク自身の行です。頼まれたのがその行かを、打つ前に本人に確かめ、`<date>` には、その行が `tco list` に出る日を入れます。`error` に `another task than the timer's` とある時は、どちらも打たず、上の `code` の表のとおりにします。
- `error` に `running names a timer of` とある時は、`tco stop` も `tco reset` も打ちません。計測中の行は、もうその日にある事を本人に伝えます。頼まれたのが今日の行を動かす事だった時だけ、`tco list --json` で今日の一覧にそのタスクの行（`isDuplicate` が `true` でない物）がある事を確かめてから、同じ `tco move` を、`running` の代わりに `error` に出る `taskId` と `--from` を付けて打ちます。今日の行が無ければ、打ちません（成功と返っても今日の行は動かず、`--slot` があると、計測の日の行の時間帯が変わります）。
- 計測中の行への `tco move --slot` は、計測を続けたまま時間帯だけを動かします。止めずに打てます。`error` が別の日の計測を案内して止まった時は、案内の `--from` を付けて打ち直さず、本人に Obsidian でやってもらいます。
- 終えた行への `tco move --slot` は `conflict` で止まります。終えた行は動かせないので、打ち直さずに本人に伝えます。

`tco edit`・`tco remind`（`--time` も）・`tco ai schedule` は、何を直す時も、先にそのタスクの `isRoutine`（`tco list`・`tco show` に出ます）を見ます。`true`（ルーチン）なら打たずに、その日だけでなく全部の日の名前・時刻・見積もり・リマインダーなどが変わると本人に伝え、本人がそれでよいとはっきり言った時だけ、`--dry-run` から進めます（`--dry-run` の答えの `warning` に、全部の日の時刻が変わると出るのは、`tco ai schedule` だけです）。OK の後、本番の直前にも `tco show <taskId> --json` で見直し、ルーチンに変わっていれば打たずに本人に見せます。

```sh
tco delete tc-task-xxx --dry-run --json
```

## 5. 一日の流れの型

朝や作業開始時は、まず `tco today --json` で今日の全体像（効くゴール → プロジェクト別の今日のタスク・ゴールの達成ライン要約・実行中タスク・今日予約の AI タスクとその最後の実行・前日のやり残し候補）を 1 回で掴みます。そこから 1 つ選んで、始めて、途中のメモを残し、止める。

```sh
tco today --json
tco list --json
tco show <taskId> --json
tco context <taskId> --json
tco start <taskId> --json
tco comment <taskId> "ここまでで半分" --json
tco stop <taskId> --comment "見積もりより 10 分長かった" --focus 4 --energy 3 --json
```

- `tco today --json` は読むだけで、ゴール機能がオフの Vault でもプロジェクト単位にまとめて返します。
- 予約の AI タスクの `lastRun` は、最後の実行のログと報告です。`status` は AI のプロセスの終わり方で、仕事の結果ではありません（仕事を終えた後にタブを閉じると `stopped`）。仕事の結果は `outcome` と `summary` で見ます。`outcome` が `null` の実行を、`status` だけで成功・失敗と伝えません。
- `yesterdayUnfinished` には、予定日（`target_date`）が無く前日に作ったタスクも入ります。`targetDate` はやり残した日（いつも前日）で、ノートに予定日がある印ではありません。ノートの予定日は `tco show <taskId> --json` の `targetDate` で見ます。
- `tco list --json` の各タスクの `state` は `idle`（未実行）・`running`（実行中）・`done`（終えた）です。日付を付けると別の日（`tco list tomorrow --json`）。
- `tco context` は、そのタスクが何のためにあるか（ゴールの道筋とプロジェクトの指示・メモリ）を出します。読み方は `tco skills get goals`。
- `--focus` と `--energy` は 0〜5 の整数です。止めた後に直すなら `tco review <taskId> --comment "..." --focus 3 --json`。
- `error` に `running-task.json` とある時は、打ち直す前に、下の「エラーに `running-task.json` とある時」を見ます。
- 実行中でないタスクへの `tco comment` は exit 1 です。その日全体へのメモは `tco comment --day "今日は会議が多い" --json`。
- タスクにプロジェクトがつながっていれば、`tco comment`・`tco stop --comment`・`tco review --comment` のコメントは、プラグインと同じ形でそのプロジェクトノートの `## ログ` 節にも書き写されます（リンク先が見つからないときは `warnings` が出ます）。
- 過去の日に残ったタスクは `tco start <taskId> --date <元の日> --json` で、今日へ移して始めます。今日そのタスクを消していても、今日の一覧に戻して始めます。途中で強制終了されると、タイマーだけが残り、タスクは元の日のままのことがあります（今日消していたタスクは、下の `tco move` を打つまで今日の一覧に出ません）。もう一度打つと `alreadyRunning: true` が返り、二重には計測しません。この時、答えの `date` が `<元の日>` と違い、`tco list <元の日> --json` にまだ同じタスクがあれば、開始が途中で切れた跡か、わざと元の日に置いた物（ルーチンのその日の分など）かは見分けられません。計測中の日と、元の日にも残っている事を本人に見せ、戻すと今までの計測の時間は記録に残らない事も伝えて、続けるか、戻すか、そのままにするかを聞き、`tco move` も `tco reset` も、本人がはっきり言った時だけ打ちます（4 章。計測は動いたままなので、聞く間に記録は失われません）。計測を続けて元の日から外すなら `tco move <taskId> --from <元の日> --date <開始した日> --json`（`--from` は省かない。省くと打った日からの移動になり、開始した日のうちなら、成功と返して何も動かしません）、始める前に戻すなら `tco reset <taskId> --date <開始した日> --json` です（その日に消していたタスクで `conflict` と断られたら、先に `tco restore <taskId> --date <開始した日> --json` を打ってから `reset` し、その日の一覧に要らなければ `tco delete <taskId> --date <開始した日> --json` でもう一度消します。どれも、本人がはっきり言った時だけです。`<開始した日>` は `alreadyRunning` の答えの `date`。ふつうは今日）。同じ機械の中の tco は、ふだんはタイマーを順番に書くので、並べて打てます。順番にならない時もあります（ロックを取れなかった時、書いている tco が遅く、待っている tco が 2 秒でロックを外した時、ほかの機械や Obsidian も同時に書いた時）。タイマーを始めたり止めたりするコマンドを並べて打った時や、`alreadyRunning: true` と返った時に同じタスクを過去の日から始める別の tco がまだ動いていた時（その開始がノートを書けずに失敗すると、タイマーは取り消されます）は、全部終わってから `tco list --json` で確かめます。始めたタスクが `running` でも `done` でもなければ始め直します（タスクが過去の日のままなら `--date <その日>` を付けます）。
- AI タスク（`tco list --json` の `isAiTask: true`）への `tco start` は、何も書かずに exit 1（`code: "ai_task"`、`reason: "ai-task"`、`isAiTask: true`）です。今すぐ AI を走らせるには起動中の Obsidian へ送る `tco ai start <taskId> --json`（停止は `tco ai stop <taskId> --json` / `--timer`、終了タブの掃除は `tco ai close --json`）、時刻予約なら `tco ai schedule <taskId> --at 14:30 --json` を使います（ルーチンでは全部の日の時刻が変わるので、先に 4 章のとおり `isRoutine` を見ます）。時間だけ計るなら `tco start <taskId> --timer-only --json`（AI は動きません）。
- 見回りでは `tco ai close --json` で終了済みのタブだけを閉じます。時間切れでも `tco ai stop` は打ちません。`tco ai stop --run <runId> --timer --json` で指定した回と計測だけを止めるのは、本人に頼まれた時だけで、TaskChute 3.2.0 以降（2026-12-24 の時点で未公開）が必要です。`unknown_op` や `run_replaced` が返っても別の指定で再送しません。計測も止めるなら、AI だけを先に止めずに、最初から `--timer` を付けます（チャットは先に AI だけを止めると、後から同じ `runId` で計測を止められません）。チャットは続きの指示を送っても `runId` が変わらず、`--run` で止めると会話ごと止まります。
- 終了済みなら閉じてよい回の `runId` が確かな時だけ `tco ai close --run <runId> --json` で確かめます。`conflict`・`run_active` で `runs[0].runId` が一致し、`runs[0].cliEndedAt` が有効な日時なら、その回の CLI は終了しています。旧版で項目が無い時、`null`、不正な日時、別の回などは終了不明です。日時があっても本人が端末を使っていることがあります。残ったシェルと計測は本人に任せます。
- AI タスクを追加・編集する時の `--host` は `claude` / `codex` / `cursor` / `antigravity`（既定 `claude`）です（`tco add <name> --ai --host antigravity --json`、`tco edit <taskId> --host antigravity --json`）。

### エラーに `running-task.json` とある時（タイマーのファイル）

実行中のタイマーは、ファイル `running-task.json` にあります。このファイルのエラーは `code` だけでは見分けられません（`conflict` は、実行中でないタスクの `tco stop` などでも出ます）。打ったコマンドと `error` の文で見分け、A から順に見て、最初に当てはまった所に従います。

どの場合も、次の 2 つを守ります。

- このファイルを消しません。`error` に `is empty` か `Failed to parse` とある時は、ほかの書き手（Obsidian・同期）の書きかけを読んだだけのことがあります（tco は 0.3 秒待って 1 回だけ読み直してから止めます）。少し待って `tco today --json` を打ちます。exit 1 を返す間は、読めていないものとして扱います。待っても exit 1 のままなら、消さずに、次の事を本人に伝えます。
  - 空のまま残っている時（`is empty`）：本人が Obsidian で TaskChute のタスクを 1 つ開始すると、プラグインがファイルを書き直します。
  - 途中で切れたまま残っている時（`Failed to parse`）：同じ手で書き直されますが、切れたファイルに見えているほかの日のタイマーは無くなります。先に中身を見て、動いていた計測を書き留めてもらいます。
  - どちらも、前に動いていた計測が全部戻るとは限りません（ほかの日の物や、ファイルが読めない間に Obsidian の画面を読み直した時の物は、戻らないことがあります）。書き直した後に `tco today --json` を見せて、動いていたはずの計測が抜けていないかを本人に確かめます。`runningTasks` に無いことだけで、止まったとは言いません。抜けた計測を、自分で始め直しません。
- 計測が動いているかは、`tco today --json` の `runningTasks` で見ます。全部の日のタイマーが出ます（`date` はタイマーの日付、`startTime` は計測を始めた日時の UTC で、現地時刻に直して見ます）。対象の `taskId`・`instanceId`・`startTime` の物があれば、まだ動いています。`tco list` には、実行中と出ないことがあります（その日に非表示のタスクなど）。

**A. `tco start` で、`code` が `conflict`、`error` に `running-task.json kept changing` とある時**

- 何も書いていません。同じコマンドを打ち直します。

**B. `tco start` で、`error` に `may still be running` か `that this start did not add` とある時**（過去の日からの開始だけに出ます）

- 同じタスクのタイマーが残っているか、残っているかもしれません。残っていても、すぐに `tco reset` を打ちません。別の開始（別の tco など）の、正しいタイマーのことがあります。
- 要らない計測に見える時（ほかに始めた物が無い、相手の開始が途中で止まった、など）も、自分では取り消さず、見た内容を本人に伝えて聞きます。本人が取り消すとはっきり言った時だけ、`tco reset <taskId> --date <エラーに出た日付> --json` を打ちます。

**C. `tco stop`・`tco reset` の時**（`error` に `is saved` とある `tco stop` は、ここではなく、2 章の「コメントを書き写せなかった時」に従います）

- すぐに打ち直しません。その間に始め直された計測を止めたり、その間に書かれた実行の記録を消したりすることがあります。
- タイマーを外す前に、次の物を書きます。`error` に `so tco took no timer out of it` とあれば、もう書かれています（`kept changing` の時も、`is empty`・`Failed to parse` の時もあります）。`is empty`・`Failed to parse` でこの文が無ければ、まだ何も書いていません。ほかの文の時は、書く前だったか後だったかを、エラーからは見分けられません。
  - `tco stop`：実行の記録と、付けたコメントを保存します。この後で `tco reset` を打つと、その記録とコメントも実行ログから外れることがあります。同じ計測を止め直す時は、前と同じ `--comment`・`--focus`・`--energy` を付けます。付けないと、記録から消えることがあります。
  - `tco reset`：対象の実行の記録が、対象の日の実行ログにあれば、それを外します。ほかの実行の記録は外しません。対象は、`--instance` を付ければその実行、`running` で指せばそのタイマーの実行（複製のこともあります）、`taskId` か `title:` だけなら複製でない実行です。
- ほかの書き手が終わってから、次を見ます。
  - `tco today --json`：タイマーが残っているか。exit 1 の間は、まだ分かりません（上の 1 つ目）。
  - `tco list <日付> --json`：その日のタスクの `state`。タイマーが残っていれば、その `date` の日を見ます。
  - `tco log <日付> --json`：実行の記録があるか。`tco stop` の記録は、タイマーの日付ではなく、計測を始めた日（現地時刻）に入ります。
- 残ったタイマーは、要らない計測に見える時も、自分では取り消さず、見た内容（日付・開始時刻・`tco log` に記録があるか）を本人に伝えて、どうするか聞きます。

**D. A〜C のどれでもない時**

- このファイルを読めなくて失敗した時（`error` に `is empty`・`Failed to parse`・`must contain a JSON array` のどれか）：読むだけのコマンドは、読めるようになってから打ち直します。書くコマンドは、自分では打ち直さず、本人に伝えて聞きます。
- ほかの文（ファイルの権限など）なら、文に次の手があればそれに従い、無ければ `error` をそのまま本人に見せます。

設定ファイル `~/.tcorc` の `is not valid JSON`・`must contain a JSON object`・`Invalid deviceId in` は別のエラーで、この手順では扱いません。本人に `~/.tcorc` を直してもらいます。消さず、`tco init` で直そうともしません（`deviceId` を失うことがあります。上の「実行ログを読めない時」と同じ）。直前に `It may be empty or cut short now` のエラーが出ていたら、そこに出た JSON に直します（上の「`~/.tcorc` に書き込めない時」）。

### 人に質問する（`tco ask`）

本人の判断が要るときは、発信元と試行を確認し、質問を置いてそのターンを終えます。回答だけで操作が許可されたと判断しないでください。

```bash
tco ask --task tc-task-abc12345 --run ai-run-42 --question="形式は？" --option="CSV" --option="表" --recommend="表" --json
```

- Bot は `--task` の代わりに `--bot` を使います。実行元が `TCO_TASK_ID` か `TCO_BOT_ID` と `TCO_RUN_ID` を渡したときは省略できます。
- 同じ回の同じ質問は同じ引数で再送します。`status` が `done` なら `answer` を読みます。`canceled` なら取り消しです。`needs_you` なら回答を待ちます。別の回に答えを流用しません。
- `--wait --timeout 0.5` は最長30秒待ちます。時間切れなら exit 2 で、質問は残ります。`itemId` を控えてください。

### AI の実行の終わりを報告する（`tco ai report`）

AI タスクとして動いている AI は、仕事を終える時に、結果を 1 回だけ残します。本人が `tco today`・`tco show`・`tco ai logs` で読みます。

```sh
tco ai report --outcome succeeded --summary "受信箱の 12 件を 3 つに分けた" --json
tco ai report <taskId> --run <runId> --outcome failed --summary "カレンダーを読む権限が無く、1 件も移せなかった" --json
```

- どの実行の報告かは、環境変数 `TCO_TASK_ID` と `TCO_RUN_ID` から読みます。`TCO_TASK_ID` が無ければ `invalid_argument` です（`TCO_RUN_ID` だけあっても使いません）。`<taskId>` と `--run <runId>` の両方を知っていれば両方渡し、知らなければ報告せずに、結果を本人に直接伝えます。ID を推測して渡しません。自分の実行でない物を手で指して報告する時は、`<taskId>` と `--run` の両方を書きます。
- 問題を見つけたが、頼まれた仕事は終わった時は `succeeded` にして、問題は要約に書きます。`failed` は、やり遂げられなかった時だけです。
- 鍵や個人情報を要約に書きません。報告は Vault の中の普通のファイルに残ります。
- 要約は 1〜3 行にします（2,000 字まで）。作った物のパスや URL は `--artifact` に 1 つずつ渡します。1 件 2,000 字で、50 件までです。超えると `invalid_argument` で、報告は残りません。多い時は、まとめたフォルダや一覧のファイルを 1 件で渡します。
- 報告は取り消せず、直せません。最後に 1 回だけ打ちます。返事を受け取れなかった時は、同じ内容でもう一度打てます（書き終わっていれば `changed: false` で成功します）。
- 成功の答えの `warning` は、これが一番新しい実行かを tco が確かめられなかった、という知らせです。報告は残っているので、打ち直しません。本人に伝えるかは、文の終わりで決めます。
  - 自分の実行の途中で打ち、文が `: no AI run log has run_id <自分の runId>.` で終わる時は、伝えません。実行ログは実行が終わってから書かれるので、途中の報告に付くことがあります。TaskChute プラグインの実行台帳（実行台帳を書く版の TaskChute だけが書きます）に今の実行として載っている時は、tco が台帳で確かめるので付きません。台帳の無い版や、台帳を読めない時（ホームの下を読めないサンドボックスなど）は付きます。
  - それ以外は、中身を本人に伝えます。上の文の後に `; ` でほかの理由が続く時（ログが読めない時の `could not read <パス>` など）、理由が別の文の時（`its log … has no valid started_at time`、`… did not start before it, and tco cannot tell whose run that is`、`… has the same run_id and is another task's` など）、終わった実行やほかの実行を手で指して報告した時です。

失敗の `code` が `conflict` の時は、`reason` で分けます。`reason` のある 3 つは何も書いていません。

| `reason` | 意味 | AI の次の手 |
| --- | --- | --- |
| `stale_run` | この実行は止められた・中断した、またはもっと新しい実行がある（動いている実行も、プラグインの実行台帳で見る。`currentRunId` に分かればその ID） | 報告をやめる。`currentRunId` を `--run` に渡して、ほかの実行の報告を書かない |
| `report_conflict` | 違う内容でもう報告している（`existing` に先の報告。今のプラグインでは、終わった実行への追加の指示は新しい `run_id` で始まる） | 先の報告が残る。違う所を本人に伝える |
| `run_task_mismatch` | この `runId` は別のタスクの実行 | `<taskId>` と `--run` の組を確かめる。分からなければ本人に伝える |
| （無し） | 報告のロックを取れなかった、など | `error` の手順に従い、同じ内容で打ち直す |

残った報告は、`tco show <taskId> --json` の `lastAiRun`、`tco today --json` の予約の AI タスクの `lastRun`、`tco ai logs --json` の各実行の `runId`・`outcome`・`summary`・`artifacts` に出ます。`status` と `exitCode` は AI のプロセスの終わり方で、仕事の結果ではありません（`tco ai logs` の `total` の `succeeded`・`failed` なども `status` の数です）。`outcome` と食い違う時は、両方を本人に伝えます。出るのは、実行が終わってプラグインがログを書いた後です。それまで `lastAiRun` と `lastRun` は前の実行なので、`runId` が報告した実行の物かを見ます。`outcome` が `null` なら「報告が無い、または結び付けられない」で、失敗の意味ではありません。タスクのノートの名前や場所を変えた後も出ますが、プラグイン 3.1.6 以前が書いたログ（`task_id` が無い）の実行は出なくなります。TaskChute プラグインが実行ログに `run_id` を書くのは 3.1.5 からです。3.1.4 以前では、報告を残してもここには出ません（`runId` が `null`）。その時は、結果を本人に直接も伝えます。

ログが残らない実行もあります（会話モードで動いている間に Obsidian のウィンドウを読み込み直した時など）。その報告は、後になってもここに出ません。`tco ai logs` は、そうした報告のパスを標準エラーに `Note:` で始まる 1 行で知らせます。`tco ai report` の答えの `reportPath`（`<runId>.report.json`）のファイルを直接読みます。

### AI の実行が終わるまで待つ（`tco ai wait`）

数分で終わる AI タスクの結果を、その場で待つ時に使います。長い仕事は待たずにターンを終えます（AI の道具のコマンドには 2〜10 分の時間切れがあり、待ち続けると切られます）。読むだけで、何も書きません。

```sh
# 返った runId を控える
tco ai start <taskId> --json
tco ai wait <taskId> --run <runId> --timeout 5 --json
```

- `tco ai wait --run <runId>` の形で待ちます。`tco ai start` が返した `runId` を渡せば、前の回の結果と取り違えません。付けないと、待ち始めた時に動いている回を待ち、無ければ前に終わった回を返します（その時は注意 `ended-before-wait`。待ち始める前に報告していた、端末やチャットの回にも付きます）。
- `tco ai start` が `reason: "ai_not_running"`（`conflict`）で失敗したら、待たずに、2 章の `code` の表に従います。成功でも `runId` が `null` で `warnings` があれば、AI が動いているか分からないので、待たずに `warnings` を伝え、Obsidian で確かめてもらいます。
- `--timeout <分>` は必ず書き、自分の道具の時間切れより短くします（0 より大きく 1440 まで。小数も可）。
- exit 0 は「待てた」で、仕事の成否ではありません。成否は `runs[].outcome`（その回の `tco ai report`）、プロセスの終わり方は `status` です。`outcome` が `null` なら報告が無い回です。
- exit 2 は「まだ終わっていない」で、失敗ではありません。`reason` が `wait_timed_out` なら、終わった分は `runs` にあります。tco は AI を止めていませんが、動き続けているかは分かりません。やり直さず、後で `tco ai logs` か `tco ai wait` で見ます。`error` に実行台帳が 3 分より前から書かれていないとあれば、Obsidian が閉じたのかもしれないので、本人に伝えます。`run_replaced` なら、同じタスクの新しい回が始まっています。`runs[].newRunId` の回を待つかを本人に聞きます。
- 終わった回に `newRunId` があれば、その後に同じタスクの回（続きの指示ややり直し）が始まっています。続きを待つなら、その ID を `--run` に渡してもう 1 回待ちます。
- **開いているチャットやターミナル（端末）の続きの指示は、このコマンドでは待てません。** 続きを送っても `runId` は同じままで、`newRunId` は出ません（`newRunId` が無くても、続きが無いとは言えません）。報告は 1 つの `runId` に 1 回だけなので、1 回報告した回は、その報告ですぐ返ります。`--run` を付けて打ち直しても同じ報告で返り、注意 `ended-before-wait` が消えるだけです。続きの様子は、本人に聞くか、その画面で見ます。AI と話すこと自体が仕事のターミナルの回は別で、報告があっても返らず、AI の CLI が終わった時に返ります（その回かどうかは、tco の出力では見分けられません）。
- exit 1 の `conflict` は、`reason` が `not_running`（そのタスクに動いた記録が無い・`--run` が別のタスクの回）か `run_record_unavailable`（`--run` が無く、実行台帳が使えない）です。`--run` を付けて打ち直すか、本人に伝えます。
- 端末やチャットで動く AI は、仕事の後も開いたまま残るので、実行台帳がある時（実行台帳を書く版の TaskChute）は、その回の `tco ai report` が届いた時に返ります（注意 `terminal-still-open`。`status: "running"` のままで、費用と時間は `null`）。端末やチャットの AI を待つなら、依頼文の最後に「`tco ai report` を打つ」と書きます。書かないと、人がタブやチャットを閉じるまで返りません。台帳が無い時は、報告があっても閉じるまで返りません。
- `runs[].warnings` があれば、`code` で次の手を分けます。

| `code` | AI の次の手 |
| --- | --- |
| `may-still-run` | `status` が `interrupted` でも AI が動いていることがある。自動でやり直さず、本人に伝える |
| `ended-before-wait` | 返ったのは待ち始める前に終わっていた（端末やチャットの回は報告していた）回。起こした回を待つなら、その `runId` を `--run` に付けて打ち直す。端末やチャットの続きの指示の結果ではない（続きは待てず、`--run` でも同じ報告が返る。上の「続きの指示」） |
| `terminal-still-open` | 報告で返った、端末かチャットの回。費用と時間は、タブやチャットを閉じた後に `tco ai logs` で見る。`message` に `is still open is not known` とあれば、Obsidian が閉じたのかもしれないので、開いているとは伝えない |
| `log-unavailable` | 実行ログが残らなかった、またはまだ無い。費用は分からないと本人に伝える |
| `report-unreadable` | 報告を読めなかった。`message` のパスを本人に伝える |
| `not-in-ledger` | 実行台帳に無い回をログだけで待った。置き換わりは分からない。`--run` が合っているか確かめる |

- 待つ間、標準エラーに 15 秒ごとに 1 行の知らせが出ます。中身には頼りません。

### タスクを足すとき

```sh
tco add "議事録を書く" --time 15:00 --estimate 30 --json
tco add "レポート提出" --date tomorrow --json
```

名前やメモなど、オプションでない文が `-` で始まる時は、オプションを全部先に書き、`--` の後ろにその文を置きます（書かないと、文がオプションとして読まれます）。PowerShell の `tco` では、`--` を `'--'` と書きます。

```sh
tco add --json -- '-1日 締切の確認'
tco comment --json -- <taskId> '- 半分まで'
```

## 6. コマンド早見表

「書く」の列が ○ のコマンドは Vault（`tco init` は `~/.tcorc`）に書きます。`--dry-run` と `TCO_READONLY=1` が効くのは ○ のコマンドです。

| コマンド | 何をするか | 書く |
| --- | --- | --- |
| `tco doctor` | 使う Vault とその出どころ、プラグインのフォルダ、おかしな所（`checks`。`--skill-file <path>` で手引きの版も確認） | |
| `tco init <vaultPath>` | 使う Vault のパスを `~/.tcorc` に保存する | ○ |
| `tco today` | 今日の全体像（ゴール → プロジェクト別のタスク・実行中・予約 AI・昨日のやり残し） | |
| `tco list [date]` | その日のタスク（`--slot`、`--ai` / `--human`） | |
| `tco show <taskId>` | 1 つのタスクの全容（frontmatter・本文・親子タスク・その日の状態、`--date`。無ければ今日。`running` で、今日の日付のタイマーが無ければ、タイマーの日付） | |
| `tco context <taskId>` | タスクが何のためにあるか（ゴールの道筋・プロジェクトの指示とメモリ、`--format prompt`） | |
| `tco log [date]` | その日の実行記録とサマリー（`--month <YYYY-MM>` で月） | |
| `tco add <name>` | タスクを足す（`--date` `--time` `--estimate` `--project` `--goal` `--parent` `--remind` `--action-url` `--open-in` `--action-ai`、`--ai` `--host`、取り込み元の目印 `--source` `--source-id`） | ○ |
| `tco edit <taskId>` | 表示名・時刻・見積・プロジェクト・ゴール・親タスク（`--parent` `--no-parent`）・開始時アクション・本文・AI の設定を直す。ルーチンでは全部の日が変わる（4 章）（`--action-url` `--open-in` `--action-ai` `--no-action`、`--ai` `--no-ai` `--host` など） | ○ |
| `tco move <taskId>` | 別の日・時間帯へ動かす（`--date` `--slot` `--from`） | ○ |
| `tco delete <taskId>` | その日から外す（`--permanent` でノートごと） | ○ |
| `tco restore <taskId>` | その日の一時削除を戻す（`--date`） | ○ |
| `tco routinize <taskId>` | ルーチンにする（`--type` `--interval` `--weekday` など） | ○ |
| `tco remind <taskId>` | リマインダーを付ける・外す。ルーチンでは全部の日が変わる（4 章）（`--time` / `--clear`） | ○ |
| `tco duplicate <taskId>` | その日にもう 1 回やる複製を足す（`--date` `--time` `--slot`） | ○ |
| `tco start <taskId>` | 始める（`--date` `--instance` `--timer-only`） | ○ |
| `tco stop <taskId>` | 止める（`--comment` `--focus` `--energy`） | ○ |
| `tco comment <taskId> <text>` | 実行中のタスクにメモ（`--day <text>` で日のメモ） | ○ |
| `tco review <taskId>` | 終えた実行に感想と集中度・元気度 | ○ |
| `tco reset <taskId>` | その日の実行を取り消して未実行に戻す | ○ |
| `tco ai start <taskId>` | 起動中の Obsidian で AI タスクを今すぐ始める（`obsidian://taskchute`） | ○ |
| `tco ai stop [taskId]` | 実行中の AI タスクを止める（`--run <runId>` `--timer`） | ○ |
| `tco ai close [taskId]` | 終了した AI タスクのタブを閉じる（`--run <runId>` `--scope`） | ○ |
| `tco ai schedule <taskId>` | AI タスクを今日の時刻に予約する。ルーチンでは全部の日の時刻が変わる（4 章）（`--at <HH:mm>`） | ○ |
| `tco ai logs` | AI の実行ログ（`--task` `--date` `--month` `--limit`） | |
| `tco ask` | 人に選択肢付きの質問をする（`--question`、`--option` を2回以上、任意で `--recommend`） | ○ |
| `tco ai report [taskId]` | 作業した AI が、実行の結果と要約を 1 回だけ残す（`--run` `--outcome` `--summary` `--artifact`） | ○ |
| `tco ai wait <taskId>...` | AI の実行が終わるまで待ち、結果を返す（`--timeout` 必須、`--run` `--any`）。時間切れと置き換わりは exit 2 | |
| `tco ai link <aiTaskId>` | AI タスクを人間タスクに連動させる（`--to` `--match`） | ○ |
| `tco ai unlink <aiTaskId>` | その連動を外す | ○ |
| `tco goal list` | ゴールの一覧 | |
| `tco goal tree` | ゴールの親子の木 | |
| `tco goal show <goal>` | ゴール 1 つの目的・達成ライン・つながるタスク | |
| `tco goal add <name>` | ゴールノートを作る（`--parent` `--due` `--purpose` `--success-line`） | ○ |
| `tco goal edit <goal>` | ゴールの親・状態・期限・目的・達成ライン・並び順を直す（`--parent`/`--no-parent` `--status` `--due`/`--no-due` `--purpose` `--success-line` `--order`） | ○ |
| `tco goal log <goal> <text>` | ゴールの記録末尾に日付つきで 1 行追記する（`--task <taskId>` でタスクへリンク） | ○ |
| `tco goal talk <goal>` | ゴールの壁打ち・進める用 AI 依頼文を出す（`--mode`） | |
| `tco project list` | プロジェクトの一覧（`--status`） | |
| `tco project show <project>` | プロジェクト 1 つのゴール・タスク・AI への指示・メモリ | |
| `tco project add <name>` | プロジェクトのノートと AI の部屋を作る（`--status` `--goal`）。タスクは `tco edit <taskId> --project <linkValue>` でつなぐ | ○ |
| `tco project edit <project>` | プロジェクトの状態・ゴール・AI への指示を直す（`--status` `--goal`/`--no-goal` `--instructions`/`--instructions-file`） | ○ |
| `tco project talk <project>` | プロジェクトの壁打ち・進める用 AI 依頼文を出す（`--mode`） | |
| `tco skills list` | tco に同梱の手引きの一覧 | |
| `tco skills get <name>` | 手引きを 1 つ出す | |

## 7. 困ったら

- 各コマンドのオプションと意味は `tco <コマンド> --help`（例：`tco stop --help`）。
- ゴールのあるタスクを進める時は `tco skills get goals`。
- カレンダーの予定の取り込みは `tco skills get calendar`。
- コネクター（MCP）でつないだツールの項目を今日のタスクとして取り込む時は `tco skills get import`。
- 手引きの一覧は `tco skills list`。
- 失敗の `error` の文が分からない時は、打ったコマンドと `error` をそのまま本人に見せて聞きます。推測で別のコマンドを重ねて打ちません。
