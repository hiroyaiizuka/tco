---
name: ai-stop-timer
description: tco ai stop --run A --timer の対象判定、計測、会話停止、交代検出を変える時に後続 B の誤停止を調べる。
---

# 指定した回だけを止められるか

交代がなければ A の計測を完了し、会話 A に停止を要求する。交代後の B にどちらも行わない。現行版では B の作業を中断し、誤った完了記録を残すおそれがある。

## 再実行

専用枝 `hiroyaiizuka/lev-659-impl` の push で任意の Actions「AI stop timer」が動く。検査済みのコミットを開き、GitHub の再実行可能期間内にリポジトリ直下で次を実行する。

```sh
gh run rerun "$(gh run list --commit "$(git rev-parse HEAD)" --json name,databaseId --jq '.[] | select(.name=="AI stop timer") | .databaseId')"
```

Actions の入口は `bash scripts/verify/ai-stop-timer/run.sh`。Linux、Node 22、履歴を含む checkout、`npm ci --ignore-scripts` が必要。手元で実行しない。検査用の一時 HOME に見本 Vault を複製する。固定版プラグインのソースと SHA-512 固定の npm `tla@0.0.24`、`@typescript/typescript6@6.0.2`、`typescript@6.0.2` は検査中だけ取得する。

artifact `ai-stop-timer` の `results.log` で `verified 6`、`replay.log` で故障4件の `caught` と `restored 15` を確認する。緑でも現行の反例は残る。全結果を pstack `/statechart` の読み方で確認する。違反時は各ログの State 1 から最初に破れた条件までを操作順にたどる。通った時は状態遷移と探索数を読む。大きいモデルでは全体図が出ない。Java を導入する描画コマンドは手元で起動しない。

## コードとの対応

```
sync: bbdc6263e3dcbe7aca9fa87652f2a19018301b12
plugin: 0edb7751a54a7ed994716b9c9e2fc229692d8968
```

[StopTimer.tla](StopTimer.tla) と [StopTimer.cfg](StopTimer.cfg) は1タスク、会話 A と後続 B、計測 iA と iB、停止要求1回を扱う。tco は `src/services/`、TaskChute 3.1.10 は `src/features/` から読む。

| 時点 | 照合先 |
| --- | --- |
| ReadStatusTimers → ReadStatusRuns | `ai-task/uri/AiRequestHandler.ts` の status が計測を読み、次に会話を読む。EndA は `ai-task/services/AiTaskManager.ts` の readCliExit 後の状態。terminal で endsWithProcess の A は cliEndedAt を持つと `taskRunOwner.ts` の holdsTask から外れる。StartB と SaveB は別々に入る。 |
| Send → ResolveTask | `AiControlService.ts` の stopRunWithTimer と `aiControlExchange.ts` の timersAtCliEnd、exchangeAiRequest。終了時に残った iA があり、新しい計測か別の実行が見えれば送信前に拒否。送る時は `UriDispatchService.ts` が taskId と runId を URI に入れる。`ai-task/uri/parseAiRequest.ts` の stop-timer は taskId だけを残す。 |
| ReadBefore → ReadRuns → ChooseView | AiRequestHandler.stopTimer はノートを解決し、計測、保持中の会話の順に読む。`ai-task/uri/aiRequestHost.ts` の stopTaskTimers と inView は表示中の画面を優先し、無ければ背景画面の準備を待つ。 |
| OnScreen → StopInstance → RemoveRecord → RequestStop → ReadOffScreen | `core/views/TaskChuteView.ts` の stopTaskTimersForRequest が画面上を処理し、保存済み一覧を再読して未選択の ID も処理する。stopInstanceFor → `core/services/TaskExecutionService.ts` の stopInstance が done にし、削除・ログ保存等を待つ。maybeStopAiRunForInstance の兄弟確認から AiTaskManager.requestStopForTask → getActiveRunForTask → stopRun → handle.stop までは同期。 |
| ReadAfter → Respond → CheckResponse | stopTimer は before と after の差と runsBefore 由来の ID を返す。残存時は `aiControlProtocol.ts` で stop_failed。成功応答だけを aiControlExchange.buildRunReplacedError が照会時の ID と比較する。 |

## 反例の読み分け

- ProtectTimer の最短例 `timerOnly` は A の CLI 終了後、照会が iA を読んだところで iB を保存する。B の会話登録前に停止が届き、画面上の iB が done になる。画面外の iA も完了し、最後に run_replaced が返る。
- ProtectRun の最短例 `noTimerB` は終了した A の iA を照会した後、計測未保存の B を開始する。iA が done になり、B に停止を要求してから run_replaced が返る。照会時に B が見えていた `otherRun` は同じエラーで送信ゼロ。
- `blind` は背景画面の準備中に iA が消え、B と iB が現れる。応答は A と iA のまま成功し、実際には iB を完了して B に停止を要求する。`absent` では iA の削除後、兄弟確認前に計測のない B が始まり、成功のまま B に停止を要求する。
- `visible` は兄弟判定が一度停止を見送るが、再読した iB を処理する。`hidden` は画面に兄弟が見えず、B のハンドルが残れば停止要求が2回届く。

## 判定と限界

`scripts/verify/ai-stop-timer/` の sources.mjs と replay.mjs は対象の関数をメモリで実行する。URI の受け渡し、タスク検索、画面の生成、保存先、時計の一部、ハンドルは代役。done、保存対象の削除、ログ呼び出し、handle.stop、応答を別々に記録する。実ファイルへの永続化、実プロセス終了、実機での発生頻度は未検証。

`ai-task/uri/registerAiRequestProtocol.ts` は URI を直列処理する。処理中の交代は別の UI 操作や CLI 終了を仮定する。Gap は対象の読み書き間の待ちを代表する。安定したパス、別 ID、iA が残った照会、正常な I/O、同期通知の再入なしを仮定する。画面の初期状態と同時に選んだ行の順序を変えて探索する。開始予約、同一会話の次のターン、リンク先、複数画面の同期、3回目の交代や停止の進行保証は範囲外。

`inspect.mjs` は停止無効化で StopA、拒否の除去で RejectConflict、現行で ProtectTimer と ProtectRun を個別に検出する。現行の残る2条件と仮説の4条件は最後まで探索する。guard は計測直前に iA、会話停止直前に A を照合できると仮定したモデルだけの案。現行通信で対応関係が保証されるかは未検証。

[同一モデルの比較記録](https://github.com/hiroyaiizuka/tco/actions/runs/50849995037)（`e390081fbb895efb64f6f51accbbe12f27ab1c60`）では TLC 1.8.0 と TLA-ts の最短反例4件の順序、現行3,765状態、仮説2,692状態と各状態集合の SHA-256 が一致した。TLA-ts のみを再実行する。

未知の違反、探索数・状態集合・最短経路の差、実関数との不一致は失敗。最初に異なる時点を上表の実装と突き合わせる。実装で起きる場合は操作順と影響を報告する。モデルが誤っていれば前提と反例の試験を直す。対象変更時は `/maintain-formal-verification-skill` で差分と新しい呼び先を確認し、照合したコミットだけを sync と plugin に記す。プラグインの取得先、抽出関数、期待経路と状態集合の更新後は故障対照から再実行する。
