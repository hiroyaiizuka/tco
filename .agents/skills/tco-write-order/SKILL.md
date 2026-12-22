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
- Actions の **TCO write order** は毎回 `compare` で TLC とも照合する。専用枝への push と対象パスの PR が入口。失敗時も artifact `tco-write-order` を開く。
- `order.*/replay.jsonl` の各行は HEAD、経路名、待ち位置、実際の保存値と再読値。01 の経路名に TaskChute の SHA を含む。`replay.err` と `models.log` で違反と未到達を区別する。通常の製品違反は exit 1、取得失敗・不一致・未到達は失敗（照合器の INCOMPLETE は exit 2）。準備失敗や結果欠損も合格にしない。
- モデルごとに normal → fault → restore → current を読む。fault のみ意図的な違反。実コードは一時コピーの1か所だけを変え、元のバンドルで同じ操作を再実行する。current は全経路を走らせ、既知の違反でも失敗する。
- `*-graph` は不変条件で打ち切らず全状態を採り、`*-keep` は Keep を検査する。同じ入力を両エンジンに渡し、全変数の状態集合、判定、反例の操作と各状態を比較する。各結果は pstack の `/statechart` でも読み、最短の順を実装の記録で確かめる。TLC と重い比較は Actions 限定。
- 全状態の列挙時だけ `Tagged.tla` が対象モデルを読み込み、各状態の Keep を `kept` に記録する。元の変数で重複がないことも確認する。`*-current/routes.json` で経路・版ごとに各観測点の `kept` と実測の判定 `modelOk` を照合する。実処理固有の条件は `detailsOk` に分け、両方が真なら `ok`。1行でも保存値、判定、モデルが食い違えば INCOMPLETE とする。
- `controls.mjs` は実測のコピーだけを改変する。虚偽の停止報告、通知時点の混同、追記欠落、合否の反転がそれぞれ対象経路で REJECTED となり、原記録に戻して RESTORED が3件出ることを確認する。

## 同期点と対象

```text
sync: bbdc6263e3dcbe7aca9fa87652f2a19018301b12
plugin: 0edb7751a54a7ed994716b9c9e2fc229692d8968
candidate: a929e6f137242f56aa3a87bfef2b995879132eec
```

同期点は実装とモデルの対応を読んだ版。違反の解消や CI 成功を示さない。TCO の対象は実行時の HEAD。
ツールは `scripts/tco-write-order/checker.lock` の TLA-ts 0.0.24 と TypeScript 6.0.2（SHA-512）、`run.sh` の TLC 1.8.0（SHA-256）。隔離 HOME にだけ展開する。

| モデル | 初期状態と割り込み | 終端で見るもの |
| --- | --- | --- |
| [Touch](Touch.tla) | 1か月、コメント0件。2月26日の更新と27日の追記各1回。既存月は先、置換直前、後。通知前の再作成も比較。新規月は作成成功と先取りを分ける。 | 保存した ID と本文がファイルと再作成したビューに各1件。読取失敗は書き込み0回。30状態、7終端。 |
| [Stop](Stop.tla) | 1件計測中。通常終了、転記前の I/O 失敗、転記とタイマー両方の競合、転記後の競合、手編集あり。失敗後に別の計測を1件開始し同じ指定で1回再試行。 | 対象ログと転記各1件。別の計測・手編集を維持。25状態、5終端。 |
| [Move](Move.tla) | 2月28日に複製2件とその片方の一時削除1件、3月1日は空。両月保存後に移動先へ1件追記。ノート競合時は取消成功と複製の時刻変更による拒否を分け、1回再試行。 | 取消できなければ部分反映を報告。成功後は移動先だけに元の各 ID が1件あり、追記・他者の編集を維持。18状態、3終端。 |

### 01 別日のコメント

- `src/services/DayStateService.ts:167–201` の touchMonth から `VaultService.ts:298–319,337–365` へ。月を読んで更新時刻を変え、一時ファイルが完成した後、実際の rename の直前で別日の保存を待つ。新規の競合は link の前で待つ。EEXIST 後の再読も数える。読取拒否だけは TCO 単独の対照。
- TaskChute の `src/services/DayStateStoreService.ts:187,341` の addCommentTo から persist 完了まで待つ。両版の DayStatePersistenceService.saveDay と mergeExternalChange を使う。別バンドルの TCO と共有するのは見本 Vault のファイルだけ。
- `beforeNotify` と `afterNotify` は通知前と処理完了直後のファイル、`saved` は追記完了時のファイル。last と create はこの順で 0 → 0 → 1 件。ビューを先に読むとキャッシュが変わるため、この2経路の `beforeNotifyLive` と `afterNotifyLive` は未取得を示す null。追記後の `live` と再作成後の `reopened` はどちらも読む。
- `src/features/core/views/TaskChuteView.ts` の setupEventListeners と scheduleExternalStateChangeProcessing（約4545行と2841行）を含む6メソッドを構文木から抽出する。modify/create の登録先を呼び、500ms の予約、対象月の merge 完了、reloadTasksAndRestore 呼び出しを確認する。Obsidian のファイル API・通知配送・時計・再描画は代役。実時間の待機は短縮する。再作成時は新しいサービスとビューの getDayState で読む。実機の表示、配送頻度、バックアップ復元は範囲外。
- 反例は ReadMonth → PluginSave → Rename。両版で置換直前の1件が消え、元のビューだけに残る。通知前に再作成するとそこにもない。故障対照は先に保存した日の情報を更新用データから外す。

### 05 停止の再試行

- `src/services/TaskExecutionService.ts:253–293` の upsert → `ProjectNoteSyncService.ts:128–161` の転記 → `RunningTaskService.ts:113–163` の削除。比較直前に内容の末尾に空白を足し、実際の比較を10回競合させる。転記前の I/O 失敗だけは例外を注入する。
- 初回の `first.error` を対象版の文面と照合し、報告内容を `report`、実際の保存を `partial` に残す。before の「cannot copy」は保存範囲を報告していない。blocked はログ保存済み・計測未削除・転記なし、after と edit はログ保存済み・計測未削除を報告する。`unreported` は未報告を表す。文面変更時は推測せず、表示と保存の対応を再確認する。
- 反例は転記成功 → タイマー競合 → 他の計測開始 → 再試行。inbox の2行が同じ instanceId に集約されても、ノートに同じ文が2件残る。ExecutionLogService.loadExecutionsForDate で読み直す。故障対照は転記を飛ばす。AI 停止、別端末での集約は含まない。

### 06 月またぎの移動

- `src/services/TaskMutationService.ts:150–242` の移動先→元の確定後、ノート比較直前に別サービスで追記する。競合時はノートも手編集する。取消は元→先の順。移動先の複製を変更した場合は `src/utils/undoDaySave.ts:16–36` が取消を拒む。両月に複製が残った時のエラーと、再試行後の両月・ノートを新しいサービスで照合する。
- 故障対照は差分取消を以前の状態の丸ごと復元に変え、追記の消失を検出する。ルーチン、スロット移動、同時に3人以上が書く順は扱わない。

05・06 は見本 Vault でコマンド関数の JSON と CliExit を観測する。CLI の引数解析、子プロセスの終了、OS ごとの挙動は既存 E2E の範囲。各モデルは上記の確定点でのみ割り込み、コメント本文・複製一式・ID の一致は実処理側が検査する。全入力の安全性は示さない。

## 更新

`/maintain-formal-verification-skill` で同期点からの差分を確認する。処理の変更時は実行順、故障箇所、対応する .tla と .cfg、`match.mjs` の到達点を見直す。取得不能、経路未到達、反例の不一致があれば解決するまで同期点を進めない。モデル・ツール変更時は Actions で両エンジンと実処理を再照合する。
