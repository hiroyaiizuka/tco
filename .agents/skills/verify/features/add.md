# 外部予定の追加

## Sub-features

同日の再送、別日の独立した作成。

## How to get to it (user POV)

`add Meeting --source gcal --source-id 010 --date <日>` を繰り返す。

## Driving it with scripts/verify/check.sh

Actions の `scripts/verify/check.sh save`。初回のノートをYAMLで読み、再送のID・日付・表示と照合する。`alreadyExists` が false → true、通常表示は Already exists、再送時の変更は0件。

## Gotchas

010 は文字列。別日の Another は同じ目印でも新しいIDになる。
