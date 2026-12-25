# tco（TaskChute for Obsidian CLI）開発ハーネス

AGENTS.md は地図。詳しい手順は docs/ に、過去の経緯は開発メモリに置き、ここは 100 行以内に保つ。

tco は、AI エージェントが TaskChute プラグインのデータ（Vault の中のタスクノートと日次状態の JSON）を、Obsidian を開かずに直接読み書きする CLI。Obsidian プラグインではない。

## 正本の置き場

- 何を作るか・受入条件・コマンド一覧：`docs/product-plan.md`
- コマンドの使い方と出力例：`docs/commands.md`（タスク）・`docs/commands-ai-goals.md`（AI タスク・ゴール・プロジェクト・手引き）
- ソースから入れる・開発の流れ：`docs/development.md`
- 層と設計判断・プラグインのデータ形式の要約：`docs/architecture.md`
- 検証の手順と E2E ケース：`docs/harness.md`
- Windows の実機で受講生の手順を通す台本：`docs/windows-check.md`
- チケットと PR の進め方：`docs/linear-workflow.md`
- README は利用者向けの短い入口（何ができるか → インストール → Vault の指定 → `tco doctor` → 最初の操作 → ゴール機能の前提 → コマンド早見表 → docs へのリンク）だけにする。コマンドを足したら、早見表と `docs/commands*.md` に足す。README から docs へは GitHub の絶対 URL で張る（npm のページでも切れないように。`tests/docs/markdownLinks.test.ts` が見る）。

## 進め方

- 英語で考え、日本語で報告する。分からないことは聞く。選択肢には⭐（1〜5）と理由を付ける。
- 入口は pstack の `/pstack:poteto-mode`。作業に合う playbook を選ばせる。
- 実装の前に受入条件を確かめる。直すときは再現ケースを先に作る。
- 足したテストは、修正を戻すと落ちることを確かめる。戻しても通るテストは回帰テストではない。
- 対症療法で出荷しない。回避策を入れるなら、成り立つ前提と崩れる条件を PR 本文に書く。
- 1 チケット＝1 ブランチ（worktree）＝1 エージェント。1 セッションで複数のチケットを渡り歩かない。
- 本人の判断が要るときは、問い・選択肢・推奨と理由を PR 本文の「本人の判断（未決）」節に書き、推奨で進める。後から直せないもの（保存形式・コマンド名・オプション名・`--json` のフィールド）は実装せずに止めて聞く。

## 完了の条件（全部通るまで完了と言わない）

1. `npm run check`（lint → typecheck → 単体テスト → build）。lint の無効化や広い抑制で逃げない。
2. `npm run test:e2e`（ビルド済み `dist/tco.js` を、一時フォルダに複製した見本 Vault に対して子プロセスで動かす）。
3. 実機 E2E：CI の `plugin-e2e` ジョブ（本物の Obsidian＋TaskChute プラグインの画面に tco の結果が出るか）が緑。手元では回さない（`npm run test:plugin-e2e` を打たない。`docs/harness.md`）。push して CI の結果で見る。
4. PR を作る前に `/code-review high origin/main...HEAD`。範囲を省いた素の `/code-review` は打たない（push 済みのブランチでは対象が空のまま 0 件で通る）。指摘は同じブランチで直し、直したら 1 からやり直す。
5. PR 本文は `visual-pr` スキルで書く。

## コードの約束

- 層は `src/cli.ts`（commander の登録と配線だけ）→ `src/commands/`（1 コマンド 1 ファイル、入出力）→ `src/services/`（Vault の読み書きとデータの規則）→ `src/utils/`。ロジックを `cli.ts` に書かない。
  - `src/cli/` は `cli.ts` から分けたコマンドの登録（`tco ai` は `aiCommands.ts`）。ここにもロジックを書かない。
- 全コマンドが `--json` を持つ。失敗は `{ "success": false, "error": ... }` を出して exit 1。成功は exit 0。
  - 例外: `tco ask --wait --timeout <分>` の時間切れは未回答のまま `wait_timed_out` を出し、`TcoError` の `exitCode: 2` で終える（LEV-488）。
  - 例外: `tco ai wait` の時間切れ（`reason: "wait_timed_out"`）と置き換わり（`reason: "run_replaced"`）は exit 2（まだ終わっていない、で失敗と分ける。LEV-483）。`process.exit(2)` を直に呼ばず、`TcoError` の `exitCode: 2` で投げる。
- 何度実行しても壊れない（冪等）。消す・上書きするは既定でやらない（`--permanent` などの明示の指定でだけ）。
  - 例外: `tco ai link` は既存の `obsidian_sync` を既定で置き換える（対象は 1 キーだけで、置き換え時に warning を出す）。
  - 例外: `tco routinize` は、前の決まりの項目（プラグインの保存が残す `monthly_weeks`・`monthly_weekdays` も。LEV-709）と `target_date` を消し、まだルーチンでないノートでは、`--end` が無ければ残った `routine_end` も消す（プラグインの保存と同じ。出る日が変わる時は warning を出す。LEV-701）。
  - 例外: `tco add --source --source-id` は、止まった tco が残したタスクフォルダの `.tco-add.lock` を、持ち主のプロセスがもう動いていない時だけ消す（`docs/architecture.md` の LEV-474）。
  - 例外: `tco start`・`tco stop`・`tco reset`・計測中の行への `tco move --slot` は、`TaskChute/Log` に残ったタイマーのロック `.tco-timers.lock`（一緒に残った `.break` も）を、持ち主が動いていない時と、2 秒見ていて変わらない時に消す（`docs/architecture.md` の LEV-521）。
  - 例外: `tco ask` は Items の `.tco-ask.lock` を既存のファイルロックと同じ手順で回収する。質問ノートは新規作成だけ（LEV-488）。
  - 例外: `tco ai report` は、AI のログのフォルダに残ったロック `.tco-ai-report.lock` を、持ち主が動いていない時だけ消す（`docs/architecture.md` の LEV-482）。
  - 例外: `tco project add` は同じ名前でも、プラグインのボードと同じく `<名前> 1.md` と番号を足して新しいノートを作る。AI の部屋は、同じ名前のフォルダーがどのノートの物でもなければそれを使い（無い物だけ足す）、そうでなければ番号を足して作る（ある物は上書きしない。`docs/architecture.md` の LEV-581）。打ち直す前に `tco project list` で確かめる。途中で失敗した時だけ、その回に作った物を消す（その部屋を別のノートが指しているかもしれない時は、部屋は残す）。
  - 例外: `tco project edit --instructions` は、部屋を作る時に使うフォルダーの `AGENTS.md` が空白だけなら、そこに指示を書く（プラグインの保存と同じ。読んだ版のままの時だけ。後の手順が失敗したら元に戻す）。
- Vault の外のファイルを読み書きしない（例外は設定 `~/.tcorc`（入れ替えのために隣に作る一時ファイルと、最初の `deviceId` を 1 つにするロック `~/.tcorc.lock` も。どちらも使い終わったら消える。止められた tco が残したロックを消すのは、`deviceId` がまだ無い時に、それを作るか `tco init` を打つ tco だけ。LEV-735）と、利用者がパスで渡すテキストの読み（`--body-file`・`--prompt-file`・`--instructions-file`、`src/utils/textInput.ts`）と、プラグインの実行台帳 `~/.taskchute/runtime/<Vault の印>.json` の読み（その 1 ファイルだけ。場所は `src/utils/security.ts` の `runLedgerFolder`・`runLedgerFile` だけが決める。LEV-565））。パスは `src/utils/security.ts` を通す。
- ファイルが 200〜300 行を超えたら分割を考える。TypeScript は strict。
- 依存を足す前に、必要性とバンドルの増え方を PR に書く。
- 整形は eslint（`@stylistic`、2 スペース・シングルクォート・セミコロンあり）が持つ。編集のたびに Claude のフックが、コミットのたびに pre-commit が `eslint --fix` をかける。まとめて整えるのは `npm run format`。

## 触らないもの

- `dist/`、`node_modules/`、`e2e-results/`、`artifacts/`、`memory/`、`test-vault/`、`tmp/` をコミットしない。
- タグ打ち・リリース・main への直接 push は本人の指示があるときだけ。
- 本番の実行ファイルの置き場は `~/tco`（`npm link` ではなく、nodenv の版の `bin/tco` と `lib/node_modules/tco` からシンボリックリンクで指す）。開発は `~/orca/tco` と、その worktree（`~/orca/workspaces/tco/` の下）で、名前が近いので取り違えない。移す前の置き場 `~/Desktop/tco` も、オーナーが消すまでは本番と同じに扱う。worktree から `~/tco`・`~/Desktop/tco`・nodenv のリンクに触らない（無くても作らない。`npm link`・`npm rm -g tco` も、本番のリンクに当たるか外すので打たない）。更新の手順は `docs/harness.md` の「リリース手順」の 8。

## 開発メモリ

- セッション開始時に `bm tool read corrections/lessons --project tco-memory` を読む（ファイルは開きに行かない。`memory/` は git 管理外で worktree には無い）。
- 探すときは `bm tool search '<語>' --project tco-memory`。
- 終わったら `memory-manager` スキルで残す。ミスはその場で `corrections/inbox` に足す。

## このプロジェクトで絶対に守ること

- 本物の Vault（`~/Desktop/Evergreens`、`~/Documents/株式会社Levers` など）に tco を書き込みで動かさない。Evergreens の bot が毎日 tco を使っている。`~/.tcorc` の `vaultPath` は本物の Vault を指しているので、裸の `tco` / `node dist/tco.js` を打たない。試すときは必ず `--vault <一時フォルダの見本 Vault>` を付け、`TCO_VAULT_PATH` と `HOME` も一時フォルダに向ける。
- 書くコマンドを試す時は、`--dry-run` か `TCO_READONLY=1` を使う（`--vault` などを一時フォルダに向けた上で。まず `tco doctor` で使う Vault を確かめる）。
  - 例外: `e2e/package.test.ts` と `scripts/install-smoke/`（LEV-480・LEV-494）は、受講生と同じく `tco init` が書いた `~/.tcorc` から Vault を見つける道を通すため、`--vault`・`TCO_VAULT_PATH`・`--dry-run` を付けずに、一時フォルダに作った Vault へ書く。`HOME`・`USERPROFILE` を一時フォルダにし、`os.homedir()` がそこを指さなければ何も入れずに止まる。
  - 例外: `scripts/verify/map.mjs`（機能の地図）は、`HOME`・`USERPROFILE`・`TCO_VAULT_PATH` を一時フォルダに向けた上で、そこに複製した見本 Vault へ `--dry-run` なしで書く。`tco init` には、その Vault のパスを渡す。
- テストは一時フォルダに複製した見本 Vault（`tests/fixtures/vault` の複製）だけで回す。
- 手元（この Mac）で Obsidian を起動しない。`~/.obsidian-cli.sock` に触れない。実機で確かめるのは CI の `plugin-e2e` だけ（専用の一時 HOME で起動する）。
- 保存形式の正本は TaskChute プラグインのコード（`~/orca/taskchute-for-obsidian`、読むだけ）。形式で迷ったらそこを読み、推測で書かない。
- リリース済みのコマンド名・オプション名と `--json` の出力フィールドは変えない・消さない（足すのは可）。
- tco はネットワーク通信をしない。利用者のデータを外へ送らない（CI の `plugin-e2e` が Obsidian とプラグインの固定版を取ってくるのは試験の準備で、tco の動作ではない）。
