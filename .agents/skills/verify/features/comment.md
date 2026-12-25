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
```

Actions の `scripts/verify/check.sh save` は、`YYYY-MM-state.json` の当日の comments が1件で、本文・ID・時刻・instanceId が一致し、終了前後の `list` にも残ることを見る。

## Gotchas

日全体への `--day` とは保存先の項目が違う（[実行の記録とレビュー](review.md)）。タイマーがなければ exit 1 で、何も書かない。プロジェクトのノートに書き写せなかった時も exit 1 だが、コメントは保存済みで、文にそう出る。打ち直すと2件になる。同じ `taskId` のノートが2枚あり、計測していない方として書き写すことになる時と、計測の場所に今は別のタスクのノートがあり、そのプロジェクトに書き写すことになる時は、何も書かずに `conflict` で断る（`tests/integration/comment-same-id.test.ts`）。
