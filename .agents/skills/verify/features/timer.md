# タイマー

## Sub-features

開始、再度の開始、終了、再度の終了。

## How to get to it (user POV)

追加で得たIDを使い `start <ID>`、コメント後に `stop <ID>` をそれぞれ2回実行する。

## Driving it with scripts/verify/check.sh

Actions の `scripts/verify/check.sh save`。`running-task.json` は1件から空になり、inbox に upsert が1行だけ残る。`list` の状態、時刻、秒数を照合する。

## Gotchas

開始は東京の今日。日付をまたいだ場合は実行時刻を確認する。2度目の終了は exit 1、変更なし。終えた後にノートの名前を変えても、同じ日の `start <ID>` は `already done` の exit 1 で、前の記録が残る。
