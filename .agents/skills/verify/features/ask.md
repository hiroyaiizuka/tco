# 人への質問

## Sub-features

タスクか Bot の質問、同じ試行の再送、別の試行、回答と取消の読み戻し、待機と時間切れ。

## How to get to it (user POV)

`ask --task <taskId> --run <runId> --question="形式は？" --option=CSV --option=表 --recommend=表`。同じ引数で再送する。

## Driving it

Actions の Check → e2e → `e2e/ask.test.ts`。見本 Vault のコピーで実 CLI の JSON、終了コード、`TaskChute/AI/Items/<itemId>.md` の YAML と件数を照合する。回答・取消は試験がノートに書く。並行実行と回答待ちは Actions で確認する。

## Gotchas

所属移動後も元の ID と所属を保つ。選択肢の順序・推奨の変更は `question_conflict`。未回答の期限切れだけ exit 2。`--dry-run` と `TCO_READONLY=1` は回答を待たず、フォルダも作らない。
