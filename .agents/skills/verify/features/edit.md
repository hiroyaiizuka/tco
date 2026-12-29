# 追加・編集・移動・複製・削除・戻す

## Sub-features

思いついた用事を日付・時刻・見積つきで足す。名前や見積を直す。同じ日にもう1回やる。その日から外し、戻す。別の日へ送る。ノートをごみ箱へ移す。

## How to get to it (user POV)

`add <名前> --date <日> --time <HH:mm> --estimate <分>` で足す。返る taskId を使い、`edit <taskId>`・`duplicate <taskId>`・`delete <taskId>`・`restore <taskId>`・`move <taskId> --from <日> --date <日>`。`duplicate`・`delete`・`restore` の `--date` と、`move` の `--from` は、省くと今日。`move` の行き先（`--date` か `--slot`）は省けない。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map edit`

```tco
tco add 資料 --date 2027-03-10 --time 10:00 --estimate 30
  save taskId {id}
  file TaskChute/Task/資料.md scheduled_time: '10:00'
tco edit {id} --title 見直し --estimate 45
  json after.title 見直し
  file TaskChute/Task/資料.md estimatedMinutes: 45
tco duplicate {id} --date 2027-03-10
  json sourceInstanceId {id}::2027-03-10
  save instanceId {copy}
  file TaskChute/Log/2027-03-state.json "instanceId": "{copy}"
tco list 2027-03-10
  json tasks.1.instanceId {copy}
tco delete {id} --date 2027-03-10
  json deletionType temporary
  file TaskChute/Log/2027-03-state.json "deletionType": "temporary"
tco list 2027-03-10
  json tasks.0.instanceId {copy}
tco restore {id} --date 2027-03-10
  json restored.deletedInstances 1
  file TaskChute/Log/2027-03-state.json "restoredAt":
tco move {id} --from 2027-03-10 --date 2027-03-11
  json movedDate.to 2027-03-11
  file TaskChute/Task/資料.md target_date: '2027-03-11'
  file TaskChute/Log/2027-03-state.json 2027-03-11
tco edit {id} --estimate 0
  exit 1
  json code invalid_argument
tco delete {id} --permanent --date 2027-03-11
  json deletionType permanent
  gone TaskChute/Task/資料.md
  file .trash/資料.md 見直し
  file TaskChute/Log/2027-03-state.json "deletionType": "permanent"
tco add 資料 --date 2027-03-11
  json filePath TaskChute/Task/資料 (1).md
  file TaskChute/Task/資料*(1).md 2027-03-11
tco list 2027-03-11
  text 資料 (1)
```

## Gotchas

`delete` は既定でその日から外すだけで、ノートは残る。消した印は行ごとに書くので、1回の `delete` で `deletedInstances` に2件以上入る。`--permanent` の時だけノートが Vault の `.trash/` へ移り、`restore` では戻らない。名前を直しても（`--title`）ファイル名は変わらず、予定日の無いタスクの出る日も変わらない。`restore` は消した印を残したまま、戻した時刻を足す。消した日に同じ名前で `add` すると、消した印がその場所の行を隠すので、`資料 (1).md` に作る。複製はノートを増やさず、その日の状態のファイルに1件足す。`move` で一緒に移る複製は、まだ動いていない物だけ。計測中の物と終えた物は元の日に残る（`tests/integration/move-duplicates.test.ts`）。計測中の行の `move --date` と、終えた行の `move --slot` は、何も書かずに `conflict` で断る。計測中の行の `move --slot` は、計測の記録の時間帯も書き換える（`tests/integration/move-running.test.ts`）。`delete running` はいつも、`move running` は、計測中なのが複製だけの時と、前の日からの計測を指して `--date` にその日を渡した時に、何も書かずに `conflict` で断る（`tests/integration/delete-running.test.ts`・`move-running.test.ts`）。計測の場所のノートの `taskId` がタイマーと違う時は、タスクを変えるコマンドはどれも `running` を何も書かずに `conflict` で断る（`tests/integration/running-another-id.test.ts`）。その時に実行ログか日の状態ファイルが読めなければ、`ai start`・`ai stop`・`ai close` のほかは、`taskId` の違いを言わずに `io_error` で断る。
