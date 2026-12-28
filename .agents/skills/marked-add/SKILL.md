---
name: marked-add
description: tco add の目印、日付、ロックや再試行を変える時に、重複と別の要求の取りこぼしを Z3 で調べる。
---

# 目印付きの追加

同じ出どころ・ID・対象日ならノートは1つ、どれかが違えば2つ。重複すれば作業を二重に登録し、別の日を同じと扱えば予定が消える。

## 実行

リポジトリ直下で Node 22 と `npm ci` 済みの依存、Python 3 の一時環境に `python3 -m pip install --only-binary=:all: --no-deps z3-solver==4.13.4.0` を用意する。
`scripts/verify/check.sh model` の exit 0 と `artifacts/verify/run.*/model.txt` の最終行 `current UNSAT` を確認する。毎PRの Check でも同じ手順を実行する。実装から採った判定表は隣の `decisions.json`。

## 対応と境界

```
sync: 67582e39461b7d27f73b597eba713692e9f39b00
```

| retry.py の状態・時点 | 実装との対応 |
| --- | --- |
| A, B | `src/commands/add.ts` の addCommand に渡す gcal/mail × 010/10 × 2026-12-14/15。対象日を明示した通常タスク。異なる名前も同一性に影響しない。 |
| first | `src/services/markedTask.ts` の findMarkedTask。readTaskNotes で列挙した時点で相手のノートが見え、該当すれば即返す。後続の時点は空操作。 |
| acquire, release | `src/services/VaultService.ts` の withLockIn から `src/utils/fileLock.ts` の withFileLock へ。take の排他作成成功から fn の完了を待って release が消すまで。待機中は相手が進める。 |
| recheck | lookAgainAndWrite のロック内で再度 await look()。`src/services/externalMarker.ts` の tasksWithMarkerOnDay と `src/services/TaskLoaderService.ts` の isDueOn を通る。 |
| publish | 未発見なら addCommand の write が createFile したノートが読める時点。発見時は空操作。名前は直前にロック内で決め、日の状態のファイルを読むだけ（isPlaceHidden）。上記の検索は日の状態を読まない。 |

`scripts/verify/table.mjs` は列挙結果・排他・書込先をメモリで代用し、上記の検索とロック内の分岐を実コードで採る。Z3 は空の同一フォルダに成功する2要求、各5時点、64組の全順序から件数違反を探す。ロック中の再検索と書き込みは別の時点。列挙から読了にまたがる新規作成は見える場合と見えない場合で代表する。

単一端末、正しい目印と対象日、公開後のノート不変、排他の成立を仮定する。ファイルの生成途中、読取失敗、タイムアウト、クラッシュ、同期、移動、ルーチン、3要求以上やロック自体の正しさは保証しない。実ファイルでの競合は `e2e/external-marker-lock.test.ts` も見る。

## 反例と保守

- noRecheck は一時ビルドからロック内の検索を除く。両者が未発見で待つと、先行の解放後も後続が書き、同じ要求で2件になる。noDay は対象日を無視して別の日を1件にまとめる。noLock はモデルの排他だけを外す。各反例の順序を記録してから無改変で再検証する。
- current の反例は order と requests を上表に戻し、実装上も可能なら影響を報告する。モデルだけの誤りなら対応を直す。性質を緩めない。同期エラーは対象ファイルの差分を読み、移動先や新しい書き手も追う。
- [週次保守](../verify/SKILL.md#週次保守)に従い、毎週 `/maintain-formal-verification-skill` で最終同期版と比較する。対象コードや検証定義の変更、新しい書き込み経路、同期不明、月初の最初の週次回に実行する。通常週で変更がなければ証拠を確認して再実行を省略する。表とモデルの変更時は照合した実装コミットで再実行し、未確認・失敗時は sync を進めない。
