---
name: memory-manager
description: |
  TCO の開発メモリ（Basic Memory のプロジェクト tco-memory）を読み書きする。
  作業の記録、ミスの記録（corrections）、教訓の検索の手順。
  「メモリに保存」「作業ログを記録」「教訓を書く」「メモリを検索」等で起動。
---

# Memory Manager（開発メモリ）

Mappy の memory-manager を縮めた物を、TCO 向けにしたもの。
以下の `--project` は `tco-memory`（AGENTS.md に書いた名前）。

`memory/` は `.gitignore` 対象で、worktree の中には無い。**ファイルを開きに行かず、常に `--project tco-memory` を付けた `bm` CLI で読み書きする。**

## 最初の 1 回（プライマリーのチェックアウトで）

```sh
pip install basic-memory            # または uv tool install basic-memory
bm project add tco-memory "$(pwd)/memory"
bm tool write --project tco-memory --title 'Correction Lessons' --directory corrections <<'NOTE'
---
permalink: corrections/lessons
type: correction
---

# Correction Lessons

## 道具の癖
## 手順
## 報告
## Relations
- relates_to [[Correction Inbox]]
NOTE
bm tool write --project tco-memory --title 'Correction Inbox' --directory corrections <<'NOTE'
---
permalink: corrections/inbox
type: correction
---

# Correction Inbox

## 未蒸留

## Relations
- relates_to [[Correction Lessons]]
NOTE
```

この手順のコマンドは、2026-12-15 に Basic Memory 1.1.0 で確かめた（0.23.2 とは、コマンドとオプションの名前が違う。`bm --version` が古ければ上げる）。1.1.0 では、`## Relations` の下が空でも、下の `find_replace` の目印（改行＋`## Relations`＋改行）は当たる。

## セッション開始時

```sh
bm tool read corrections/lessons --project tco-memory
bm tool search '{検索語}' --project tco-memory
```

## カテゴリ

| 何をした | `type` | `--directory` |
| --- | --- | --- |
| 実装・機能追加・リリース | `event` | `events` |
| バグの調査と修正 | `bugfix` | `bugfixes` |
| 原因調査・計測 | `investigation` | `investigations` |
| 設計決定・技術選定 | `design` | `designs` |
| コードレビューの所見と対応 | `review` | `reviews` |
| ミス・失敗 | `correction` | `corrections/inbox` へ足す（下） |

## 新しいノート

```sh
bm tool write --project tco-memory \
  --title '{YYYY-MM-DD タイトル}' --directory '{カテゴリ}' --tags '{タグ}' <<'NOTE'
---
permalink: {カテゴリ}/{英語スラッグ}
type: {カテゴリの単数形}
ticket: {LEV-123}
---

# {タイトル}

## Observations
- [category] 内容 #tag

## Relations
- relates_to [[関連ノート]]
NOTE
```

- **`permalink` と `type` は必ず書く。** 省くと permalink にプロジェクト名が前置され、日本語タイトルはスラッグが崩れる（「日本語の題名」が `日本語-no-題名` になる）。`type` は `note` に落ちて、`search --note-types {type}` で探せなくなる。
- 引数と本文はシングルクォート／`<<'NOTE'` で渡す。二重引用符だとバッククォートや `$` がシェルに展開されて黙って消える。
- 同じ保存先（`--directory`）に同じタイトルで `write` を 2 回打つと `ALREADY_EXISTS`（終了コード 1）で何も書かれない。**既存のノートの書き換えは `edit` だけを使う**（エラーが勧める `--overwrite` は、ノートを丸ごと置き換える）。

## 既存のノートに足す

```sh
bm tool edit {permalink} --project tco-memory --command append --content '{本文}'
```

末尾が `## Relations` のノートに `append` すると Relations の後ろに落ちる。その場合は次の `find_replace` を使う。

## ミスをしたら（corrections/inbox に 1 件足す）

```sh
bm tool edit corrections/inbox --project tco-memory \
  --command find_replace --find-text '
## Relations
' --content '
### {YYYY-MM-DD 見出し}
- {何をしたか・なぜか}

## Relations
'
```

- 形をそのまま写す。シングルクォートを開いた直後と閉じる直前で改行する（`\n` は改行にならない）。
- `--content` に既存のエントリを含めない。`## 未蒸留` を `replace_section` で狙わない（既存が重複する）。
- 溜まったら、繰り返し効く 1 行に蒸留して `corrections/lessons` の節に足す（同じく `find_replace`）。

## 証跡

実行条件・スクリーンショット・計測値は `artifacts/`（git 管理外）に置き、ノートにはパスだけ書く。
