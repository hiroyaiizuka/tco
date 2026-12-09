# 何を作るか

## ゴール（1 行）

AI エージェント（Claude Code・Codex・bot）が、Obsidian を開かずに CLI から TaskChute のタスクを読み・足し・動かし・消せるようにして、本人の一日の段取りを AI に任せられるようにする。

## 受入条件

<!-- 本人やエージェントが打って確かめられる形で書く。E2E のケース（e2e/）はここから作る。 -->

- 一時フォルダの見本 Vault に対して `tco list <日付> --json` を打つと、その日のタスクが JSON で返り、exit 0。
- `tco add "<名前>" --date <日付> --json` で足したタスクが、続く `tco list <日付> --json` に出る。
- `tco delete <taskId> --date <日付> --json` で消したタスクが、続く `tco list` から消える。
- 失敗（存在しない taskId など）は `{ "success": false, "error": ... }` を出して exit 1。
- `tco start <taskId>` の後の `tco list` でそのタスクが `running`、`tco stop <taskId>` の後で `done` と実績分になる。2 回目の `start` は `alreadyRunning: true`、2 回目の `stop` は exit 1。
- 実行中に `tco comment <taskId> <text>` で残したコメントが `tco list --json` のその行の `comments` に出る。走っていなければ exit 1。`tco comment --day <text>` は `dayComments` に出る。
- `tco stop --comment --focus --energy` と `tco review` で残した実行後コメントと集中度・元気度が、`tco list --json` の `executionComment`・`focusLevel`・`energyLevel` に出る。0〜5 の整数以外は exit 1。
- `tco show <taskId> --json` が、そのタスクの `frontmatter`・`body`・`routine`（ルーチンでなければ `null`）と、`--date`（既定は今日）の `tco list --json` の行（`instances`）を返す。start の後は `instances[0].state` が `running`、comment の後は `comments` に出る。その日に出ないなら `instances: []`・`shownOnDate: false`。無い taskId は exit 1。Vault にも `~/.tcorc` にも何も書かない。
- `tco stop` の後の `tco reset <taskId>` で、`tco list` のその行が `idle` に戻り、inbox に `op: "delete"` の 1 行が足される（`YYYY-MM-tasks.json` は作らない）。実行中なら `running-task.json` から外れる。未実行なら exit 0 で `was: "idle"`。同じ日に終えた実行が 2 つ以上なら `--instance` が無いと exit 1。その日に削除されたタスクは exit 1。
- `tco delete` の後の `tco restore <taskId>` で、`tco list` にそのタスクが戻る（ルーチンも）。2 回目は exit 0 で `restored` が 0。`--permanent` で消したタスクは exit 1。
- `tco log [date] --json` が、その日の実行記録（`executions`、開始時刻順）と日次サマリー（`summary`。プラグインが書いた物があれば `summarySource: "snapshot"`、無ければプラグインと同じ式で計算して `"computed"`）を返す。`stop --comment` の後は 1 件とコメントが出る。`tco log --month YYYY-MM --json` は各日の `summary` と `executionCount`、月の `total` を返す。記録の無い日は `executions: []` と 0 で exit 0、壊れた実行ログはファイル名を出して exit 1。Vault にも `~/.tcorc` にも何も書かない。
- `tco duplicate <taskId> --json` の後の `tco list --json` に、元の行のすぐ後ろに `isDuplicate: true` の行が 1 つ増える（`--time` ならその時刻、`--slot` ならその時間帯）。その複製は `tco start` / `stop` / `comment` の `--instance <instanceId>` で動かせ、running-task.json の記録と実行ログの instanceId は複製の物になる。`--instance` を付けなければ元（複製でない方）を選ぶ。その日に出ていないタスクは exit 1。
- `tco edit <taskId> --title --time --estimate --project --json` の後の `tco show --json` で `frontmatter.title`・`scheduledTime`・`estimatedMinutes`・`project` が新しい値になり、ほかの frontmatter のキーと順序はそのまま。`--body` / `--body-file`（`-` で stdin）の後は `body` だけが変わる。`--no-time` の後は `scheduledTime` が `null`。同じ項目の書く／消すを両方、または何も指定しないと exit 1。出力の `before` / `after` に `bodyLength`・`bodyHead`。
- `tco doctor --json` が、使う Vault の絶対パスとその出どころ（`--vault` / `TCO_VAULT_PATH` / `~/.tcorc`）、プラグインの版とフォルダ、deviceId と inbox、今月のログファイル、`checks`（`target_date`・`routine_start`・`routine_end` が `YYYY-MM-DDT…` の日時になっているノートの数を含む）を返す。Vault が無い・Obsidian の Vault でない・プラグインのフォルダが Vault の外を指す時だけ exit 1。何も書かない（deviceId も作らない）。
- 書くコマンドに `--dry-run` を付けると、Vault にも `~/.tcorc` にも何も書かず、成功の出力に `dryRun: true` と `plannedWrites`（`{ op, path, bytes? }`）が足されて exit 0。続く `tco list` に変化が無い。
- `TCO_READONLY=1` では、書くコマンドが `{ success: false, error: "TCO_READONLY is set; refusing to write", plannedWrites }` で exit 1（書く物が無ければいつもどおり）。`--dry-run` と両方なら `--dry-run` の出力。読むだけのコマンドはどちらでもいつもどおり。
- tco が書いた Vault を TaskChute プラグインが開いても、壊れずに同じ内容で表示される（保存形式の正本はプラグインのコード）。
- 既存のコマンド名・オプション・`--json` のフィールドは、版を上げても変わらない（足すのは可）。
- `tco add "<名前>" --ai --host codex --args '--model "o 3"' --prompt-file <file>` が、プラグインの「タスクを追加」の AI モードと同じ形のノートを作る（AI の部分はプラグインの `createTaskFile` の出力とバイト単位で同じ）。プラグインの `readAiTaskConfig`・`extractPromptSection` で読み戻すと host・args・cwd・プロンプトが入力どおり。`--json` に `isAiTask: true` と `ai: { host, args, cwd, recipe, promptLength }`。続く `tco list --json` の行が `isAiTask: true`、`tco start` は exit 1。`--ai` 無しで AI のオプションを付けると exit 1 で何も書かない。
- `ai_task: true`（厳密に boolean）のノートに `tco start` を打つと、何も書かずに exit 1 で `reason: "ai-task"`・`isAiTask: true` を返す。`--timer-only` を付ければいつもどおり計測が始まり、`timerOnly: true` と `warning` が付く。`tco stop` はいつもどおり止め、`warning` を付ける。`tco list --json` の各行と `tco show --json` に `isAiTask`。`"true"`（文字列）や `1` は人間タスクで、出力は変わらない。
- AI タスクの `tco show --json` に `ai: { host, args, cwd, recipe, prompt, promptMarkers, linked }`（プラグインの `readAiTaskConfig`・`extractPromptSection`・`readObsidianTaskLinkConfig` と同じ読み方）と `lastAiRun`（`TaskChute/AI/Logs` の実行ログのうち、このノートの最新 1 件。無ければ `null`）。人間タスクは両方 `null`。`tco list --ai` は AI タスクだけ、`--human` はそれ以外だけ（プラグインのボード表示 ai / human と同じ）、両方は exit 1。AI の行に `aiHost`。`tco doctor` の checks に `ai-setting` `ai-logs` `ai-tasks` `ai-prompt-markers` `ai-host`。どれも何も書かない。
- `tco ai schedule <taskId> --at <HH:mm> --json` が、AI タスクのノートの `scheduled_time` を `--at`（省けば今の時刻、秒は切り捨て）に、ルーチンでなければ `target_date` を今日にする。ほかの行は文字どおり残し、日次状態・`running-task.json`・inbox・AI のログには書かない。続く `tco show --json` の `scheduledTime` と `targetDate` が新しい値。同じ時刻で 2 回目は `changed: false` で何も書かない。ルーチンは `--at` が必須で、書いた時は `warning` が付く。人間タスク・`obsidian_sync` で連動しているノート・今日に running か done の行があるタスク・今日が due でないルーチン・`--at` の無いルーチン・今日の一覧から消したタスクは exit 1 で何も書かない。
- `tco add` → `tco edit --ai --prompt <text>` → `tco edit --json` の `ai` が `{ host, args, cwd, recipe, promptLength }`、`tco show --json` の `ai` の host・args・prompt が渡したとおり → `tco edit --prompt-file -` でプロンプトが変わる → `tco edit --no-ai` → `show` の `ai` が `null` で本文（Prompt 節）は残る。プラグインの `readAiTaskConfig`・`extractPromptSection` で読み戻すと、edit で渡した host・args・cwd・プロンプトのとおり。人間タスクに `--host` などを `--ai` 無しで付ける、`--ai` と `--no-ai` を両方、`--no-ai` と AI のオプションを両方、マーカーが壊れたノートの `--prompt`、計測中のタスクの型を変える、はどれも exit 1 で何も書かない。
- `TaskChute/AI/Logs/YYYY-MM/` に実行ログを置いた後の `tco ai logs --json` が、その月（既定は今月、`--month YYYY-MM`、`--date` ならその日の月）のログを `started_at` の新しい順に `runs`（`logPath`・`taskPath`・`taskName`・`taskId`・`host`・`status`・`mode`・`startedAt`・`endedAt`・`durationSec`・`exitCode`・`costUsd`・`numTurns`・`error`・`recipePath`）で返し、`count`（返した件数）と `total`（絞った全件の `runs`・`succeeded`・`failed`・`stopped`・`interrupted`・`costUsd`・`durationSec`）を付ける。`--date` はその日（現地時刻）に始まった物だけ、`--task <taskId>` はそのノートの物だけ、`--limit`（既定 50）で件数を切る。frontmatter が壊れたログは飛ばして stderr に 1 行、フォルダが無ければ `runs: []`、どちらも exit 0。`--date` と `--month` を両方は exit 1。何も書かない（AI のログにも Vault にも `~/.tcorc` にも）。
- `tco ai link <aiTaskId> --to "<人間タスクの表示名>" [--match exact|contains] --json` が、AI タスクのノートの frontmatter に `obsidian_sync: { enabled: true, taskTitle: <--to を trim>, matchType: <--match、既定 exact> }` を入れ子の 4 行で書く（あれば置き換え）。ほかの行は文字どおり残す。続く `tco show --json` の `ai.linked` が同じ値。`--json` は `{ success, action: "ai-link", taskId, linked, matchedHumanTasks: [{ taskId, title }], changed, warning? }`。合う人間タスクが 0 件・2 件以上の時、対象が有効な AI ルーチンでない時、有効な AI ルーチンが `scheduled_time` を持つ時（自動実行から外れる）、別の連動を置き換えた時、同じ人間タスクに別の有効な AI ルーチンが既に連動している時は `warning`（書くことは書く）。同じ値で 2 回目は `changed: false` で何も書かない。人間タスク・空の `--to`・`exact` / `contains` 以外の `--match` は exit 1 で何も書かない。`tco ai unlink <aiTaskId>` は `obsidian_sync` の行（入れ子ごと）を外し、`linked: null`。外した連動が有効で、ノートに自動実行の時刻（`scheduled_time || 開始時刻` の有効な HH:mm）があれば、自動実行に戻る `warning`。無ければ `changed: false` で何も書かない。
- フォルダ名の単数・複数（`Task`/`Tasks`・`Log`/`Logs`・`Review`/`Reviews`・`Project`/`Projects`・`Goal`/`Goals`）はプラグインの `decideFolderName`（LEV-458）と同じ規則で決める：`data.json` の `folderNames`（覚えた方が空でもう片方に中身があるときはもう片方）→ 中身があるか単数形が空の複数形 → 単数形 → どちらも無ければ複数形。1 回のコマンドで 1 回だけ決めて読み書きと `--dry-run` の `plannedWrites`・`tco doctor` で同じパスを使い、`data.json` に `folderNames` は書かない。プロジェクトは `projectsFolder` 優先（無ければ `project` の決め方）、ゴールは `goalsFolder` のみ（無ければなし）。
- `tco goal list --json` / `tco goal tree --json`：`goalsFolder` 配下（サブフォルダ含む）のゴールノートをプラグインの `compareGoals`（`order` がある方が先・昇順、無いものは表示名の `localeCompare(..., 'ja')`）と同じ順で返し、各件に `path`・`name`（`goalTitlePrefix` を外した表示名、空になるなら元の名前）・`parent`（`{ path, name } | null`）・`status`（`todo` / `in-progress` / `done`、`completed` は `done`）・`due`（`YYYY-MM-DD` または `null`、存在しない日付 2/31 等は `null`）・`order`・`projectCount`（プロジェクトの `goal` がこのゴールの数、`taskchute_kind: project-instructions` は除く）・`taskCount`（効くゴール＝タスク自身の `goal`、無ければプロジェクトの `goal` がこのゴールの数）を付ける。`goal tree` は各要素に `children` を持つツリー（人向けは字下げの木）。`goalFeatureEnabled` がオフなら空の一覧と `goalFeature: "off"` で exit 0、オンでも `goalsFolder` が空なら空の一覧と `warnings`。親が見つからない・フォルダ外・自己参照・循環は根に置き `warnings` に出す。`tco doctor` の `checks` に `goals` を出す。読むだけ（Vault にも `~/.tcorc` にも書かない）。
- `tco goal show <ゴール> --json`：`{ success, goal: { path, name, parent, status, due, order }, purpose, successLine, body, ancestors, children, projects, tasks, warnings }` を返す。`goal` は `goal list` の 1 件から `projectCount`・`taskCount` を除いた形。`body` は frontmatter の後の本文全体、`purpose` / `successLine` は見出し `目的` / `purpose` と `達成ライン` / `success line`（大文字小文字は問わない）の節で、プラグインの `extractSection` と同じく見出しの深さを問わず、同じか浅い見出しの手前まで（無ければ `""`）。`ancestors` は `[{ path, name }]` を根から直近の親の順に並べる（`goal tree` と同じ親子で辿り、循環で切れた所で止まる）。`children` は直下の子のゴールを `compareGoals` 順に `goal` と同じ形で。`projects` は `goal` がこのゴールのプロジェクト（`project-instructions` は除く）を `[{ path, name, status }]`（`name` は `title`、無ければノート名から `projectTitlePrefix` を外したもの、`status` は書かれたまま、無ければ `todo`）で `goal_order` → 名前の順に。`tasks` は効くゴールがこのゴールのタスク（`pickEffectiveGoal` と同じ規則）を `[{ taskId, path, name, source, projectPath }]` で、`source: "task"`（タスク自身の `goal`）を先、`source: "project"`（プロジェクトから受け継ぐ）を後にし、それぞれ `goal_order` → 名前の順に（`taskId` は frontmatter の `taskId`、`name` は `title`、無ければノート名、`projectPath` はタスクのプロジェクトのノート）。`warnings` はこのゴールと上のゴールの分だけ。`<ゴール>` は Vault からのパス・ノート名（どちらも `.md` は省略可）・表示名のどれでもよく（書いたとおりで一致が無い時だけ大文字小文字を区別せずに探し直す）、2 件以上一致したら exit 1 で `candidates: [{ path, name }]` を出し、無ければ exit 1。ゴール機能がオフなら exit 1 でオフだと伝える。読むだけ。
- `tco project list --json`：プロジェクトのフォルダ（`projectsFolder`、無ければ `TaskChute/Projects`／古い Vault は `Project`）の `.md`（サブフォルダ含む、`taskchute_kind: project-instructions` は除く）を表示名の順で返し、各件に `path`・`name`（`title`、無ければノート名。どちらも頭の `projectTitlePrefix` を外す）・`status`（書いてあるとおり、無ければ `todo`）・`goal`（`goalsFolder` の中に解けるときだけ `{ path, name }`、ゴール機能がオフなら `null`）・`hasInstructions`・`taskCount`（`project_path`、無ければ `project` のリンクがこのプロジェクトに解けるタスクの数）・`linkValue`（タスクの `project` に書く値。`[[<ノート名>]]`、同じノート名がほかにあれば `[[<パス>]]`）を付ける。`--status <値>` で完全一致に絞る。フォルダが無ければ空の一覧と `warnings` で exit 0。
- `tco project show <プロジェクト> --json`：`project`（一覧の 1 件＋`frontmatter`）・`body`・`goal`・`ancestors`（`goal` の上のゴールを根から順に）・`tasks`（`{ taskId, path, name }`、`goal_order` → 表示名の順）・`instructions`（`ai_instructions` のリンク先の `{ path, body }`。本文は frontmatter を外して trim。リンク無し・本文が空なら `null`）・`warnings` を返す。`<プロジェクト>` は `goal show` と同じく Vault からのパス・ノート名（どちらも `.md` は省略可）・表示名のどれでもよく（書いたとおりで一致が無い時だけ大文字小文字を区別せずに探し直す）、2 件以上合えば exit 1 で `candidates`、無ければ exit 1。`ai_instructions` のリンク先が無ければ `instructions: null` と `warnings` の `instructions-not-found` で exit 0。読むだけ。
- `tco project add "<名前>" [--status todo|in-progress|done] [--goal <ゴール>] --json`：プラグインのプロジェクトボードの「新しいプロジェクト」（`ProjectBoardService.createProject`、`--goal` はその後の `saveProjectGoal`）と同じノートを、`tco project list` と同じプロジェクトのフォルダに 1 つ作る。ノート名は、名前の前後の空白を除き、頭に `projectTitlePrefix`（既定 `Project - `）が無ければ足して `sanitizeFileTitle` を通したもの（空なら `project`）。同じ名前のノートがあれば `<名前> 1`・`<名前> 2`…で、あるノートは上書きしない。中身は `projectTemplatePath` のノートがあればその写し、無ければ `status` と `start` だけの frontmatter。どちらも Obsidian の `processFrontMatter` と同じ書き方で `title`・`priority`・`order`・`completed`・`created`・`updated` を消し、`status`（既定 `todo`）と `start`（今日）を書く。テンプレートが Vault に無ければテンプレート無しで作り、`warnings` に `template-not-found`。`--goal` は `tco goal show` と同じ探し方で 1 つに決まるゴールだけを、`setNoteGoal` と同じ `goal: "[[<linktext>]]"` で最後に足す（`goal_order` は書かない）。出力は `{ success, action: "project-add", project, template, warnings }` で、`project` は作った後の Vault から読んだ `tco project list` の 1 件と同じ形（`linkValue` 込み）、`template` は使ったテンプレートのパスか `null`。空の名前・`--status` の値違い・`--goal` が無い／2 つ以上（`candidates`）／ゴール機能オフ・プロジェクトのフォルダが Vault の外・テンプレートの frontmatter が YAML として読めない・テンプレートが指示のノート（`taskchute_kind: project-instructions`）を作る時は exit 1 で、何も書かない。名前に `#` があるとリンクで指せないので、`warnings` に `project-link-unresolvable`。`--dry-run` は `dryRun: true` と `plannedWrites`（フォルダが無ければ `mkdir`、ノートの `create`）、`TCO_READONLY=1` は exit 1 と `plannedWrites`。AI の部屋（`ai_instructions`）は作らない。作ったノートはテンプレートの有無どちらでもプラグインのボードが作るノートとバイト単位で同じで、プラグインのボードとゴールの木に出る（plugin-e2e）。`project.linkValue` を `tco edit <taskId> --project` に渡すと（`[[<ノート名>]]` でも `[[<パス>]]` でも）そのタスクがつながり、`tco project show` の `tasks` に出て、タスクに自身の `goal` が無ければ `tco context --json` の `goal.source` が `project` になる。つないだ AI タスクの、プラグインの最初の依頼文の頭に、プロジェクトのゴールの道筋が入る（plugin-e2e）。
- `tco add "<名前>" --goal <ゴール>` / `tco edit <taskId> --goal <ゴール>`：タスクのノートの frontmatter に、プラグインの `setNoteGoal` と同じ形で `goal: "[[<linktext>]]"` を書く（add は frontmatter の最後、edit はある行をその場で、無ければ最後に足す）。linktext はプラグインの `fileToLinktext(goal, task.path, true)` と同じ：Vault の中の `.md`（新しいタスク自身も数える）でそのノート名（大文字小文字は問わない）が 1 つなら名前だけ、2 つ以上なら Vault からのパスから `.md` を外したもの。`<ゴール>` は `tco goal show` と同じ探し方（パス・ノート名・表示名）で、無ければ exit 1、2 つ以上に合えば exit 1 と `candidates`、ゴール機能がオフなら exit 1（`--no-goal` も）。どれも何も書かない。書いたリンクがそのゴールに解けない名前（`#` `|` `^` `[` `]` を含む）も exit 1。`tco edit <taskId> --no-goal` はタスク自身の `goal` の行だけを消す（無ければ何もしない）。ほかの行はバイト単位でそのまま（`editKeys`）。タスク自身の `goal` がもうそのゴールに解けるなら書き方が違っても書かず（`changed: []`）、同じ値の 2 回目も何も書かない。タスクのプロジェクト（`project_path` / `project`）に別のゴールがあれば、書いた上で `warnings` に `{ code: "project-goal-not-inherited", path: <プロジェクトのノート>, message }` を出す。add でプロジェクトのゴールが `--goal` と同じなら、プラグインの「タスクを追加」（`linkGoalAndProject`）と同じく `goal` は書かずプロジェクトに任せる（タスクは受け継ぐ）。edit はプラグインのゴールの選択と同じくいつも書く。`--json` は `--goal` / `--no-goal` を付けた時だけ `goal: { path, name } | null`（`--goal` のゴール、`--no-goal` は `null`）と `warnings` を足す。edit の `before` / `after` には `goal`（書かれたままの値）がいつも入り、`changed` に `goal`。`--dry-run` と `TCO_READONLY=1` に従う。書いた後、プラグインのゴールの木のそのゴールの下にタスクが出る（plugin-e2e）。
- `tco context <taskId> --json`：`{ success, task: { taskId, path, name, targetDate, isAiTask }, project: { path, name, status } | null, goal: { path, name, source } | null, goalPath: [{ name, purpose, successLine, notePath }], instructions: { path, body } | null, recipe: { path } | null, warnings }` を返す。`task.name` は `title`、無ければノート名。`targetDate` は `target_date`（無ければ `null`）。`goal` は効くゴール（タスク自身の `goal`、無ければプロジェクトの `goal`。`source` は `task` / `project`）。`goalPath` は効くゴールから親へ最大 3 段を上から順に並べる（`parent_goal` は書かれたとおりに辿り、同じゴールに戻れば止まる。プラグインの `collectGoalChain`）。`name` は `goal list` と同じ名前、`purpose`・`successLine` は `extractSection` の値のまま縮めず、`notePath` は Vault からのパス。`project` はタスクの `project_path`、無ければ `project` のリンク先。`instructions` は `project show` と同じ読み方。`recipe` は AI タスクの `recipe` のノートのパス。ゴール機能オフ・ゴールもプロジェクトも無いタスクも exit 0（無い項目は `null` / `[]`）、無い taskId は exit 1。`--format prompt` は、プラグインが AI タスクの最初の依頼文の頭に付ける「ゴールの道筋」と「Project instructions」（`buildGoalPathBlock`・`buildProjectInstructionsBlock` を `\n\n---\n\n` でつないだ物）だけを出す。日本語で、ノートは Vault のフォルダからの絶対パス、ゴール名はプラグインの `goalName` と同じくノート名（Obsidian の一覧の綴りのまま、NFC にしない）から接頭辞を外した物、プロジェクト名はノート名から `projectTitlePrefix` を外した物。プラグインの `AiTaskManager.prepareRun` の依頼文の頭と 1 文字ずつ同じ（プラグインが道筋の後に足す、進み具合を書かせる 1 行は除く。この 1 行はレシピの機能がオフかタスクに `recipe` が無い時にプラグインが足し、3000 字に数えるので、tco も数えてから外す）。どちらも無ければ空の行を出し、stderr に 1 行で exit 0。`warnings` があれば、stderr の 1 行でその数と、`--format` を外すと見られることを伝える（stdout は文面だけ）。`--json` と一緒、`prompt` 以外の `--format` は exit 1。読むだけ（`--dry-run`・`TCO_READONLY` でも同じ）。
- `tco skills list --json` が `{ success: true, skills: [{ name, description }] }`（`tco` → `goals` の順、`description` は手引きの `# ` 見出しのすぐ下の 1 行）を返す。`tco skills get <名前>` は手引きの本文をそのまま stdout に出し（1 行目は `<!-- tco-skill <名前> <版> -->`）、`--json` は `{ success: true, name, version, description, body }`（`version` は tco の版、`body` は `--json` 無しの出力と同じ）。無い名前は exit 1 で `{ success: false, error: "unknown skill: <名前>", skills: [名前の一覧] }`。Vault を解決しない（`--vault`・`TCO_VAULT_PATH`・`~/.tcorc` が無くても動く）。何も書かず、`--dry-run`・`TCO_READONLY` でも同じ。手引きはビルドで `dist/tco.js` に入り、`dist/tco.js` だけを別のフォルダへ写しても動く。手引きのコードの中の `tco …` のコマンドとオプションは、全部その版の tco にある。
- 配る形（LEV-480）：`npm pack` の tgz（`@hiroyaiizuka/tco`）の中身は `dist/tco.js`・`README.md`・`LICENSE`・`package.json` だけ。空のフォルダを `HOME` と prefix にして `npm install -g <tgz>` すると、依存を 1 つも引かずに（ネットワーク無しで）入り、入った `tco` で `--help`・`--version`（`package.json` の版）・`init <Vault>`（`~/.tcorc` を書く）・`doctor`（その Vault を `~/.tcorc` から見つける）・`skills get tco` が動く。`tco init` の人向けの出力に、次に打つ `tco doctor` と公式ページ（https://obsidian.levers.co.jp/ja/taskchute-for-obsidian）の 2 行が足される。`--json` は `{ success, vaultPath }` のまま。README は、何ができるか → インストール → Vault の指定（`tco init`）→ `tco doctor` → 最初の操作（`tco list` と Claude Code のスキル）→ ゴール機能の前提 → コマンド早見表 → docs へのリンク、の短い入口。コマンドの使い方と出力例は `docs/commands.md`・`docs/commands-ai-goals.md`、ソースから入れる手順は `docs/development.md` にあり、README からは GitHub の絶対 URL で張る（npm のパッケージのページでも切れない）。

## 今のコマンド

| コマンド | 何をするか |
| --- | --- |
| `tco init` | 使う Vault のパスを `~/.tcorc` に保存する |
| `tco list [date]` | その日のタスク（ルーチン込み）を時間帯と順番つきで出す（`--slot`、`--ai` / `--human`） |
| `tco show <taskId>` | 1 つのタスクの全容（frontmatter・本文・ルーチン規則・その日の状態とコメント、AI タスクなら AI の設定と最新の実行）を出す（`--date`）。読むだけ |
| `tco log [date]` | その日の実行記録と日次サマリーを出す。`--month <YYYY-MM>` なら各日のサマリーと月の合計。読むだけ |
| `tco add <name>` | タスクノートを作る（`--date` `--time` `--estimate` `--project` `--goal` `--remind`）。`--ai` で AI タスク（`--host` `--prompt` `--prompt-file` `--args` `--cwd` `--recipe`。下の「AI タスク」） |
| `tco edit <taskId>` | タスクの表示名・予定時刻・見積・プロジェクト・ゴール・本文を直す（`--title` `--time`/`--no-time` `--estimate`/`--no-estimate` `--project`/`--no-project` `--goal`/`--no-goal` `--body`/`--body-file`）。表示名は frontmatter の title。ファイル名は変わらない（改名は後回し）。AI タスクの設定も直す（`--ai`/`--no-ai` `--host` `--args` `--cwd` `--prompt`/`--prompt-file`。下の「AI タスク」） |
| `tco move <taskId>` | 別の日・別の時間帯へ動かす（`--date` `--slot` `--from`） |
| `tco delete <taskId>` | その日から外す。`--permanent` でノートごと消す |
| `tco routinize <taskId>` | タスクをルーチンにする |
| `tco remind <taskId>` | リマインダーの時刻を付ける・外す |
| `tco duplicate <taskId>` | その日にタスクのインスタンスをもう 1 つ作る（`--date` `--time` `--slot`）。プラグインの「Duplicate selected task」と同じく、日次状態の `duplicatedInstances` に 1 件と並び順を足す |
| `tco start <taskId>` | タスクを始める（`--date` `--instance` `--timer-only`）。`running-task.json` に記録を足し、プラグインの画面にも実行中で出る。AI タスクは `--timer-only` が無いと何も書かずに exit 1（下の「AI タスク」） |
| `tco stop <taskId>` | 実行中のタスクを止める（`--date` `--instance` `--comment` `--focus` `--energy`）。実績を自分の inbox に 1 行足し、プラグインが実行ログに取り込む。AI タスクなら「AI の実行は止まっていない」の `warning` を足す |
| `tco comment <taskId> <text>` | 実行中のタスクにコメントを残す（`--date` `--instance`）。`--day <text>` ならその日のコメント |
| `tco review <taskId>` | 終えた実行にコメントと集中度・元気度を残す（`--date` `--instance` `--comment` `--focus` `--energy`） |
| `tco reset <taskId>` | その日の実行を取り消して未実行（idle）に戻す（`--date` `--instance`）。実行中は `running-task.json` から外し、終えた実行は自分の inbox に delete を 1 行足す |
| `tco restore <taskId>` | その日の一時削除を戻す（`--date`）。日次状態の削除・非表示の記録に `restoredAt` を立てる。完全削除は戻さない |
| `tco ai schedule <taskId>` | AI タスクを今日の `--at <HH:mm>`（省けば今）に予約し、プラグインの自動実行に走らせる。書くのはノートの `scheduled_time` と（ルーチンでなければ）`target_date` だけ。tco は起動しない（下の「AI タスク」） |
| `tco ai logs` | プラグインが書いた AI の実行ログを新しい順に一覧し、合計（件数・status 別・コスト・時間）を出す（`--task` `--date` / `--month` `--limit`）。読むだけ（下の「AI タスク」） |
| `tco ai link <aiTaskId>` | AI タスクを人間タスクに連動させる（`--to <表示名>` `--match exact\|contains`）。書くのはノートの `obsidian_sync` だけ。連動した AI ルーチンは、表示名の合う人間タスクが始まった時にプラグインが起動する（下の「AI タスク」） |
| `tco ai unlink <aiTaskId>` | AI タスクの連動（`obsidian_sync`）を外す。無ければ何もしない |
| `tco goal list` | ゴールノートの一覧（親・状態・期限・並び・プロジェクト数・効くゴールのタスク数）を出す。読むだけ |
| `tco goal tree` | ゴールを親子（`parent_goal`）と `order` で組んだ木として出す（人向けは字下げの木）。読むだけ |
| `tco goal show <ゴール>` | ゴール 1 つの状態・期限・並び・親・本文・目的・達成ライン・上のゴールの道筋・子のゴール・つながるプロジェクト・効くゴールがこのゴールのタスクを出す。`<ゴール>` は Vault からのパス・ノート名・表示名。読むだけ |
| `tco project list` | プロジェクトのノートの一覧（状態・ゴール・AI への指示の有無・つながるタスク数・タスクの `project` に書く値）を出す（`--status`）。読むだけ |
| `tco project show <プロジェクト>` | 1 つのプロジェクトの全容（frontmatter・本文・ゴールと上の道筋・つながるタスク・AI への指示の本文）を出す。パス・ノート名・表示名のどれでも指せる。読むだけ |
| `tco project add <名前>` | プロジェクトのノートを、プラグインのボードの「新しいプロジェクト」と同じ形で作る（`--status` `--goal`）。設定のテンプレートを使う。タスクは出力の `project.linkValue` を `tco edit <taskId> --project` に渡してつなぐ |
| `tco context <taskId>` | タスク 1 つが何のためにあるか（効くゴールと上の道筋・プロジェクト・AI への指示・レシピ）を 1 回で出す。`--format prompt` は、プラグインが AI タスクの最初の依頼文の頭に付けるのと同じ文面だけを出す。読むだけ |
| `tco doctor` | 使う Vault とその出どころ、プラグインのフォルダ、deviceId と inbox、今月のログファイルを出し、おかしな所を `checks` に出す。読むだけ |
| `tco skills list` | tco に同梱の AI 向けの手引き（`tco`・`goals`）の名前と 1 行の説明を出す。Vault を使わない。読むだけ |
| `tco skills get <name>` | 手引きの本文（Markdown）をそのまま出す。1 行目は版の目印 `<!-- tco-skill <名前> <版> -->`。Vault を使わない。読むだけ |

全コマンドのグローバルオプション `--dry-run` は、書くコマンドを読みまで行って書く直前で止め、書く予定（`plannedWrites`）を返す。環境変数 `TCO_READONLY=1` は、書くコマンドを exit 1 で止める。読むだけのコマンドはどちらも無視する。

`tco list` は各行に `state`（`idle`・`running`・`done`）と `startTime`・`stopTime`・`actualMinutes`・`durationSec`、`comments`・`executionComment`・`focusLevel`・`energyLevel`・`isDuplicate` を出し、最上位に `dayComments` を出す。

## AI タスク

プラグイン（Pro）の「AI タスク」は、frontmatter の `ai_task` が厳密に boolean の `true` のノート。▶ を押すと Obsidian の中の AI 実行ペインに Claude Code などが立ち上がる。判定はプラグインの `readAiTaskConfig` と同じにし、tco では `src/utils/aiTask.ts` の `isAiTask` 1 つに寄せる（start・stop・list・show・comment が使う）。

**方針 A（本人決定）**：tco はデータを書く・読むだけ。AI の実行はいつもプラグインがやる。tco はエージェントを起動しないし、実行を止めもしない。

**安全弁**：`tco start` / `tco stop` は人間タスクのつもりで作ったので、AI タスクにそのまま打つと次の 2 つが起きる。

1. `tco start` は計測だけを始める。プラグインは読み直す時に「run の無い AI の計測」を idle に戻す。さらにプラグインの自動実行は、その日のインスタンスが 1 つでも idle でないと「済み」と台帳に記録し、その日はもう起動しない。つまり計測だけの start は、その日の AI の自動実行を潰す。だから既定で拒否し、計測だけが欲しい時は `--timer-only` で明示させる。
2. `tco stop` は計測を止めるが、AI の run（ペインのターミナル）は止まらず、タブも残る。run を止める経路はプラグインの画面（■ かタブの ×）にしか無い。だから止めはするが `warning` で知らせる。拒否しないのは、Evergreens のメンテナー bot が「× → ■」の順で見回って計測を閉じており、そこで tco stop が失敗するとぶつかるため。

**作る（`tco add --ai`）**：プラグインの「タスクを追加」の AI モード（`TaskCreationService.createTaskFile`）と同じ順と書き方で書く。frontmatter は tco add のいつものキーの後に `ai_task: true`、`ai_task_host: <host>`、`ai_task_args:` の下に `  - "<JSON 文字列>"` を 1 行ずつ（無ければ書かない）、`ai_task_cwd: "<JSON 文字列>"`（前後の空白は落とす）、`recipe: "[[<パス>]]"`。本文は `# <名前>`、`## Prompt`、開始マーカー、プロンプトの各行（先頭 0〜3 スペースの後に `\` と `#` が続く行は `\` を 1 つ足す。プラグインの読み戻しが 1 つ外す）、終了マーカー。空白だけのプロンプトはマーカーだけ。`--args` はプラグインが文字列の `ai_task_args` を読む時と同じ規則で区切る。`--recipe` はプラグインと同じく `[[…]]`・`.md` 省略を受け、レシピのフォルダ（`TaskChute/Recipes`）の中の既存のノートだけ通す。Pro かどうかは tco は見ない（判定はプラグイン）。人向けの出力に「tco は起動しない。▶ か予定時刻の自動実行で動く」の 1 行を出す。

**読む（show・list・doctor）**：どれも読むだけで、AI のログにも Vault にも `~/.tcorc` にも書かない。ライセンス（Pro）は読まないし判定しない。

- `tco show` の `ai`：`host` は `ai_task_host` を前後の空白を落とし小文字にして `claude`/`codex`/`cursor` に当たればそれ、当たらなければ `claude`（プラグインと同じ）。`args` は配列ならそのまま（文字列でない物だけ落とす）、文字列ならシェル風に区切る。`cwd` は空白だけなら `null`。`recipe` は `[[…]]`・`.md` 省略を解いた Vault のパス。`prompt` は最初の `## Prompt` 節（次の H1/H2 まで）の、マーカーがあればその間、無ければ節全体の前後の空白を落とした物で、`#` の前の `\` を 1 つ外す（Obsidian の見出しキャッシュは使わず、プラグインの正規表現の経路と同じ）。`promptMarkers` はマーカーの間から読んだか。`linked` は `obsidian_sync` がプラグインの検証（`enabled` が boolean、`taskTitle` が空でない文字列、`matchType` が `exact`/`contains`）を通る時だけ、無効でも `enabled: false` で出す。
- `tco show` の `lastAiRun`：`TaskChute/AI/Logs/YYYY-MM/` を新しい月から読み、その月で見つかったら止める。月の読み方は `tco ai logs --task` と同じ（月のフォルダの直下で、ノートの名前から作られたファイル名の物だけ）。このノートの実行は、`task_path` があればそれがノートのパスと同じ物、無ければ `task_name` がノートの名前と同じ物。月の中では `started_at` が一番新しい物（同じならプラグインが後に書いたログ：同じ秒の 2 回目以降に付く連番 `…-2.md`・`…-3.md` の大きい物）。frontmatter が読めない・`started_at` が日時でないログは飛ばす。`mode` はプラグインが `terminal` の時だけ書くので、無ければ `headless`。空の文字列の値は `null`。
- `tco doctor` の AI の check：`ai-setting`（`data.json` の `aiTaskEnabled` が on / off / 未設定、`data.json` が読めなければ unknown。情報）、`ai-logs`（`TaskChute/AI/Logs` の有無、月のフォルダ数とノート数。ノートは `tco ai logs` と同じく月のフォルダの直下だけ数える）、`ai-tasks`（AI タスクの数、`obsidian_sync` で連動している数、連動していなくて予定時刻がある数＝プラグインの自動実行が拾いうる数）、`ai-prompt-markers`（開始マーカーの後に終了マーカーが無い、または開始マーカーの前にしか終了マーカーが無い AI ノートの数。プラグインの `AiTaskEditService` がプロンプトの書き換えを拒む形。0 でなければ ok: false）、`ai-host`（`ai_task_host` が無いか知らない値の AI ノートの数。プラグインは claude で動かす。情報）。`ai-tasks`・`ai-prompt-markers`・`ai-host` は `frontmatter-dates` と同じく、タスクのフォルダがあって読める時だけ出る。
- 既知の制限：プロンプト中の setext 見出し（下線形式）は Obsidian の見出しキャッシュで Prompt 節を終わらせる（プラグインと同じ制限）。
- 既知の差：`show` の `prompt` は見出しキャッシュを使わない正規表現の経路なので、手で書いたノートの `## Prompt` の中のコードフェンスに逃がしていない `#` 行があると、tco はそこで節を切るが、プラグインの ▶（見出しキャッシュの経路）は切らない。1〜3 スペース下げた `  ## Prompt` も、見出しキャッシュは見出しと読むが tco は読まない（`prompt: null`）。逆に、プロンプトの中の setext 見出し（上の制限）で見出しキャッシュが節を切っても、tco は切らない。本文の前の方のコードフェンスの中に `## Prompt` の行があると、tco はそちらを節とみなす（見出しキャッシュは飛ばす）。どれも、tco の `prompt` と ▶ で走るプロンプトが食い違いうる場合で、tco add とプラグインのモーダルが書く普通のノートでは起きない。tco add とプラグインのモーダルが書くノートは `#` 行を逃がすので、この差は出ない。

**直す（`tco edit`）**：プラグインの「AI タスクの設定を編集」と「タスクの種類を変更」（`AiTaskEditService`）と同じ規則で、AI のキーの行とマーカーの間だけを書き換える。ほかの行はバイト単位でそのまま（`utils/noteText.ts` の `editKeys`）。

- `--host` / `--args` / `--cwd`：そのキーの行だけを、`tco add --ai` と同じ書き方（args は 1 行ずつ JSON 引用、cwd は JSON 引用）で書き換える。無いキーは frontmatter の最後に足す。`--args ''` と `--cwd ''` はキーを外す。人間タスクには exit 1（`--ai` と一緒なら可）。
- `--prompt` / `--prompt-file`：プラグインの `updatePrompt` と同じ。マーカーがあればその間だけを置き換える。マーカーが無く `## Prompt` 見出しだけの手書きのノートは、見出しのすぐ下にマーカーで囲んだ新しいプロンプトを入れ、前からの文はその下に残す（プラグインの読み戻しはマーカーの間を優先する）。見出しも無ければ本文の最後に Prompt 節を足す。マーカーが片方だけ・終わりが先なら exit 1 で何も書かない（`AiTaskPromptMarkersError`）。終了マーカーが 2 つ以上あるノートも exit 1（編集は最初の、読みは最後の終了マーカーまでを使うので、置き換えても古い文が読まれる。`--body` で直してもらう）。マーカーが `## Prompt` 節（見出しから次の H1/H2 まで）の外にあれば exit 1（プラグインの読みが見ない所を置き換えると、空のプロンプトでは見出しごと消えうる）。書いた後にプラグインの `extractPromptSection` で読み戻し、渡したプロンプトにならなければ（マーカーが Prompt 節の外にある時など）書かずに exit 1。プロンプトにマーカーと同じ行があっても exit 1（プラグインの編集は最初の終了マーカーまで、読みは最後の終了マーカーまでを使うので、次の編集で古い文が残る。`tco add --ai` はプラグインの追加と同じくそのまま書く）。`#` で始まる行のエスケープと、空白だけのプロンプトはマーカーだけ、は `tco add --ai` と同じ。
- `--ai`：人間タスクに `ai_task: true` と `ai_task_host`（`--host`、無ければ `claude`）を足す。本文に Prompt 見出しもマーカーも無ければ、本文の最後に `## Prompt`・空行・開始マーカー・（`--prompt` の中身）・終了マーカーを足す。プラグインの「種類を変更」は `save` → `updatePrompt` で同じく末尾に足す（違いは、tco は終了マーカーの後に改行を 1 つ付けることだけ。プラグインは付けない）。`tco add` で作った本文（`# 名前` だけ）なら H1 の直後と同じ位置で、`tco add --ai` の本文とバイト単位で同じになる。前に AI だった頃の Prompt 節が残っていれば本文は触らない。すでに AI タスクなら何もしない。
- `--no-ai`：`ai_task`・`ai_task_host`・`ai_task_args`・`ai_task_cwd`・`obsidian_sync` の行だけを外す（`convertToHuman` の `AI_ONLY_KEYS`）。本文（Prompt 節も）・`scheduled_time`・ルーチン・`recipe` は残す。すでに人間タスクなら何もしない。
- 計測中のタスクの種類は変えない（`--ai` で人間→AI、`--no-ai` で AI→人間。exit 1）。プラグインの「種類を変更」も実行中は断る（計測と AI の run が一緒に動くため）。プロンプトや host を直すだけなら計測中でも書く（プラグインの「AI タスクの設定を編集」も実行中を断らない）。
- 既知の制限（プラグインの編集と同じ）：Prompt 見出しは列 0 の `## Prompt` だけを見る。1〜3 スペース下げた見出しやコードフェンスの中の見出しは見ないので、`--prompt` は本文の最後に新しい Prompt 節を足す。プラグインの ▶（見出しキャッシュの経路）は前の見出しを読みうる。プロンプトの中の setext 見出しも上の「読む」の制限と同じ。
- プラグインは人間→AI の変更の時、その日の自動実行を飛ばす印を付ける（`skipAmbientRunToday`）。その台帳は Obsidian の端末ごとの localStorage にあり、tco は Vault の外に書かないので付けられない。そこで `--ai` で AI にしたノートに `scheduled_time`（プラグインと同じく正規化して読める物）があり、今日の盤面に出ていて、その日の行がどれも idle の時は（どれかが実行中・終了ならプラグインはその日を済みとして動かさない）、出力に `warning`（`tco start --timer-only` と同じ名前の文字列。人向けは `Warning:` の 1 行）を足す。時刻が今以前なら「Obsidian が開いて Pro が有効なら 60 秒以内に AI の実行が始まりうる」（プラグインの `AiTaskAmbientScheduler` は 60 秒ごとに見て、時刻が今以前の物を拾う）、今より後なら「その時刻に始まる」と、避け方（`--no-time` か `--time HH:mm`）を 1 文ずつ。
- `--json` は edit のいつもの形に `ai: { host, args, cwd, recipe, promptLength } | null`（直した後。人間タスクなら `null`）を足し、`before` / `after` に `promptLength`、`changed` に AI のキー名を足す（プロンプトや Prompt 節を書いた時は本文が変わるので、いつもどおり `body`）。`ai` の host・args・cwd・recipe とプロンプトは `utils/aiTaskRead.ts` の `readAiTaskView`（show と同じ読み方）から作る。

**予約する（`tco ai schedule`）**：tco は起動しない。起動はプラグインの自動実行。`tco ai schedule <taskId> [--at <HH:mm>]` は、ノートの `scheduled_time`（と、ルーチンでなければ `target_date` を今日）を行単位で書くだけで、自動実行がそれを拾う（プラグインは frontmatter を metadataCache で読み、60 秒ごとと、フォーカス・表示の復帰の時に候補を探し直す）。日付のオプションは無く、明日の予約は作らない。非ルーチンは `target_date` を今日にするので、別の日（未来も）に置いたタスクは今日へ移る。ルーチンは `scheduled_time` を 1 つしか持たない（プラグインの候補探しも frontmatter しか見ない）ので、書き換えた時刻は以後の実行日すべてに効く。だからルーチンには `--at` を必須にし（無ければ exit 1 で何も書かない。「今」の分が毎日の時刻になるのを防ぐ）、書いた時は `--json` の `warning` と人向けの `Warning:` で知らせる。ルーチンを今日だけ動かす道は、プラグインの入口（LEV-459）が入るまで無い。走る条件はプラグインが持つ：Obsidian が開いている、Pro が有効、1 日 1 回（台帳は Obsidian の localStorage にあり tco は読めない。その日に一度走った・「済み」になったタスクは、reset して予約し直してもその日はもう走らない）、`obsidian_sync` で連動しているノートは不可（連動先の人間タスクが始まった時に走るので、自動実行の候補から外れる）。拒否するのは、自動実行がその日に起動しない場合だけ：人間タスク、連動、今日に running か done の行がある（自動実行は「済み」にして起動しない）、今日が due でないルーチン（無効のルーチンも）、`--at` の無いルーチン、今日の一覧から消した・隠した（自動実行は「済み」にする。一時削除なら `tco restore` で戻してから）。非ルーチンの `target_date` を書き換えても、元の日に日次状態の記録は要らない（`TaskMutationService.moveToDate` も非ルーチンには元の日の tombstone を置かない。一覧に出る日は `target_date` で決まる）。**注意**：Evergreens のメンテナー bot の見回り（× → ■）の直前の時刻に予約しない。走り出したばかりの終わっていないタブを、終わったと見誤って閉じる恐れがある。

**実行ログを見る（`tco ai logs`）**：読むだけで、何も書かない（deviceId も作らない）。プラグインは 1 回の実行ごとに `TaskChute/AI/Logs/YYYY-MM/YYYYMMDD-HHmmss-<名前>.md` を書く（月と時刻は `started_at` の現地時刻。`AiTaskLogWriter`）。tco は 1 つの月のフォルダの直下の `*.md`（プラグインは直下にだけ書く。下のフォルダは読まない）を、`tco show` の `lastAiRun` と同じ読み方（`AiRunLogService`）で読む。空の文字列の値は `null` にする。frontmatter が読めない・`started_at` が日時でないログは飛ばし、パスを stderr に 1 行で出す（exit 0）。本文（イベントと転記）は読まない。

- 月は `--month`、`--date` ならその日の月、どちらも無ければ今月。`--json` にはいつも読んだ `month`、`--date` の時は `date` も出す。`--date` は `started_at` の現地の日付がその日の物だけ（`today`・`yesterday` はコマンドの時計から）。両方は exit 1。tco と Obsidian が同じ時間帯で動く前提（月のフォルダはプラグインの現地時刻で決まる。違う時間帯の tco では、月の境目の実行が別の月に入りうる）。
- `--task <taskId>` は、そのノート（`findTaskByTaskId` と同じく最初の 1 つ）の実行だけ。どのノートの実行かは `tco show` の `lastAiRun` と同じ決まり：ファイル名がノートの名前から作られた物（`logFileName`。プラグインは実行時のノートの名前で名付ける）のうち、`isRunOfNote` に合う物。`task_path` があれば、それがノートの今のパスの物だけ。ログに `task_path` が無ければ（プラグインはいつも書く。古い・手で書いたログ）、`task_name` がノートの名前の物。`task_path` が空の文字列のログは、プラグインが開いたシェルのセッション（`host: shell`、`task_name` は `Terminal` か付けた名前。`AiTaskManager.startShellSession`）で、どのノートの実行でもない（一覧には出し、`taskId` は `null`）。照合は NFC。ノートを移した・改名した後は、前のパスの実行は出ない（ログに taskId が無く、別のノートの実行と見分けられないため。前のパスに同じ名前の新しいノートを作ると、その実行はそのノートの物に見える）。
- 並びは `started_at` の新しい順（同じならプラグインが後に書いたログが先：同じ秒の 2 回目以降に付く連番を数として比べ、`…-10.md`・`…-3.md`・`…-2.md`・`….md` の順。比べ方はロケールを `en` に固定）。`tco show` の `lastAiRun` は、同じ読み方（`monthRuns` → `isRunOfNote` → `newestFirst`）の先頭。`--limit`（既定 50、1 以上の整数）は返す件数だけを切り、`total` は絞った全件の合計。
- 各行の `taskId` は、`--task` の時は渡した taskId。無い時は `task_path` のノートの `taskId`（ログに `task_path` が無ければ、名前が `task_name` のノートが 1 つだけの時その `taskId`）。ノートが無い・frontmatter が読めない・同じ名前のノートが 2 つ以上・ログのファイル名がそのノートの名前から作られていない（`--task` で出ない）なら `null`。frontmatter を読むのは、返す行が指すノートだけ。`mode` はプラグインが `terminal` の時だけ書くので、無ければ `headless`。`durationSec` は `ended_at` − `started_at`（秒、四捨五入）、片方でも無ければ `null`。値の無いキーは `null`。
- `total.costUsd` と `total.durationSec` は、値のある行だけの合計（無い行を 0 と数えない）。1 件も無ければ `null`。`succeeded`・`failed`・`stopped`・`interrupted` は status ごとの件数（`starting`・`running`・`stopping` は `runs` にだけ数える。人向けの合計の行では、合うように残りを `other` で出す）。
- 保持日数（`aiTaskLogRetentionDays`、既定 30）を過ぎたログはプラグインがゴミ箱へ送るので、古い月は空になりうる。

**連動する（`tco ai link` / `tco ai unlink`）**：tco は起動しない。起動はプラグインの連動。`tco ai link <aiTaskId> --to <表示名> [--match exact|contains]` は、ノートの frontmatter の `obsidian_sync` だけを行単位で書く（`tco edit` と同じ `utils/noteText.ts` の `editKeys`）。形はプラグインのルーチン編集画面（`ObsidianTaskLinkFields` の値を `processFrontMatter` が書く）と同じ入れ子の map で、`obsidian_sync:` の下に 2 スペース下げて `enabled: true`・`taskTitle: <表示名>`・`matchType: <exact か contains>`。値の書き方は `tco add` と同じ js-yaml の dump で、絵文字はそのまま書く。YAML 1.2（Obsidian）が数として読む文字列（`0o17` など。js-yaml 3 は引用符を付けない）は単一引用符で囲む。`--to` は前後の空白を落とし（プラグインも読む時に落とす）、NFC にする（Obsidian のファイル名は NFC で、プラグインは表示名と `===` で比べる）。書く前に新しいテキストを `aiTaskRead.ts` の `readAiTaskLink`（プラグインの `isObsidianTaskLinkConfig` と同じ判定）で読み戻し、求めた値でなければ書かずに exit 1。`tco ai unlink` は `obsidian_sync` の行を、下の字下げ行ごと外す。プラグインが連動と読めない形（`obsidian_sync: true` など）でも外す。

- 連動の動き（プラグインの `AiTaskObsidianLinkCoordinator`・`AiTaskLinkSync`）：人間タスク（`ai_task` が true でないノート）が始まると、表示名（frontmatter の `title`、無ければファイル名。前後の空白を除く）が `taskTitle` に合う AI ルーチンを起動する。`exact` は大文字小文字も含めて全体が同じ、`contains` は人間タスクの表示名が `taskTitle` を含む（片方向）。以後、停止・idle 戻し・削除・日付の移動が両方向に伝わる。
- プラグインが連動で起動するのは、**有効な AI ルーチン**（`isRoutine: true` で `routine_enabled` が false でなく、プラグインがタスクと見るノート）だけ。ルーチンでない AI タスクや無効のルーチンにも書くことは書くが、`warning` で知らせる。有効な AI ルーチンでも `scheduled_time` があれば、その時刻の自動実行が止まる（下）ので `warning` で知らせる。
- **連動ノートは `ai schedule` の対象外**。プラグインの自動実行の候補探し（`AiTaskAmbientCandidateFinder`）は、`obsidian_sync` が有効なノートを、ルーチンかどうかに関わらず外す。連動ノートは人間タスクの開始で起動するので、予定時刻では走らない。ルーチンでない AI タスクを連動させると、▶ でしか走らなくなる（上の `warning`）。
- `matchedHumanTasks` は、タスクのフォルダの人間タスクのノート（プラグインの `isTaskFile` と同じく、`#task` か tags の `task` か `estimatedMinutes` がある物。frontmatter は書いてあるとおりに読み、引用符なしの日付の `title` も文字列のまま）のうち、表示名が新しい連動に合う物（フォルダの順）。その日の一覧に出るかは見ない。0 件なら「まだ合うタスクが無い」、2 件以上なら件数の `warning`（どれが始まっても AI は起動し、停止などを伝える相手は、その日の一覧で最初に合う 1 つ）。合う人間タスクに別の有効な AI ルーチンが既に連動していれば、その名前の `warning`（プラグインは、人間タスクが始まった時、その日の一覧で最初に合う AI ルーチンだけを起動する）。別の連動（違う `taskTitle`・`matchType`、無効、連動と読めない形）を置き換えた時は、前の連動の `warning`。対象のノートと人間タスクは、タスクのフォルダを 1 回読んで探し、全部読んでから書く。
- 既知の制限（`matchedHumanTasks` と `warning` は目安で、決めるのはプラグイン）：(1) 人間タスクはタスクのフォルダ全体から探し、その日の一覧に出るか（過去の日の非ルーチンなど）は見ない。(2) ファイル名と `--to` は NFC にそろえて比べる（Obsidian のファイル名は NFC。tco の AI ログの照合と同じ）。frontmatter の `title` が NFD だと、プラグインも tco の書いた NFC の連動とは合わない。(3) 人間タスクの `title` は js-yaml 3（YAML 1.1）で書いてあるとおりに読む。`0o17` のように YAML 1.2 の Obsidian と読み方が違う値では食い違う。(4) 別の AI ルーチンとの重なりは、今ある合う人間タスクと、`--to` そのものの名前の人間タスクで調べる。`contains` で、まだ無い長い名前の人間タスクで重なる物は拾わない。(5) 手で書いた `taskTitle: 0o17`（引用符なし）が既にあり、同じ値で link を打つと、js-yaml 3 では同じ値なので書き直さない（`changed: false`）。

AI を動かすのは Obsidian の ▶、`tco ai schedule` の予約、連動先の人間タスクの開始（上）。`duplicate`・`reset`・`comment`・`review` は AI タスクでも変えない（`comment` は前から、プラグインと同じく AI タスクを拒否する）。

## 次に来る予定

- 実行後コメントをプロジェクトノートにも書き写す（プラグインの ProjectNoteSyncService と同じ）。

## 後回し

- list の並びを state 優先（done→running→idle）までプラグインに合わせる。
- hiddenRoutines の _base id への対応。
- TaskExecutionService（389 行）の分割。

## マイルストーン

| 版 | 中身 | 出す前の条件 |
| --- | --- | --- |
| 0.1.0 | 上の 7 コマンド | `npm run check` と `npm run test:e2e` が PASS |
| 0.2.0 | start / stop / comment | 同上。実行ログの形式をプラグインのコードと突き合わせる |

## 後回し

- `tco rename`（タスクノートのファイル名を変える）。改名は実行ログ・全月の日次状態・`running-task.json` の 3 か所にパスを伝えないと、過去の実行や削除の記録が別のタスクの物になる。プラグインの renameTaskPath 群と同じ伝え方を作ってから足す。それまでは `tco edit --title` で表示名（frontmatter の title）だけを直す。
- `tco list` の並びを state 優先（done → running → idle）までプラグインに合わせる。
- `hiddenRoutines` の `_base` id への対応。
- `TaskExecutionService`（389 行）の分割。
- AI タスクのまま `tco edit --time` で時刻を今より前に動かした時も自動実行が起きうるが、warning の条件の外（#16 の後回し）。
- `--project` の書き方をプラグインにそろえる（ノートに解いてから `project: "[[Project - 名前]]"`）。今は名前をそのまま書くので、ノート名と合わない名前ではプラグインがプロジェクトにつなげず、`--goal` の warning とプロジェクト任せ（add）もそのプロジェクトを見ない（LEV-468 では変えない）。
- `--goal` の linktext は Obsidian の「新しいリンクの形式」が「最短」（既定）の時の形。「相対パス」「絶対パス」の Vault ではプラグインと書き方が違うが、同じゴールに解ける。

- プロジェクトの AI の部屋（`TaskChute/AI/Projects/<名前>/AGENTS.md` と `ai_instructions`）を tco から作る（LEV-471 では作らない）。部屋は Pro の機能で、Pro かどうかは端末の `localStorage` にしか無く、Vault からはわからない。プラグイン側のコマンドが Pro を確かめて作り、tco はそれを呼ぶ形（LEV-459 の線、tco からの呼び出しは LEV-484 の `obsidian://` の後）で考える。
- プロジェクトの編集・改名・削除・移し替え、ゴールを作ること（LEV-470）。

## やらないこと

- Obsidian の画面を操作しない・Obsidian を起動しない。プラグインの代わりに画面を出さない。
- ネットワーク通信（同期・クラウド・テレメトリ）。
- Vault の外のファイルの読み書き（設定 `~/.tcorc` と、`--body-file`・`--prompt-file` で渡されたテキストの読みを除く）。
- プラグインの保存形式を独自に広げる（プラグインが読まない項目を足す）。
