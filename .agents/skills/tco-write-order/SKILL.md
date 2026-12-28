---
name: tco-write-order
description: 月の再保存、通常の停止、月またぎの移動を変更するとき、割り込みや再試行でコメントや複製を失わないかを実処理と有限モデルで調べる。
---

# 保存順と再試行

## 再実行

リポジトリ直下で Node 22.23.4 と `npm ci --ignore-scripts --no-audit --no-fund` 済みの依存を使う。
第1引数は下記2コミットを読める TaskChute のローカル Git リポジトリ。作業ツリーの変更は読まない。

```sh
out=$(mktemp -d)
bash scripts/tco-write-order/run.sh "$HOME/orca/taskchute-for-obsidian" preview "$out"
```

- `preview` は実処理と TLA-ts。実処理だけなら第1引数まで指定する。出力先は既存フォルダーに限る。
- Actions の **TCO write order** は `compare` で TLC とも照合する。走るのは、対象パス（`src/**`、`tests/fixtures/vault/**`、`package.json`・`package-lock.json`、この検査の資産と workflow）を変えた PR と main への push、手動の起動。失敗時も artifact `tco-write-order` を開く。
- `order.*/replay.jsonl` の各行は HEAD、経路名、待ち位置、実際の保存値と再読値。01 の経路名に TaskChute の SHA を含む。`replay.err` と `models.log` で違反と未到達を区別する。`run.sh` の終了値は、違反なしが0、今のコードの製品違反だけなら1、それ以外（取得・導入の失敗、例外、不一致、未到達、結果の欠損）は2で、最後に `INCOMPLETE exit 2` と出す。違反と未到達が両方あれば2なので、2の時も `VIOLATION` の有無を見る。今のコードがコメントなどの記録を失うか二重にすると、replay の報告済みの経路に限り、モデルの Keep との食い違いも違反として数える。保存値を書き換えた記録、未到達、欠損、対照の食い違いは2のまま。workflow の `npm ci` は別の step なので、その失敗は step の名前で見分ける。
- モデルごとに normal → fault → restore → unfixed → current を読む（unfixed は 01・05 だけ）。fault と unfixed だけが意図的な違反。実コードは一時コピーの1か所だけを変え、元のバンドルで同じ操作を再実行する。
- current は今の実装。全経路で違反0件でなければ失敗する。
- unfixed は直しを外した対照。01 は #83、05 は #84 の直しだけを外し、直す前と同じ全経路を、検査のたびに走らせる。直しの対象の経路（01 の between・reopen、05 の after・edit）で違反が出ること、ほかの経路では出ないこと、モデルの反例が固定した最短の操作順と一致することを求める。fault と unfixed の検出は `modelOk` が false かどうかだけで数え、別の理由の不一致（`detailsOk` だけが false）や違反なしは検査の故障として失敗する。
- `*-graph` は不変条件で打ち切らず全状態を採り、`*-keep` は Keep を検査する。同じ入力を両エンジンに渡し、全変数の状態集合、判定、反例の操作と各状態を比較する。各結果は pstack の `/statechart` でも読み、最短の順を実装の記録で確かめる。TLC と重い比較は Actions 限定。
- 全状態の列挙時だけ `Tagged.tla` が対象モデルを読み込み、各状態の Keep を `kept` に記録する。元の変数で重複がないことも確認する。`*-current/routes.json` で経路・版ごとに各観測点の `kept` と実測の判定 `modelOk` を照合する。実処理固有の条件は `detailsOk` に分け、両方が真なら `ok`。1行でも保存値、判定、モデルが食い違えば INCOMPLETE とする。
- `controls.mjs` は実測のコピーだけを改変する。虚偽の停止報告、通知時点の混同、追記欠落、合否の反転に加え、unfixed の実測を current の記録として渡した場合もそれぞれ対象経路で REJECTED となり、原記録に戻して RESTORED が5件（01・05 の unfixed と current、06 の current）出ることを確認する。

## 同期点と対象

```text
sync: 4f3d9db05a67f5e83bbffc9bce85aa03d3144ad2
plugin: 0edb7751a54a7ed994716b9c9e2fc229692d8968
candidate: a929e6f137242f56aa3a87bfef2b995879132eec
```

同期点は実装とモデルの対応を読んだ版。違反の解消や CI 成功を示さない。TCO の対象は実行時の HEAD。
ツールは `scripts/tco-write-order/checker.lock` の TLA-ts 0.0.24 と TypeScript 6.0.2（SHA-512）、`run.sh` の TLC 1.7.4（SHA-256）。TLC の v1.8.0 は同じ版名のまま jar が差し替わるので使わない。隔離 HOME にだけ展開する。

| モデル | 初期状態と割り込み | 終端で見るもの |
| --- | --- | --- |
| [Touch](Touch.tla) | 1か月、コメント0件。2月26日の通知と27日の追記各1回。既存月は先、読み直しの直前、書き込みの直前、後。通知前の再作成も比較。新規月は作成成功と先取りを分ける。 | 保存した ID と本文がファイルと再作成したビューに各1件。読取失敗は書き込み0回。current は38状態、8終端。unfixed は30状態、7終端。 |
| [Stop](Stop.tla) | 1件計測中。通常終了、転記前の I/O 失敗、転記とタイマー両方の競合、転記後の印の確定失敗、転記後の競合、手編集あり。失敗後に別の計測を1件開始し同じ指定で1回再試行。 | 対象ログと転記各1件、転記の印は残らない。別の計測・手編集を維持。current は34状態、6終端。unfixed は25状態、5終端。 |
| [Move](Move.tla) | 2月28日に複製2件とその片方の一時削除1件、3月1日は空。両月保存後に移動先へ1件追記。ノート競合時は取消成功と複製の時刻変更による拒否を分け、1回再試行。 | 取消できなければ部分反映を報告。成功後は移動先だけに元の各 ID が1件あり、追記・他者の編集を維持。18状態、3終端。 |

### 01 別日のコメント

- `src/services/DayStateService.ts` の `touchMonth` から `VaultService.ts` の `createFile`（新規月の作成）と `appendMonthNotification`（既存月の通知）へ。既存月は、読んだ月を書き戻さず、開いたファイルを読み直して末尾に改行を1つ足す。読み直しの直前（recheck）と、確認が全部済んだ実際の appendFile の直前（between・reopen）で別日の保存を待つ。追記の前後の本文の差が改行1つだけかも見る。書き込みの順は `write` に残す。今のコードが #83 の前の順（読んだ月で置換）に戻れば違反、モデルに無い順なら未到達とする。新規の競合は link の前で待つ。EEXIST 後の再読も数える。読取拒否だけは TCO 単独の対照。
- `payload` は書き込みの前に tco が最後に読んだ月の内容（unfixed と fault では書き戻す内容）。between は `payload` が0件で、保存後の `after` が1件になる。
- TaskChute の `src/services/DayStateStoreService.ts:187,341` の addCommentTo から persist 完了まで待つ。両版の DayStatePersistenceService.saveDay と mergeExternalChange を使う。別バンドルの TCO と共有するのは見本 Vault のファイルだけ。
- `beforeNotify` と `afterNotify` は通知前と処理完了直後のファイル、`saved` は追記完了時のファイル。last と create はこの順で 0 → 0 → 1 件。ビューを先に読むとキャッシュが変わるため、この2経路の `beforeNotifyLive` と `afterNotifyLive` は未取得を示す null。追記後の `live` と再作成後の `reopened` はどちらも読む。
- `src/features/core/views/TaskChuteView.ts` の setupEventListeners と scheduleExternalStateChangeProcessing（約4545行と2841行）を含む6メソッドを構文木から抽出する。modify/create の登録先を呼び、500ms の予約、対象月の merge 完了、reloadTasksAndRestore 呼び出しを確認する。Obsidian のファイル API・通知配送・時計・再描画は代役。実時間の待機は短縮する。再作成時は新しいサービスとビューの getDayState で読む。実機の表示、配送頻度、バックアップ復元は範囲外。
- unfixed の反例は ReadMonth → PluginSave → Rename（#83 で直した不具合）。読んだ月の更新時刻を変えて全体を置換するため、両版で置換直前の1件が消え、元のビューだけに残る。通知前に再作成するとそこにもない。fault は同じ置換で、さらに先に保存した日の情報を外す。
- 範囲外：追記の直前に別のファイルへ差し替わる場合、ハードリンクのある月、書きかけの月。`tests/services/touchMonth.test.ts` が持つ。

### 05 停止の再試行

- `src/services/TaskExecutionService.ts` の `stop` は、ログの upsert → `ProjectNoteSyncService.ts` の `sync` で転記 → `RunningTaskService.ts` の `removeRecords` で計測を削除 → 月の通知 → 印の片付けの順。転記時は `stopCommentReceipt.ts` の `StopCommentReceipt` の `copy` が、置換の直前に印を用意し（pending）、置換の後で確定する（done）。再試行は印があれば転記しない。比較直前に内容の末尾に空白を足し、実際の比較を10回競合させる。転記前の I/O 失敗と、転記後の印の確定失敗（unconfirmed）だけは例外を注入する。
- `receipt` は Vault に残った印のファイルを読んだ値。初回の失敗直後は before・blocked が none、unconfirmed が pending、after・edit が done で、再試行後は全経路で none。
- 初回の `first.error` を対象版の文面と照合し、報告内容を `report`、実際の保存を `partial` に残す。before の「cannot copy」と unconfirmed の「cannot confirm」は、その後ろに、ログ保存済み・計測未削除と、打ち直すコマンドを報告する（LEV-560）。ノートに書けたかは、どちらも報告していない。blocked はログ保存済み・計測未削除・転記なし、after と edit はログ保存済み・計測未削除を報告する。`unreported` は未報告を表す。文面変更時は推測せず、表示と保存の対応を再確認する。
- unfixed の反例は転記成功 → タイマー競合 → 他の計測開始 → 再試行（#84 で直した不具合）。印を残さないため、inbox の2行が同じ instanceId に集約されても、ノートに同じ文が2件残る。ExecutionLogService.loadExecutionsForDate で読み直す。fault は転記を飛ばす。
- 範囲外：AI 停止、別端末での集約、確定失敗の後の手編集（競合で止まる）、強制終了、別の計測の同文、印の消失。印の区別は `tests/integration/stop-project-retry.test.ts` が持つ。印を pending で用意した後、ノートを置き換える前にノートが変わり、印を片付けて転記をやり直す経路も、モデルと再生に無い。
- 計測中のタスクのノートの frontmatter が壊れている時に転記せず成功する経路（`tests/integration/broken-note.test.ts`）と、`running-task.json` が空、書きかけ、または一度見た後に消えた時に1回読み直す経路（`tests/integration/unsettled-timers.test.ts`）も範囲外。
- プロジェクトのノートだけが変わり続ける場合も範囲外。`stop --comment` はコメントをログに残し、転記せずに計測を削除してから exit 1 で終わる。再試行しない（`tests/integration/stop-note-changed.test.ts`）。

### 06 月またぎの移動

- `src/services/TaskMutationService.ts` の `moveToDate` で複製を移動先→元の順に保存した後、ノート比較直前に別サービスで追記する。競合時はノートも手編集する。取消は元→先の順。移動先の複製を変更した場合は `src/utils/undoDaySave.ts` の `undoDaySave` が取消を拒む。両月に複製が残った時のエラーと、再試行後の両月・ノートを新しいサービスで照合する。
- 故障対照は差分取消を以前の状態の丸ごと復元に変え、追記の消失を検出する。ルーチン、スロット移動、同時に3人以上が書く順は扱わない。
- 計測か実行記録がある複製を元の日に残す処理は範囲外（`tests/integration/move-duplicates.test.ts`）。計測中の行を別の日に移すのを断る処理と、`--slot` で計測の時間帯を書き換え、ノートの保存に失敗したら日ごとの状態より先に時間帯を戻す処理も範囲外（`tests/integration/move-running.test.ts`）。

05・06 は見本 Vault でコマンド関数の JSON と CliExit を観測する。CLI の引数解析、子プロセスの終了、OS ごとの挙動は既存 E2E の範囲。各モデルは上記の確定点でのみ割り込み、コメント本文・複製一式・ID の一致は実処理側が検査する。全入力の安全性は示さない。

## 更新

`/maintain-formal-verification-skill` で同期点からの差分を確認する。処理の変更時は実行順、故障箇所、対応する .tla と .cfg、`match.mjs` の到達点を見直す。取得不能、経路未到達、反例の不一致があれば解決するまで同期点を進めない。モデル・ツール変更時は Actions で両エンジンと実処理を再照合する。
