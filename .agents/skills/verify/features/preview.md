# 書き込み予定

## Sub-features

新規作成の予定、入力不備の拒否。

## How to get to it (user POV)

`add Preview --date <日> --dry-run` を通常表示と `--json` で確認する。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh preview`。create が1件、`list` に行がなく、HOME と Vault の差分が空なら通る。

## Gotchas

`--source gcal` だけ足した例は exit 1。dry-run でも入力検査は働く。
