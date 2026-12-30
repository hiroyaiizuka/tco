# 会話を指定した停止と台帳の完了を照合する

[再実行と固定版](SKILL.md)を確認する。合格には旧版の反例、実関数の観測、新しい2モデルの探索がすべて必要。実行は GitHub Actions に限る。

## どのコードを実行するか

`scripts/verify/ai-stop-timer/compare.sh` は一時 HOME に比較用のツリーを作る。`revisions.log` の各 tree と parents を確認する。

- 旧版の抽出と故障注入は #80 の `84a3fadb6091b5f9645afe125192ffbd1c6fc1f3` で行う。`sources.mjs` はこの版の `SKILL.md` を読む。`compare.sh` はその `sync` と `plugin` が現在の定義と一致し、旧版の `src` が `sync` と一致することを検査する。
- 送信側は固定版 `sender`（#81）を展開し、`src` と `scripts/verify/stop-run` に差分がないことを検査する。HEAD とは `src/services/` の `AiControlService.ts`、`aiControlExchange.ts`、`aiControlProtocol.ts` を比較する。違えば `revisions.log` に「HEAD の停止処理は未検証」と差分のあるファイル名を記録する。一致しても実行するのは固定版で、HEAD の依存先全体の一致は調べない。
- 待機と台帳・実行ログ・報告の読み取りには HEAD を使う。`compare.sh` の `wait_files` は `ledger.mjs` が `tco()` で読み込む6モジュールと、そこから直接・間接に読み込む `src/services/`・`src/utils/` の TypeScript ファイルを列挙する。どれかが `wait` と異なれば検査を止める。外部パッケージはこの比較に含めない。
- #81 の `load.mjs` と `replay.mjs` を直接使う。旧同士、新送信のみ、新受信のみ、両方をそれぞれ `legacy.log`、`unsupported.log`、`old-sender.log`、`fixed.log` に15行ずつ保存する。未対応の受け手は `unknown_op` で停止も再送もない。旧送信でも runId のある場合は新受信側の照合を通す。#81 の `model.mjs` はこの観測を旧モデルの5条件に当てる。
- `receiver`（#432）に `legacyLedger`、`beforeAck`、`beforeReady`、`ledger`（#403）を別々に合流する。各組でその版の `AiTaskManager` を使う。合流失敗、未確認のソース、観測の欠落は失敗。実行中の手順やモデルを更新した場合はその版の実行記録を残す。

## 停止の順序

[ScopedStop.tla](ScopedStop.tla) は同じタスクの A と後続 B、同日、各計測1件、停止1回を扱う。計測は行 ID と開始時刻の組を iA、iB と呼ぶ。同じ行を再利用しても開始時刻が違えば別の計測になる。

| 操作 | 実装と待ち位置 |
| --- | --- |
| ReadTimers、ReadRuns、Send | TaskChute の `AiRequestHandler.status` が保存一覧と会話を順に読み、tco の固定版 `sender`（#81）の `AiControlService.stopRunWithTimer` が `resolveRunTimer` を呼ぶ。終了後に古い行がなければ not_running。交代や複数行は拒否する。送信は stop-run-timer に taskId、runId、instanceId、timerStartedAt を付ける。 |
| Resolve、Inspect、Claim | `parseAiRequest` → `stopRunTimer`。ノートと回を照合し、`inspectTimers` の前後で対応を確かめて pendingTimerStopRunId を置く。タスク全体への停止予約とは区別する。 |
| PrepareView、Select、Commit | `aiRequestHost.inView` は背景画面の準備を待つ。`TaskChuteView.stopRunTimerForRequest` は画面と開始時刻を確認。`RunningTasksService.completeTimerIf` の書き込み中にも保有者は変わる。照合が崩れれば同じキュー内で元の一覧に戻す。 |
| Exit、ReserveStart、StartB、SaveB | CLI 終了で holdsTask から外れ、次の開始予約と登録、B の同日保存が別に進む。保存は直列。B が表示される前に保存される場合もある。 |
| PriorEnd、RetireA、RecordEnd、SaveDay | 照会前の終了済み行は環境が取り除く。照会後、予約前の CLI の自然終了を `watchSessionTaskEnds` が検知する。`TaskChuteView.stopTaskTimersForRequest` → `TaskExecutionService.stopInstance` の `cli-ended` 経路では、開始時刻も照合して対象の計測だけを削除し、CLI の終了時刻で完了ログを記録する。同日の一覧は再保存しない。モデルの `SaveDay` は同日に保存済みの後続の計測を保持する契約を表し、`replaceDay` は旧版が画面上の一覧で上書きする動作を再現する。監視完了後に保存内容を再読する。 |
| Inherit | 行と開始時刻を保ったまま、送信前の交代、削除書き込み中の交代、再試行中の開始予約を区別する。書き込み中は同じ保存キューで元の行を戻すところまでを Commit または RetryCommit として検査する。 |
| FailIO、Retry、RetryCommit | `sessionTaskEnd` が予約中の回を見送ったとき、削除失敗なら `stopRunTimer` の finally が同じ計測を再照合する。1回の一時障害で他の開始がなければ A の終了を記録し、要求自体はエラーのまま返す。 |
| SaveLog、FinalInspect、MissingHandle | `TaskExecutionService.stopInstance` の timer-removed は完了行のコピーを strict で保存。最後の `inspectTimers` から `AiTaskManager.stopRun` と handle.stop まで同期。自然終了ならシェルに停止を送らない。 |
| VerifyReply、ReadBack | `verifyRunTimerStop` は応答の回・行・時刻を照合し、公開結果は stop-timer。実装側は新しい RunningTasksService で保存後に再読する。 |

## 監視と引き継ぎの実測

`afterExit` は ai-status の後で CLI を終了させる。実際の `goal/sessionTaskEnd.ts` の監視から画面への依頼を、停止要求が run_replaced を返すまで保留する。監視の完了後、A の計測ログは終了時刻どおり1件、停止要求と停止予約は0件。予約後の `natural` と `deferred` では監視から画面への依頼がなく、予約した処理が完了を担う。AI の Markdown と計測ログ呼び出しを別々に数える。

`races.log` の `afterExitB` では監視が A のログを保存している間に、同日で画面外の iB を別の RunningTasksService から保存する。`savedB` はその直後の再読、`left` は監視終了後の再読。両方に同じ iB が必要。モデルの SaveDay はこれを守る場合の契約で、`replaceDay` は画面にない同日の行を消す実装を表す。実装がこの反例と一致した場合も検査を失敗させる。

`replaceDay` の最短反例は ReadTimers → ReadRuns → Exit → SaveB → RetireA → RecordEnd → SaveDay。`beforeRetire` では照会後、停止送信より先にこの順を通す。B の AI はまだ登録せず、iA を残して iB を upsert する。監視処理の完了まで待ってから停止要求に進む。iB が残っていれば別の計測なので run_replaced となる。

`turn` は #81 の送信前の交代。`inherit` では削除の書き込み直後に管理器の同じレコードに次の回を設定する。`reserve` では初回の削除を失敗させ、再試行の書き込み中に実際の `reserveTaskStart` を呼ぶ。会話起動は模擬する。いずれも iA と元の開始時刻を再読し、ログも停止も発生しないことを確認する。後の2例は adapter で復元だけを省いたときに再読検査が落ちることと、故障を外した後の復元を続けて確かめる。

## 台帳と待機

[WaitLedger.tla](WaitLedger.tla) は壁打ち（`terminal` + `endsWithProcess`）、通常端末（`terminal`）、非対話（`headless`、モデルの `conversation`）を分ける。`aiWaitSettle.ts` は `chat` も通常端末と同じく報告で完了とするが、この照合では `chat` を実行しない。

各操作は最大1回。時刻は A の開始、CLI 終了、B の開始の順に異なる。`Report`、`Stop`、`CliExit`、`StartNext`、`WriteLog`、`TerminalExit` の順を変える。`SettleLog` はシェル終了後のログ状態の確定。`ReadWait` は `AiWaitService.lookAt` の前後で台帳の対象が一致した1回の観測である。

`ledger.mjs` は `AiTaskManager.notifyChange` → `ledgerStateOf` → `RunLedger.observe` → `withRunState` → `createLedgerStore.write` を通す。`readCliExit` に終了ファイルを2回読ませ、同じ status でも終了が1回だけ記録されることを調べる。シェル終了は `handleExit` → `queueExitPersist`。実ファイルをプラグインの parseLedger と現在の HEAD の RunLedgerService で再読し、HEAD の `AiWaitService.wait` の時間制限を0にして各時点の結果を得る。`stop.mjs` は同じ管理器に対して固定版 `sender`（#81）の送信から #432 の停止を通し、削除中の自然終了、ログ中の交代、保存失敗、ハンドル不在、開始時刻の異なる返答も検査する。

| 観測 | 旧 #403 だけに要求する結果 | 修正版 |
| --- | --- | --- |
| early の report | terminal-still-open で早期完了 | 未完了 |
| silent の exit | ログがあっても未完了 | シェルを残して完了 |
| silent の shell | saving のまま待ち、newRunId なし | saved で完了、B は running |
| 通常端末の報告 | terminal-still-open で完了 | 同じ |
| 非対話（conversation / headless）の報告 | 未完了 | 同じ |

## ログ作成後の再読み込み

`reload.mjs` は実装だけの追加検査。CLI の終了コードを7に固定し、`AiTaskLogWriter.writeTerminalRunLog` が Markdown を作った時点で応答を保留する。`prepareForRendererReload` で保存した後に応答を返し、新しい管理器で端末を再接続する。シェルは0で終了させ、もう一度管理器を作り直す。各回とも同じ一時 Vault の台帳とログを tco が読み直す。

- `beforeAck-ledger.log` の lostAck はシェル終了後と再読み込み後に log=failed、done、succeeded、終了コードなし、log-unavailable となる。
- `beforeReady-ledger.log` はログ作成と書き込み失敗のそれぞれで、一覧準備の前後にシェル終了またはブローカー不在を通知する8通りの対照。中間版は一覧準備前に検索してしまい、作成済みのログでも準備後と次の再読で log=failed が残る。ブローカー不在なら台帳の状態は interrupted になる。
- `fixed-ledger.log` は同じ run_id のログを検索し log=saved、done、failed、終了コード7、警告なしを要求する。保存確認済みなら検索しない。別回の同名ログだけ、書き込み失敗、検索例外では log=failed と警告を要求する。どのケースもログの件数と内容を保つ。
- 修正版の8通りでは、一覧準備後に A の検索を保留して同じタスクの B を管理器へ登録する。A は saving の間は未完了、完了通知は検索後に1回。B は検索中、終了後、管理器を再生成して接続した後も running でログと終了時刻がない。tco では A の確定後に newRunId が B になる。ブローカー不在でログもない場合は log-unavailable と may-still-run が残る。後続のない保存応答消失も別に調べる。

CLI 終了は開始4秒後、復元直後のブローカー不在は5秒後、シェル終了は65秒後とする。準備前は Obsidian 側だけファイルを未発見にして、`onLayoutReady` を保留する。修正版は `RunLedger.whenVaultListed` が解決してから `findRunLog` を呼ぶ。実機でこの通知順になるかは未確認。この検査は台帳モデルの WriteLog の内側にある保存応答を扱う。モデルの探索数には含めない。接続、終了マーカー、シェル終了が同一処理内で続く場合の通知順も検査しない。

## 証拠と限界

現在の比較基準は [e382ec64 の成功記録](https://github.com/hiroyaiizuka/tco/actions/runs/52321045437)（`e382ec6493c60db756ec127972ad06f9b2b23ecf`）。`comparison tlc` で TLA-ts と TLC 1.7.4 の最短手順16件が一致した。モデルと実装の照合も、固定版の停止15件、台帳側の停止10件、台帳の読み取り49時点で一致した。HEAD の停止処理は未検証。

[監視と引き継ぎを追加した a4ffc052 の比較記録](https://github.com/hiroyaiizuka/tco/actions/runs/50880921296)では、停止は生成3,538・異なる状態1,394、台帳は生成619・異なる状態296。両方とも未探索0。16件の最短手順と状態集合の SHA-256 が TLA-ts と TLC で一致した。製品照合は `afterExitB` の計測消失で失敗している。[監視追加前の比較記録](https://github.com/hiroyaiizuka/tco/actions/runs/50877189267)は対象が異なる。

TLA-ts の結果を `explore.mjs` の paths と snapshots に照合する。`run.sh` の `reference` と比べて `.tla`、`.cfg`、不変条件や故障を定義する `explore.mjs`、検査用 npm パッケージの指定に差分があれば TLC とも比較する。`scripts/tco-write-order/run.sh` と同じ TLC 1.7.4 の jar を使い、SHA-256 が一致しなければ中止する。

`explore.mjs` は1ワーカーの幅優先探索で、故障ごとに指定条件の違反と終了コード12を要求する。`shortest` が最短手順。停止無効化、別の行・会話への作用、停止予約、同日上書き、例外の成功扱い、応答照合抜け、自然終了の消失、旧台帳、同じ status の更新漏れ、B への終了混入を分ける。復元後は全条件、終了コード0、残りキュー0、全状態の変数名、実観測との一致を確認する。新モデル導入時は TLA-ts と TLC で、最短手順と完走時の生成数・状態数・状態集合の指紋を比較する。既存の対照は従来どおり TLA-ts で実行する。

保存の検査は一時ファイルと代役の Vault adapter を使う。台帳、AI の実行ログ、報告を実ファイルから読み、計測のログは呼び出し先で検査する。タスクノート、画面、端末、URI 配送は代役。開始は管理器への登録から、停止はハンドルへの呼び出しまで。実 CLI の起動・終了、実機、競合の頻度、別日の全面的な再保存、複数画面、リンク先、繰り返す障害、進行保証は対象外。2モデルの境界は実処理を通る観測で照合する。全体の直積は探索しない。
