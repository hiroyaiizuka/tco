# 計測を始める・止める・やり直す

## Sub-features

開始、再度の開始、終了、再度の終了。間違えて始めた・終えたタスクを未実行に戻す。

## How to get to it (user POV)

追加で得たIDを使い `start <taskId>`、終えたら `stop <taskId>`。感想も残すなら `stop <taskId> --comment <文> --focus <0-5> --energy <0-5>`。取り消すのは `reset <taskId>`。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map timer`。Actions の `scripts/verify/check.sh save` は、inbox の upsert が1行だけであることと、`list` の状態、時刻、秒数も照合する。

```tco
tco add 資料
  save taskId {id}
  file TaskChute/Task/資料.md {id}
tco start {id}
  save startTime {started}
  file TaskChute/Log/running-task.json {id}::{today}
  file TaskChute/Log/{month}-state.json "metadata"
tco start {id}
  json alreadyRunning true
  json startTime {started}
tco comment {id} 途中のメモ
  file TaskChute/Log/{month}-state.json 途中のメモ
tco stop {id} --comment 早く終わった
  file TaskChute/Log/running-task.json []
  file TaskChute/Log/inbox/*/{month}.jsonl "op":"upsert"
  file TaskChute/Log/{month}-state.json "metadata"
  file ~/.tcorc "deviceId"
tco log {today}
  json executions.0.executionComment 早く終わった
tco stop {id}
  exit 1
  json code conflict
tco reset {id}
  json was done
  file TaskChute/Log/inbox/*/{month}.jsonl "op":"delete"
  file TaskChute/Log/{month}-state.json "metadata"
tco log {today}
  json executions []
tco show {id}
  json instances.0.state idle
  json instances.0.comments.0.text 途中のメモ
tco start {id}
  file TaskChute/Log/running-task.json {id}::{today}
  file TaskChute/Log/{month}-state.json "metadata"
tco delete {id}
  exit 1
  json code conflict
tco move {id} --date {tomorrow}
  exit 1
  json code conflict
tco move {id} --slot none
  json movedSlot.slot none
  file TaskChute/Log/running-task.json "slotKey": "none"
  file TaskChute/Log/{month}-state.json "{id}": "none"
tco show {id}
  json instances.0.state running
  json instances.0.slotKey none
tco reset {id}
  json was running
  file TaskChute/Log/running-task.json []
  file TaskChute/Log/{month}-state.json "metadata"
tco duplicate {id}
  save instanceId {copy}
  file TaskChute/Log/{month}-state.json "instanceId": "{copy}"
tco start {id} --instance {copy}
  file TaskChute/Log/running-task.json {copy}
  file TaskChute/Log/{month}-state.json "metadata"
tco delete running
  exit 1
  json code conflict
tco move running --slot none
  exit 1
  json code conflict
tco stop {id} --instance {copy}
  file TaskChute/Log/running-task.json []
  file TaskChute/Log/inbox/*/{month}.jsonl {copy}
  file TaskChute/Log/{month}-state.json "metadata"
tco show {id}
  json instances.0.instanceId {copy}
  json instances.0.state done
  json instances.1.instanceId {id}::{today}
  json instances.1.state idle
tco start {id}
  json alreadyRunning false
  file TaskChute/Log/running-task.json {id}::{today}
  file TaskChute/Log/{month}-state.json "metadata"
```

## Gotchas

開始はその機械の時刻で今日だけで、`start <taskId> --date <過去の日>` はタスクを今日へ移して始める（今日そのタスクを消していても、印を戻すので今日の一覧に出る）。日付をまたいだ計測は始めた日に残るので、`stop running` か `stop <taskId> --date <始めた日>` で止める。2度目の終了は exit 1、変更なし。終えた後にノートの名前を変えても、今日の一覧から始める時は、tco で計測した記録がその日にあれば、もう一度の `start <taskId>` は exit 1（`conflict`）で、前の記録が残る（記録がその過去の日にだけある時に `--date <過去の日>` で始めると、始まり、前の記録も残る。今日の記録もあれば断る。その記録が複製の物だけなら、断らずに始まることがある）。TaskChute で計測した記録だけなら、一覧に未実行の行が出る時だけ始まり、2件とも残る（名前の変え方によっては行が出ず、もう終えたタスクとして断る）。上の囲みでは名前を変えられないので、`tests/integration/start-renamed.test.ts` で見る。終えたタスクの `reset` は、実行の記録を `stop --comment` の感想・集中度・元気度ごと実行ログから外すが、`comment` で付けたコメントと、プロジェクトのノートに書き写した感想は残る。計測中の `reset` はタイマーを外すだけで、かかった時間は記録されない。同じ場所に前にあった別のタスクの計測なら、`reset` は何も書かずに `conflict` で断る（`tests/integration/reset.test.ts`）。計測中のタスクは `delete` では消えず、`move --date` でも別の日へ動かず、先に `stop` か `reset` が要る。`move --slot` は、計測を続けたまま時間帯だけを動かす。終えた行の時間帯は動かせない。複製だけを終えた日は、元のタスクが未着手で残り、そのまま始められる（ほかの形は `tests/integration/finished-copy-keeps-original.test.ts`）。 `deviceId` がまだ無い時に 2 つの `stop` を同時に打っても、`deviceId` は 1 つで、2 つとも一覧で `done` になる。上の囲みは 1 つずつ打つので、`e2e/first-device-id.test.ts` で見る。
