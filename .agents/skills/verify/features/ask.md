# 人への質問

## Sub-features

タスクか Bot の質問、同じ試行の再送、別の試行、回答と取消の読み戻し、待機と時間切れ。

## How to get to it (user POV)

`ask --task <taskId> --run <runId> --question="形式は？" --option=CSV --option=表 --recommend=表`。同じ引数で再送する。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map ask`。見本 Vault にあるタスク `tc-task-daily-001` の試行として聞く。

```tco
tco ask --task tc-task-daily-001 --run ai-run-42 --question="形式は？" --option=CSV --option=表 --recommend=表 --wait --timeout 0.001 --dry-run
  json plannedWrites.0.op write
  save itemId {item}
tco ask --task tc-task-daily-001 --run ai-run-42 --question="形式は？" --option=CSV --option=表 --recommend=表
  json itemId {item}
  json changed true
  file TaskChute/AI/Items/{item}.md status: needs_you
  file TaskChute/AI/Items/{item}.md question: 形式は？
  file TaskChute/AI/Items/{item}.md recommend: 表
tco ask --task tc-task-daily-001 --run ai-run-42 --question="形式は？" --option=CSV --option=表 --recommend=表
  json itemId {item}
  json changed false
  json answer null
tco ask --task tc-task-daily-001 --run ai-run-42 --question="形式は？" --option=CSV --option=表 --option=文章 --recommend=表
  exit 1
  json reason question_conflict
  json itemId {item}
tco ask --task tc-task-daily-001 --run ai-run-42 --question="形式は？" --option=CSV --option=表 --recommend=表 --wait --timeout 0.001
  exit 2
  json reason wait_timed_out
  json itemId {item}
given TaskChute/AI/Logs/2027-03/20270310-090000-weekly-routine.md
  ---
  task_id: tc-task-weekly-001
  run_id: ai-run-43
  ---
tco ask --task tc-task-daily-001 --run ai-run-43 --question="形式は？" --option=CSV --option=表
  exit 1
  json reason run_task_mismatch
tco ask --task tc-task-weekly-001 --run ai-run-43 --question="形式は？" --option=CSV --option=表
  json changed true
  save itemId {other}
  file TaskChute/AI/Items/{other}.md taskId: tc-task-weekly-001
```

Actions の Check → e2e → `e2e/ask.test.ts` と `e2e/ask-retry.test.ts`。見本 Vault のコピーで実 CLI の JSON、終了コード、`TaskChute/AI/Items/<itemId>.md` の YAML と件数を照合する。回答・取消はテストがノートに書く。並行実行と回答待ちは Actions で確認する。

再送時は `ai logs` と同じく一意なタスク名とログのファイル名を照合する。別タスクの試行は拒否し、元タスクの保管後も既存の回答・取消は返す。破損した YAML の原文がエラーに出ないこと、日付形式の所属名を読み取れること、指示専用ノートを所属にしないことも確認する。

LF と CRLF のそれぞれで、先頭に UTF-8 BOM が付いた質問の再送結果と元ファイルのバイト列を照合する。タスクに BOM があっても所属を記録し、指示専用ノートに BOM があっても所属から除く。

## Gotchas

所属移動後も元の ID と所属を保つ。選択肢・順序・推奨の変更は `question_conflict`。未回答の期限切れだけ exit 2。`--dry-run` と `TCO_READONLY=1` は回答を待たず、フォルダも作らない。`--timeout` の単位は分で、`--wait` と必ず一緒に付ける。時間切れでも質問は残る。
