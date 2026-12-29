# 実行中のコメント

## Sub-features

記入したメモを完了後も見る。

## How to get to it (user POV)

開始後、終了前に `comment <taskId> Memo`。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map comment`

```tco
tco add 資料
  save taskId {id}
  file TaskChute/Task/資料.md {id}
tco comment {id} Memo
  exit 1
  json code conflict
tco start {id}
  json alreadyRunning false
  file TaskChute/Log/running-task.json {id}
  file TaskChute/Log/{month}-state.json lastUpdated
tco comment {id} Memo
  json comment.text Memo
  save comment.id {comment}
  file TaskChute/Log/{month}-state.json "id": "{comment}"
given TaskChute/Task/資料.md
  ---
  taskId: {id}
  title: "切れた引用
  ---
tco comment {id} Second
  json comment.text Second
  json warnings.0.code invalid-frontmatter
  file TaskChute/Log/{month}-state.json Second
tco stop {id} --comment 終わり
  json warnings.0.code invalid-frontmatter
  file TaskChute/Log/running-task.json []
  file TaskChute/Log/{month}-state.json lastUpdated
  file TaskChute/Log/inbox/*/{month}.jsonl "executionComment":"終わり"
  file ~/.tcorc deviceId
tco review {id} --comment 直した
  json warnings.0.code invalid-frontmatter
  file TaskChute/Log/inbox/*/{month}.jsonl "executionComment":"直した"
  file TaskChute/Log/{month}-state.json lastUpdated
```

Actions の `scripts/verify/check.sh save` は、`YYYY-MM-state.json` の当日の comments が1件で、本文・ID・時刻・instanceId が一致し、終了前後の `list` にも残ることを見る。

## Gotchas

日全体への `--day` とは保存先の項目が違う（[実行の記録とレビュー](review.md)）。タイマーがなければ exit 1 で、何も書かない。

プロジェクトのノートが変わり続けたり、書き込む権限がなかったりして `comment` が書き写せなかった時は exit 1 で、コメントは保存済みと文に出る。打ち直すと2件になるので、打ち直さない。

タスクのノートが計測開始時と同じ場所にあれば、frontmatter が YAML として壊れていても、`comment`・`stop --comment`・`review --comment` は記録を残し、どのプロジェクトのノートにも書き写さない。exit 0 で `warnings` に `invalid-frontmatter` が出る。この時も打ち直さない。ただし、同じ `taskId` の別のノートにプロジェクトがあれば、`comment` だけは何も書かずに `io_error` で exit 1 になる（`tests/integration/broken-note.test.ts`）。同じ `taskId` のノートがほかに無く、壊れたノートの名前も変えた検証では、`comment` は `conflict` で exit 1、`stop --comment` と `review --comment` は警告も転記もなく exit 0 だった。

同じ `taskId` のノートが2枚あり、計測していない方として書き写すことになる時と、計測の場所に今は別のタスクのノートがあり、そのプロジェクトに書き写すことになる時は、何も書かずに `conflict` で断る（`tests/integration/comment-same-id.test.ts`）。
