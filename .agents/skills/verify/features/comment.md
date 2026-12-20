# 実行中のコメント

## Sub-features

記入したメモを完了後も見る。

## How to get to it (user POV)

開始後、終了前に `comment <ID> Memo --date <日>`。

## Driving it with scripts/verify/check.sh

Actions の `scripts/verify/check.sh save`。`YYYY-MM-state.json` の当日の comments に1件。本文・ID・時刻・instanceId が一致し、終了前後の `list` にも残る。

## Gotchas

日全体への `--day` とは保存先の行が違う。タイマーがなければこの経路は成立しない。
