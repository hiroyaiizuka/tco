# 設計

## 層

```text
src/
├─ cli.ts        commander の登録と配線だけ。Vault のパスを決めて services を組み、commands に渡す
├─ commands/     1 コマンド 1 ファイル。引数の検査と出力（人向け / --json）
├─ services/     Vault の読み書きとデータの規則
│   ├─ ConfigService        ~/.tcorc と Vault のパスの解決（--vault > TCO_VAULT_PATH > ~/.tcorc）
│   ├─ VaultService         Vault 内のファイルの読み書き（Vault の外へは出ない）
│   ├─ SettingsService      プラグインの設定 .obsidian/plugins/taskchute-plus/data.json を読む
│   ├─ PathService          設定からタスク・ログのフォルダを決める
│   ├─ FrontmatterService   タスクノートの frontmatter
│   ├─ DayStateService      月ごとの日次状態 JSON
│   ├─ TaskLoaderService / RoutineService / SectionConfigService   その日の一覧を組む
│   ├─ TaskStateService     一覧の各行が idle / running / done のどれか（プラグインの読み込みの写し）
│   ├─ TaskMutationService  足す・動かす・消す
│   ├─ RunningTaskService   running-task.json の読み書き
│   ├─ ExecutionLogService  実行ログ（スナップショット＋自分の inbox）を読む・inbox に足す
│   ├─ TaskExecutionService start / stop
│   ├─ TaskResetService     reset（実行中の記録を外す・終えた実行を inbox の delete で外す）
│   ├─ TaskRestoreService   restore（日次状態の削除・非表示の記録に restoredAt を立てる）
│   └─ CommentService       実行中コメント・今日のコメント（日次状態）と実行後コメント（inbox）
├─ types/        型（プラグインのデータ形式を写したもの）
└─ utils/        日付・ID・出力・パスの安全確認・CLI のエラー
```

tco は Obsidian の API を使わない。Vault の中のファイルを Node の `fs` で直接読み書きする。プラグインが開いていても閉じていても同じに動く前提で、書くのはプラグインが読む形式だけ。

## プラグインのデータ形式（要約）

正本は TaskChute プラグインのコード（`~/orca/taskchute-for-obsidian`、読むだけ）。ここは地図で、食い違ったらコードが正しい。

| 物 | 置き場（既定） | 中身 | プラグイン側の参照先 |
| --- | --- | --- | --- |
| タスクノート | `TaskChute/Task/<名前>.md` | frontmatter に `taskId`・`target_date`・`scheduled_time`・`estimatedMinutes`・`reminder_time`・`isRoutine`・`routine_*`・`project` | `src/features/core/services/TaskLoaderService.ts`、`src/types/TaskFields.ts` |
| 日次状態 | `TaskChute/Log/YYYY-MM-state.json` | `days[日付]` に `orders`・`slotOverrides`・`deletedInstances`・`hiddenRoutines`・`duplicatedInstances`、`comments`（`{ id, at, text, instanceId?, updatedAt, deletedAt? }`。instanceId 付きが実行中コメント、無しが今日のコメント） | `src/services/DayStatePersistenceService.ts`、`src/services/dayState/` |
| 実行中のタイマー | `TaskChute/Log/running-task.json` | `RunningTaskRecord` の配列。`start` が足し、`stop` が外す | `src/features/core/services/RunningTasksService.ts` |
| 実行ログ（スナップショット） | `TaskChute/Log/YYYY-MM-tasks.json` | `taskExecutions[日付]` に実行。プラグインだけが書く（revision 付き）。tco は読むだけ | `src/features/log/services/ExecutionLogService.ts`、`src/types/ExecutionLog.ts` |
| 実行ログ（差分） | `TaskChute/Log/inbox/<deviceId>/YYYY-MM.jsonl` | 1 行 1 件の delta。tco の `stop` は自分の deviceId の inbox に追記だけする。プラグインが畳んでスナップショットに入れる | `src/features/log/services/ExecutionLogDeltaWriter.ts`、`LogReconciler.ts` |
| 設定 | `.obsidian/plugins/taskchute-plus/data.json` | フォルダの場所・時間帯の区切り・リマインダーの既定 | `src/settings/` |
| ルーチン | タスクノートの frontmatter | 毎日・毎週・毎月の規則 | `src/features/routine/`、`src/types/routine.ts` |

フォルダの場所は設定（`locationMode`・`specifiedFolder`）で変わる。決めるのは `PathService`。

## 設計判断の記録

<!-- 日付・決めたこと・理由・崩れる条件。本人の決定は「（YYYY-MM-DD の本人決定）」と書く。 -->

- 2026-12-02 実機 E2E（`e2e-plugin/`）を足した。CI（Linux・xvfb）で固定版の Obsidian に TaskChute の固定リリース（`3.0.9-beta.7`）を入れて起動し、tco の start / stop / comment / review が画面に出ることを確かめる。理由：tco の芯は「プラグインに正しく出ること」で、ファイルの形だけでは poke で読み直すか・instanceId が採用されるか・畳み込みで消えないかまでは分からない。起動まわりはハーネスの写しで、Obsidian は必ず専用の一時 HOME と `--user-data-dir` で動かし、手元（Mac）では起動しない（2026-11-29 の `~/.obsidian-cli.sock` の事故）。崩れる条件：オーナーが使うプラグインの版が上がったのに `PLUGIN_RELEASE` を上げないまま（古い版で緑になる）。
- 2026-12-02 開発ハーネス（obsidian-plugin-harness）を CLI 向けに当てた。実機の Obsidian を使う E2E は持ち込まず、ビルド済み `dist/tco.js` を一時フォルダの見本 Vault に対して子プロセスで動かす CLI E2E（`e2e/`）に置き換えた。理由：tco は Obsidian の中で動かず、守りたいのは「CLI の出力」と「Vault に書いた形式」だから。HOME も一時フォルダに向け、`~/.tcorc` が指す本物の Vault に届かないようにする。崩れる条件：tco が Obsidian の CLI ソケットやプラグインの API を呼ぶようになったとき。
- 2026-12-02 整形は `@stylistic` を 2 スペース・シングルクォート・セミコロンありにして、既存のコードに合わせた（テンプレートはタブ）。理由：全体の再整形で差分が埋もれないようにする。
- 2026-12-02 `tco start` / `tco stop` はプラグインが読み戻すファイルにだけ書く。start は `running-task.json` に記録を足し、stop は自分の inbox（`inbox/<deviceId>/YYYY-MM.jsonl`）に upsert を 1 行追記して記録を外す。スナップショット `YYYY-MM-tasks.json` は書かない（revision と processedCursor はプラグインのもの）。書いた後は月の `-state.json` の `metadata.lastUpdated` だけを変えて書き直し、開いている Obsidian に再読込させる。月のファイルがまだ無ければ、プラグインの空の月（`{ days: {}, metadata: { version: '1.0', lastUpdated } }`）を作る（2026-12-02 に「作らない」から変更。プラグインが何も保存していない月では、作らないと開いているビューが読み直さず、tco の start / stop が画面に出なかった。実機 E2E で見つけた）。作るのは今月だけで、無い時だけ。確かめてから作るまでの間にプラグインが作った物は上書きしない（`VaultService.createFile`）。先月以前の月（月をまたいだ stop、昔の日の review）にファイルが無ければ作らず、今月のファイルを突く（プラグインはどの月の変化でもビューを読み直す）。崩れる条件：別の端末が保存した今月のファイルが同期でまだ届いていない端末で tco を打つと、空の月が先にでき、同期が「新しい方が勝つ」で解くと届くはずだった月の中身が消えうる（`tco comment` が以前から月のファイルを作るのと同じ条件。開いているプラグインは手元の状態と和集合をとって書き戻す）。`deviceId` は Vault ではなく `~/.tcorc` に置く。理由：プラグインの書き手と同じ経路に乗せれば、同期・畳み込み・表示はプラグインがやる。崩れる条件：プラグインが state.json の監視をやめる、inbox の形式（schemaVersion 1）を変える、instanceId 以外で実行を突き合わせるようになる。
- 2026-12-02 stop は「inbox に追記 → 記録を外す」の順にした（プラグインは逆順）。途中で落ちても記録が残り、もう一度 stop すれば同じ instanceId の upsert で上書きされるので、実行が消えない。
- 2026-12-02 `tco list` の done は、スナップショットに自分の inbox のまだ畳まれていない行を重ねて決める（`computeExecutionInstanceKey` が同じなら recordedAt の新しい方、delete は打ち消し）。Obsidian が閉じている間は誰も畳まないため。「まだ畳まれていない」は、スナップショットの `meta.processedCursor[自分の deviceId]` より後ろの行（プラグインの LogReconciler と同じ数え方。cursor が行数を超えたら全行）。畳まれた行を読み直さないので、Obsidian で消した・直した実行が tco の一覧で戻らない。ほかの端末の inbox は読まない。
- 2026-12-02 コメントはプラグインと同じ 2 か所に書く。実行中コメントと今日のコメントは日次状態の `days[日付].comments` に 1 件足すだけ（`DayStateService.updateDay` で、ほかのコメントと未知の項目は保つ）。プラグインは state.json を監視して id で和集合をとるので、poke は要らない。実行中コメントの日は running-task.json の記録の `date`、今日のコメントは送った時刻の日（プラグインの submitDay と同じ）。実行後コメント（`executionComment`・`focusLevel`・`energyLevel`）は、終えた実行の entry を丸ごと取り、3 つと `isCompleted: true` を重ね、`entryId`・`recordedAt` だけ外して inbox に upsert で送り直す（その行の新しい entryId と recordedAt が使われ、LogReconciler で古い entry に勝つ）。崩れる条件：プラグインがコメントを別の場所へ移す、`computeExecutionInstanceKey` が instanceId を優先しなくなる、payload に `recordedAt` が無い時に行の物を使う扱いをやめる。
- 2026-12-02 `tco show <taskId>` は読むだけ。`TaskLoaderService.loadDay` で、その日の行と全タスクノートを 1 回で読み、ノートは taskId が同じ最初の物（`TaskMutationService.findTaskByTaskId` と同じ選び方）。行は、そのノートの行と、ノートが無い（名前が変わった・消えた）実行ログの行のうち taskId が同じ物。taskId を持ったまま複製されたノートの行は入れない。`tco list` と同じ判定を通すので、出る・出ないの理屈を二重に持たない。`instances` の各行は `tco list --json` の行と同じ関数（`utils/output.ts` の `taskRow`）で作る。`frontmatter` は gray-matter の既定スキーマから YAML 1.1 の推測（引用符なしの日付を Date に、`10:30` を 60 進数の 630 に）だけを外したスキーマ（`utils/yamlAsWritten.ts`）で読み直し、書いたままの値で出す。明示のタグ（`!!timestamp`・`!!int` など）は今まで通り読む。js-yaml は gray-matter が同梱している 3.x を直接の依存にしただけで、バンドルは増えない。deviceId は読むだけで、無くても作らない。崩れる条件：list の行の形を show と別に変えたくなったとき。
- 2026-12-02 `tco reset <taskId>` はプラグインの `TaskTimeController.resetTaskToIdle` と同じ物を書く。対象は `tco list` と同じ読み方で求めたその日の行（削除・非表示の行は list に出ないので戻さない。exit 1 で `tco restore` を案内）。実行中の行は `running-task.json` から外し、実行ログに entry がある行（終えた行、または実行中の行と同じ instanceId の entry）は自分の inbox に `op: "delete"` の 1 行を足す。payload は `{ instanceId, taskId, taskPath }` だけで、`dateKey` はその日（プラグインの `ExecutionLogService.removeTaskLogForInstanceOnDate`）。プラグインの `LogReconciler` は delete を instanceId で当て、recordedAt の新しい方を勝たせるので、スナップショットに畳まれた後でも前でも 1 行で消える。recordedAt は entry の recordedAt より後にする（`recordedAfter`、review と同じ）。instanceId の無い古い entry と、instanceId を共有する 2 つの entry は、delete 行が届かない・片方しか消えないので exit 1。最後に poke。実行中と終えた行が 1 つずつなら両方戻し（プラグインは 1 行ずつ）、どちらかが 2 つ以上なら `--instance` を求める。出力の `instanceId`・`was` は戻した中の実行中だった方（無ければ終えた方）、`resetInstances` に全部（2026-12-02 の開発マスター決定）。プラグインは実行中の行を戻すときも delete 行を書くが、tco は entry が無ければ書かない（書いても何も消えない）。崩れる条件：プラグインが delete を instanceId 以外で当てるようになる、reset で running-task.json 以外の物（日次状態など）も変えるようになる。
- 2026-12-02 `tco restore <taskId>` はプラグインの `TaskChuteView.restoreDeletedTask` と同じに、その日の `deletedInstances` のうちこのタスク（entry の `taskId`、無ければ path）の、まだ効いている削除の記録に `restoredAt = max(前の restoredAt, now, deletedAt + 1)` を立てる。同じ path の path レベルの `hiddenRoutines`（instanceId 無し）にも同じ規則で立てる（ルーチンの削除は両方に書くため）。instanceId 付きの hidden は触らない。記録は消さない（同期で復元を伝える tombstone）。日次状態はプラグインが監視して新しい方を採るので poke しない。完全削除（ノートが `.trash/`）は、ファイルを動かす判断を人に残して exit 1。ノートが手で戻された後は、その完全削除の記録にも `restoredAt` を立てる（立てないとノートがあってもその日に出ない）。崩れる条件：プラグインが復元を記録の削除で表すようになる、`hiddenRoutines` の文字列だけの古い形を tco が書き換える必要が出る（今は読み飛ばす）。
- 2026-12-02 reset が外す running-task.json の記録は、`tco list` がその行に重ねた記録そのもの（`restoreRunningInstances` が行に `timers` として残す。出力には出さない）。読み直して別の規則で当て直すと、instanceId の無い古い記録を別の行の分まで外しうるため。終えた行の実行ログは instanceId に加えて startTime・stopTime も合う物（`tco review` と同じ。instanceId の無い古い entry は tco の実行と同じ `taskId::日付` になる）で、同じ instanceId の行が 2 つあれば `--instance` でも当てずに exit 1。その日が未実行で、ほかの日に記録が走っているときは exit 1 でその日を案内する（`--instance` を付けたときはその日について答える）。restore は path レベルの hide を、戻す削除の記録が名指す path に限って戻す（プラグインの `if (entry.path)`。`tco move` がルーチンを動かした hide は戻さない）。削除の時刻は `deletedAt`、無ければ古い版の `timestamp`（`DayStateService.deletedAtOf`、プラグインの `getEffectiveDeletedAt`）で、時刻の無い古い完全削除も効いている物として扱う（`isLegacyDeletion`）。過去の日から start して今日へ動いた target_date は reset で戻さない（プラグインの resetTaskToIdle も戻さない）。
- 2026-12-02 `tco log [date]` / `tco log --month YYYY-MM` は読むだけ。記録は `ExecutionLogService.loadMonth`（スナップショットと自分の inbox の未畳み行。list の done と同じ `mergeExecutions`）から作り、日次サマリーは `services/DailyLogService.ts`。スナップショットの `dailySummary[date]` に数値がそろっていればそのまま（`summarySource: "snapshot"`）。無い時と、自分の未畳み行がその日の記録を実際に変える時（プラグインの `mutatedDates` と同じく、instanceId の無い行・当たらない delete・古い行は数えない）は、プラグインの `LogReconciler.recomputeSummaryForDate`（`minutesFromLogEntries`・`isExecutionLogEntryCompleted`・`computeExecutionInstanceKey` で完了を 1 回ずつ数える）と同じ式で計算する（`"computed"`）。未畳み行があるのにスナップショットの値を出すと、`executions` と合わないため（プラグインも畳む時に計算し直す）。`totalTasks` はプラグインが画面から書く値なので、日次サマリーに無ければ `null`（プラグインが画面より先に計算し直すと `max(完了数, 記録数)` を仮に入れて残すので、その値と区別はできない。その後の計算もプラグインと同じくその値を使う）。その時の `procrastinatedTasks`・`completionRate` はプラグインと同じく `max(完了数, 記録数)` を全体として計算する。`totalMinutes` はプラグインの式どおり `durationSec`（無ければ旧 `duration`）だけを足すので、どちらも無い記録は行の `actualMinutes`（開始〜終了から出す）と合わないことがある（tco の stop は必ず `durationSec` を書く）。壊れたスナップショットと読めない自分の inbox は、list では空として読むが、log では `{ strict: true }` でファイル名を出して exit 1（読めない 1 行は、プラグインと同じく飛ばす）。日次状態（削除・非表示）では絞らない（実行ログの集計で、プラグインの `dailySummary` も絞らない）。deviceId は読むだけで、無くても作らない。崩れる条件：プラグインが `recomputeSummaryForDate` の式を変えたとき、または未畳み行の読み方（`mergeExecutions`）を list と別にしたくなったとき。
- 2026-12-02 `tco duplicate <taskId>` はプラグインの「Duplicate selected task」（`TaskMutationService.duplicateInstance`）と同じく、その日の `duplicatedInstances` に 1 件（キーと順もプラグインと同じ）と、複製の order（`orders`・`ordersMeta`）を足すだけ。プラグインは state.json を監視して和集合をとるので poke は要らない。instanceId は `${taskId}_${date}_dup-<時刻36進>-<乱数8桁>`（元の `taskId::date` と重ならず、複製と分かる。プラグインの `${path}_${date}_…` と同じ形）。`::` は入れない（複製の order キーは `instanceId::slot` で、プラグインは最初の `::` の後ろを時間帯として読み、知らない時間帯の order を捨てる：`migrateDayStateSlotKeys`・`isOrderKeyCompatibleWithSections`。実機 E2E で見つけた）。order は `services/TaskOrder.ts` がプラグインの `assignDuplicateOrder`・`calculateSimpleOrder`・`ensureOrdersForSlot`（forceDone。`none` と設定の時間帯だけ）を写して決め、元に保存済みの order が無い時だけ元の order も一緒に書く（order の無い行は保存済みの行の外側に置かれるので、書かないと読み直しで元と複製が離れる）。複製の order キーは `instanceId::slot`（`getOrderKey`）で、`tco list` の並びも同じキーで読む。`tco list` の並びは時間帯の順で、保存済みの order はその時間帯の中でだけ比べる（プラグインの画面と同じ。以前は order のある行を時間帯をまたいで先に出していたので、別の時間帯の order が小さいと複製が元から離れた）。`tco move` が行き先で戻す削除と `tco restore` が戻す削除も同じ `deletionMatches` で選ぶので、Obsidian で消した複製の削除は戻さない。一覧の複製の行はプラグインの `addDuplicatedInstances` と同じく、元のノートが一覧に出ていなくても `originalPath` のノートから作り、走った複製は done の行に `isDuplicate` を付ける。そのため、複製が終わった日は元の idle 行が出ない（プラグインも、その日に実行のあるタスクは実行の行だけを出す）。`start` / `stop` / `comment` の `--instance` は複製の行を選び、付けなければ元（`duplicatedInstances` に無い記録・行）を選ぶ。削除の判定（`DayStateService.isInstanceDeleted`）はプラグインの `DayStateStoreService.isDeleted` に合わせ、temporary の削除は名指しの instance だけを消す（taskId での一致は permanent のときだけ。タスクの行はプラグインの `<path>_<date>_base` でも名指しされる）。以前は taskId が同じ temporary の削除で全部の行を消していたので、Obsidian で複製を 1 つ消すと tco では元の行もほかの複製も消えていた。複製はその日のうちだけ開始できる（プラグインは過去の日の複製を開始しても target_date を動かさないため、今日への持ち越しを tco では写していない）。崩れる条件：プラグインが order の規則（ensureOrdersForSlot の作成時刻はプラグインではファイルの ctime、tco では frontmatter の `createdMillis`）や `getOrderKey` を変えたとき、order の無い行が多い日にそれらの作成時刻が食い違うとき（複製の位置が 1 つずれうる）、`calculateSimpleOrder` が番号を振り直す（隣との差が 1 以下）とき（プラグインは振り直した値を後で全部保存するが、tco は複製の分だけ書く）。
- 2026-12-02 touchMonth（poke）は当月の state.json が無い時に限り、プラグインと同じ形の空の月を排他的に作る（開発マスター決定 A）。崩れる条件: 別端末で保存した当月ファイルが同期でまだ届いていない端末で tco を打つと空の月が先にでき、同期が新しい方勝ちなら届くはずの中身が消えうる（Obsidian が開いていれば union merge で戻ることが多い）。
