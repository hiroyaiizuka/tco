# 書き込み予定

## Sub-features

新規作成の予定、入力不備の拒否。

## How to get to it (user POV)

`add Preview --date <日> --dry-run` を通常表示と `--json` で確認する。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh preview` か、`scripts/verify/check.sh map preview`

```tco
tco add Preview --date 2027-03-10 --dry-run
  json dryRun true
  json plannedWrites.0.op create
tco add Preview --date 2027-03-10 --dry-run
  text Planned writes (1):
tco add Preview --date 2027-03-10 --dry-run --source gcal
  exit 1
  json code invalid_argument
```

create が1件、`list` に出ず、HOME と Vault の差分が空なら通る。

## Gotchas

`--source gcal` だけ足した例は exit 1。dry-run でも入力検査は働く。
