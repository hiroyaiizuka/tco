# 設計

## 層

```text
src/
├─ cli.ts        commander の登録と配線だけ。Vault のパスを決めて services を組み、commands に渡す
├─ commands/     1 コマンド 1 ファイル。引数の検査と出力（人向け / --json）
├─ services/     Vault の読み書きとデータの規則
│   ├─ ConfigService        ~/.tcorc と Vault のパスの解決（--vault > TCO_VAULT_PATH > ~/.tcorc）
│   ├─ VaultService         Vault 内のファイルの読み書き（Vault の外へは出ない）
│   ├─ SettingsService      プラグインの設定 .obsidian/plugins/taskchute-plus/data.json を読む
│   ├─ PathService          設定からタスク・ログのフォルダを決める
│   ├─ FrontmatterService   タスクノートの frontmatter
│   ├─ DayStateService      月ごとの日次状態 JSON
│   ├─ TaskLoaderService / RoutineService / SectionConfigService   その日の一覧を組む
│   └─ TaskMutationService  足す・動かす・消す
├─ types/        型（プラグインのデータ形式を写したもの）
└─ utils/        日付・ID・出力・パスの安全確認・CLI のエラー
```

tco は Obsidian の API を使わない。Vault の中のファイルを Node の `fs` で直接読み書きする。プラグインが開いていても閉じていても同じに動く前提で、書くのはプラグインが読む形式だけ。

## プラグインのデータ形式（要約）

正本は TaskChute プラグインのコード（`~/orca/taskchute-for-obsidian`、読むだけ）。ここは地図で、食い違ったらコードが正しい。

| 物 | 置き場（既定） | 中身 | プラグイン側の参照先 |
| --- | --- | --- | --- |
| タスクノート | `TaskChute/Task/<名前>.md` | frontmatter に `taskId`・`target_date`・`scheduled_time`・`estimatedMinutes`・`reminder_time`・`isRoutine`・`routine_*`・`project` | `src/features/core/services/TaskLoaderService.ts`、`src/types/TaskFields.ts` |
| 日次状態 | `TaskChute/Log/YYYY-MM-state.json` | `days[日付]` に `orders`・`slotOverrides`・`deletedInstances`・`hiddenRoutines`・`duplicatedInstances` | `src/services/DayStatePersistenceService.ts`、`src/services/dayState/` |
| 実行ログ | `TaskChute/Log/YYYY-MM-tasks.json` | 実行の記録（start/stop で使う予定） | `src/features/log/services/ExecutionLogService.ts`、`src/types/ExecutionLog.ts` |
| 設定 | `.obsidian/plugins/taskchute-plus/data.json` | フォルダの場所・時間帯の区切り・リマインダーの既定 | `src/settings/` |
| ルーチン | タスクノートの frontmatter | 毎日・毎週・毎月の規則 | `src/features/routine/`、`src/types/routine.ts` |

フォルダの場所は設定（`locationMode`・`specifiedFolder`）で変わる。決めるのは `PathService`。

## 設計判断の記録

<!-- 日付・決めたこと・理由・崩れる条件。本人の決定は「（YYYY-MM-DD の本人決定）」と書く。 -->

- 2026-12-02 開発ハーネス（obsidian-plugin-harness）を CLI 向けに当てた。実機の Obsidian を使う E2E は持ち込まず、ビルド済み `dist/tco.js` を一時フォルダの見本 Vault に対して子プロセスで動かす CLI E2E（`e2e/`）に置き換えた。理由：tco は Obsidian の中で動かず、守りたいのは「CLI の出力」と「Vault に書いた形式」だから。HOME も一時フォルダに向け、`~/.tcorc` が指す本物の Vault に届かないようにする。崩れる条件：tco が Obsidian の CLI ソケットやプラグインの API を呼ぶようになったとき。
- 2026-12-02 整形は `@stylistic` を 2 スペース・シングルクォート・セミコロンありにして、既存のコードに合わせた（テンプレートはタブ）。理由：全体の再整形で差分が埋もれないようにする。
