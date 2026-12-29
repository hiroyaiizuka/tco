# 実行の記録とレビュー

## Sub-features

終えた実行に、感想と集中度・元気度を残す。後から一部だけ直す。同じ日に2回やったうちの1回を選ぶ。日全体へのコメントを残す。1日の実行と、月の日ごとの合計を読む。

## How to get to it (user POV)

終えた後に `review <taskId> --comment <感想> --focus <0-5> --energy <0-5>`。どれか1つでもよい。前の日の実行は `--date <日>`、2回以上やった日の1回は `--instance <instanceId>` で選ぶ（instanceId は `log <日> --json` に出る）。日全体へは `comment --day <文>`。読むのは `log <日>` と `log --month <YYYY-MM>`。日を省くと今日。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map review`。前半は今日計測した1回。後半は、プラグインの実行ログの形のファイルを置いた、2回やった日。

```tco
tco add 資料
  save taskId {id}
  file TaskChute/Task/資料.md {id}
tco start {id}
  save instanceId {run}
  file TaskChute/Log/running-task.json {run}
  file TaskChute/Log/{month}-state.json lastUpdated
tco review {id} --focus 4
  exit 1
  json code not_found
tco stop {id}
  file TaskChute/Log/running-task.json []
  file TaskChute/Log/{month}-state.json lastUpdated
  file TaskChute/Log/inbox/*/{month}.jsonl {run}
  file ~/.tcorc deviceId
tco review {id} --comment 図から描く --focus 4 --energy 3
  file TaskChute/Log/inbox/*/{month}.jsonl "executionComment":"図から描く","focusLevel":4,"energyLevel":3
  file TaskChute/Log/{month}-state.json lastUpdated
tco log {today}
  json executions.0.executionComment 図から描く
  json executions.0.focusLevel 4
  json executions.0.energyLevel 3
given TaskChute/Log/2026-03-tasks.json
  { "taskExecutions": { "2026-03-10": [{ "taskId": "{id}", "instanceId": "{id}::pm", "taskTitle": "資料", "startTime": "14:00:00", "stopTime": "14:10:00", "durationSec": 600, "executionComment": "午後" },
  { "taskId": "{id}", "instanceId": "{id}::am", "taskTitle": "資料", "startTime": "09:00:00", "stopTime": "09:25:00", "durationSec": 1500, "executionComment": "午前" }] } }
tco review {id} --date 2026-03-10 --focus 5
  json instanceId {id}::pm
  json executionComment 午後
  file TaskChute/Log/inbox/*/2026-03.jsonl "focusLevel":5
  file TaskChute/Log/{month}-state.json lastUpdated
tco review {id} --date 2026-03-10 --instance {id}::am --energy 2
  json instanceId {id}::am
  file TaskChute/Log/inbox/*/2026-03.jsonl "energyLevel":2
  file TaskChute/Log/{month}-state.json lastUpdated
tco log --month 2026-03
  json days.0.summary.totalMinutes 35
tco comment --day 午前に集中できた --date 2026-03-10
  file TaskChute/Log/2026-03-state.json "text": "午前に集中できた"
tco list 2026-03-10
  json dayComments.0.text 午前に集中できた
```

## Gotchas

`review` は終えた実行にだけ残せる。計測中は `not_found`（計測中のメモは `comment <taskId> <文>`）。`--instance` を省くと、その日に最後に終えた実行に付く。前の回に付ける時は要る。日付をまたいだ実行は始めた日の記録なので、`--date` は始めた日にする。渡さなかった項目は前の値のまま。日全体へのコメントは `log` に出ず、`list <日>` の `dayComments` で読む。集中度と元気度は、`log` では `--json` の時だけ出る。

プロジェクトのノートが変わり続けた時や、権限がなくて書き写せなかった時は exit 1 で、感想は保存済みと文に出る。同じ感想で打ち直すと exit 0 だが、ノートは直らず、`warnings` に `comment-not-in-project-note` が出る（`e2e/project-note-log-denied.test.ts` で見る）。

タスクのノートが計測開始時と同じ場所にあり、frontmatter が YAML として壊れている時は、感想を保存してもプロジェクトのノートには書き写さず、exit 0 で `warnings` に `invalid-frontmatter` を出す（[実行中のコメント](comment.md)）。前に書き写した感想がプロジェクトのノートに残っていることがあるので、警告の `message` に従って手で直す。
