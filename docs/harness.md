# ハーネスと検証手順

実機（Obsidian）の E2E は無い。tco は Obsidian の中で動かないので、E2E はビルド済みの `dist/tco.js` を、一時フォルダに複製した見本 Vault に対して子プロセスで動かす CLI E2E にしている。

## テストの層

| 層 | コマンド | どこで回るか | 何を見るか |
| --- | --- | --- | --- |
| 整形 | （自動） / `npm run format` | Claude の編集後フック、pre-commit | `eslint --fix`（`@stylistic`：2 スペース・シングルクォート・セミコロン） |
| lint | `npm run lint` | pre-commit（ステージ分）、CI | `@eslint/js`＋`typescript-eslint` の推奨＋整形 |
| 型 | `npm run typecheck` | CI | `src/`（`tsconfig.json`）と `tests/`・`e2e/`（`tsconfig.test.json`） |
| 単体・結合 | `npm test` | CI | jest（ts-jest）。`tests/**/*.test.ts`。services は `tests/fixtures/vault` を読み、書く物は一時フォルダで |
| build | `npm run build` | CI | esbuild で `dist/tco.js` を作る |
| CLI E2E | `npm run test:e2e` | CI（e2e ジョブ）、手元 | `dist/tco.js` を子プロセスで動かし、出力・exit code・Vault の変化を見る |

`npm run check` は上から build までを順に回す。`npm run test:e2e` は先に build してから E2E を回す。

## CLI E2E

- 置き場：`e2e/**/*.test.ts`、設定は `jest.e2e.config.ts`（ランナーは jest のまま）。
- 単体テスト（`npm test`）は `tests/setup-home.ts` が `os.homedir()` を一時フォルダに向ける。jest はテストファイルごとに `process.env` の写しを渡すので、`process.env.HOME` を変えるだけでは `os.homedir()` は本物のホームのままになる（`~/.tcorc` を書くテストが本物に書いてしまう）。
- 各テストの前に `tests/fixtures/vault` を `os.tmpdir()` の下の一時フォルダ（`tco-e2e-*`）に複製し、終わったら消す。
- 子プロセスに渡すのは、`--vault <複製のパス>`、`TCO_VAULT_PATH=<複製のパス>`、`HOME=<一時フォルダ>`（`~/.tcorc` を読ませないため）。ほかに渡すのは `PATH`・`USERPROFILE`（`HOME` と同じ一時フォルダ）・`TZ=Asia/Tokyo` だけで、ランナーの環境変数（本物の `HOME` や `TCO_VAULT_PATH`）は持ち込まない（`e2e/tco.ts` の `Sandbox`）。
- なぜ：`~/.tcorc` の `vaultPath` は本物の Vault（Evergreens）を指していて、Evergreens の bot が毎日 tco を使っている。`--vault` の付け忘れ一つで本物の Vault に書くので、三つとも一時フォルダに向けて二重三重に塞ぐ。

### E2E ケース一覧

| テスト | 確かめること |
| --- | --- |
| `e2e/cli.test.ts` › help | `tco --help` が exit 0 で、全コマンド名（start・stop・comment・review・show を含む）を出す |
| › list | `tco list 2026-02-15 --json` が exit 0 で、`date`・`tasks`・`count` を持つ JSON を返す |
| › add → list | `tco add "e2e task" --date 2026-02-15 --json` で足したタスクが `list` に出て、タスクノートが Vault にできる |
| › add → delete → list | `tco delete <taskId> --date 2026-02-15 --json` の後、`list` から消える |
| › move の失敗 | 存在しない taskId の `move` が exit 1 で `{ "success": false }` を返す |
| › add → start → stop | `start` の後の `list` で `running`、`stop` の後で `done`・`actualMinutes`。`running-task.json` は空配列、inbox に 1 行、`YYYY-MM-tasks.json` は作られず、`-state.json` は `metadata.lastUpdated` だけ変わる。2 回目の `start` は `alreadyRunning`、2 回目の `stop` は exit 1 |
| › add → start → comment → stop --comment → review → comment --day | `comment` の後の `list` でその行の `comments` が 1 件、`stop --comment 終わった --focus 4 --energy 3` の後で `executionComment`・`focusLevel`・`energyLevel`、`review --comment` の後で書き換わり、inbox は 2 行、`YYYY-MM-tasks.json` は作られない。`review --focus 6` は exit 1。`comment --day` は `dayComments` に出る。`-state.json` は `comments` と `metadata.lastUpdated` 以外そのまま |
| › add → show → start → show → comment → show | `show --json` が全キー（`success`〜`shownOnDate`）を順に持ち、`start` の後で `instances[0].state` が `running`、`comment` の後で `comments` に出る。`~/.tcorc` を作らない。人向け表示に名前と `running … 💬1`。無い taskId は exit 1 |
| › DayState の保全 | `comments`・`recipeProgress` を置いた `2026-02-state.json` に `move --slot` と `delete` を当てても、両方がそのまま残り、`TaskChute/Log` に書き込みの一時ファイルが残らない |

## 守ること

- 単体テストは HOME を一時フォルダにし `os.homedir()` を差し替える（`tests/setup-home.ts`）。PR #3 の作業中、jest がファイルごとに `process.env` を複製するため `os.homedir()` が本物の HOME を返し、テストが本物の `~/.tcorc` に deviceId を書いた。本物の HOME に届くテストを書かない。

## 手で試すとき

本物の Vault には打たない。裸の `tco` も打たない（`~/.tcorc` が本物の Vault を指している）。

```sh
tmp=$(mktemp -d)
cp -R tests/fixtures/vault "$tmp/vault"
mkdir "$tmp/home"
npm run build
HOME="$tmp/home" TCO_VAULT_PATH="$tmp/vault" node dist/tco.js list 2026-02-26 --json --vault "$tmp/vault"
```

見本 Vault を残して何度も試すなら、`test-vault/`（git 管理外）に複製して使う。

## リリース手順

1. `npm version patch`（タグは `v` なし。`.npmrc`）。
2. main に入ったら、本番の実行ファイル（`npm link` 元）を本人が更新する。
