---
name: verify
description: tco CLI の出力・終了コードと実保存を照合する。追加の再試行、タイマー、コメント、dry-run の変更時と毎PRに使う。
---

# tco の表示と保存を確かめる

## 起動と健全性

リポジトリ直下で Node 22 とロックファイルどおりの依存を使う。未導入なら隔離した開発環境で `npm ci`。手元は `scripts/verify/check.sh preview` か、変えた場面だけの `scripts/verify/check.sh map <名前>` で起動から片付けまで進む。ビルド失敗ならそこで止める。

`preview` と `save` では、最初の `doctor --json` で exit 0、全項目 ok、Vault と設定の両方が新しい一時コピーを指すことを確認する。`map` は `doctor` を最初に打たないので、`controls` と各ページの passed を見る。失敗した回は捨て、原因を直して最初から再実行する。実機は既存の Actions `plugin-e2e` だけを使う。

## 操作と合否

[機能一覧](features/README.md)から変更に関係する入口を確認する。各コマンドは `e2e/tco.ts` の Sandbox が見本 Vault の複製と空の HOME を用意し、ビルド済み CLI に明示的に `--vault` を渡す。サーバーは不要。ビルド先を共有する同じ作業ツリーでは直列に実行する。

| 検査 | 実行と証拠 |
| --- | --- |
| 書き込み予定と副作用 | `scripts/verify/check.sh preview` → cli.jsonl |
| 全経路と保存IDの破損・復元 | Actions の Check → verify → `scripts/verify/check.sh save` → cli.jsonl |
| 機能の地図の全ページ | Actions の Check → verify → `scripts/verify/check.sh map` → map.jsonl。コマンドかオプションを足したら、使う場面のページに足す。 |
| 目印とロック | [marked-add](../marked-add/SKILL.md) → model.txt、decisions.json |
| 画面変更の資料 | `scripts/verify/check.sh media` → media.txt。手元は対照だけ、PRでは本文と変更パスも調べる。 |

再実行は対象ブランチの Check を `workflow_dispatch` で起動する。PR本文の検査には pull_request イベントが必要。画面変更なら本文に前後の別画像を埋め込み、操作変更なら `UI: interactive` の行と操作から結果までのGIFか動画も添える。検査はURLの形まで。警告時は対象範囲を判断し、GitHub上の表示と内容も確認する。

## 証拠と片付け

exit 0 と対象ステップの記録を両方見る。`artifacts/verify/run.*/cli.jsonl` に引数、exit、標準出力・エラー、変更パスと前後の指紋、保存内容が順に残る。最後の passed と disposed を確認する。map.jsonl には、わざと壊した例を断った `controls` と、ページごとの passed か failed が残る（1ページ落ちても残りを流すので、最後の行だけで決めない）。目次・見出し・文のコマンド名の間違いで止まった時は、ページの passed も failed も残らず、`controls` だけが残る（exit は 1）。失敗時も一時コピーを破棄し、そこまでの証拠を残す。Actions では同じ実行の artifact `verify` を開く。ファイル差分では途中だけ存在した書き込みを網羅できない。

毎週 `/maintain-verification-skill` で一覧と `src/commands/` の差分を見て全経路を再実行する。目印の変更は同時に `/maintain-formal-verification-skill` で照合する。
