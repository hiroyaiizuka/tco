# ハーネスと検証手順

E2E は 2 段ある。ビルド済みの `dist/tco.js` を一時フォルダに複製した見本 Vault に対して子プロセスで動かす CLI E2E（`e2e/`、手元と CI）と、本物の Obsidian に TaskChute プラグインを入れて、tco が書いた物が画面に出るかを見る実機 E2E（`e2e-plugin/`、CI だけ）。

## テストの層

毎PRの Check → verify で、[CLI の表示と保存](../.agents/skills/verify/SKILL.md)と[目印付き追加の競合](../.agents/skills/marked-add/SKILL.md)を調べる。実行記録は同じ run の artifact `verify` に残る。

`src/`・見本 Vault・`package.json` などを変えた PR と main への push では、別の workflow「TCO write order」も走り、[保存順と再試行](../.agents/skills/tco-write-order/SKILL.md)を調べる（対象のパスは `.github/workflows/tco-write-order.yml`。docs だけの変更では走らない）。

| 層 | コマンド | どこで回るか | 何を見るか |
| --- | --- | --- | --- |
| 整形 | （自動） / `npm run format` | Claude の編集後フック、pre-commit | `eslint --fix`（`@stylistic`：2 スペース・シングルクォート・セミコロン） |
| lint | `npm run lint` | pre-commit（ステージ分）、CI | `@eslint/js`＋`typescript-eslint` の推奨＋整形 |
| 型 | `npm run typecheck` | CI | `src/`（`tsconfig.json`）と `tests/`・`e2e/`（`tsconfig.test.json`） |
| 単体・結合 | `npm test` | CI | jest（ts-jest）。`tests/**/*.test.ts`。services は `tests/fixtures/vault` を読み、書く物は一時フォルダで |
| build | `npm run build` | CI | esbuild で `dist/tco.js` を作る |
| CLI E2E | `npm run test:e2e` | CI（e2e ジョブ）、手元 | `dist/tco.js` を子プロセスで動かし、出力・exit code・Vault の変化を見る |
| 状態 × コマンドの表 | `npm run test:combos` | CI（combos ジョブ、Linux だけ） | タスクの状態とコマンドの組ごとに、答えとファイルが合うか・頼んでいない物が変わらないか（[状態 × コマンドの表](#状態--コマンドの表combos)） |
| 実機 E2E | `npm run test:plugin-e2e` | CI（plugin-e2e ジョブ）だけ | 本物の Obsidian＋TaskChute プラグインの画面に、tco の start / stop / comment / review / reset / delete / restore が出るか、AI タスクの行が出て start で崩れないか、`add --ai` のノートがプラグインに AI タスクとして読まれるか、`--goal` でつないだタスクがゴールの木に出るか、`goal add` がプラグインのモーダルとバイト一致し `goal edit` の変更がゴールの木と AI タスク依頼文に出るか、`project add` のノートがプラグインのボードが作るノートとバイト単位で同じか、作った AI の部屋をプラグインが読むか、`project edit` の変更（状態・ゴール・指示・部屋作成・旧指示ノート移行）がボード・ゴールの木・編集ダイアログ・依頼文に出るか、`add --source --source-id` のタスクが画面で動き、Obsidian が frontmatter を書き直しても目印が同じ文字列のままか、プラグインが `target_date` を消したタスクが作った日に画面と `tco list` の両方に出て `add` が同じタスクを返すか |

`npm run check` は上から build までを順に回す。`npm run test:e2e` は先に build してから E2E を回す。実機 E2E は `npm run check` に入れず、CI の別ジョブで回す。

## 3 つの OS（CI）

- CI の `check` と `e2e` は `ubuntu-latest`・`windows-latest`・`macos-latest` で回る（`fail-fast: false`。1 つの OS が落ちても、ほかの OS の結果が出る）。`plugin-e2e` と `combos` は ubuntu だけで回る。`plugin-e2e` は Obsidian の AppImage を使い、`combos` は OS で変わらない規則を見るため。
- CI の `install-smoke` は windows-latest で、`npm pack` の tgz を一時フォルダの HOME・npm の prefix と新しい Vault（名前に日本語と空白）に入れ、受講生と同じく Windows PowerShell 5.1・PowerShell 7・Git Bash のそれぞれで `--version`・`init`・`doctor`・`list`・`add`・`start`・`stop`・CRLF のノート・30 件の `list --json` を打つ（`scripts/install-smoke/`。台本 `docs/windows-check.md` の人の要らない所）。PowerShell からは、README が受講生に案内するコマンドプロンプト（`cmd.exe` → `tco.cmd`）でも、日本語の Vault と名前で `init`・`doctor`・`add`・`list` を打つ（日本語は環境変数で渡し、バッチは ASCII のまま）。PowerShell の中だけ実行ポリシーを Restricted にして、`tco.ps1` が止まり `tco.cmd` が通ることも見る。日本語の本文のパイプ・UTF-8 のファイル（パスと、コマンドプロンプトの `type`）・`--source-id` の引用・`-` で始まる文（`tco` は `'--'`、`tco.cmd` は `--` の後ろ）も見る。PowerShell からのパイプは、README の「Windows で PowerShell を使う人へ」の 1 行を打った後だけを判定し、何も打たずに渡した時は記録だけする。README のその 1 行の文面を変えると落ちるので、`smoke.ps1` の `$line` と、`docs/windows-check.md` の手順 5 の同じ 1 行も一緒に変える（台本の方は、違っていても落ちない）。pack のステップは tgz の SHA-256 を出す（まだ npm に出していない版を tgz で実機に渡す時に見比べる）。`smoke.ps1` は BOM 付きの UTF-8（無いと Windows PowerShell 5.1 が日本語を ANSI で読む）。`smoke.sh` は手元の Mac でも回せる（`scripts/install-smoke/smoke.sh <tgz> <版>`。HOME も一時フォルダにし、`os.homedir()` が一時フォルダでなければ入れる前に止まる）。
- Windows の結果は CI でしか見られない（手元は Mac）。push して `gh run view <id> --log-failed` で読む。macOS の結果は手元の `npm run check`・`npm run test:e2e` で先に分かる。
- `.gitattributes` の `* text=auto eol=lf` で、Windows の checkout でも見本 Vault・期待値・手引きは LF のまま。CRLF を試すテストは、CRLF を文字列で組む。
- OS の絶対パス（`plannedWrites` の `path` など）は OS の区切りで出る。テストで比べる時は `posixRelative`（`tests/integration/execution-sandbox.ts`）で `/` にそろえるか、期待値を `path.join`・`path.resolve` で組む。`/tmp/...` を絶対パスとして決め打ちしない（Windows では `D:\tmp\...` になる）。Vault の中のパス（`TaskChute/Task/…`）は、どの OS でも `/`。
- Windows の `chmod` は、ファイルの読み取り専用属性を立て外しするだけ。フォルダは書けて一覧も読め、ファイルは読め、ほかのモードは残らない。フォルダの書き込み・一覧を止める、ファイルを読めなくする、モードが残るかを見る、のどれかのテストは `itWithPosixPermissions`（`tests/permissions.ts`）で書き、root と Windows では飛ばす（Windows で回しても、止めたつもりの道を通らずに緑になるだけ）。ファイルを `0o444` にして書き込みの失敗を見るテストは `itUnlessRoot` で書き、Windows でも回す。本当の書き込みのエラーは Windows では `EACCES` ではなく `EPERM`、`--dry-run` の判定（`permissionDenied`）は OS に依らず `EACCES`。

Windows で飛ばしているテスト（どれもフォルダの権限・読めないファイル・モードの保持を見る物）：

| テスト | 飛ばす理由 |
| --- | --- |
| `tests/integration/doctor.test.ts` › flags a log folder tco cannot write to | フォルダの `0o555` が書き込みを止めない |
| `tests/integration/doctor.test.ts` › flags this device's inbox file and a task folder tco cannot write to | 同上（受信箱のファイルだけを読み取り専用にするテストは、別に Windows でも回る） |
| `tests/integration/dry-run.test.ts` › --dry-run fails where the real trash or ~/.tcorc write would… | 同上（タスクのフォルダと HOME） |
| `tests/integration/dry-run.test.ts` › --dry-run appends to an inbox file it may write even in a folder it may not | 同上（受信箱のフォルダ） |
| `tests/integration/ai-show-list-doctor.test.ts` › still shows the task, with lastAiRun null, when the log folder cannot be listed | フォルダの `0o000` が一覧を止めない |
| `tests/integration/ai-task.test.ts` › stops a timer whose note is gone even when the task folder cannot be read through | 同上 |
| `tests/services/VaultService.test.ts` › never reads a subfolder with recursive: false | 同上（読めるフォルダで `recursive: false` の一覧を見るテストは、別に Windows でも回る） |
| `tests/services/TaskContextService.test.ts` › reads a goal note it cannot open… | ファイルの `0o000` が読み取りを止めない |
| `tests/integration/add-external-notes.test.ts` › a note it cannot read › stops the add with io_error, naming it and writing nothing… | ファイルの `0o000` が読み取りを止めない（読み込みの失敗そのものは、`readFile` が EIO を返すテストとして Windows でも回る） |
| `tests/utils/fileLock.foreign.test.ts` › at the lock path… › a symbolic link…（2 つ）・a FIFO、at the breaker path of a dead lock… › a FIFO・a symbolic link | ファイルへのシンボリックリンクを作るのに特権が要る。FIFO が無い（中身・大きさ・フォルダ・ハードリンクのテストは Windows でも回る） |
| `tests/integration/add-external-lock.test.ts` › something at the lock path… › is left alone… when it is a link to outside the vault・when it is a FIFO・when a FIFO is at the breaker path of a dead lock | 同上 |
| `tests/integration/add-external-folder.test.ts` › a task folder another program replaces while the add waits › by a link to a folder outside the vault… | フォルダへのリンクを作るのに特権が要る（同じパスに別のフォルダを置き直すテストは Windows でも回る） |
| `tests/integration/add-external-place.test.ts` › the plugin settings that place the task folder › stops the add when the settings file cannot be read…・when tco cannot tell whether the settings file is there | ファイルとフォルダの `0o000` が読み取りを止めない（JSON として読めない設定のテストは Windows でも回る） |
| `tests/integration/add-external-place.test.ts` › a link in the task folder… › stops the add when a link to a note…・for a link to a folder too・passes over a link that leads to no note…・passes over a hidden link… | リンクを作るのに特権が要る |
| `tests/services/vaultBirthTime.test.ts` › stays with the old note when tco may not write to its folder（2 つ） | フォルダの `0o555` が書き込みを止めない（ディスクが一杯の時と `rename` の失敗の後に元のノートが残るテストは、Windows でも回る） |
| `tests/services/VaultService.test.ts` › writeFile › keeps the mode of the file it replaces | `0o600` のモードが残らない（置き換えて一時ファイルを残さない半分は、別のテストとして Windows でも回る） |
| `tests/integration/broken-done-log.test.ts` › does not show a done run as not done when the log cannot be opened | ファイルの `0o000` が読み取りを止めない（壊れた中身のテストは Windows でも回る） |
| `e2e/running-same-id.test.ts` › is refused when the note of the timer cannot be read: tco has no permission to read it | ファイルの `0o000` が読み取りを止めない（壊れた frontmatter と、同じ名前のフォルダのテストは Windows でも回る） |
| `e2e/project-note-log-denied.test.ts` › says that the comment is saved when it may not read the note・when it may not write to the folder（3 つずつ） | ファイルの `0o000` が読み取りを、フォルダの `0o555` が書き込みを止めない（ノートを `0o444` にするテストは Windows でも回る） |
| `e2e/unreadable-log.test.ts` と `e2e/title-unreadable-log.test.ts` › 権限で読めないファイル・中を探せないフォルダの 4 つと 3 つ | ファイルとフォルダの `0o000` が読み取りを止めない（壊れた中身と、同じ名前のフォルダのテストは Windows でも回る） |
| `tests/services/DayStateService.test.ts`・`tests/integration/unreadable-day-state.test.ts`・`e2e/unreadable-day-state.test.ts` › 状態ファイルと Log フォルダの `0o000` | 同上（形違い・壊れた JSON・同名ディレクトリ・非 UTF-8 のテストは Windows でも回る） |
| `tests/integration/init-broken-tcorc.test.ts` › stops at a file it may not read と `tests/services/ConfigService.test.ts` › stops at a file it may not read, though it may write it | `~/.tcorc` の `0o200` が読み取りを止めない（壊れた中身のテストは Windows でも回る） |
| `tests/services/tcorcWrite.test.ts` › says that nothing was written where it may not make the home folder（2 つ）・keeps the mode…・keeps the group・lets nobody else read the file beside it…・writes a file it may write in a home folder it may not…・makes no file in a home folder it may not write to…、`tests/services/firstDeviceId.test.ts` › is not needed: a home folder where it cannot be made…、`e2e/tcorc-denied.test.ts`（4 つ全部） | HOME のフォルダの `0o555` が書き込みを止めない。モードと持ち主のグループが残らない（書く途中の失敗と、`0o444` のファイルのテストは Windows でも回る） |
| `tests/integration/inbox-unread.test.ts` › stops tco list and today when tco may not enter the home folder… | HOME のフォルダの `0o000` が中のファイルの読み取りを止めない（同上） |

macOS だけで回すテスト（`tests/birthTime.ts` の `itOnMac`。Linux と Windows では飛ばす）：`tests/services/vaultBirthTime.test.ts` と `e2e/birth-time.test.ts` の、作成時刻を引き継ぐことを見る物（LEV-520）。ほかの OS では tco が作成時刻を引き継がない。`tests/integration/task-note-changed.test.ts` › running › with one note of the task (LEV-555) › writes it when the timer spells its name in other code points (NFC for NFD) も同じ。Linux と Windows のディスクは、濁点の書き方（NFC と NFD）が違う名前を別のファイルと見る。

Linux では別のジョブで回すテスト（`tests/birthTime.ts` の `describeWithOlderFiles`）：`e2e/keep-day.test.ts`（LEV-534）。作成時刻が前の日のファイルを、ディスクの本物の値で作る（macOS は `utimes`、Windows は PowerShell、Linux は機械の時計を戻している間に作り直す）。時計を動かすとほかのテストと重なるので、Linux では CI の `keep-day` ジョブが、使い捨ての機械でこのテストだけを回す（`TCO_E2E_SET_CLOCK=1` と GitHub の機械の時だけ時計に触る。`TCO_E2E_SET_CLOCK=1` なのに時計に触れない時は、飛ばさずに落ちる）。`e2e` ジョブと手元の Linux では飛ばす。

Linux だけで飛ばすテスト（`tests/birthTime.ts` の `itWhereCaseIsIgnored`）：同じ describe の writes it when the timer spells its name in another letter case。Linux のディスクは、大文字と小文字が違う名前を別のファイルと見る。リンクのフォルダのテストは、どの OS でも回る（Windows では junction を作る）。

## CLI E2E

- 置き場：`e2e/**/*.test.ts`、設定は `jest.e2e.config.ts`（ランナーは jest のまま）。
- 単体テスト（`npm test`）は `tests/setup-home.ts` が `os.homedir()` を一時フォルダに向ける。jest はテストファイルごとに `process.env` の写しを渡すので、`process.env.HOME` を変えるだけでは `os.homedir()` は本物のホームのままになる（`~/.tcorc` を書くテストが本物に書いてしまう）。
- 各テストの前に `tests/fixtures/vault` を `os.tmpdir()` の下の一時フォルダ（`tco-e2e-*`）に複製し、終わったら消す。
- 子プロセスに渡すのは、`--vault <複製のパス>`、`TCO_VAULT_PATH=<複製のパス>`、`HOME=<一時フォルダ>`（`~/.tcorc` を読ませないため）。ほかに渡すのは `PATH`・`USERPROFILE`（`HOME` と同じ一時フォルダ）・`TZ=Asia/Tokyo` だけで、ランナーの環境変数（本物の `HOME` や `TCO_VAULT_PATH`）は持ち込まない（`e2e/tco.ts` の `Sandbox`）。
- 日本時間の 0 時まで 3 分を切っている時は、テストのファイルを読み込む前に、0 時を過ぎるまで待つ（LEV-741。`e2e/setup-midnight.ts`、待つ長さは `e2e/midnight.ts` の `waitForMidnight`）。「今日」を覚えてから tco を何度か起動するテストが、途中で日付が変わって落ちるため。ファイルの頭や `beforeAll` で「今日」を決めていても効き、テストの時間切れには数えない。それ以外の時刻では待たない。待った時はログに `Waiting … s for midnight in Japan` と出る。何ファイルも流す時は、jest がそのファイルの終わりまでログを溜めるので、待っている間は何も出ず、最長で 3 分ほど止まって見える（1 ファイルだけの時は、待ち始めに出る）。
  - 3 分は、「今日」を使うファイルのうち一番遅い物（CI で見た中では、Windows の `note-changed` の 92 秒）より長く、待っても CI のジョブの時間切れに当たらない長さ（一番遅かった `e2e` は 548 秒で上限 15 分、`combos` は 133 秒で上限 6 分）。`combos` は時計を止めてあるので待つ必要は無いが、設定が同じなので一緒に待つ。
  - 1 ファイルが 3 分を超えて「今日」を使うようになると、また落ちうる。その時はファイルを分ける。手で `TCO_PARALLEL_ROUNDS` を増やして長く流す時も、0 時をまたがない時刻に始める。
- なぜ：`~/.tcorc` の `vaultPath` は本物の Vault（Evergreens）を指していて、Evergreens の bot が毎日 tco を使っている。`--vault` の付け忘れ一つで本物の Vault に書くので、三つとも一時フォルダに向けて二重三重に塞ぐ。

### E2E ケース一覧

| テスト | 確かめること |
| --- | --- |
| `e2e/cli.test.ts` › help | `tco --help` が exit 0 で、全コマンド名（start・stop・comment・review・show・log・reset・restore・duplicate・edit を含む）を出す |
| › list | `tco list 2026-02-15 --json` が exit 0 で、`date`・`tasks`・`count` を持つ JSON を返す |
| › add → list | `tco add "e2e task" --date 2026-02-15 --json` で足したタスクが `list` に出て、タスクノートが Vault にできる |
| › add → delete → list | `tco delete <taskId> --date 2026-02-15 --json` の後、`list` から消える |
| › move の失敗 | 存在しない taskId の `move` が exit 1 で `{ "success": false }` を返す |
| › add → start → stop | `start` の後の `list` で `running`、`stop` の後で `done`・`actualMinutes`。`running-task.json` は空配列、inbox に 1 行、`YYYY-MM-tasks.json` は作られず、`-state.json` は `metadata.lastUpdated` だけ変わる。2 回目の `start` は `alreadyRunning`、2 回目の `stop` は exit 1 |
| › add → start → comment → stop --comment → review → comment --day | `comment` の後の `list` でその行の `comments` が 1 件、`stop --comment 終わった --focus 4 --energy 3` の後で `executionComment`・`focusLevel`・`energyLevel`、`review --comment` の後で書き換わり、inbox は 2 行、`YYYY-MM-tasks.json` は作られない。`review --focus 6` は exit 1。`comment --day` は `dayComments` に出る。`-state.json` は `comments` と `metadata.lastUpdated` 以外そのまま |
| › add → show → start → show → comment → show | `show --json` が全キー（`success`〜`shownOnDate`）を順に持ち、`start` の後で `instances[0].state` が `running`、`comment` の後で `comments` に出る。`~/.tcorc` を作らない。人向け表示に名前と `running … 💬1`。無い taskId は exit 1 |
| › add → start → stop --comment → log → log --month | 記録の無い日の `log --json` が `executions: []` と 0 で、`~/.tcorc` を作らない。`stop --comment` の後の `log --json` に 1 件（全キー・コメント・stop と同じ時刻と秒数）と `summary.totalMinutes`、人向け表示に名前・コメント・サマリー行。`log --month` に今日の 1 日と `total`。`TaskChute/Log` のファイルは増えない。日付と `--month` の両方は exit 1 |
| › DayState の保全 | `comments`・`recipeProgress` を置いた `2026-02-state.json` に `move --slot` と `delete` を当てても、両方がそのまま残り、`TaskChute/Log` に書き込みの一時ファイルが残らない |
| › add → start → stop → reset | `stop` の後の `list` で done、`reset` で `was: "done"` と `resetInstances`、`list` で idle。inbox は upsert と delete の 2 行（delete の payload は `instanceId`・`taskId`・`taskPath`）、`YYYY-MM-tasks.json` は作られない。2 回目の `reset` は `was: "idle"`。`start` → `reset` で running から戻り、`running-task.json` は空配列 |
| › add → delete → restore | `delete` の後の `list` に無く、`reset` は exit 1。`restore` で `restored.deletedInstances: 1`、`list` に戻り、記録の `restoredAt` が `deletedAt` より後。2 回目の `restore` は両方 0 |
| › add → edit → show | `edit --title --time --estimate --project` の後の `show` に新しい値、frontmatter のキーの順序はそのままで新しいキーは後ろ、`reminder_time` も残る。`--body-file`（ファイルと `-` の stdin）で本文だけが変わり frontmatter はバイト単位で同じ。`--no-time` で `scheduledTime` が `null`、2 回目は `changed: []`。`--time` と `--no-time` の両方、何も無しは exit 1（help に「ファイル名は変わらない」）。人向けに `title: 旧 → 新` |
| › 計測中の delete | `add` → `start` の後の `delete` が、`taskId`・`running`・`--permanent`・`--dry-run` のどれでも `conflict`・exit 1 で、`tco stop` の打ち方を案内し、ノートも `TaskChute/Log` のファイルも元のまま。`stop` の後の `delete` で `list` から消え、`restore` で done に戻る |
| › ルーチンの delete → restore、完全削除 | ルーチンを `delete` → `restore` で `deletedInstances: 1`・`hiddenRoutines: 1`、`list` に戻る。`delete --permanent` したタスクの `restore` は exit 1 で `.trash/<名前>` を案内する |
| › AI タスク（`ai_task: true`）の start → start --timer-only → stop | プラグインの形の AI ノートを置き、`start` が exit 1 で `reason: "ai-task"`・`isAiTask: true`（人向けは stderr）、`TaskChute/Log` は不変。`start --timer-only` で `timerOnly: true` と `warning`、`list --json` の行が `running`・`isAiTask: true`（ほかの行は `false`）、人向けの `list` に `🤖`。`stop` で `warning`、`show --json` が `isAiTask: true` と `done` |
| › add --ai → show の ai → list --ai → lastAiRun → doctor | `add --ai --host cursor` の後、`show --json` の `ai` が host・args・cwd・prompt（`#` 行は戻る）・`promptMarkers: true`。`TaskChute/AI/Logs/<月>/` に手で置いた実行ログが `lastAiRun` に出る。`list --ai` にそのタスクだけ（`aiHost`）、`--human` に出ない、両方は exit 1。`doctor` の `ai-logs` が 1 月・1 ノート、ほかの AI の check も ok。どのコマンドも Vault と HOME のファイルを変えない。あわせて `--host antigravity` での `add` / `edit` / `show` / `list --ai` / `doctor` と `--help` 表示も検証する |
| › add --ai → list → show → start | `add --ai --host codex --args --cwd --prompt-file -`（stdin、CRLF・`#` 行）で `isAiTask: true` と `ai`、ノートに AI のキーとマーカー（`#` 行は `\#`）。`list --json` の行が idle・`isAiTask: true`、`show --json` の frontmatter に `ai_task: true` と args の配列、本文にマーカー。`start` は exit 1 で `running-task.json` を作らない。人向けの add に「tco does not start it」。`--ai` 無しの `--prompt --recipe` は exit 1 でノートが増えない |
| › add --ai → ai schedule → start --timer-only | 前日の `add --ai` を `ai schedule --at 23:59` で `changed: true`・今日、`show --json` の `scheduledTime` と `targetDate` が新しい値。2 回目は `changed: false` でノートが変わらない。人向けの出力と `ai schedule --help` に「tco does not start it」の 1 文。`start --timer-only` の後の `ai schedule` は exit 1（「already has a run today」）でノートが変わらない |
| `e2e/ai-control.test.ts` | `ai start` / `ai stop` / `ai close` の `--dry-run --json`（`op: "uri"` と `<new requestId>`）・`TCO_READONLY=1` 拒否・事前バリデーション（`not_found`・`ai_task`・`invalid_argument`）。実 OS URI 発火には到達させない |
| `e2e/ai-report.test.ts` | `ai report`（LEV-482）の一周。`taskId` と `--run` を手で渡し、初めて書く → 同じ内容（`changed: false`、中身と更新時刻が変わらない。`TCO_READONLY=1` でも）→ 違う内容（`report_conflict`）→ 別のタスク（`run_task_mismatch`）→ 形の合わない ID（`invalid_argument`）。`run_id` を書いた見本の実行ログを置いて `stale_run` と `currentRunId`、新しい実行の報告が `show` と `ai logs` に出る。1 つ目の CLI を報告の rename の直前で止め、2 つ目がロックを待ってから放す（同じ内容は成功、違えば `report_conflict`、残るのは 1 つ。待つ間にノートを入れ替えると `run_task_mismatch` で何も書かない）。プラグインが ID を渡す形は見ていない |
| `e2e/ai-wait.test.ts` | `ai wait`（LEV-483）。PR 403 の形の実行台帳を一時 HOME に置き、`--timeout 0.05` で exit 2・`wait_timed_out`・`runs` を返して Vault と HOME が 1 つも変わらない（そのまま・`TCO_READONLY=1`・`--dry-run`）。待つ間に試験がログと台帳を書き換えると exit 0 で 15 項目を返す。300 KB を超える `--json` がパイプで切れずに exit 2。人向けは stderr に `Error:` とその回の行。開いたチャット（LEV-678）は、台帳の `activity` が何でも、報告の前は exit 2、報告が届けば開いたままでも exit 0 と `terminal-still-open`。切れたチャットは、ログが無ければ返し、保存中は待ち、保存できるか失敗すれば返す。台帳が無い TaskChute では、報告があってもログが出るまで待ち（`not-in-ledger`）、`--run` が無ければ exit 1（`run_record_unavailable`） |
| `e2e/ai-run-task-id.test.ts` | 実行ログの `task_id`（LEV-564）。報告の後にノートの名前を変える・別のフォルダへ動かす・前のパスに別のタスクのノートを作る、の 3 形で、`ai logs --task`・`show`・`today` に実行と報告が出て、古い実行の `ai report` は `stale_run`。前のパスに来た別のタスクには出ず、その報告は `run_task_mismatch`。ノートは毎日のルーチンなので、どの日に回しても `today` に出る |
| `e2e/today.test.ts` | `today`（LEV-473・LEV-553）。ゴール → プロジェクトの組・実行中・予約の AI タスク・前日のやり残しを JSON と人向けで出し、何も書かない。ゴール機能オフでも exit 0。`ai report` の後に `status: stopped` のログを置くと、`lastRun` が `show` の `lastAiRun` と同じ値（`outcome: succeeded` など）になり、人向けに `reported` の行が出る。報告のファイルを壊すと、stdout は JSON のまま、stderr に `show` と同じ警告が 1 行 |
| `e2e/version-value.test.ts` | 値が `--version`・`-V`・`-V` で始まる文の時（LEV-546）。値を取る全部のコマンドの、位置の引数とオプションの 1 つずつ（`createProgram()` から拾う）に渡し、何もせずに exit 0 で終わる物が無いこと。`ai report` の `--summary`・`--artifact` は、普通の実行なら文字のまま残り、`--dry-run` は同じ文字の予定だけを出し、初めての報告への `TCO_READONLY=1` は exit 1（どちらも何も書かない）。`add` の名前は `invalid_argument` で何も書かず、`--` の後ろなら名前になる。`tco --version` などの版を聞く形は、版だけを出して exit 0 |
| `e2e/global-option-value.test.ts` | 値が要るオプションの値の位置に、`--json`・`--dry-run`・`--vault`・`--vault=<別の Vault>` が来た時（LEV-546）。全部のコマンドの値を取るオプション（`createProgram()` から拾う）で `invalid_argument`。同じタスクを持つ Vault を 2 つ置き、`ai report --artifact` と `edit --body` の後ろの `--vault=<別の Vault>` で、どちらの Vault のファイルも変わらない（`-V` で始まる値と一緒の時も、ふつうの値の時も）。`=` でつないだ値は文字のまま、選んだ Vault だけに残る。値の後ろに書いた `--vault`・`--json` は今までどおり効く |
| `e2e/slow-pipe.test.ts` | 300KB の JSON を、すぐには読まないパイプで受ける（LEV-482）。失敗（`report_conflict`）は普通の実行・`--dry-run`・`TCO_READONLY=1` の 3 つとも、成功（`ai logs`）も最後まで届いて `JSON.parse` でき、終了コードは変わらない。読む側が先に閉じた時は、待ち続けず、stderr に何も出さずに exit 1 |
| `e2e/task-actions.test.ts` | `add` / `edit` / `show` の開始時アクション（⚡ `task_actions`）：`--action-url` / `--open-in` / `--action-ai`（`title:` 含む）の順序保持、`edit` の置換・同値 2 回目（`TCO_READONLY=1` で exit 0）・`--no-action` 削除、および不正 URL・不在 AI・人間タスク・自己参照・オプション競合の exit 1 と非書き込み |
| `e2e/subtasks.test.ts` | `add --parent` → `show --json`（親・子双方の `parent`/`subtasks`）→ 循環エラー（exit 1・`code: "conflict"`・Vault 不変）→ `edit --parent` 付け替え・同値 2 回目（`TCO_READONLY=1` で exit 0）→ `edit --no-parent` 解除 |
| `e2e/folder-names.test.ts` | 複数形だけの Vault・フォルダが無い Vault・両方ある Vault（`folderNames` 記憶あり／空フォールバック）での `add` / `list` / `start` / `stop` / `doctor` / `--dry-run`（`plannedWrites`）がプラグインと同じ決め方で動き、`data.json` を書き換えない |
| `e2e/projects.test.ts` | 既定のフォルダ（`projectsFolder` 無し）に AI の部屋・古い形の指示ノート・指示なし・部屋が消えた・`title` つきのプロジェクトを置き、`project list` の全項目と `--status`、`project show` の全キー（パス・ノート名・表示名・大文字小文字の違う名前で同じ物）、`ancestors` が根から順、`tasks` が `goal_order` 順、古い形の指示の本文、`instructions-not-found` の `warnings`、部屋の `MEMORY.md` の `memory`（古い形・指示なし・部屋が消えたでは `null`）と人向けの `Memory` の節。2 件以上合うと exit 1 と `candidates`、無ければ exit 1。同じノート名がほかにあると `linkValue` がパスになる。フォルダが無ければ空と `projects-folder-missing`。Vault と HOME のファイルは変わらない（`TCO_READONLY=1` でも動く） |
| `e2e/project-add.test.ts` | `project add --goal --status` の JSON の全キー（`project` は `project list` の 1 件と同じ形、`room` は部屋のパス）とノートのバイト（`status`・`start`・`goal`・`ai_instructions`）、部屋の `AGENTS.md`・`CLAUDE.md`・`MEMORY.md` の中身と空の `sources/`。`tco add` したタスク 2 つを `edit --project <linkValue>` でつなぎ（`changed: ["project"]`）、`project show` の `tasks` に出る。ゴールの無いタスクは `context --json` で `goal.source: "project"`・`goalPath` が上から 2 段、`--format prompt` の stdout が手で書いた期待の文字列と 1 文字ずつ同じ。自身の `goal` のタスクは `source: "task"`。空の `AGENTS.md` では `project show` と `context` の `instructions` が `null`、テストが `AGENTS.md` に本文を書くと `project show` の `instructions.body` と `--format prompt` の「# Project instructions」に出る。人向けの出力に部屋と指示の書き場所、つなぎ方の 1 行（名前の `'` はシェル用に包む）。同じ名前はノートが ` 1`・` 2`、部屋が ` 2` からで、あるノートと部屋は変わらない。古い Vault（`TaskChute/Project`）と新しい Vault（`TaskChute/Projects`）。`--dry-run` の `plannedWrites` は部屋の `mkdir`・3 つの `create`・ノートの `create` まで全部、`TCO_READONLY=1` は exit 1 で同じ `plannedWrites`。2 つに合うゴールは exit 1 と `candidates`。書かない場合は Vault と HOME のファイルが変わらない |
| `e2e/project-edit.test.ts` | `project add` → `project edit`（`--status`・`--goal`・`--no-goal`・`--instructions`・`--instructions-file -`・`--instructions ''`）→ `project show` → `context`（`--format prompt` 含む）。同じ値での 2 回目は `changed: false`・`changedFields: []` で `TCO_READONLY=1` でも exit 0。部屋なしプロジェクトへの `--instructions`（部屋作成）と `--instructions ''`（作らない）、旧指示ノート（`taskchute_kind: project-instructions`）の部屋移行と `.trash/` 移動、`--dry-run` の `plannedWrites`（`trash` 含む）と `TCO_READONLY=1` の拒否、エラー時の非書き込み |
| `e2e/project-note-log.test.ts` | `project add` → `add`＆`edit --project` → `start` → `comment`（単行・複数行）→ `stop --comment` → `review --comment` → `review --comment ""` でプロジェクトノートの `## ログ` 節に `HH:MM `・`✓ `・子箇条書きが並び、更新・削除・空ブロック整理されること。別日の日付降順、`--dry-run` の `plannedWrites` にプロジェクトノートが含まれること、`TCO_READONLY=1` 拒否、存在しないプロジェクトリンクや旧指示ノート時の `warnings`（`project-not-found`） |
| `e2e/goals.test.ts` | `goalFeatureEnabled` オフ・`goalsFolder` 未設定・親子階層と `compareGoals` 並び順・プロジェクト数（`project-instructions` 除外）・効くゴールによるタスク数・壊れた親／自己参照／循環の `warnings`・`tco doctor` の `goals` check・読み取り専用（`TCO_READONLY=1`）。`goal show`：直接 1 つと受け継ぎ 2 つのタスク（`goal` が別のゴールのタスクは出ない）・プロジェクト・子・上の道筋・`### 目的` と英語の `## Purpose`・パス／ノート名／表示名での指定・同じ表示名 2 つで exit 1 と `candidates`・無いゴールとオフで exit 1・Vault と HOME を変えない |
| `e2e/goal-write.test.ts` | `goal add`（親・期限・目的・達成ライン・` 2` 採番・`goalsFolder` 自動作成）→ `goal edit`（`--parent`/`--no-parent`・`--status`・`--due`/`--no-due`・`--purpose`/`--success-line`・`--order` 兄弟並び替え）→ `goal tree` / `goal show` → `context`（`--format prompt` 含む）。循環親拒否・同値 2 回目 `changed: false`（`TCO_READONLY=1` でも exit 0）・`--dry-run` の `plannedWrites` と非書き込み・`TCO_READONLY=1` 拒否 |
| `e2e/goal-log.test.ts` | `goal log` の日付つき追記・`## 達成ライン` 末尾時の `## メモ` 自動補完・`--task`（`tc-task-<id>` / `title:<表示名>`）の `（[[...]]）` 付与・人向け出力・後続の `goal edit --success-line` 後も記録が残ること・`goal show` の本文反映・`--dry-run`・`TCO_READONLY=1` 拒否・ゴール機能オフ拒否 |
| `e2e/goal-link.test.ts` | `add --goal`（表示名）で `goal: "[[ノート名]]"` を書き、`show` の frontmatter と `goal show` のタスク（`source: "task"`）に出る。同じノート名のゴールが 2 つなら、パスを渡すとパスつきの linktext。`edit --goal` で付け替え、同じ値の 2 回目は `changed: []` でファイルの sha が変わらず、`--no-goal` は `goal` の行だけを消す。人向けに `goal: (none) → [[…]]`。無いゴール・名前が重なるゴール（`candidates`）・ゴール機能オフ（`--no-goal` も）は exit 1 で Vault と HOME の sha が変わらない。プロジェクトに別のゴールがあれば `warnings`、同じゴールなら add は `goal` を書かず `goal show` に `source: "project"`。`--dry-run` は `plannedWrites` で書かず、`TCO_READONLY=1` は変わる時だけ exit 1 |
| `e2e/context.test.ts` | 4 段のゴール（会社を伸ばす > 講座を出す > 集客する > 広告）・`title` つきのプロジェクトと AI への指示・3 つのタスク（自身の `goal`、プロジェクトから受け継ぐ `goal`、レシピだけの AI タスク）で、`context --json` の全キーと順（`goalPath` は上から 3 段、`source`、部屋の `MEMORY.md` の `memory`）、`--format prompt` の stdout が手で書いた期待の文字列と 1 文字ずつ同じ（メモリは入らない。ノートは一時 Vault の絶対パス、プロジェクト名はノート名）、受け継ぎのタスクの道筋、どちらも無いタスクで空の行と stderr の 1 行で exit 0、人向けの要約、`--json` と `--format prompt` の両方・`prompt` 以外の `--format`・無い taskId は exit 1。`--dry-run` と `TCO_READONLY=1` でも同じ出力で、Vault と HOME のファイルは変わらない（`.tcorc` を作らない） |
| `e2e/talk.test.ts` | `goal talk` / `project talk` の既定 `brainstorm` と `--mode advance`、stdout と `--json`、`subject: 'goal'` 道筋、空 `AGENTS.md` での `instructionsPath`、既存タスク一覧、不正 `--mode` の `invalid_argument`、`goal --help` / `project --help` の `talk` 表示、`--dry-run` / `TCO_READONLY=1` での非書き込み |
| `e2e/talkCommands.test.ts` | `goal talk` / `project talk` の案A のコマンドを依頼文から取り出し、そのまま子プロセスで `--dry-run` 実行して全部 exit 0 になること。既定の Vault（`TCO_VAULT_PATH`）を B、`--vault` を A にして依頼文を作り、どのコマンドも `tco --vault <A>` で始まり、書き込み予定（`plannedWrites`）が A の中だけ・B には 0 件であること。名前はふつう・空白／引用符／`$`／バッククォート入り・`-` 始まり（フォルダも `-` 始まり）の 3 通りと、AI が埋める値（名前・目的・記録の 1 行など）をすべて `-V` 始まりにした 1 通り（名前や記録は `--` の後ろ、オプションの値は `=` でつなぐので exit 0）。`-` 始まりのケースのゴールのフォルダも `-V` 始まりにする。`tco` は `e2e/tco.ts` の `runTcoAsWritten`（後ろに何も足さない）で動かし、動かす前に引数の先頭が `--vault <A>` のままかを確かめる（Vault A のフォルダ名に `YYYY-MM-DD` を含むケースで、置き場所を埋めても Vault のパスが変わらないこと）。POSIX では `/bin/sh`（一時 HOME・一時フォルダの cwd・最小限の環境）の単語分割とも突き合わせる |
| `e2e/talkExamples.test.ts` | 両 E2E が使う `exampleArgs` の固定値テスト。日付は `--date` / `--due` の値だけ、`<…>` は単語全体か `--オプション=` の値全体だけを埋め、`--vault` や既存のパスに同じ文字があっても変えないこと |
| `e2e/skills.test.ts` | Vault の無い環境（`--vault` なし、`TCO_VAULT_PATH` は Vault でないフォルダ、`HOME` に `~/.tcorc` なし。同じ環境で `list` は exit 1）で、`skills list --json` が `tco` → `goals` → `calendar` → `import` と説明、`skills get goals` が手引きのファイルに版の目印を付けた物と 1 文字ずつ同じ、`--json` の `version` が package.json の版、無い名前は exit 1。`--dry-run` と `TCO_READONLY=1` でも同じ出力で HOME に何も書かない。単体実行：`dist/tco.js` だけを別の一時フォルダへ写し、そこを cwd にして `skills get tco` が同じ本文を出す（実行時に `skills/` を読まない証拠）。あわせて LEV-476 の `doctor --skill-file`（一致・版ズレ・目印なし・不在・空文字 `invalid_argument`）と一時 `HOME/.claude/skills/tco/SKILL.md` の自動検出を検証 |
| `e2e/external-marker.test.ts` | `add --source --source-id`（LEV-474）。1 回目はノートの frontmatter の最後に目印、同じコマンドの 2 回目は exit 0・`alreadyExists: true`・1 回目と同じ taskId で、一時フォルダ（Vault と HOME）の全ファイルの mtime と sha256・全フォルダの mtime が変わらない。月曜 → 火曜の取り込みで別の taskId・目印のノート 2 つ・月曜のノートはバイトも mtime も同じ、両日の打ち直しは各日の taskId で何も書かない。`move` で火曜へ動かしたタスクは火曜で `alreadyExists`、月曜はまた作る。同じ日の時刻違いは古い `scheduledTime` を返し書かない。`TZ=America/Los_Angeles` の子プロセスでも `--date` を明示すれば同じ答え。`--dry-run`・`TCO_READONLY=1` は作る時だけ止め、既にある物は exit 0。既にある時は `--prompt-file -` の 2MB の stdin を読まない。`list`・`show` の目印。プラグインの「Clear destination」と同じく `target_date` の行をその場の書き込みで消した後（LEV-516）、ノートの作成時刻の日（`TZ=Asia/Tokyo`）の `list` に出て、同じ日の `--dry-run` は `plannedWrites: []`、add は同じ taskId で何も書かない。`TZ=America/Los_Angeles` では作成時刻のその地の日に出る |
| `e2e/external-marker-lock.test.ts` | 同時の `add --source --source-id`（LEV-474）。`spawn` で並べた 8 並列（同じ名前・同じ名前のノートが既にある・全部違う名前）で、全部 exit 0・stderr 空・`alreadyExists: false` がちょうど 1 件・taskId が 1 種類・目印のノートが 1 つ・隠しファイルが残らない。4 つの予定を 2 本ずつ（一部は同じ名前）の 8 並列を 3 回、どれも全部 exit 0 で予定ごとにノートが 1 つ。持ち主の pid が終わった `.tco-add.lock` は消して作る。動いている子プロセスの pid の `.tco-add.lock` は、その子が終わると進んで作る（その子は add が最初に見る前に終わることもあるので、ここで見るのは作り終えることだけ。秒数も見ない。子が動いている間に待つことは、`tests/integration/add-external-lock.test.ts` › held by a process that runs が、add が pid の生死を尋ねた合図で見る） |
| `e2e/keep-day.test.ts` | 前の日に作った予定日なしのタスクの日（LEV-534）。`edit`（`--title`・`--time`・`--body`・`--estimate`）・`remind`（`--time`・`--clear`）・`ai link`・`ai unlink` の後も昨日に出て、今日には出ない。Linux と Windows では、ノートの作成日が今日に変わり、`target_date` に昨日が入り、`warnings` に `target-date-written` が付く。macOS では何も書かず、作成日も昨日のまま。`--dry-run` でも同じ `code` の `warnings` が出て（`message` は `would write` に変わる）、ノートはそのまま。値が同じ・予定日あり・`createdMillis` あり・ルーチン・今日作ったタスクには書かない。`target_date` を足せない形の frontmatter（1 行の `{ … }`・全部字下げ・`...` で終わる）では、`edit --body` が本文だけを書き、警告は出ず、Linux と Windows では今日に移る。取り込み：今日の分もあれば昨日と今日に 1 件ずつで、昨日の取り込み直しは `alreadyExists: true`。今日の分がまだ無ければ、今日の取り込みで新しく作る |
| `e2e/birth-time.test.ts` | 書き直したノートの作成時刻（LEV-520）。macOS だけで回る物：2 日前に作った予定日なしの目印つきタスクを `edit` した後も、元の日と今日に 1 件ずつで、元の日の再取り込みは `alreadyExists: true`・全ファイルがそのまま。`edit`・`remind --time`・`remind --clear`・`ai link`・`ai unlink` では作成時刻と出る日が変わらず、`move --date`・過去の日からの `start`・`ai schedule` では今日に移る。どの OS でも回る物：ノートの `rename` の直前の `SIGKILL`（macOS では、一時ファイルの時刻を 1 回目・2 回目に設定した直後も）で、ノートのバイト・inode・時刻が元のまま |
| `e2e/note-changed.test.ts` | 読んでから書くまでの間に変わったノート（LEV-535）。`NODE_OPTIONS --require` で CLI の `fs/promises` に割り込み、ノートを見る（`stat`・`readFile`）たびの直後と、一時ファイルを作った直後と、標準入力を読み始める時に、ほかの書き手として 1 行を足す（または動かす・書き換える。フォルダの一覧を読む間だけノートをどける時もある）。`edit`・`remind --time`・`remind --clear`・`routinize`・`move --date`・`ai link`・`ai unlink`・`ai schedule`・過去の日からの `start` のそれぞれで、成功したら両方の変更が残り、失敗したら `conflict`・`note_changed`・exit 1 で相手の変更だけが残り、一時ファイルが残らない。`move` は日の状態が元のまま、`start` はタイマーが残らない。書く相手を決めた後の変更は必ず断ること、同じ `taskId` の 2 枚目に書かないこと（読んだ後に動いた時、元の名前に別のタスクのノートができた時、`title:` で選んだ後に写しが増えた時と、選んだノートが一瞬消えた時）、更新時刻だけの変更（`ai schedule title:`）・標準入力の待ち・`title:`・`running`・タスクのフォルダのリンクの差し替え・`delete --permanent` も見る |
| `e2e/goal-project-changed.test.ts` | 同じ割り込み（`e2e/otherWriter.ts`）で、`goal edit` と `project edit` の全オプションの、ゴール・兄弟・プロジェクト・AI への指示・古い指示のノート（LEV-535）。読んだ後のどこで変わっても、動いても、消えても、`conflict`・`note_changed`・exit 1 で、Vault の全ファイルがほかの書き手の変更のほかは元のまま。中身が変わらない頼み・`--dry-run`・`TCO_READONLY=1`・更新時刻だけの変更・同じ名前のノートが増えた時・一覧を読む間だけ消えた時・フォルダのリンクの差し替え・標準入力の順も見る。何枚も書く途中で断られた時は、自分が書いた版のままのノートだけを戻し、戻せなかった物のパスを出す。作った部屋を片づける時も、ほかの誰かが変えたファイルと、同じ中身の別のファイル・リンク・部屋に置き換えた物は残す。`--goal` のゴールと、同じ実体に着く名前の違うノートも、1 回だけ読む |
| `e2e/project-note-log-changed.test.ts` | 書き写す間に変わったプロジェクトのノート（LEV-535）。`comment`・`stop --comment`・`review --comment` で、1 回だけ変わる時は両方の変更が残りコメントはどこにも 2 件できない。毎回変わる時は 10 回で `note_changed`、コメントの保存は 1 件だけ。`--dry-run` と `TCO_READONLY=1` は、変わり続けても計画を出す。やり直す間にノートが消える・動く・`## ログ` が無くなる・読めなくなる時も見る。`comment`・`review` はエラーに出るコマンドを取り出して打ち、コメントが見えることを見る。`stop` はタイマーが止まっていて記録が 1 件、打ち直すと（`--comment` あり・なし）「動いていない」と断られて Vault が変わらないことを見る |
| `e2e/project-note-log-denied.test.ts` | 権限で書き写せないプロジェクトのノート（LEV-560）。`stop --comment`・`comment`・`review --comment` × ノートに書けない・読めない・フォルダに書けない、のどれでも、元の理由と「保存済み」がエラーに出て、コメントは 1 か所に 1 件、`stop` のタイマーは残る。`--dry-run` と `TCO_READONLY=1` では「保存済み」と出ない。エラーに出るコマンドを取り出して打つ：`stop` は記録・3 つの値・書き写しが 1 件で終わり、`comment`・`review` はコメントが見える。`review` の打ち直しは、ノートを変えずに `comment-not-in-project-note` の警告を出す |
| `e2e/note-without-mtime.test.ts` | 中身は読めるのに、更新時刻が取れないノート（LEV-535）。`NODE_OPTIONS --require` で、そのノートの `stat` だけを EIO にするか、更新時刻を `NaN` にする。`taskId` の無いタイマーで `stop running`・`reset running`・`comment running`・`show running` が通る。`edit`・`edit --dry-run`・`remind`・`delete --permanent` は、`stat` が毎回 EIO の時は `io_error`、読む時も書く前の照らし合わせでも `NaN` の時と、読む時だけ EIO の時は `note_changed` で、どれも Vault の全ファイルが変わらない。`goal edit`（兄弟も）と `project edit`（AI への指示・古い指示のノートも）も同じ。コメントの書き写しの `--dry-run` と `TCO_READONLY=1` は、どの時も計画を出す |
| `e2e/start-past-day.test.ts` | 過去の日からの `start` の強制終了（LEV-516）。予定日なし・予定日あり・ルーチンのそれぞれで、`running-task.json` を保存した直後の CLI を `SIGKILL` で止める（`NODE_OPTIONS --require` で `rename` の後に差し込む。作成時刻が昨日のノートも、同じ所で `stat` の値を替えて作る）。タイマーは 1 件、ノートのバイトは元のまま、もう一度の `start` は `alreadyRunning: true`。`docs/commands.md` の戻し方（`move`、`reset` → `start`、`stop` → `move`）の後で、元の日には出ず、今日に 1 行だけ出る |
| `e2e/start-concurrent.test.ts` | 同時の `start`（LEV-521）。`e2e/heldTco.ts` が、別々のプロセスの CLI を決めた所（ノートを確かめた後・タイマーを読んだ後の書く直前・ノートを書く直前）で止め、決めた順に放す。昨日の予定日なし・予定日あり・ルーチンのそれぞれで、同じタスクの 2 本は、どちらが先でも、`running-task.json` が無くても、タイマーが 1 件で、片方が `alreadyRunning: true`、ノートは今日。昨日からの開始と今日の行の開始（ルーチン）も 1 件。別々のタスクの 2 本は両方残る。取り消した記録が別のタスクの開始で戻らない。取り消す時に、強制終了された開始の記録があれば「足した物ではない」と言って `tco reset` を勧めず、Log フォルダを見られなければ理由と `may still be running` を言う（POSIX だけ）。書く直前で止めた方はタイマーのロックを持ったままなので、もう片方は 2 秒待ってロックを外してから進む（版の確かめだけで守れることも、ここで見る） |
| `e2e/start-parallel.test.ts` | CLI を止めずに同時に走らせて数える（LEV-521。`e2e/parallelTco.ts`）。`start` どうしの 6 形（別々のタスク・同じタスク・昨日のタスク・100 ms の中のずれ・10 本）と、`stop`・`reset` と `start` の 12 形（予定日なし・予定日あり・ルーチン × 2 つのコマンド × ノートの書き手の有無。単独の時の所要時間の差だけ始まりをずらし、タイマーを書く瞬間を重ねる）。成功と返したのに消えた開始、二重のタイマー、両方が「始めた」と言った回、止めた・取り消したのに戻った記録、残った隠しファイルが、どれも 0 件。普通の実行は 1 形 4 回で、10 本の形だけ 1 回。始めた・止めた・取り消したと答えた回数（「0 件」の分母）が 0 の間は 5 倍の回数まで続け、それでも 0 なら失敗にする。多い回数は手で、`npm run build` の後に `TCO_PARALLEL_ROUNDS=200 TCO_PARALLEL_REPORT=e2e-results/parallel.jsonl npx jest -c jest.e2e.config.ts start-parallel`。`TCO_PARALLEL_CLI=<別の版の dist/tco.js>` で別の版も測れる（1 形 1 行の JSON が残る） |
| `e2e/move-running.test.ts` | 計測中・終えた行の `move`（LEV-750・LEV-751）。計測中の `move --date` は、`--dry-run`・`--slot` と一緒の時も、同じ文の `conflict` で exit 1、Vault と HOME の全ファイルが元のまま。文に出る `tco stop` / `tco reset` を書いてあるとおりに打った後は、同じ `move` が通る。計測中の `move --slot` は `list` の `slotKey` が変わり、`stop` の後も同じ時間帯。終えた行の `move --slot` は何も書かずに断る。`running` で指した `delete`・`move` は、元の行か複製だけが計測中の時に断り、案内の `tco stop` と `taskId` を打つと最後まで通る。`show running` は、計測中の行を出せない時に、標準エラーへ 1 行だけ警告する（LEV-708）。行・種類・日・指し方の全部の組は `tests/integration/move-running.test.ts` |
| `e2e/running-same-id.test.ts` | 同じ `taskId` のノートが 2 枚あり、タイマーが 2 枚目を指す時（LEV-555）。`edit`・`remind`・`routinize`・`move`・`delete`・`duplicate`・`ai link`・`ai unlink`・`ai schedule`・`ai start`・`ai stop`・`ai close` を `running` で打つと、普通の実行・`--dry-run`・`TCO_READONLY=1` のどれでも `conflict`・exit 1 で、2 枚の場所を文に出し、Vault と HOME の全ファイルが元のまま。タイマーのノートから `taskId` の行が消えた時と、読めない時（`io_error`）も同じ。`ai start`・`ai stop`・`ai close` は、タイマーが先頭を指す時も断る。ほかは、タイマーが先頭を指す時・`taskId` と `title:` で指した時・1 枚だけで名前が変わった時は、先頭か、その 1 枚に書く。`duplicate` は、確かめたノートの行を複製する。`show`・`stop` は断らない。`comment` は、先頭のノートのプロジェクトに書き写すことになる時だけ断る（LEV-708。組は `tests/integration/comment-same-id.test.ts`） |
| `e2e/unreadable-log.test.ts` | あるのに読めない実行ログ（LEV-559）。その月の `YYYY-MM-tasks.json` が途中で切れた・空・同じ名前のフォルダの時に、`review --focus`・`review --comment`・`reset`・`start` が、普通の実行・`--dry-run`・`TCO_READONLY=1` のどれでも `io_error`・exit 1 で、ファイルの場所を出し、Vault の全ファイルが元のまま。自分の inbox のファイルがフォルダの時の `review --focus` も同じ。読めるように戻して打ち直すと通り、Obsidian で直したコメントが残る。ファイルとフォルダの権限で読めない時も同じ（Windows と root では飛ばす）。読むだけの `list`・`today` も、同じ 3 つの壊れ方で `io_error`・exit 1 になり、終えた実行を `idle` と出さない（LEV-532）。`taskId` で指した `show` も同じで、AI タスクにした今日終えたタスクの `ai schedule` は、読める時は `conflict`、同じ 3 つの壊れ方では普通の実行・`--dry-run`・`TCO_READONLY=1` のどれでも `io_error`・exit 1 で、Vault の全ファイルが元のまま（LEV-625） |
| `e2e/unreadable-day-state.test.ts` | 形が違う・読めない日の状態ファイル（LEV-569）。`YYYY-MM-state.json` が配列 `[{"keep":"me"}]`・`days` 配列＋有効 `metadata`・途中で切れた JSON・同名ディレクトリ・非 UTF-8 バイト列・`0o000`（POSIX のみ）の時に、`list`・`today`・`show`・`comment --day`・`duplicate`・`move --slot`・`delete`・`delete --permanent`・`restore` が、通常・`--dry-run`・`TCO_READONLY=1` のどれでも `io_error`・exit 1 で Vault と HOME を 1 バイトも変えず、`doctor` の `state-json` が `ok: false`。複製だけ実行中に状態ファイルが読めない時、`stop <taskId>`（表示名・`instanceId`・開始時刻を出力）と `start <taskId>` が `io_error`・非書き込み、状態ファイルを戻せば `stop <taskId>` が `ambiguous`、`stop <taskId> --instance`・`stop running`・`stop running --instance` と `tco` 開始タイマーの `stop <taskId>` / `start <taskId>` は壊れた状態ファイルのまま exit 0 で通り状態ファイルを変更しない |
| `e2e/title-unreadable-log.test.ts` | あるのに読めない実行ログと `title:`（LEV-568）。同じ名前のタスクが 2 つあり、1 つは実行ログだけに出る。`title:` を受け取る全部のコマンドとオプション（`tests/titleCommands.ts` の一覧。`--help` とずれると結合テストが落ちる）が、ログを読める時は `ambiguous`、途中で切れた時は、普通の実行・`--dry-run`・`TCO_READONLY=1` のどれでも `io_error`・exit 1 で、ファイルの場所を出し、Vault と HOME の全ファイルが元のまま。`delete --permanent` は、終えたタスクのノートがもう無い時・空のファイル・同じ名前のフォルダ・自分の inbox・権限でも見る。終えたタスクのノートが無い時、読めるように戻すと `ambiguous`、Log のフォルダが無ければ残りの 1 つに書き、`taskId` と `running` で指した `edit`・`stop` は読めない間も動き、`show` は `io_error`・exit 1 で止まる（LEV-625） |
| `e2e/same-name-records.test.ts` | 同じ名前のタスクが 2 つある時（LEV-584）。別フォルダの同じファイル名のうち片方だけが終えた時、`list` は終えた方だけを `done` にし、`reset`・`review` は終えた方の記録だけを変える。`taskId` も場所も無い記録では、どちらを指しても `review`・`reset`・`start` が `ambiguous` で、Vault と HOME の全ファイルが元のまま。予定日が別々の 2 つを `title:` で指すと、`title:` を受け取る全部のコマンドとオプション（`tests/titleCommands.ts`）が `ambiguous` で、場所・`taskId`・予定日を出し、全ファイルが元のまま |
| `e2e/tagged-opening.test.ts` | 1 行目の `---` の後ろに印が付いたノート（LEV-541）をタスク・AI の記録・プロジェクト・ゴールに置き、`list`・`show`・`ai logs`・`project list` / `show`・`goal list` / `show` が、`TCO_READONLY=1` でも exit 0 で、印の付いたノートを frontmatter の無いノートとして読み、ほかのノートを今までどおり出し、何も書かないこと。`project edit`・`goal edit` が前に frontmatter を足し、元の文字を全部残すこと |
| `e2e/broken-tcorc.test.ts` | 壊れた `~/.tcorc`（LEV-646）。カンマ抜けは、`list` が `tco init` を勧めずに直し方を出して exit 1、`init` が `deviceId` を引き継いで終えた実行が `done` のまま。`deviceId` が途中で切れた・手で付けた名前の時は、`init` が何も書かずに exit 1 で止まり、エラーの文のとおりに直すと通る。コメント・git の衝突・別の項目の中にある、ほかの端末の `deviceId` は拾わずに止まる。空のファイルは新しく書き、受信箱の名前を stderr に出す |
| `e2e/tcorc-replace.test.ts` | `~/.tcorc` を書く途中（LEV-688・LEV-732）。半分書いた所で強制終了しても、前の中身が 1 バイトも変わらず、終えた実行が `done` のまま。ディスクが一杯なら `io_error`・exit 1 で、Vault と HOME の全ファイルが元のまま、空いた後に打ち直すと通る。ハードリンクがあってその場で書く時に途中で失敗したら、エラーの文のとおりに `~/.tcorc` を直すと、`init`（同じ Vault・別の Vault）の後も `deviceId` が同じで、`stop` の後は `today`・`log` が通る。Windows だけ：ほかのプロセスが開いている間も書ける |
| `e2e/tcorc-denied.test.ts` | `~/.tcorc` にもホームのフォルダにも書けない時（LEV-732）。`init`・`stop`・`review`・`reset` が `io_error`・exit 1 で、原因と、コマンドに合う次にする事を言う。計測と実行ログを含む全ファイルが元のまま。権限を戻すと通る（Windows と root では飛ばす） |
| `e2e/first-device-id.test.ts` | 最初の `deviceId`（LEV-735）。`~/.tcorc` が無い時と `vaultPath` だけの時に、`tco stop` を 2 つ同時に打っても、`deviceId` と inbox のフォルダが 1 つで、2 つとも `done`（読みを遅らせて、毎回重ねる）。`init` が読んだ後に `stop` が作った `deviceId` が残る。止められた tco のロックや、同じ名前のフォルダがあっても `stop` が通る。前の版に向けるには `TCO_PARALLEL_CLI=<dist/tco.js>` |
| `e2e/package.test.ts` | 配る形（LEV-480）。`npm pack --json` の tgz が `dist/tco.js`・`README.md`・`LICENSE`・`package.json` の 4 つだけ（`.map`・`src/`・`skills/` は無い）。一時フォルダの `HOME`・`USERPROFILE`・`npm_config_cache`・`npm_config_prefix` で `npm install --global <tgz> --offline` し、入った先が同じ 4 つ（依存の `node_modules` が無い）、入った `dist/tco.js` が束ねた全パッケージ（`// node_modules/<名前>/` の印から拾う）の `<名前>@<版> (<license>)` と LICENSE の全文を持つこと、入った `package.json` の `name`・`bin`・`engines`・`publishConfig`・`license`・`prepublishOnly` と `dependencies` が無いこと。入った bin（POSIX は `<prefix>/bin/tco`、Windows は `<prefix>\tco.cmd`）で `--help`・`--version`（`package.json` の版）・`init <見本 Vault> --json`（一時 HOME に `~/.tcorc`）・`doctor --json`（`vault.source` が `~/.tcorc`）・`skills get tco`（1 行目が版の目印）。`npm pack` はビルドしない（`prepack`・`prepare` が無い）ので、`npm run test:e2e` が先に作った `dist/tco.js` を包む。Windows は `npm.cmd` と `tco.cmd` を `shell: true` で動かす（`npm.cmd` は引用符で囲まない。囲むと `%~dp0` が今のフォルダになり、npm が見つからない） |

### 手引き（`tco skills`）のずれ防止

- `tests/services/skillGuides.test.ts`：手引きのコードスパンとコードブロックの `tco …` を全部抜き出し（引用符の中の `;` や `|` では切らない）、`createProgram()` の `commands` を辿って作った「コマンド → 使えるオプション」に無いコマンド・オプションがあれば落ちる。`--…` だけのコードスパンは、同じ行に `tco …` があれば（早見表の行など）その行のどれかのコマンドに、無ければどれかのコマンドにあるかを見る。`--` の後ろの語は値として読み、そのコマンドのオプションと同じ綴りの語が `--` の後ろにあれば落ちる（オプションのつもりで書いた物が値になるため。引用符で囲んだ `'-x'` などは通る）。サブコマンドより前の `--` も落ちる（`tco project -- show --json` のように、`--` の後ろのオプションが読まれなくなるため）。`tco` の手引きにはコマンドが全部出ていること（新しいコマンドを足したら早見表に足す）、見本の `skills/SKILL.md` が README にそのまま載っていることも見る。`calendar` と `import` の手引きは、`sh` のコードブロックの書くコマンドごとに、それより前の `sh` のコードブロックか行に、引数とオプションまで同じで `--dry-run` だけを足した物が無ければ落ちる（読むだけのコマンドは `READ_COMMANDS` に並べる。新しい読むだけのコマンドを手引きに書いたら足す）。
- `e2e/skills.test.ts` の単体実行：`dist/tco.js` 1 ファイルを写した先で手引きが出ることを見る。実行時に `skills/` を読む作りに変えると落ちる。

### README と docs のリンク

- `tests/docs/markdownLinks.test.ts`：`README.md`・`AGENTS.md`・`docs/*.md`・`skills/*.md` の Markdown のリンク（`[文](先)`・画像・参照形式の `[名前]: 先`。コードブロックとコードスパンの中は除く）を全部抜き出す。HTML の `<a href>` は見ない（使っていない）。相対パスと `https://github.com/hiroyaiizuka/tco/blob/main/…` の URL は、手元にそのファイルが在ること。`#…` は、相手のファイルの見出しから GitHub と同じ規則（小文字にし、文字・結合文字・10 進の数字・`_`・`-`・空白のほかを落とし（`①` や `²` も落ちる）、空白を `-` に。同じ見出しの 2 つ目からは `-1`）で作った ID に在ること。README は npm のパッケージのページでも読まれるので、相対リンクが 1 つでもあれば落ちる。README から `docs/commands.md`・`docs/commands-ai-goals.md`・`docs/development.md` へのリンクが欠けても落ちる（利用者向けの docs を足したら、この期待値と README のリンクを足す）。
- 見出しの ID の規則は、push 済みの 8 ファイル・105 個の見出しで、GitHub が出した ID（`gh api 'repos/hiroyaiizuka/tco/contents/<path>?ref=<branch>' -H 'Accept: application/vnd.github.html'` の `id="user-content-…"`）と一致することを確かめた（2026-12-09）。`①`・`²`・`Ⓐ` のような文字は、GitHub に合わせて作られた github-slugger 2.0.0 と照らした。`docs/commands*.md` の見出しを変えると、README の早見表のリンクが切れてこのテストが落ちる。
- README のリンクは `main` の docs を指す。npm のページの README は公開した時のままなので、公開の後に docs の見出しを変えると、npm のページの早見表のリンクは見出しでなく文書の先頭に開く（ファイルの名前を変えなければ、文書は開く）。次の公開で揃う。

## 状態 × コマンドの表（combos）

タスクの状態ごとに、意味のあるコマンドを 1 つずつ打ち、どの組も同じ決まりで見る（LEV-748、`e2e/combos/`）。1 組で tco を何度も起動するので、CI の `combos` ジョブ（Linux だけ）で回し、`npm run test:e2e` では回さない（ファイルの名前が `*.spec.ts`）。

- 流し方：`npm run test:combos`（build から）。同時に動かす tco の数は `TCO_COMBOS_JOBS`（既定は CPU の数。1 以上の整数でなければ始めに止まる）。1 組だけ見る時は、build の後に `npx jest -c jest.e2e.config.ts --testMatch '**/e2e/combos/*.spec.ts' -t '^only the duplicate done start$'`。
- 決まり（`judge.ts`）。落ちた時は、反した番号と中身が出る。
  1. ① 成功と返ったら、`list`・`show`・`log` と Vault のファイルが答えと合い、期待どおりに変わっている（`claims.ts`）。期待は、打つ前の Vault と固定の時計から作る（答えと記録を互いに比べるだけだと、両方が同じだけずれた時に通る）。`list` に出る行は、画面にも出る（`board.ts`。規則は `tests/integration/plugin-board.ts` を使う）。
  2. ② 計測・終えた記録・時刻・コメントが、頼んでいないのに消えない・変わらない。元の行と複製の両方が計測中の状態（`both started`・`both started in Obsidian`）では、片方を止めても・取り消しても、もう片方の計測が、始めた時刻も含めて同じまま。`both started` では、もう片方のコメントも同じまま。計測を始める順は、2 つの状態で逆にしてある（ファイルの中の順番で選ぶ壊れ方を落とすため）（LEV-766）。
  3. ③ ほかのタスク・日・行と、プラグインだけが使う項目が変わらない。
  4. ④ 失敗したら何も書いていない。書いてから断る組（`says`）は、書いた事と、エラーの文に出る事の両方を求める。
  5. ⑤ もう一度打っても、二重にも消えもせず、答えの `code` も決まっている（成功でない時は `again`）。
  6. ⑥ 読むだけのコマンドと `--dry-run` は書かず、`--dry-run` は本番と同じ答えになる（毎回作る ID は `makes` に書く）。
- 組の足し方：`table.ts` の状態の所に、コマンドと期待を 1 つ書く。`ok()` は成功、`no('conflict')` は断って何も書かない。そのコマンドがいつも変える物は `commands.ts` にあり、その状態でだけ変わる物を `ok('+mark today hidden own')` のように足す。`+` は 1 つ増える、`-` は 1 つ消える、`~` は項目が変わる（`~note own target_date` のように、ノートは本文 `body` と frontmatter の 1 キーずつ、記録とタイマーも 1 項目ずつ。名前は `facts.ts`）。2 つ目（`#2`）は、`#2` まで書いた時だけ許す。期待は `docs/commands.md` とプラグインの動きから書き、今の出力を写さない。
- 状態の足し方：`oneOffStates.ts` か `otherStates.ts` に、作り方と、一覧に出るはずの行を書く。Obsidian が残す記録は `obsidian.ts` の関数で作る（形の取り元のクラス名を注釈に書く）。
- 今ある不具合に当たる組は、`stillFails('LEV-…', 直った後の期待, 出る文…)` で入れる。出る文が 1 つでも違うと落ち、直った時も、印を外すまで落ちる。直す PR で `ok()` か `no(…)` に書き換える。
- **「まだ落ちる」組の不具合を直したら、印を外して手元で流す**（`npm run check` と `npm run test:e2e` では流れないので、push するまで気付けない）。当たる組は `grep -n 'LEV-…' e2e/combos/table.ts` で探し、書き換えた後に `npm run test:combos`。
- 時計は、tco を 1 回起動するごとに、決まった日時で止める（`box.ts` の `CLOCK`）。いつ流しても同じ日になり、0 時をまたいでも落ちない。`claims.ts` は、次の時刻を、打つ前の状態とこの時計から作った期待と、幅を持たせずに比べる：`start` の計測の始まり、`stop` の記録の始まり・終わり・長さ（`actualMinutes` も）と `recordedAt`、途中のコメントの時刻。ほかの時刻（コメントの `updatedAt`、`reset` の `recordedAt`、削除と戻しの印、複製の作成時刻、`slotOverridesMeta` の `updatedAt`）は比べていない。遅い実行機でも同じ結果になる（LEV-766。前は時計が進み、60 秒までのずれを通していた）。日時には 0 でない秒とミリ秒を入れてあり、秒を切り捨てる壊れ方も落ちる。1 回の起動の中で時計を 2 度読み、その間に進んだ分だけずれる壊れ方は、この表では見えない。
- `tco today` の `yesterdayUnfinished` は、打つ前の Vault の昨日の一覧・記録・計測から作った期待と比べる（`claims.ts` の `leftFromYesterday`）。昨日の未着手がある状態は `left from yesterday`。残りが 2 件と、残りに入らない物（今日終えた・今日の一覧に未着手で出ている・昨日の一覧から消した）が 1 件ずつある。並び順は見ない。
- `tco move --date` は、別の時間帯へ動かしてあった行（`in another slot`）で、時間帯の上書きが行き先の日に付いてきて、元の日に残らない事も見る。
- `combos` ジョブは、始めから終わりまで 3 分以内に保つ。日本時間の 0 時の直前には最長 181 秒の待ち（[CLI E2E](#cli-e2e)）が足されるので、3 分まで伸びると上限の 6 分を超える（今の最長 133 秒なら、余りは 46 秒）。伸びてきたら、`combos` だけ待ちを外す（時計を止めてあるので、待たなくてよい）か、`check.yml` の上限を上げる。

## 実機 E2E（plugin-e2e）

tco は、プラグインが読み戻すファイルに書き、月の `-state.json` を突いて（poke）開いているビューに読み直させる作り。ファイルの形だけでは「画面に出る」ことまでは分からないので、本物の Obsidian で確かめる。

- 置き場：`e2e-plugin/`（Playwright。設定は `e2e-plugin/playwright.config.ts`）。起動まわり（`e2e-plugin/obsidian/`）は [obsidian-plugin-harness](https://github.com/hiroyaiizuka/obsidian-plugin-harness) の `e2e/obsidian/` の写し。`launch-plan.ts` の試験は `tests/e2e-plugin/launch-plan.test.ts`（`npm test` で回る）。
- 1 テストごとに：`tests/fixtures/vault` を `os.tmpdir()` の下に複製 → `.obsidian/plugins/taskchute-plus/` に固定版のプラグインを置き、`community-plugins.json` と信頼の印を入れて Obsidian を起動 → `tco add` → TaskChute のビューを開く → tco を子プロセスで実行（`e2e/tco.ts` の `runTco`。`--vault`・`TCO_VAULT_PATH`・`HOME` は一時フォルダ）→ 画面が変わるのを待つ（10 秒以内）→ 確かめる。Obsidian の console にエラーが出たら、そのテストは落ちる。
- tco と Obsidian はどちらも `TZ=Asia/Tokyo` で動かす（「今日」を揃えるため）。

| テスト | 確かめること |
| --- | --- |
| `home.spec.ts` | プラグインが制限モードの外で読み込まれ、信頼の確認が出ない。Obsidian から見た HOME が専用の一時 HOME で、ランナーの HOME と違う。CI ではランナーの本物の HOME に `.obsidian-cli.sock` が無い |
| `start-stop.spec.ts` › start | `tco start` で行が running（停止ボタン・経過時間が動く）。行の `data-instance-id` が `running-task.json` の記録の instanceId |
| › stop | `tco stop` で行が done、実績時間が出る。tco の inbox の 1 行が `YYYY-MM-tasks.json` に畳まれる。ログ（ヒートマップ）の今日の明細に出る |
| `handover.spec.ts` | 画面で開始 → `tco stop` で done、実行ログの startTime が画面で開始した時刻。`tco start` → 画面の停止ボタンで done、tco の inbox に行は無く、プラグインの端末の inbox に entry がある |
| `comments.spec.ts` | 実行中コメント（💬 のポップオーバーに 2 件）、今日のコメント（`dayCommentsEnabled` を入れ、右下のボタンのウィンドウ）、`stop --comment --focus --energy` と `review` が完了モーダル（本文と星）に出る |
| `reset.spec.ts` | `tco start` → `tco stop` で done の後、`tco reset` で行が idle に戻り、プラグインが tco の delete 行を畳んでスナップショットからその実行が消える。開き直しても idle、`tco list` も idle。`tco start` → `tco reset` で running から idle、`running-task.json` が空 |
| `delete.spec.ts` | 画面の ▶ で始めた 1 回限りのタスクは、計測中の `tco delete` が exit 1。`tco stop` の後の `tco delete` で、画面の行が消え、開き直しても出ず、`tco list` にも無い。ノートは残り、`tco restore` で done の行に戻る |
| `restore.spec.ts` | `tco routinize` したルーチンを画面の「Delete task」で消し（ノートは残る）、`tco restore` で行が画面に戻る（poke なし。プラグインが state.json を監視して restoredAt を採る）。開き直しても出て、`tco list` にも出る |
| `persistence.spec.ts` | tco だけ・画面だけ・画面 → tco の 3 本と各コメントの後、ビューを開き直して畳んでも、行は全部 done、`comments` と実行ログの entry が全部残り、`tco list` も同じに読む |
| `ai-task.spec.ts` | プラグインの形の AI ノート（`ai_task: true`）が盤面に行として出て idle、`tco list` で `isAiTask: true`。`tco start`（`--timer-only` なし）は exit 1 で、`running-task.json` は空のまま、行も idle のまま。🤖 の行飾りと AI の実行は Pro ライセンスが要るので見ない（CI に無い） |
| `add-ai.spec.ts` | `tco add --ai --host codex --args --cwd --prompt`（`#` 行入り）のノートを、Obsidian の metadataCache が `ai_task: true`・args の配列・cwd と読み、見出しは `# 名前` と `## Prompt` の 2 つだけ（プロンプトの `#` 行が節を切らない）。盤面に行として出て idle、`tco list` で `isAiTask: true`。何も起動しない（`running-task.json` は空） |
| `ai-control.spec.ts` | 一時 `bin/` の stub `pgrep` / `xdg-open` 越しに `tco ai start` が発火した `obsidian://taskchute` URI を `window.OBS_ACT` で本物の Obsidian＋TaskChute プラグインへ渡し、プラグインが `TaskChute/Log/ai-requests/<requestId>.json` に書いた `{ ok: false, reason: "unlicensed" }` を tco が読んで消費削除し `code: "conflict"`・`reason: "unlicensed"`（exit 1）で返ることを検証 |
| `ai-schedule.spec.ts` | `add --ai --time 09:00` の行が盤面に出て、ビューが読んだ行の frontmatter の `scheduled_time` が `09:00`。`tco ai schedule --at 23:59` の後、Obsidian の metadataCache（自動実行の候補探しが読む物）が `scheduled_time: 23:59` と今日の `target_date` を読み、ビューを開き直すと同じ行が 1 つだけ idle で出て、ビューが読んだ行（`runDueAmbientAiTasks` が読む物）も `23:59`。`tco list` も同じ。行の時間帯は見ない（プラグインは時刻を過ぎた idle の行を今の時間帯へ寄せる）。自動実行は Pro ライセンスが要るので見ない。何も起動しない（`running-task.json` は空） |
| `plural-folders.spec.ts` | 新しい Vault（空、複数形 `TaskChute/Tasks`・`TaskChute/Logs`）で、`tco add` したタスクが画面に出て、`tco start`・`tco stop` が running → done になり実行ログへ畳まれ、単数形フォルダを作らない |
| `projects.spec.ts` | プラグインのプロジェクトの「Edit」画面（Pro の判定だけ試験の間 true にする）で AI への指示を保存し、プラグインが作った AI の部屋の `AGENTS.md` を `tco project show` が読み、本文が画面を開き直して出る本文（`ProjectInstructionsStore.read`）と一致する。表示名・つながるタスクの名前と並びが画面と同じ、`linkValue` が Obsidian の `fileToLinktext` と同じでタスクから解けるとこのプロジェクト、`tco project list` の全項目 |
| `goals.spec.ts` | プラグインの「Create goal」モーダルで作ったゴールとプロジェクト・タスクを `GoalTreeView` で開き、`tco goal list` / `tco goal tree` / `tco doctor` が木の形・並び順（`compareGoals`）・期限・件数までプラグインと一致することを確かめる。`tco goal show` の子・プロジェクト・タスク（`source`・`projectPath`・`taskId`）がプラグインの木の同じゴールの節と一致し、プラグインのテンプレートの見出しに書いた目的・達成ラインを読めることを確かめる |
| `goal-link.spec.ts` | プラグインのモーダルで作ったゴールに `tco add --goal` / `tco edit --goal` / `--no-goal` でつないだタスクが、`GoalTreeView` のそのゴールの下に出る（自身のゴールは `task`、プロジェクトに任せた add は `project`、外したタスクは出ない）。`tco goal show` のタスクも木と同じ。ノート名が重なるゴール（ゴールより深い所に同じ名前、別の場所に大文字小文字違い）と NFD の名前のゴール（別の場所に NFC の同じ名前）を含め、tco が書いた `goal` の行が、Obsidian の `fileToLinktext(goal, task, true)` と `processFrontMatter`（プラグインの `setNoteGoal` の中身）で書き直した行と同じ |
| `goal-write.spec.ts` | プラグインの `createGoalViaModal` で作ったゴールノートと `tco goal add`（`--parent`・`--due` あり／なし）で作ったゴールノートがバイト単位で完全一致すること。`tco goal add` / `tco goal edit`（`--parent`/`--no-parent`・`--status`・`--due`/`--no-due`・`--purpose`・`--success-line`・`--order`）の結果が `GoalTreeView`（親子の木・兄弟の並び順・状態・期限）および AI タスク初回プロンプト（`pluginPrompt` のゴールの道筋）にそのまま反映されること。あわせて `tco goal log --task` で追記した行のタスク wikilink が Obsidian の `metadataCache` で正しく解決され、後続の `goal edit --success-line` でも記録が消えないこと |
| `project-add.spec.ts` | ライセンス無し（CI のまま）で、プラグインのボードの `createProject`（＋`setNoteGoal`＋`ProjectInstructionsStore.save` で部屋）と `tco project add` で同じ名前のプロジェクトを交互に作り、名前が ` `・` 1`・` 2` と続き、tco のノートがプラグインのノートと、部屋のパスを差し替えればバイト単位で同じ。`projectTemplatePath`（`title`・`order`・`created`・自前のキー・flow の配列・本文）を設定した後も同じ。部屋の `CLAUDE.md` と空の `sources/` がプラグインの部屋と同じで、`AGENTS.md` はプラグインが自分で空にした部屋と同じ 0 バイト。開いたボードに tco のプロジェクトのカードが tco と同じ名前・列で出て、`GoalTreeView` のゴールの下に全プロジェクトが出る。`edit --project <linkValue>`（`[[ノート名]]` と、同じノート名がほかにある時の `[[パス]]`）でつないだ AI タスクがゴールの木のそのプロジェクトの下に出て、プラグインの `aiTaskManager.prepareRun(file).prompt` が `tco context --format prompt` の文面＋進み具合の 1 行＋依頼と 1 文字ずつ同じで、空の `AGENTS.md` からは何も入らない（ここからライセンスを試験の間だけ有効にする）。テストが tco の部屋の `AGENTS.md` に本文を書くと、依頼文に「# Project instructions」が入って `tco context --format prompt` と 1 文字ずつ同じになり、プロジェクトの「Edit」画面の指示の欄に同じ本文が出る |
| `project-edit.spec.ts` | `tco project edit` で変更した `--status`・`--goal`／`--no-goal`・`--instructions`（部屋ありの上書き・空消し、部屋なしからの部屋作成、旧指示ノート `taskchute_kind: project-instructions` からの部屋移行＋`.trash/` 移動）が、プラグインのプロジェクトボード（カードの状態列）・ゴールの木・プロジェクト編集ダイアログの `.project-instructions-input`・AI タスク初回プロンプト（`pluginPrompt`）に正しく反映される |
| `project-note-log.spec.ts` | 日本語 UI（`language: 'ja'`）で、同じプロジェクトにつながるタスクに対してプラグイン画面から書いた実行中コメント／完了コメントと、`tco comment`・`tco stop --comment`・`tco review --comment` で書いたログがプロジェクトノートの `## ログ` 節に同じ書式で綺麗に並ぶこと、`tco comment` で書いたプレーン Markdown の実行中コメントをプラグイン画面のコメントポップオーバーから編集・削除するとプロジェクトノート側も連動して更新・整理されること |
| `context.spec.ts` | 4 段のゴール（目的が 2000 字のゴールを 2 つ入れて道筋を 3000 字より長くする）と 4000 字より長い AI への指示のプロジェクトにつながる AI タスクで、プラグインの `aiTaskManager.prepareRun(file).prompt`（本物の最初の依頼文。AI の機能と headless の実行を入れ、claude は何もしない stub、Pro の判定だけ試験の間 true にする）が、`tco context --format prompt` の道筋＋プラグインが足す進み具合の 1 行（ja の文面）・指示・タスクの依頼文を `\n\n---\n\n` でつないだ物と 1 文字ずつ同じ。ゴールの無いプロジェクトのタスクでは、依頼文が `tco context --format prompt` の指示＋依頼文と同じ。道筋が下の 3 段だけ（いちばん上のゴールは出ない）、縮めた印（「…」）、続きのノートの案内、プロジェクト名がノート名であることも見る。進み具合の 1 行が無ければちょうど 3000 字になる道筋（目的の長さを tco の出力から決める）では、プラグインがその 1 行を数えて目的を縮め、tco も同じに縮める。部屋に `MEMORY.md` があっても、依頼文はプラグインと同じ（どちらもメモリを入れない）で、`tco context --json` の `memory` にだけ出る。ほかのアプリが BOM つきで保存したゴールのノートと指示のノート（Obsidian を通さずディスクに書く）でも、プラグインは BOM を外して読み（目的が読め、指示に frontmatter が入らない）、tco と 1 文字ずつ同じ。何も起動しない |
| `task-actions.spec.ts` | `tco add` で `--action-url`（既定 `obsidian` と `--open-in browser`）および `--action-ai` を付けたタスクにプラグイン画面の `.task-actions-badge`（⚡）が出て、`.modal.task-actions-modal` に URL・`open_in`・AI タスクが正しく読まれること。プラグインの ⚡ モーダルで保存した `task_actions` YAML と `tco` の YAML がバイト一致すること。`window.open` と `electron.shell.openExternal` をモックした上で ▶ を押すと `obsidian` 指定は `window.open`、`browser` 指定は `electron.shell.openExternal` へ渡ること。`tco edit --no-action` で ⚡ バッジが消え ▶ で発火しないこと |
| `subtasks.spec.ts` | プロジェクト配下の親→子→孫・ゴール直下の親→子を `tco add --parent` で作成し、`GoalTreeView`（`leaf.view.tree` と展開後の DOM 行）に入れ子で表示されること。同名ノートが別フォルダにあるケースを含め Obsidian の `fileToLinktext` と `tco` の `parent_task` が一致し `getFirstLinkpathDest` で親へ解けること。`tco edit --no-parent` でトップレベルへ戻ること |
| `external-marker.spec.ts` | `tco add --source gcal --source-id` のタスクを、Obsidian の metadataCache が `external_source`・`external_id` を文字列と読み、今日の一覧に出て ▶ で running・■ で done、実行ログに畳まれる。同じ目印の 2 回目は `alreadyExists: true` で同じ taskId、`tco show` の目印と `done`。ID `12345`・`2026-12-14`・`true`・`null`・`0x1F`・`evt: 1 #2`・`123_456`・`1_000`・`0b101` の 9 つのノートを、プラグインの ScheduledTimeModal と同じ `processFrontMatter`（`scheduled_time` を書く）で書き直しても、目印の 2 行が残り metadataCache は同じ文字列と読み、`tco add` はどれも `alreadyExists: true` で同じ taskId と新しい `scheduledTime` を返す。LEV-516：Obsidian の `adapter.stat` の `ctime` が Node の `Math.round(birthtimeMs)` と同じで、chmod で動く Node の `ctime` とは違う。プラグインの `clearTaskTargetDate` と同じ `processFrontMatter` で `target_date` を消しても作成時刻は変わらず、開き直した一覧に行が残り、`tco list` に出て、`tco add` は同じ taskId を返しノートもタスクフォルダの中身も変えない |
| `talk.spec.ts` | 実機 Vault で親子ゴール・プロジェクト（空 `AGENTS.md` の AI 部屋）・並びの違う既存タスク 3 件を作り、`tco goal talk` / `tco project talk` が実機パス・`subject: 'goal'` 道筋・`AGENTS.md` パスを出力すること。既存タスクは、プラグインが依頼文に渡す元（`GoalTreeView.lastTasks` をプロジェクトで絞った名前）と tco の一覧を集合で比べる（並びはプラグインが Obsidian の列挙順、tco がパス順なので比べない）。案A の `tco goal add --parent` / `tco project edit --instructions` / `tco add --project` を依頼文から取り出して、書かれたとおり（`tco.runAsWritten`。`--vault` を後ろに足さないので末尾の `-- '<…>'` が崩れない）に `--dry-run` → 本実行し、実機 `GoalTreeView` に反映されること（タスクを足した後も集合が一致すること）。プラグインには AI を起動せずに依頼文そのものを取り出す道が無いので、依頼文の文面は単体テスト（`tests/services/goalTalkPrompt.test.ts`。プラグインのソースから写した期待値）で比べる |

### CI だけで回す

手元（Mac）では回さない。`npm run test:plugin-e2e` は macOS と Windows では、`PLUGIN_E2E_ALLOW_LOCAL_DISPLAY=1` が無ければ何も作らずに止まる（`launch-plan.ts` の `assertLocalRunAllowed`）。この変数を手元で付けない。確かめは push して CI の `plugin-e2e` の結果で見る。失敗したら、スクリーンショット・console・Vault の `TaskChute/Log`（または `TaskChute/Logs`）が artifact `plugin-e2e-results` に上がる。

`persistence.spec.ts` のコメントが消えて落ちた時は、まず時刻を見る。TaskChute 3.1.3 は、時間帯の境目（見本の設定では日本時間 0:00・8:00・12:00・16:00。UTC の 15:00・23:00・3:00・7:00）をまたぐと、日の記録を手元の古い内容で書くことがある（原因は LEV-665）。流し直す時は、落ちた理由を PR の結果コメントに残す。

- なぜ：2026-11-29、プラグインの実機 E2E が起動した Obsidian が本物の HOME を使い、起動のたびに `~/.obsidian-cli.sock` を作り直し、終わるときに消していた。オーナーの Obsidian の CLI が切れ、それを使う bot が止まった。テストの Obsidian のウィンドウもオーナーの画面に出た。なので起動する Obsidian は必ず専用の一時 HOME と専用の `--user-data-dir` を持ち（本物の HOME を渡す選択肢は無い）、手元では起動しない。
- 起動する Obsidian に渡す環境変数は、`launch-plan.ts` の許可した物だけ（`HOME`・`XDG_*`・`APPDATA` は一時 HOME の下を指す）。

### 固定版の上げ方

- Obsidian：`e2e-plugin/obsidian/paths.ts` の `OBSIDIAN_VERSION` と `OBSIDIAN_APPIMAGE_SHA256` を一緒に変える（値は `gh release view v<版> -R obsidianmd/obsidian-releases --json assets` の `digest`）。AppImage がある版だけ（Android だけのタグがある）。
- TaskChute プラグイン：同じファイルの `PLUGIN_RELEASE`。`tag` と、3 ファイルの `sha256` を一緒に変える。値は `gh release view <tag> -R hiroyaiizuka/taskchute-for-obsidian --json assets` の `digest`。digest が違うと global-setup が止まる（差し替えられた物を黙って試さない）。現在は `3.1.3`。
- どちらも、CI のキャッシュの鍵は `paths.ts`・`libs.ts` のハッシュと OS なので、上げれば取り直す。

## 守ること

- 単体テストは HOME を一時フォルダにし `os.homedir()` を差し替える（`tests/setup-home.ts`）。PR #3 の作業中、jest がファイルごとに `process.env` を複製するため `os.homedir()` が本物の HOME を返し、テストが本物の `~/.tcorc` に deviceId を書いた。本物の HOME に届くテストを書かない。

## 手で試すとき

本物の Vault には打たない。裸の `tco` も打たない（`~/.tcorc` が本物の Vault を指している）。

```sh
tmp=$(mktemp -d)
cp -R tests/fixtures/vault "$tmp/vault"
mkdir "$tmp/home"
npm run build
HOME="$tmp/home" TCO_VAULT_PATH="$tmp/vault" node dist/tco.js list 2026-02-26 --json --vault "$tmp/vault"
```

見本 Vault を残して何度も試すなら、`test-vault/`（git 管理外）に複製して使う。

## リリース手順

npm の `@hiroyaiizuka/tco` を出す手順。打つのはオーナー。エージェントは `npm publish` を打たない（`--dry-run` も）。取り消せないのは 7 の `npm publish` だけ（同じ版は二度と出せない）なので、ほかを全部済ませてから最後に打つ。

1. main が最新で、CI の 11 ジョブ（`verify`・`check`×3・`e2e`×3・`keep-day`・`combos`・`install-smoke (windows-latest)`・`plugin-e2e`）が緑であることを確かめる（`git fetch origin` の後に `gh run list --workflow check.yml --branch main --commit "$(git rev-parse origin/main)" --json headSha,status,conclusion`。`completed` と `success` が出れば緑。`[]` はまだ走っていない。`--workflow` が無いと、別の短い workflow の成功を緑と読み違える。`.github/workflows/check.yml` は main への push でも 11 ジョブを全部回す）。手元が main で、同じコミットにいる事を `git status -sb` の 1 行目で見る（`## main...origin/main` だけなら同じ。`[behind N]` だけが付けば `git pull --ff-only` で揃え、新しい先端の CI から見直す。`ahead` が付けば止まり、余分なコミットを `git log origin/main..HEAD` で見る。別のブランチや detached なら、main に切り替えて見直す）。
2. 1 で緑を見たコミットが手元の HEAD のままの時に（`npm version` は HEAD の上に版のコミットを作る）、版を上げる：`npm version patch`（機能を足した版は `minor`）。作業ツリーがきれいでないと止まる。`package.json` と `package-lock.json` の版を上げ、`"version"` スクリプト（`scripts/sync-skill-version.mjs`）が `skills/SKILL.md` と `README.md` の `<!-- tco-skill <版> -->` を新しい版へ同期して `git add` した上でコミットし、タグ（`0.1.1` の形。`.npmrc` の `tag-version-prefix=""` で `v` なし）を打つ。`tco --version`・`tco doctor`・同梱手引きの版の目印はビルドが `package.json` の版を埋め、`skills/SKILL.md` と `README.md` の同期漏れは `tests/services/skillGuides.test.ts` が検知する（テストが版を決め打ちすると `tests/utils/version.test.ts` が落ちる）。
3. `npm ci` で `node_modules` を `package-lock.json` に揃えてから、`npm run check`（`npm publish` の `prepublishOnly` でも走るが、先に手で見る）。束ねる依存（commander・gray-matter・js-yaml とその下）の版が `package-lock.json` と違うと、ビルドが `run npm ci` で止まる（CI が試していない版を `dist/tco.js` に入れて配らないため）。落ちたら、2 のコミットとタグを手元で戻し（`git tag -d <版>` → `git reset --hard HEAD~1`）、直す PR を通してから 1 に戻る。
4. `npm pack --dry-run` で中身を確かめる。`dist/tco.js`・`README.md`・`LICENSE`・`package.json` の 4 つだけ。
5. （任意。`e2e/package.test.ts` が同じことをしている）一時フォルダに入れて版を見る。

   ```sh
   tmp=$(mktemp -d)
   npm pack --pack-destination "$tmp"
   HOME="$tmp" npm_config_cache="$tmp/cache" npm install -g "$tmp"/hiroyaiizuka-tco-*.tgz --prefix "$tmp/prefix"
   HOME="$tmp" TCO_VAULT_PATH="$tmp" "$tmp/prefix/bin/tco" --version
   ```

6. `git push --atomic origin main --follow-tags`。main が先に進んでいて拒まれたら、3 と同じに版のコミットとタグを戻して 1 に戻る（npm にはまだ何も出ていない）。`--atomic` が無いと、main が拒まれてもタグだけが GitHub に残る（2026-12-09 に手元の bare リポジトリで確かめた）。
7. 6 で push した版のコミットで、CI の 11 ジョブが緑になるのを待つ（1 と同じコマンドの `--commit` を、その版のコミットの `"$(git rev-parse HEAD)"` にして見る。`prepublishOnly` が回すのは `npm run check` だけで、tgz の中身を見る `npm run test:e2e`・`install-smoke` と `plugin-e2e` は回らない）。赤なら `npm publish` を打たない。直す PR を通してから、次の版（`npm version patch`）で 1 からやり直す（GitHub に残った版のタグは、npm に出なかった版の印としてそのままでよい）。緑なら `npm login`（`hiroyaiizuka` のアカウント。2FA）→ `npm publish`。`publishConfig.access: public` が効くので `--access public` は要らない。`prepublishOnly` が `npm run check`（build まで）を回してから包む。
8. 本番の実行ファイル（`~/tco`。iCloud の同期の外に置いた git の clone で、開発用の `~/orca/tco` とは別）を本人が更新する。Evergreens の bot が `tco` を打たない時に打つ（入れ替えの一瞬、書きかけの `dist/tco.js` を読む事がある）。流している間は `~/tco` を触らない。エージェントは次のスクリプトを `~/tco` の外のファイルに置き、オーナーには `zsh <ファイル>` の 1 行だけを渡す（長い 1 行は、貼り付けで崩れたり読めなかったりする）。変えるのは `SHA` と `check` の中だけ。

   ```zsh
   SHA=<SHA>
   check() { # $1 は確かめる tco、$T/v は一時フォルダの見本 Vault
     has 'that no note links to' "$1" project add --help &&
     has 'and its memory' "$1" project show --help &&
     printf '{"taskExecutions":' > "$T/v/TaskChute/Log/$(date +%Y-%m)-tasks.json" &&
     has 'Execution log snapshot is broken' "$1" list --vault "$T/v" --json &&
     has 'Wait until the AI runs of tasks end' "$1" ai wait --help &&
     has 'Leave one question for a person' "$1" ask --help &&
     has 'tco-skill import' "$1" skills get import
   }

   # ここから下は変えない
   D=~/tco OLD= WAS= T= SWAP=
   has() { # 一時の HOME と見本 Vault で打ち、出力に $1 の文があるかを見る
     local want=$1 out; shift
     out=$(HOME="$T" USERPROFILE="$T" TCO_VAULT_PATH="$T/v" TCO_DISABLE_LIVE_URI=1 "$@" 2>&1 </dev/null | LC_ALL=C tr -s ' \n' ' ')
     [[ $out == *"$want"* ]] || { echo "見つからない：$want"; return 1; }
   }
   git_alone() { # Ctrl-C と端末を閉じた知らせが届かない別のセッションで、git を最後まで動かす
     perl -MPOSIX -e 'setsid() or die "setsid: $!\n"; exec @ARGV or die "$ARGV[0]: $!\n"' git -C "$D" "$@"
   }
   at() { # ~/tco の HEAD が $1 で、git status（追っていないファイルは $2）が $3 と同じか
     # 中断を無視にしてから呼ぶ。$( ) の中には無視が効かないので、ファイルに書いてから読む
     git_alone rev-parse HEAD > "$T/head" && git_alone status --porcelain --untracked-files=$2 > "$T/status" &&
       [ "$(<"$T/head")" = "$1" ] && [ "$(<"$T/status")" = "$3" ]
   }
   tco_path() { # PATH の tco の実体。nodenv の shim なら、shim が選ぶ物の実体
     local p=$(whence -p tco)
     [[ $p != */shims/tco ]] || p=$(NODENV_ROOT=${p:h:h} nodenv which tco)
     print -r -- ${p:A}
   }
   stop() {
     trap '' INT TERM HUP # 戻している途中では止めない
     echo
     if [ -n "$SWAP" ]; then
       if cp "$T/old.js" "$D/dist/tco.js" && cp "$T/old.js.map" "$D/dist/tco.js.map" &&
         chmod +x "$D/dist/tco.js"; then
         if at "$OLD" all "$WAS"; then
           echo "前の版に戻しました。"
         else
           echo "tco は前の版に戻しました。~/tco の git のファイルは、始めた時と違うか、読めません（手元の変更は消していません）。"
           echo "この画面をそのまま見せてください。今の HEAD：$(<"$T/head")"
         fi
       else
         echo "前の版に戻せませんでした。この画面をそのまま見せてください。"
         echo "止まった理由：$1"
         git_alone rev-parse HEAD > "$T/head"
         echo "前の版：$OLD、写し：$T/old.js と old.js.map、今の HEAD：$(<"$T/head")"; exit 1
       fi
     fi
     echo "止まりました：$1"
     [ -z "$T" ] || echo "一時フォルダは残してあります：$T"
     [ -z "$OLD" ] || echo "tco は前の版（${OLD:0:8}）のまま使えます。"
     exit 1
   }
   trap 'stop "途中で中断されました"' INT TERM HUP

   [[ $SHA =~ '^[0-9a-f]{40}$' ]] || stop "SHA が 40 桁ではありません：$SHA"
   cd "$D" && [ -x dist/tco.js ] || stop "~/tco に、今の版の dist/tco.js がありません"
   [ "$(tco_path)" = "${D:A}/dist/tco.js" ] || stop "PATH の tco が ~/tco/dist/tco.js ではありません：$(tco_path)"
   OLD=$(git rev-parse HEAD) || stop "~/tco の今のコミットを読めません"
   [ -z "$(git status --porcelain --untracked-files=no)" ] || { git status --short --untracked-files=no; stop "~/tco のファイルに手を入れた跡があります"; }
   WAS=$(git status --porcelain --untracked-files=all) || stop "~/tco の今の状態を読めません"
   git fetch origin || stop "GitHub から新しい版を取れません"
   [ "$(git rev-parse "$SHA^{commit}")" = "$SHA" ] || stop "SHA が、GitHub にあるコミットの物ではありません（タグの ID は使えません）：$SHA"
   git merge-base --is-ancestor "$SHA" origin/main || stop "SHA が、GitHub の main に入っているコミットではありません：$SHA"
   T=$(mktemp -d) && mkdir "$T/new" && git archive -o "$T/new.tar" "$SHA" && tar -xf "$T/new.tar" -C "$T/new" &&
     cp -R "$T/new/tests/fixtures/vault" "$T/v" || stop "一時フォルダに新しい版を置けません"
   (cd "$T/new" && npm ci && npm run build && chmod +x dist/tco.js) || stop "新しい版を組み立てられません"
   check "$T/new/dist/tco.js" || stop "組み立てた版が、確認に通りません"
   cp dist/tco.js "$T/old.js" && cp dist/tco.js.map "$T/old.js.map" || stop "今の版のコピーを取れません"
   SWAP=1
   cp "$T/new/dist/tco.js" dist/tco.js && cp "$T/new/dist/tco.js.map" dist/tco.js.map && chmod +x dist/tco.js || stop "新しい版に入れ替えられません"
   check tco || stop "入れ替えた後の tco が、確認に通りません"
   trap '' INT TERM HUP # ここからは、中断されても最後まで進む
   at "$OLD" all "$WAS" || stop "~/tco が始めた時と違うか、読めません"
   git_alone checkout -q --detach "$SHA" && at "$SHA" no "" || stop "~/tco の git を新しい版にできません"
   echo; echo "できました：tco は ${SHA:0:8} になりました（前は $OLD）"
   echo "一時フォルダは残してあります：$T"
   ```

   - 一時フォルダで build と確認を済ませ、`dist/` の 2 ファイルを入れ替え、PATH の `tco` で同じ確認をしてから、最後に `~/tco` のコミットを替える。コミットを替える前に失敗するか Ctrl-C で止めると、前の版のまま、または `dist/` を写しから戻して「止まりました」と出る（戻せなかった時だけ「前の版に戻せませんでした」と出る）。コミットを替える間の Ctrl-C は効かず、最後まで進む。
   - `~/tco` の git は、始めた時のままの時だけ、`-f` なしの checkout で替える。流している間に手が入っていたら、触らずに止まる。その checkout が途中で失敗した時は、`tco` は前の版で動き、git のファイルは混ざったまま残る（画面に「始めた時と違うか、読めません」と今の HEAD が出る）。人が見て直す。前の版へ戻すファイルも、手の入ったファイルがあると止まるので、混ざったファイルを直してから使う。この後に打ち直すと、画面の「前の版」は、HEAD から読むので動いている版と違うことがある。動いている版は、最初に止まった画面の 8 桁で見る。前の版へ戻す時も、最初に作った戻すためのファイルを使う。リンクと `~/tco/node_modules` は触らない（`dist/tco.js` は依存を束ねてあるので使わない）。
   - `SHA` は反映するコミットの 40 桁（ブランチの名前は、fetch で動かない手元のブランチを指すので使わない。注釈付きタグの ID も 40 桁だが、コミットではないので止まる。main に入っていないコミットでも止まる）。`check` は前の回の確認（上は 2026-12-24 の反映の物）を残し、その回で増えた動きを足す。足すのは、読むだけの物か `$T/v` に向けた物だけ。
   - 戻すためのファイルも一緒に作っておく。同じスクリプトの `SHA` を前のコミット（反映の前の `git -C ~/tco rev-parse HEAD`。これも main に入っている事）にし、`check` から前の版に無い確認を外した物。反映の前に 1 度だけ作り、checkout が途中で失敗した後も、最初に作った物を使う（作り直すと、HEAD が新しい版になっていて、戻す先を間違える）。
   - 渡す前に、一時の HOME に本番と同じ形（前の版を build した clone と、下の 4 本のリンク）を作り、成功・もう一度・戻す・途中の失敗（build、`dist/` の入れ替えの途中、入れ替えた後の確認、最後の `git checkout`）・それぞれの間の Ctrl-C・確認の間の `~/tco` の編集・GitHub につながらない・始める前から手元に変更がある・端末を閉じた・前の版に戻す事もできない、を流す。オーナーの端末に近い形（`LANG=ja_JP.UTF-8`、疑似端末）で流し、どの場面でも終了コードと最後の文を見て、黙って終わる物が無い事を確かめる。
   - `~/tco` には何も置かない。移す前の置き場 `~/Desktop/tco` は 2026-12-24 の時点でもう無い（作り直さない）。npm で入れる形（`npm install -g @hiroyaiizuka/tco@<版>`）への切り替えは確かめていない。
   - `~/tco` もリンクも無い所に初めて置く時だけ、次を打つ。clone の後で失敗したら、そのまま打ち直しても clone で止まるので、できかけの `~/tco` を消してから打つ。`SHA` が main に入っているかを見るのは上の更新のスクリプトだけで、このブロックは見ない。打つ前に、main のコミットの 40 桁かを自分で確かめる。新しく build した `dist/tco.js` には実行の権限が無いので、`chmod +x` が要る。`npm link` は、`bin/tco` が既にあると `EEXIST` で止まるので使わない。`~/tco` を直に指すリンクは 22.23.4 の `bin/tco` と 20.8.0 の `lib/node_modules/tco` の 2 本で、残りの 2 本は後者をたどる。

     ```zsh
     (SHA=<SHA> V22=~/.nodenv/versions/22.23.4 V20=~/.nodenv/versions/20.8.0 &&
       git clone https://github.com/hiroyaiizuka/tco.git ~/tco && cd ~/tco && git checkout --detach "$SHA" &&
       npm ci && npm run build && chmod +x dist/tco.js && dist/tco.js --version &&
       ln -sfn ~/tco/dist/tco.js "$V22/bin/tco" && ln -sfn ~/tco "$V20/lib/node_modules/tco" &&
       ln -sfn "$V20/lib/node_modules/tco" "$V22/lib/node_modules/tco" && ln -sfn ../lib/node_modules/tco/dist/tco.js "$V20/bin/tco" &&
       "$V22/bin/tco" --version && "$V20/bin/tco" --version && nodenv rehash && tco --version)
     ```
9. 公開後：`npm view @hiroyaiizuka/tco version` が上げた版。npm の staged publishing では、仮の版 `0.0.0-stage` も `npm view @hiroyaiizuka/tco versions` の一覧に残るが、`latest`（`npm view @hiroyaiizuka/tco dist-tags`）は出した版になり、`npm install -g @hiroyaiizuka/tco` はその版を入れる（2026-12-19 に 0.1.0 を出した時に確かめた）。
