# 今日の一覧と検索

## Sub-features

今日やる物、動いている計測、予約した AI タスク、前日のやり残しをまとめて見る。1日の一覧を時間帯や AI・人で絞る。タスク1つのノート・ルーチンの規則・その日の状態を見る。ID を知らないタスクを、表示名か「実行中」で見つける。

## How to get to it (user POV)

全体は `today`。1日の一覧は `list <日>` で、日を省くと今日。`list --slot 8:00-12:00`・`list --ai`・`list --human` で絞る。1つの全容は `show <taskId> --date <日>`。taskId の代わりに `title:<表示名>` か `running` でも指せる。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map today`

```tco
tco add 資料 --date 2027-03-10 --time 10:00 --estimate 30
  json taskId {id}
  file TaskChute/Task/資料.md scheduled_time: '10:00'
tco list 2027-03-10 --human --slot 8:00-12:00
  json tasks.1.taskId {id}
tco show title:資料 --date 2027-03-10
  json taskId {id}
  json estimatedMinutes 30
tco show running
  exit 1
  json code not_found
tco add 請求の確認 --date {today} --time 17:30
  file TaskChute/Task/請求の確認.md target_date: '{today}'
tco add 見直し --date {yesterday} --time 17:00
  json taskId {late}
  file TaskChute/Task/見直し.md target_date: '{yesterday}'
tco today
  text 17:30  請求の確認  [idle]
tco today
  json yesterdayUnfinished.0.taskId {late}
given TaskChute/Log/running-task.json
  [{"date": "{yesterday}", "taskTitle": "見直し", "taskPath": "TaskChute/Task/見直し.md", "taskId": "{late}", "instanceId": "{late}::{yesterday}", "slotKey": "16:00-0:00", "startTime": "{yesterday}T08:00:00.000Z"}]
tco today
  json runningTasks.0.taskId {late}
  json yesterdayUnfinished []
tco list --slot 16:00-0:00
  json count 1
  json tasks.0.title 請求の確認
tco list {yesterday} --slot 16:00-0:00
  json tasks.0.state running
tco show running
  json taskId {late}
  json shownOnDate false
tco show running --date {yesterday}
  json instances.0.state running
tco edit {late} --title 資料
  file TaskChute/Task/見直し.md title: 資料
tco show title:資料 --date 2027-03-10
  exit 1
  json code ambiguous
```

## Gotchas

実行中のタスクは `today --json` の `runningTasks` で見る。`list` に出る running はその日の計測だけで、前日に始めたままの計測は今日の `list` に出ない。`show running` もタスクは見つけるが、状態は今日の分なので、前日からの計測は `--date` にその日を付ける。`title:` は全部の日のノートから探すので、同じ表示名が2つあると `--date` を付けても ambiguous で断る。`yesterdayUnfinished` は前日1日分だけで、ルーチンと計測中のタスクは入らない。
