# ゴール

## Sub-features

ゴールを作る。親・状態・期限・目的・達成ラインを直す。日付つきの記録を足す。一覧・親子の木・1件の全容を読む。AI と壁打ちする依頼文を出す。タスクをゴールにつなぎ、何のためのタスクかを読む。

## How to get to it (user POV)

TaskChute プラグインの設定でゴールの機能を入にする。`goal add <名前> --parent <ゴール>` で作り、`goal edit <ゴール> --status <状態>`、`goal log <ゴール> <内容> --task <taskId>` で直す・記録する。タスクは `add <名前> --goal <ゴール>` でつなぎ、`context <taskId>` で道筋を読む。読むのは `goal list`・`goal tree`・`goal show <ゴール>`・`goal talk <ゴール>`。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map goal`

```tco
tco goal list
  json goalFeature off
tco goal add 受注
  exit 1
  json code goal_feature_off
given .obsidian/plugins/taskchute-plus/data.json
  {"useOrderBasedSort": true, "slotKeys": {}, "locationMode": "vaultRoot",
  "goalFeatureEnabled": true, "goalsFolder": "TaskChute/Goals"}
tco goal add 受注 --purpose 仕事を増やす
  json goal.status todo
  file TaskChute/Goals/Goal*受注.md 仕事を増やす
tco goal add 提案書 --parent 受注 --due 2027-03-31
  json goal.parent.name 受注
  file TaskChute/Goals/Goal*提案書.md parent_goal: "[[Goal - 受注]]"
tco goal edit 提案書 --status in-progress --success-line 3社に送る
  json changedFields ["status","successLine"]
  file TaskChute/Goals/Goal*提案書.md status: in-progress
tco goal edit 受注 --parent 提案書
  exit 1
  json code conflict
tco add 資料 --goal 提案書 --date 2027-03-10
  save taskId {id}
  file TaskChute/Task/資料.md goal: "[[Goal - 提案書]]"
tco goal log 提案書 初稿ができた --task {id}
  json date {today}
  file TaskChute/Goals/Goal*提案書.md - {today} 初稿ができた（[[資料]]）
tco goal list
  json goals.length 2
tco goal tree
  json goals.0.name 受注
  json goals.0.children.0.name 提案書
  json goals.0.children.0.taskCount 1
tco goal show 提案書
  json successLine 3社に送る
  json ancestors.0.name 受注
  json tasks.0.taskId {id}
tco context {id}
  json goal.source task
  json goalPath.0.purpose 仕事を増やす
  json goalPath.1.name 提案書
tco goal talk 提案書
  text TaskChute のゴール「Goal - 提案書」について壁打ちしてください。
tco goal add 受注
  json goal.path TaskChute/Goals/Goal - 受注 2.md
  file TaskChute/Goals/Goal*受注*2.md status: todo
```

## Gotchas

ノートのファイル名は頭に `Goal - ` が付くが、コマンドでは付けずに名前だけで指せる。機能が切の時、`goal list` と `goal tree` は失敗せず、空の一覧と `goalFeature: "off"` を返す。ほかの `goal` のコマンドは `goal_feature_off` で断る。同じ名前で `goal add` を打ち直すと、番号の付いた別のノートが増える。`goal talk` は依頼文を出すだけで、AI を始めず、何も書かない。
