# ルーチンとリマインダー

## Sub-features

用事を毎日・毎週・毎月の繰り返しにする。繰り返しの決まりを替える。ルーチンを1日だけ外し、戻す。知らせる時刻を付ける、替える、消す。

## How to get to it (user POV)

`add <名前> --time <HH:mm> --remind <分>` で、開始の何分前に知らせるかを付けて足す。後からは `remind <taskId> --time <HH:mm>`、消すのは `remind <taskId> --clear`。繰り返しは `routinize <taskId> --type weekly --weekday <0-6> --start <日>`（0 が日曜）。`--type` は `daily`（既定）・`weekly`・`monthly`（`--week` と `--weekday`）・`monthly_date`（`--monthday`）。1日だけ外すのは `delete <taskId> --date <日>`、戻すのは `restore <taskId> --date <日>`。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map routine`。2027-03-10・17・24 は水曜、16 は火曜。

```tco
tco add 請求の確認 --date 2027-03-10 --time 07:00 --remind 15
  save taskId {id}
  json reminderTime 06:45
  file TaskChute/Task/請求の確認.md reminder_time: '06:45'
tco edit {id} --time 07:30
  file TaskChute/Task/請求の確認.md reminder_time: '06:45'
tco remind {id} --time 7:20
  file TaskChute/Task/請求の確認.md reminder_time: '07:20'
tco remind {id} --clear
  file TaskChute/Task/請求の確認.md scheduled_time: '07:30'
tco show {id}
  json reminderTime null
tco routinize {id} --type weekly --start 2027-03-10
  exit 1
  json code invalid_argument
tco routinize {id} --type weekly --weekday 3 --start 2027-03-10
  file TaskChute/Task/請求の確認.md routine_weekday: 3
tco list 2027-03-16
  json count 1
  json tasks.0.taskId tc-task-routine-001
tco list 2027-03-17
  json tasks.0.taskId {id}
tco delete {id} --date 2027-03-17
  file TaskChute/Log/2027-03-state.json "hiddenAt":
tco list 2027-03-17
  json tasks.0.taskId tc-task-routine-001
tco list 2027-03-24
  json tasks.0.taskId {id}
tco restore {id} --date 2027-03-17
  json restored.hiddenRoutines 1
  file TaskChute/Log/2027-03-state.json "restoredAt":
tco list 2027-03-17
  json tasks.0.taskId {id}
tco routinize {id} --type monthly_date --monthday last
  file TaskChute/Task/請求の確認.md routine_monthday: last
tco show {id} --date 2027-03-24
  json shownOnDate false
  json routine.start 2027-03-10
tco list 2027-04-30
  json tasks.0.taskId {id}
tco add 会議の資料 --date 2027-03-16 --time 07:00
  save taskId {planned}
  file TaskChute/Task/会議の資料.md target_date: '2027-03-16'
tco routinize {planned} --type weekly --weekday 3
  file TaskChute/Task/会議の資料.md routine_start: '2027-03-16'
tco show {planned}
  json targetDate null
  json routine.start 2027-03-16
tco list 2027-03-10
  json count 1
  json tasks.0.taskId tc-task-routine-001
tco list 2027-03-16
  json count 1
  json tasks.0.taskId tc-task-routine-001
tco list 2027-03-17
  json tasks.0.taskId {planned}
```

## Gotchas

`--remind` は分、`remind --time` は時刻。開始時刻を直しても（`edit <taskId> --time <HH:mm>`）、知らせる時刻は動かない。`routinize` は決まりを丸ごと置き換えるが、もうルーチンのノートでは、`--start` と `--end` を省くと前の値が残る。まだルーチンでないタスクで `--start` を省くと予定日が開始日になり、予定日が決まりに合わなければその日には出ない。予定日（`target_date`）は、どちらでも消える。ルーチンの `delete` はその日の状態のファイルに印を付けるだけで、ノートと次の週は変わらない。消した日は `restore` のほか、その日へ `move` するか、その日が今日で過去の日の分から `start --date <過去の日>` すれば、一覧に戻る。
