# 何を作るか

## ゴール（1 行）

AI エージェント（Claude Code・Codex・bot）が、Obsidian を開かずに CLI から TaskChute のタスクを読み・足し・動かし・消せるようにして、本人の一日の段取りを AI に任せられるようにする。

## 受入条件

<!-- 本人やエージェントが打って確かめられる形で書く。E2E のケース（e2e/）はここから作る。 -->

- 一時フォルダの見本 Vault に対して `tco list <日付> --json` を打つと、その日のタスクが JSON で返り、exit 0。
- `tco add "<名前>" --date <日付> --json` で足したタスクが、続く `tco list <日付> --json` に出る。
- `tco delete <taskId> --date <日付> --json` で消したタスクが、続く `tco list` から消える。
- 失敗（存在しない taskId など）は `{ "success": false, "error": ... }` を出して exit 1。
- tco が書いた Vault を TaskChute プラグインが開いても、壊れずに同じ内容で表示される（保存形式の正本はプラグインのコード）。
- 既存のコマンド名・オプション・`--json` のフィールドは、版を上げても変わらない（足すのは可）。

## 今のコマンド

| コマンド | 何をするか |
| --- | --- |
| `tco init` | 使う Vault のパスを `~/.tcorc` に保存する |
| `tco list [date]` | その日のタスク（ルーチン込み）を時間帯と順番つきで出す |
| `tco add <name>` | タスクノートを作る（`--date` `--time` `--estimate` `--project` `--remind`） |
| `tco move <taskId>` | 別の日・別の時間帯へ動かす（`--date` `--slot` `--from`） |
| `tco delete <taskId>` | その日から外す。`--permanent` でノートごと消す |
| `tco routinize <taskId>` | タスクをルーチンにする |
| `tco remind <taskId>` | リマインダーの時刻を付ける・外す |

## 次に来る予定

- `tco start <taskId>`：タスクを始めた時刻を実行ログに書く。
- `tco stop <taskId>`：実行中のタスクを止めて、実績時間を実行ログに書く。
- `tco comment <taskId>`：終えたタスクに振り返りのコメントを付ける。

## マイルストーン

| 版 | 中身 | 出す前の条件 |
| --- | --- | --- |
| 0.1.0 | 上の 7 コマンド | `npm run check` と `npm run test:e2e` が PASS |
| 0.2.0 | start / stop / comment | 同上。実行ログの形式をプラグインのコードと突き合わせる |

## やらないこと

- Obsidian の画面を操作しない・Obsidian を起動しない。プラグインの代わりに画面を出さない。
- ネットワーク通信（同期・クラウド・テレメトリ）。
- Vault の外のファイルの読み書き（設定 `~/.tcorc` を除く）。
- プラグインの保存形式を独自に広げる（プラグインが読まない項目を足す）。
