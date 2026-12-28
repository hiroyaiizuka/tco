---
name: ai-stop-timer
description: 固定版の tco ai stop --run A --timer と TaskChute で後続 B の誤停止を調べ、HEAD の ai wait で台帳の完了判定を確かめる。
---

# 指定した回だけを止められるか

交代がなければ A の計測を完了し、会話 A に停止を要求する。交代後の B にどちらも行わない。壁打ち中の報告だけで完了せず、シェルが残っても CLI の終了を認識する。[修正版の探索と台帳照合](ScopedStop.md)と旧版の反例を同じ実行で確認する。

停止の送受信は固定版で実行する。最初に `revisions.log` で `sender` と `HEAD` の停止3ファイルを照合した結果を読む。「HEAD の停止処理は未検証」と出たら、ジョブが成功しても HEAD の停止処理の合格には使えない。待機と台帳の読み取りは HEAD で実行する。

## 再実行

専用枝 `hiroyaiizuka/lev-659-impl` への push で任意の Actions「AI stop timer」が動く。main に workflow が登録された後は、検証したい枝の先端を push してリポジトリ直下で次を実行する。Actions の head SHA を照合する。

```sh
gh workflow run ai-stop-timer.yml --ref "$(git branch --show-current)"
```

main 登録前は手動起動できない。再実行可能期間内なら、同じ HEAD の「AI stop timer」のうち実行 ID が最大の1件を再実行できる。該当がなければ起動しない。

```sh
run_id=$(gh run list --commit "$(git rev-parse HEAD)" --json name,databaseId --jq '[.[] | select(.name=="AI stop timer")] | max_by(.databaseId) | .databaseId // empty')
test -n "$run_id" && gh run rerun "$run_id"
```

Actions の入口は `bash scripts/verify/ai-stop-timer/run.sh`。Linux、Node 22、履歴を含む checkout、`npm ci --ignore-scripts` が必要。手元で実行しない。検査用の一時 HOME に見本 Vault を複製する。固定版プラグインのソースと SHA-512 固定の npm `tla@0.0.24`、`@typescript/typescript6@6.0.2`、`typescript@6.0.2` は検査中だけ取得する。

artifact `ai-stop-timer` の `results.log` で `verified 8`、`replay.log` で故障7ケースの `caught` と `restored 18` を確認する。これらは旧版の対照。修正版は `revisions.log` の比較元と合流親、`observed.log` の15例、`fixed-ledger.log` の各待機結果を読む。`races.log` の復元省略2件が検出され、復元後は元の行と時刻が残り、自然終了後は後続の計測が残ることを確かめる。`explored.log` の `verified both finite models` とジョブの成功まで確認する。違反時は各ログの State 1 から最初に破れた条件までを操作順にたどる。手元で起動しない。

## 比較対象の固定版

```
sync: bbdc6263e3dcbe7aca9fa87652f2a19018301b12
wait: 4f3d9db05a67f5e83bbffc9bce85aa03d3144ad2
plugin: 0edb7751a54a7ed994716b9c9e2fc229692d8968
sender: d20a2850aa01ad393ec0d7679f78aca378c9d89e
receiver: a721ec09fc79779e1e7464e5d16eb10521f21142
legacyLedger: 1fbaa4598ae14abc2a48ad4d5afc72e62328a381
beforeAck: 6fd45b0cb754e96a916c33a7e56078d1bfbf66f7
beforeReady: 74aa595b0bd697f35a431c480799a929739211fb
ledger: a686ea727c64c4accf4b9fa272cba06bfe8705dc
```

## 旧版のコードとの対応

[StopTimer.tla](StopTimer.tla) と [StopTimer.cfg](StopTimer.cfg) は1タスク、会話 A と後続 B、計測 iA と iB、停止要求1回を扱う。tco は `src/services/`、TaskChute 3.1.10 は `src/features/` から読む。

| 時点 | 照合先 |
| --- | --- |
| ReadStatusTimers → ReadStatusRuns | `ai-task/uri/AiRequestHandler.ts` の status が計測を読み、次に会話を読む。EndA は `ai-task/services/AiTaskManager.ts` の readCliExit 後の状態。terminal で endsWithProcess の A は cliEndedAt を持つと `taskRunOwner.ts` の holdsTask から外れる。StartB と SaveB は別々に入る。 |
| Send → ResolveTask | `AiControlService.ts` の stopRunWithTimer と `aiControlExchange.ts` の timersAtCliEnd、exchangeAiRequest。終了時に残った iA があり、新しい計測か別の実行が見えれば送信前に拒否。送る時は `UriDispatchService.ts` が taskId と runId を URI に入れる。`ai-task/uri/parseAiRequest.ts` の stop-timer は taskId だけを残す。 |
| ReadBefore → ReadRuns → ChooseView | AiRequestHandler.stopTimer はノートを解決し、計測、保持中の会話の順に読む。`ai-task/uri/aiRequestHost.ts` の stopTaskTimers と inView は表示中の画面を優先し、無ければ背景画面の準備を待つ。 |
| OnScreen → StopInstance → ReadOffScreen | `core/views/TaskChuteView.ts` の stopTaskTimersForRequest が画面上を処理し、保存済み一覧を再読して未選択の ID も処理する。stopInstanceFor → `core/services/TaskExecutionService.ts` の stopInstance が done にし、削除・ログ保存等を待つ。maybeStopAiRunForInstance の兄弟確認から AiTaskManager.requestStopForTask → getActiveRunForTask → stopRun → handle.stop までは同期。 |
| RemoveRecord → SaveDay → RequestStop | TaskChuteView.removeRunningTaskRecord と saveRunningTasksState が `core/services/RunningTasksService.ts` の deleteByInstanceOrPath と save を呼ぶ。保存処理は同じ adapter とパスで直列。表示日の行を画面の running で置き換え、別日の行は残す。loadAll → createRunningInstanceFromRecord で復元する行と画面の行は別オブジェクト。 |
| ReadAfter → Respond → CheckResponse | stopTimer は before と after の差と runsBefore 由来の ID を返す。残存時は `aiControlProtocol.ts` で stop_failed。成功応答だけを aiControlExchange.buildRunReplacedError が照会時の ID と比較する。 |

## 反例の読み分け

- ProtectTimer の最短例 `timerOnly` は A の CLI 終了後、照会が iA を読んだところで iB を保存する。B の会話登録前に停止が届き、画面上の iB が done になる。画面外の iA も完了し、最後に run_replaced が返る。
- ProtectRun の最短例 `noTimerB` は終了した A の iA を照会した後、計測未保存の B を開始する。iA が done になり、B に停止を要求してから run_replaced が返る。照会時に B が見えていた `otherRun` は同じエラーで送信ゼロ。
- `blind` は背景画面の準備中に iA が消え、B と iB が現れる。応答は A と iA のまま成功し、実際には iB を完了して B に停止を要求する。`absent` では iA の削除後、兄弟確認前に計測のない B が始まり、成功のまま B に停止を要求する。
- `unregistered` は iA と iB の照会時に B の会話が未登録。timersAtCliEnd の newer だけを除くと両方が done になり成功する。復元後は未送信。
- `visible` は同日の画面に後から現れた iB。兄弟確認が一度停止を見送る。再読したコピーは done になるが画面の running が再保存され、B に停止を要求し stop_failed が返る。
- KeepSavedB の `lost` は同日の画面外の iB が iA の完了に伴う再保存で消える。iB 自体は done にならない。`hidden` は B 登録済みで停止要求1回。`otherDay` は別日の iB が再読まで残り、ハンドルが残れば B に停止要求2回。

## 旧版の判定と限界

`scripts/verify/ai-stop-timer/` の sources.mjs と replay.mjs は対象の関数をメモリで実行する。URI の受け渡し、タスク検索、画面の生成、Vault adapter、時計の一部、ハンドルは代役。done、保存行、画面行、ログ呼び出し、handle.stop、応答を別々に記録する。実ファイルへの永続化、実プロセス終了、実機での発生頻度は未検証。

`ai-task/uri/registerAiRequestProtocol.ts` は URI を直列処理する。処理中の交代は別の UI 操作や CLI 終了を仮定する。Gap は対象の読み書き間の待ちを代表する。安定したパス、別 ID、iA が残った照会、正常な I/O、同期通知の再入なしを仮定する。画面の初期状態と同時に選んだ行の順序を変えて探索する。開始予約、同一会話の次のターン、リンク先、複数画面の同期、3回目の交代や停止の進行保証は範囲外。

初期の画面外の iA は前日分。iB の保存は1回とし、同日分だけが保存後に画面に現れ得る。SaveDay は保存待ちの間の他の書き込みを、直列化された更新の前後で表す。表示前の未保存行、スナップショットから書き込みまでの表示変更は網羅しない。

`inspect.mjs` は停止無効化で StopA、拒否の除去で RejectConflict、現行で ProtectTimer と ProtectRun、現行と仮説の両方で KeepSavedB を検出する。現行の残る2条件と仮説の4条件は最後まで探索する。guard は計測直前に iA、会話停止直前に A を照合できると仮定したモデルだけの案。この照合だけでは表示日の再保存による消失が残る。

[同一モデルの比較記録](https://github.com/hiroyaiizuka/tco/actions/runs/50852495435)（`d9cbbebab55edfaef85d4ca1e166b08320c43cc6`）では TLC 1.8.0 と TLA-ts の最短反例6件の順序と状態、現行6,444状態、仮説4,426状態と各状態集合の SHA-256 が一致した。TLA-ts のみを再実行する。

未知の違反、探索数・状態集合・最短経路の差、実関数との不一致は失敗。最初に異なる時点を上表の実装と突き合わせる。実装で起きる場合は操作順と影響を報告する。モデルが誤っていれば前提と反例の試験を直す。

[週次保守](../verify/SKILL.md#週次保守)では毎週、`/maintain-formal-verification-skill` で対象ごとに差分と新しい呼び先を確認する。対象コードや検証定義の変更、新しい書き込み経路、同期不明、月初の最初の週次回に実行する。通常週で変更がなければ証拠を確認して再実行を省略する。

- 旧対照の `sync` と `plugin` は `84a3fadb` 内の定義に固定する。通常の同期では変更しない。
- 待機側は `wait` と HEAD を比較する。読み込むファイルが変わったら `compare.sh` の `wait_files` も見直す。実装との対応を確認したコミットを `wait` に指定し、台帳の49時点と再読み込みを再検証する。
- 停止側は HEAD と `sender` の差分を読み、送信と受信の組を見直す。対象版を変更する場合は抽出関数、故障対照、期待経路と状態集合を照合し、15例と台帳・競合の検査を再実行する。未確認・失敗時は同期版を進めない。
