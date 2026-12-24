# AI タスクの用意・予定・連動

## Sub-features

AI に頼むタスクを、プロンプトつきで作る。今日の時刻に予約する。人のタスクにつないで、そのタスクの開始で AI が動くようにする。つなぎ先を替える、外す。

## How to get to it (user POV)

`add <名前> --ai --prompt <文>` で作り、返る taskId を使う（AI の種類は `--host`、省くと claude）。今日の予約は `ai schedule <taskId> --at <HH:mm>`（ルーチンでなければ `--at` を省けて、今の時刻になる）。人のタスクにつなぐのは、表示名で `ai link <aiTaskId> --to <表示名>`、名前の一部で合わせるなら `--match contains` を足す。外すのは `ai unlink <aiTaskId>`。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map ai-schedule`

```tco
tco add 朝のレビュー --date 2027-03-10
  save taskId {human}
  file TaskChute/Task/朝のレビュー.md {human}
tco add 受信箱の要約 --ai --prompt 未読を3行にまとめる --date 2027-03-10
  save taskId {id}
  file TaskChute/Task/受信箱の要約.md ai_task: true
  file TaskChute/Task/受信箱の要約.md 未読を3行にまとめる
tco ai schedule {id} --at 00:00
  json date {today}
  file TaskChute/Task/受信箱の要約.md scheduled_time: '00:00'
  file TaskChute/Task/受信箱の要約.md target_date: '{today}'
tco routinize {id} --type daily
  file TaskChute/Task/受信箱の要約.md isRoutine: true
tco ai schedule {id}
  exit 1
  json code invalid_argument
tco ai schedule {id} --at 07:30
  json warning This time becomes the routine's time on every day it is due, not only today.
  file TaskChute/Task/受信箱の要約.md scheduled_time: '07:30'
tco ai link {id} --to 朝のレビュー
  json matchedHumanTasks.0.taskId {human}
  file TaskChute/Task/受信箱の要約.md taskTitle: 朝のレビュー
tco ai schedule {id} --at 08:00
  exit 1
  json code conflict
tco ai link {id} --to レビュー --match contains
  text Warning: Replaced the earlier link to "朝のレビュー" (exact).
  text it no longer starts at that time
  file TaskChute/Task/受信箱の要約.md matchType: contains
tco show {id}
  json ai.linked.taskTitle レビュー
tco ai unlink {id}
  text Unlinked 受信箱の要約 from the human task "レビュー".
  file TaskChute/Task/受信箱の要約.md scheduled_time: '07:30'
tco show {id}
  json ai.linked null
tco ai unlink {id}
  json changed false
```

## Gotchas

`ai schedule` は今日だけで、別の日に置いた AI タスクは今日へ移る。過ぎた時刻も断らず、プラグインは時刻を過ぎた物を次の見回りで始める。ルーチンは `--at` が必須で、その時刻は今日だけでなく毎回の時刻になる。つないだタスクは時刻では動かなくなり、`ai schedule` も断る。つなぐ相手が見つからなくても `ai link` は成功し、warning だけが出る。プラグインがつながりで始めるのは有効な AI ルーチンだけで、ルーチンでない AI タスクにも書けるが warning が出る。

未確認：予約の時刻や人のタスクの開始で、AI が本当に動くか。動かすのは起動中の TaskChute（Pro が有効な時）で、tco は起動しない。実機のテスト `e2e-plugin/specs/ai-schedule.spec.ts` が見るのは、書いた時刻を Obsidian と画面が読む所まで。`ai link` の実機のテストは無い。
