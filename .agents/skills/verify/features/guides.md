# 組み込みの手引き

## Sub-features

AI が tco を使う前に読む手引きの一覧と本文。手引きは `tco`・`goals`・`calendar`・`import` の4つ。

## How to get to it (user POV)

`skills list` で名前と1行の説明を見て、`skills get <名前>` で本文を出す。Vault を決める前でも動く。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map guides`

```tco
tco skills list
  json skills.0.name tco
  json skills.1.name goals
  json skills.2.name calendar
  json skills.3.name import
tco skills get import
  text <!-- tco-skill import
tco skills get calendar
  json name calendar
tco skills get nope
  exit 1
  json code not_found
  json skills.0 tco
```

## Gotchas

本文はビルドの時に `dist/tco.js` へ入る。`skills/` のファイルを直しても、組み立て直すまで出る文は変わらない。人向けの出力は1行目が版の目印で、置いた手引きとの版の違いは `doctor` が見る。
