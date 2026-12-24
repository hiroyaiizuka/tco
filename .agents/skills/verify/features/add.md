# 外の予定の取り込み

## Sub-features

外の予定を、元の ID を目印にして足す。同日の再送、別日の独立した作成。

## How to get to it (user POV)

`add Meeting --source gcal --source-id 010 --date <日>` を繰り返す。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map add`

```tco
tco add Meeting --source gcal --source-id 010 --date 2027-03-10
  json alreadyExists false
  json taskId {id}
  file TaskChute/Task/Meeting.md external_id: '010'
tco add Renamed --source gcal --source-id 010 --date 2027-03-10
  json alreadyExists true
  json taskId {id}
  json name Meeting
tco add Another --source gcal --source-id 010 --date 2027-03-11
  json alreadyExists false
  file TaskChute/Task/Another.md target_date: '2027-03-11'
tco add Half --source gcal --date 2027-03-10
  exit 1
  json code invalid_argument
```

Actions の `scripts/verify/check.sh save` は、初回のノートを YAML で読み、再送の ID・日付・表示と照合する。通常表示は Already exists。保存した ID を壊した時に落ちることも見る。

## Gotchas

010 は文字列。別日の Another は同じ目印でも新しい ID になる。再送で名前を変えて渡しても、ノートは変わらず、返るのは今の名前。
