# プロジェクト

## Sub-features

プロジェクトのノートと、AI への指示の部屋を作る。状態と指示を直す。タスクをつなぐ。一覧と1件の全容を読む。壁打ち・進めるための依頼文を出す。

## How to get to it (user POV)

`project add <名前>` で作り、返る `project.linkValue` を `edit <taskId> --project <linkValue>` に渡してタスクをつなぐ。`project edit <プロジェクト> --status in-progress --instructions <指示>` で直し、`project list` と `project show <プロジェクト>` で読む。`project talk <プロジェクト>` は壁打ちの、`--mode advance` を付けると進めるための依頼文を出す。`<プロジェクト>` は表示名・ノート名・Vault からのパスのどれでもよい。

ノートは設定 `projectsFolder`、無ければ `TaskChute/Projects/`（古い Vault に `TaskChute/Project/` があればそこ）にできる。部屋は `TaskChute/AI/Projects/<ノート名>/` で、空の `AGENTS.md`（指示）、`@AGENTS.md` とだけ書いた `CLAUDE.md`、空の `MEMORY.md`、`sources/`（資料）が入る。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map project`

```tco
tco project add 教材
  save project.linkValue {link}
  file TaskChute/Projects/Project*教材.md ai_instructions: "[[TaskChute/AI/Projects/Project - 教材/AGENTS]]"
  file TaskChute/AI/Projects/Project*教材/AGENTS.md
  file TaskChute/AI/Projects/Project*教材/CLAUDE.md @AGENTS.md
  file TaskChute/AI/Projects/Project*教材/MEMORY.md
  file TaskChute/AI/Projects/Project*教材/sources/
tco add 構成を書く --date 2027-03-10
  save taskId {id}
  file TaskChute/Task/構成を書く.md {id}
tco edit {id} --project 教材
  file TaskChute/Task/構成を書く.md project: 教材
tco project show 教材
  json project.taskCount 0
  json instructions null
tco edit {id} --project "{link}"
  file TaskChute/Task/構成を書く.md [[Project - 教材]]
tco project edit 教材 --status doing
  exit 1
  json code invalid_argument
tco project edit 教材 --status in-progress --instructions 出典を添える
  file TaskChute/Projects/Project*教材.md status: in-progress
  file TaskChute/AI/Projects/Project*教材/AGENTS.md 出典を添える
tco project show 教材
  json tasks.0.taskId {id}
  json instructions.body 出典を添える
tco project talk 教材 --mode advance
  text TaskChute/AI/Projects/Project - 教材/AGENTS.md
  text - 構成を書く
tco project add 教材
  json project.path TaskChute/Projects/Project - 教材 1.md
  file TaskChute/Projects/Project*教材*1.md status: todo
  file TaskChute/AI/Projects/Project*教材*1/AGENTS.md
  file TaskChute/AI/Projects/Project*教材*1/CLAUDE.md @AGENTS.md
  file TaskChute/AI/Projects/Project*教材*1/MEMORY.md
  file TaskChute/AI/Projects/Project*教材*1/sources/
tco project list
  json projects.0.taskCount 1
  json projects.1.name 教材 1
```

## Gotchas

`project add` は同じ名前でも断らず、打つたびに番号の付いた別のノートと部屋を作る。打ち直す前に `project list` で確かめる。`edit --project` に表示名（`教材`）を渡しても成功と返るが、プロジェクトにはつながらない。`linkValue`（`[[Project - 教材]]`）を渡す。部屋と同じ名前のフォルダーが先にあり、どのノートの物でもなければ、中の物を残して足りない物だけを足す。
