# Linear のチケットと PR の進め方（tco）

## チケットの書き方

```markdown
## 目的
〈1〜2 行〉

## 受入条件
- 〈本人が操作して確かめられる形で〉

## 参照
- 〈docs/product-plan.md の節、関係する課題〉

## 検証手順・再現ケース
- 〈操作 × 対象の形で並べる。仮説からではなく本人やエージェントが打つコマンドから作る〉

## 完了の定義
- npm run check と npm run test:e2e が PASS、/code-review の指摘に対応、PR 本文が visual-pr の形
```

## ブランチ

ブランチ名に課題 ID を入れる（例：`lev-123-short-title`）。Linear の GitHub 連携が、課題と PR を結びつける。

## ワーカーの手順

1. 課題を読み、受入条件と再現ケースを確かめる。足りなければ本人に聞く。
2. 課題 ID の入ったブランチ（worktree）を切る。先客がいないか先に確かめる。
3. 再現ケース → 修正 → テスト（戻すと落ちることを確かめる）。
4. `npm run check` と `npm run test:e2e` を通す。手で試すときも、一時フォルダの見本 Vault だけを使う。
5. `/code-review high origin/main...HEAD` を通し、指摘は同じブランチで直して 4 からやり直す。指摘の件数（N 件、対応 M 件、見送り K 件）を数える。
6. `visual-pr` で PR を作る。`artifacts/` と `memory/` は git 管理外なので、レビューの中身が残るのは PR 本文だけ。
7. 終わったら `memory-manager` で記録を残す。
