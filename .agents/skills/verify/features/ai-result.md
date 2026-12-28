# AI の終わりを待つ・報告する・ログ

## Sub-features

AI の実行が終わるまで待ち、終わり方・要約・費用を受け取る。作業した AI が、仕事の結果と要約を1回だけ報告する。月・日・タスクごとに、実行の一覧と合計を読む。

## How to get to it (user POV)

待つのは `ai wait <taskId> --run <runId> --timeout <分>`。作業した AI は最後に `ai report --outcome <succeeded|failed> --summary <要約>` を打つ（タスクと実行は環境変数 `TCO_TASK_ID` と `TCO_RUN_ID` から読む）。手で打つ時は `ai report <taskId> --run <runId> --outcome <succeeded|failed> --summary <要約>`。後から読むのは `ai logs --month <YYYY-MM> --task <taskId>`。`--month` も `--date` も省くと今月。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map ai-result`。実行のログは TaskChute プラグインが書く物なので、`given` で置く。

```tco
tco add 資料の要約 --ai --prompt 要約して --date 2027-03-10
  save taskId {id}
  file TaskChute/Task/資料の要約.md {id}
tco ai wait {id} --timeout 0.02
  exit 1
  json reason run_record_unavailable
tco ai wait {id} --run ai-run-1772067600000-1 --timeout 0.02
  exit 2
  json reason wait_timed_out
  json runs.0.done false
tco ai report {id} --run ai-run-1772067600000-1 --outcome failed --summary 元の資料が無い
  save reportedAt {reported}
  file TaskChute/AI/Logs/ai-run-1772067600000-1.report.json "summary": "元の資料が無い"
tco ai report {id} --run ai-run-1772067600000-1 --outcome failed --summary 元の資料が無い
  json changed false
  json reportedAt {reported}
tco ai report {id} --run ai-run-1772067600000-1 --outcome succeeded --summary できた
  exit 1
  json reason report_conflict
tco ai logs --month 2026-02 --task {id}
  json count 0
given TaskChute/AI/Logs/2026-02/20260226-100000-資料の要約.md
  ---
  task_id: {id}
  task_name: "資料の要約"
  status: succeeded
  run_id: "ai-run-1772067600000-1"
  started_at: "2026-02-26T01:00:00.000Z"
  ended_at: "2026-02-26T01:05:30.000Z"
  cost_usd: 0.12
  ---
tco ai wait {id} --run ai-run-1772067600000-1 --timeout 0.02
  json runs.0.done true
  json runs.0.status succeeded
  json runs.0.outcome failed
  json runs.0.costUsd 0.12
tco ai logs --month 2026-02 --task {id}
  json runs.0.summary 元の資料が無い
  json runs.0.durationSec 330
  json total.succeeded 1
```

## Gotchas

`status` は AI のプロセスの終わり方、`outcome` は AI が報告した仕事の結果で、食い違うことがある。`ai wait` は仕事が `failed` でも、実行が終わっていれば exit 0 を返し、`ai logs` の合計も `status` で数える。exit 2 は `reason` で見分ける。`wait_timed_out` はまだ終わっていないので待ち直す。`run_replaced` は、待っている実行が終わる前に、同じタスクの新しい実行が始まっている。`runs[].newRunId` の実行を待つかを本人に聞く。報告だけ先に届いていても、ログが来るまで `ai logs` には出ない。同じ報告の打ち直しは何も書かずに成功し、違う内容は断られて最初の報告が残る。`ai wait` で `--run` を省けるのは、プラグインの実行台帳がこの Mac にある時だけ。
