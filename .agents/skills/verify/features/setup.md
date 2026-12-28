# 初期設定と確認

## Sub-features

使う Vault を1度決めて残す。どの Vault のどのフォルダを読み書きするか、置いた手引きの版が今の tco と合うかを、書かずに見る。

## How to get to it (user POV)

入れたら `init <Vault のパス>`、次に `doctor`。手引きを `~/.claude/skills/tco/SKILL.md`・`~/.agents/skills/tco/SKILL.md` の外に置いた時は `doctor --skill-file <パス>`。

## Driving it with scripts/verify/check.sh

`scripts/verify/check.sh map setup`。受講生の導入手順は、CI の `install-smoke` ジョブが `npm pack` の包みを Windows に入れ、`init` が書いた `~/.tcorc` から `doctor` が Vault を見つけ、追加・開始・終了まで通るかを見る（`scripts/install-smoke/`）。

```tco
tco init {vault}
  json vaultPath {vault}
  file ~/.tcorc "vaultPath": "{vault}"
tco doctor
  json vault.path {vault}
  json vault.source --vault
  json plugin.taskFolder.path TaskChute/Task
  json plugin.logDataPath.path TaskChute/Log
  save tco.version {version}
tco add 資料
  save taskId {id}
  file TaskChute/Task/資料.md {id}
tco start {id}
  file TaskChute/Log/running-task.json {id}
  file TaskChute/Log/{month}-state.json "metadata"
tco stop {id}
  file ~/.tcorc "deviceId": "tc-dev-tco-
  file TaskChute/Log/running-task.json []
  file TaskChute/Log/inbox/*/{month}.jsonl {id}
  file TaskChute/Log/{month}-state.json "metadata"
tco doctor
  save device.deviceId {device}
tco init {vault}
  file ~/.tcorc "vaultPath": "{vault}"
  file ~/.tcorc "deviceId": "{device}"
tco init {vault}/TaskChute
  exit 1
  json code invalid_argument
tco init --vault {vault}
  exit 1
  json code invalid_argument
given ~/古い手引き.md
  <!-- tco-skill tco 0.0.1 -->
tco doctor --skill-file ~/古い手引き.md
  text NG      skill-version
  text 古い手引き.md is out of sync with tco {version} (found tco 0.0.1)
given ~/.claude/skills/tco/SKILL.md
  <!-- tco-skill tco {version} -->
tco doctor
  text SKILL.md matches tco {version}
```

## Gotchas

使う Vault は `--vault`、環境変数 `TCO_VAULT_PATH`、`~/.tcorc` の順に決まる。環境変数が残っていると、`init` し直しても使う Vault は変わらないので、`doctor` の `vault.source` で見分ける（上の囲みは検査が `--vault` を付けるので、いつも `--vault`）。`init` は `--vault` を見ず、パスを引数で受け取る（`--json` なしで省くと、入力を待って止まる）。`deviceId` は自分の実行ログの置き場の名前で、`init` をやり直しても残る。`doctor` は手引きの版が古くても、プラグインが無くても exit 0 なので、`checks` の `ok` を見る。Vault が使えない時は exit 1。 `~/.tcorc` に書けない時は exit 1（`io_error`）で、原因と次にする事を言う。`init` は原因を直して打ち直し、`stop`・`review`・`reset` は今の状態を見て決め直す。上の囲みではホームの権限を変えられないので、`e2e/tcorc-denied.test.ts` で見る。
