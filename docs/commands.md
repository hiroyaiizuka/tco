# tco のコマンド

tco の全体のオプションと、タスクを扱うコマンドの使い方・出力例です。入れ方と最初の操作は [README](../README.md)、AI タスク・ゴール・プロジェクト・手引きのコマンド（`tco ask` `tco ai` `tco goal` `tco project` `tco context` `tco skills`）は [commands-ai-goals.md](commands-ai-goals.md) にあります。

- [Setup](#setup)：Vault の指定と、その優先順位
- [Global Options](#global-options)：`--vault` `--json` `--dry-run`。[書かずに試す：`--dry-run` と `TCO_READONLY=1`](#書かずに試す--dry-run-と-tco_readonly1)、[タスクの指し方とエラーコード](#タスクの指し方とエラーコード)
- [Commands](#commands)：`today` `list` `show` `log` `add` `edit` `move` `delete` `routinize` `remind` `start` `stop` `comment` `review` `reset` `restore` `doctor` `duplicate`
- [AI Agent Integration](#ai-agent-integration)：JSON モード・環境変数・ワークフローの例
- [Data Structure](#data-structure)：tco が読み書きする Vault のファイル

## Setup

### Vault の初期化

最初に `tco init` で Obsidian Vault のパスを設定します。

```bash
# 引数でパスを指定
tco init /path/to/your/obsidian-vault

# Vault パスは ~/.tcorc に保存され、以降のコマンドで自動的に使用されます
```

`~/.tcorc` には、tco の実行ログの置き場（inbox）の名前 `deviceId` も入ります。もうある `~/.tcorc` に `tco init` を打つと、`vaultPath` だけを変え、`deviceId` などは残します。tco が `~/.tcorc` を書いている途中で強制終了すると、書きかけの `.tcorc.tmp-<UUID>` が隣（リンクなら、指す先のファイルの隣）に残ることがあります。tco は使わないので、消してかまいません。`~/.tcorc` が壊れている時（JSON のオブジェクトとして読めない時）は、`deviceId` を黙って捨てないように、次のどれかになります。`--dry-run` と `TCO_READONLY=1` でも同じ判断です。

| 壊れた `~/.tcorc` の中 | `tco init` |
| --- | --- |
| tco が作った形の `deviceId`（`"deviceId": "tc-dev-tco-<UUID>"`）が、1 つだけそのまま読め、残りが `vaultPath` の項目と、先頭の `{`・`}`・カンマ・空白・改行だけ（カンマ抜け、最後の `}` が無いなど） | その `deviceId` を引き継いで書き直す |
| `deviceId` か `tc-dev-tco-` の文字はあるが、1 つに決まらない（値が切れている・形が違う・2 つ以上ある）。または、コメント・git の衝突の印・`vaultPath` と `deviceId` のほかの項目・`[`・先頭でない `{` など、tco が書かない文字がある（ほかの PC の `deviceId` かもしれないため）。または、UTF-16 などで文として読めない | 何も書かずに `io_error`（exit 1）。`error` に、止まった理由と、指定した Vault の inbox のフォルダ名と、次にする事（`Next:` で始まる文）を出す |
| どちらの文字も無い（空のファイルなど） | `vaultPath` だけで書き直す。指定した Vault に `tc-dev-tco-…` の inbox があれば、標準エラーに 1 行で知らせる |

`vaultPath` の閉じる引用符が無い時は、`deviceId` が次の行にあれば（tco が書いた形）引き継ぎ、同じ行にあるか、パスに `{` か `[` があれば止まります。手で付けた `deviceId`（`my-mac` など）や、手で足した項目があるファイルは、壊れると止まります。`deviceId` が無いと決める前には、ほかの tco が書いている途中かもしれないので、少し（0.3 秒）待って読み直します。書く直前にも読み直し、変わっていれば決め直します（3 回読んでも変わり続ける時は、何も書かずに `io_error`）。一度読めた `deviceId` は、その間にファイルが消えても空になっても引き継ぎます。

`error` に `could not be written` とある時は、`~/.tcorc` に書き込めずに止まっています。計測と実行ログには何も書いていません。`~/.tcorc` の中身は、`It is unchanged` か `Nothing was written` とあれば前のままです。`It may be empty or cut short now` とあれば、書いている途中で失敗したので、空か途中までになっていることがあります（この時だけ、下のとおり先に中身を直します）。どの時も `~/.tcorc` を消さず、括弧の中の原因（空き容量の不足や、ファイルとフォルダの権限など）を直してから、`tco init` はそのまま打ち直します。`tco stop`・`tco review`・`tco reset` でも同じエラーが出ますが、この 3 つはそのまま打ち直さず、`tco today --json` と `tco log <日付> --json` で今の状態を見て、何をするかを決め直します。待つ間に計測や記録が変わっていると、同じコマンドが別の実行に効いたり、後から書いた感想まで消したりするためです。`--date` を付けずに、または `today`・`yesterday`・`tomorrow` で打っていて日付が変わっていれば、同じコマンドが別の日の実行に効くこともあります。打ち直した `tco stop` の終わりの時刻は、打ち直した時の時刻になります。

`It may be empty or cut short now` とある時は、原因を直した後、**ほかの tco を打つ前に**、`~/.tcorc` の中身を全部、`error` の `replace everything in ~/.tcorc with` の後に出る JSON（`{` から `}` まで。`deviceId` があれば入っています。`--json` の出力では `"` が `\"` になっているので、元に戻します）に置き換えて保存します。その後は、上と同じです（`tco init` は打ち直し、`tco stop`・`tco review`・`tco reset` は今の状態を見て決め直します）。直す前に `tco init` を打つと、成功と返っても `deviceId` が消えていることがあり、前の記録を tco が読まなくなります。`tco today` と `tco log` は、直すまで止まることがあります。

`deviceId` がまだ無い時に、`tco stop` などを 2 つ同時に打っても、`deviceId` は 1 つだけ作ります。そのために、`~/.tcorc` の隣に `~/.tcorc.lock` を一瞬だけ作ります。ふつうは使い終わると消えます。止められた tco が残した物を消すのは、`deviceId` がまだ無い時に、それを作るコマンド（`tco stop` など）か `tco init` を打った tco です（その 1 回だけ 2 秒ほど待つことがあります）。`deviceId` がもうあれば残ることがありますが、tco は使わないので、消してかまいません。このファイルを作れない時や消せない時も、コマンドは止まりません。

権限などで `~/.tcorc` を読めない時も、何も書かずに `io_error` で止まります。この時は、読めるように権限を直して打ち直します。UTF-16 などで文として読めない時は、エディタで中身が見えるなら、UTF-8 で保存し直します。ほかの、中身が壊れていて止まった時は、`~/.tcorc` を消さずに、エディタで `{"vaultPath": "<Vault のパス>", "deviceId": "…"}` の形に直します。ファイルに見えている `deviceId` を残すのは、この PC の物で、切れていない時だけです（手で付けた `my-mac` なども）。この PC の tco が書いた Vault の `TaskChute/Log/inbox/`（新しい Vault は `Logs`）の下に、まったく同じ名前のフォルダがあれば、切れていません。切れた値も `deviceId` として通るので、残すと、`tco init` は何も言わずに成功し、前の記録を tco が読めなくなります。同じ名前のフォルダが無いか、この PC の物でなければ、残さずに、そこにあるこの PC の tco のフォルダ名を使います（`tc-dev-tco-…` か、手で付けた名前。`tc-dev-<UUID>` は TaskChute プラグインのフォルダなので使いません。写すと、前の記録を tco が読めなくなります）。`inbox/` の下と、`error` に並ぶフォルダには、ほかの PC の物もありえます。ほかの PC の物を写すと、その PC の inbox に書いてしまいます。この PC の tco がどの Vault にもまだ inbox を作っていなければ、`deviceId` は書かずに `{"vaultPath": "<Vault のパス>"}` に直してかまいません。`the inbox folders could not be checked` と出た時は、プラグインの設定（`data.json`）などを読めず、inbox の有無を確かめられていません。先にそれを直すか、フォルダを自分で見ます。空のファイルを書き直した後に知らせが出た時も、この PC の物があれば、次に tco で書く前に、そのフォルダ名を `deviceId` として `~/.tcorc` に足します。足さないと、次の書き込みで新しい `deviceId` ができ、前の inbox を tco が読まなくなります。

`--vault` も `TCO_VAULT_PATH` も無い時に `~/.tcorc` が壊れていると、Vault を使うコマンドは、どれも `Vault path not configured` ではなく、`~/.tcorc` のパスで始まる `error` で、壊れている事と直し方を出します（`code` は同じ `not_found`）。直すまでの間、`--vault` か `TCO_VAULT_PATH` で Vault を指せば動くのは、`tco add` など、実行ログを使わないコマンドだけです。`tco list` や `tco stop` などは、同じ理由で止まります（[実行ログを読めない時](#実行ログを読めない時)）。

### Vault パスの指定方法

以下の優先順位で Vault パスが決定されます。

| 優先度 | 方法 | 例 |
|--------|------|----|
| 1 | `--vault` オプション | `tco --vault /path/to/vault list` |
| 2 | 環境変数 | `export TCO_VAULT_PATH=/path/to/vault` |
| 3 | 設定ファイル | `~/.tcorc` (`tco init` で保存) |

## Global Options

すべてのコマンドで使用可能なオプション：

| オプション | 説明 |
|-----------|------|
| `--vault <path>` | Obsidian Vault のパスを指定 |
| `--json` | 出力をJSON形式にする（AIエージェント連携向け） |
| `--dry-run` | 書くコマンドを、読みは全部行って書く直前で止める。書く予定のファイルを出す（[書かずに試す](#書かずに試す--dry-run-と-tco_readonly1)） |
| `-h, --help` | ヘルプを表示 |

`--vault`・`--json`・`--dry-run` は、コマンドの前にも後ろにも書けます（`tco list --json`）。ただし、値が要るオプションのすぐ後ろには書けません。`tco list --slot --json none` や `tco edit <taskId> --body "--dry-run"` は、何も読み書きせずに `invalid_argument` で断ります。同じ文字を値として渡すには、`--body=--dry-run` のように `=` でつなぎます。

`tco --version`（`-V`）は版を出します。コマンドの名前より前に書いてください。コマンドの後ろに書くと、`-V` で始まる文と同じく、オプションの値ならそのまま値になり、位置の引数なら知らないオプションとして断ります（`invalid_argument`。値にするには `--` の後ろに置きます）。引数を取らないコマンド（`tco doctor` など）の後ろにそれだけを書いた時と、`tco goal --version` のようにサブコマンドの名前がまだ無い時は、版を出します。

### 書かずに試す：`--dry-run` と `TCO_READONLY=1`

書くコマンド（`init` `add` `move` `delete` `routinize` `remind` `edit` `duplicate` `start` `stop` `comment` `review` `reset` `restore`）は、`--dry-run` を付けると Vault にも `~/.tcorc` にも何も書かず（フォルダも作らず）、いつもの成功の出力に `dryRun: true` と `plannedWrites` を足して exit 0 で返します。`plannedWrites` は書く予定の順の `{ op, path, bytes? }` で、`op` は `write`（丸ごと書く）・`append`（追記）・`create`（無い時だけ作る）・`trash`（`.trash/` へ移す）・`rename`、`path` は絶対パスです。deviceId がまだ無ければ作らず、inbox のパスには `<new deviceId>` と出ます。人向けの出力は各行の頭に `[dry-run]` が付き、最後に書く予定のファイルの一覧が出ます。書けないファイル・フォルダ（読み取り専用など）への書きは、本番と同じく `EACCES` で失敗します（`TCO_READONLY=1` は書けるかを見ずに拒否します）。

```bash
tco add "新しいタスク" --time 10:00 --dry-run --json
# {
#   "success": true, "taskId": "tc-task-...", ...,
#   "dryRun": true,
#   "plannedWrites": [{ "op": "create", "path": "/path/to/vault/TaskChute/Task/新しいタスク.md", "bytes": 120 }]
# }
```

環境変数 `TCO_READONLY=1` が立っていると、書くコマンドは読みまで行ってから、`{ "success": false, "error": "TCO_READONLY is set; refusing to write", "code": "readonly", "plannedWrites": [...] }` を出して exit 1 で止まります（書く物が 1 つも無い時、たとえば既に実行中の `start` は、いつもどおり成功します）。`--dry-run` と両方なら `--dry-run` の出力（exit 0）です。値は `1` を使ってください。綴りの違い（`true` など）で書きが通ってしまわないよう、空と `0` 以外の値はすべて `1` と同じに扱います。読むだけのコマンド（`today` `list` `show` `log` `doctor`）は、どちらでもいつもどおり動きます（`TCO_READONLY=1` の下では、読むだけのコマンドも書きを止める側の Vault で動くので、万一書こうとしても拒否されます）。

### タスクの指し方とエラーコード

`tco ask --task` は発信元を ID で指定します。短い呼び名は使えません。

`<taskId>`（または `tco ai logs --task`）を受け取るコマンド（`show` `context` `move` `delete` `routinize` `remind` `start` `stop` `comment` `review` `duplicate` `reset` `restore` `edit` `ai schedule` `ai logs --task` `ai link` `ai unlink` `ai report` `ai wait` など）は、従来の `tc-task-<id>` に加えて次の短い呼び名を受け付けます。

- **`running`**：実行中のタイマーが 1 件のとき、そのタスクに解決します。`stop`・`comment`・`reset` では `--date` や `--instance` を省略しても、複製 1 件のみの実行中や前日開始の日付跨ぎタイマー 1 件をそのまま操作できます。`show` は、`--date` を省略すると、今日の日付のタイマーが無ければ、タイマーの日付のタスクを出します（[`tco show`](#tco-show---タスク-1-つの全容)）。0 件なら `code: "not_found"`、2 件以上なら `code: "ambiguous"`（`candidates` 付き）で exit 1 になります（`show` / `edit` / `context` 等のタスクノート単位コマンドでは同一 `taskId` の複数タイマーは 1 タスクへ解決）。タスクを変えるコマンドは、計測中のノートと別のノートに当たる時と、計測の場所のノートにタイマーと違う `taskId` がある時は断ります（[`running` が計測中のノートに当たらない時](#running-が計測中のノートに当たらない時)）。`delete` と `move` は、計測中なのが複製だけの時も断ります（LEV-708）。どちらもタスク自身の行を相手にし、複製の行には効かないためです。`move` は、前の日からの計測を指して `--date <計測の日>` を付けた時も断ります（[`tco move`](#tco-move---タスク移動)）。
- **`title:<表示名>`**：TaskChute の表示名（frontmatter の `title`、無ければファイル名、NFC 正規化で完全一致）で解決します。タスクフォルダ内の全タスクノート（予定日が別の日の物も、一時削除した物も）と、対象日（`--date` / `--from`、無ければ今日）の一覧に出るタスク（ノートを消した、終えたタスクも）から探します。当たるタスクが 2 つ以上あると、対象日にあるのが 1 つだけでも、読むだけのコマンドでも、何も書かずに `code: "ambiguous"`（`candidates` 付き）で exit 1 になります（[同じ名前のタスクが 2 つ以上ある時](#同じ名前のタスクが-2-つ以上ある時)）。同じ `taskId` の物は、一覧やノートに複数あっても 1 つと数えます。0 件なら `code: "not_found"`、空の `title:` 等は `code: "invalid_argument"` で exit 1 になります。対象日の月の実行ログが、あるのに読めない・壊れている時は、読むだけのコマンドも `code: "io_error"` で exit 1 になります（[実行ログを読めない時](#実行ログを読めない時)）。

```bash
# 実行中タスクをそのまま止める・メモを残す
tco comment running "ここまで完了" --json
tco stop running --focus 4 --energy 3 --json

# 表示名でタスクを操作する
tco show "title:朝のメールチェック" --json
tco edit "title:朝のメールチェック" --estimate 20 --json
```

全コマンドの `--json` 失敗時は、既存の `success: false`・`error`・追加フィールド（`reason` / `isAiTask` / `candidates` / `skills` / `plannedWrites` 等）に加えて、機械判別用の **`code`** を返します。失敗の終了コードは 1 です。例外は [`tco ai wait`](commands-ai-goals.md#tco-ai-wait---ai-の実行が終わるまで待つ) の時間切れ（`reason: "wait_timed_out"`）と置き換わり（`reason: "run_replaced"`）、[`tco ask --wait`](commands-ai-goals.md#tco-ask---人に質問する) の時間切れ（`reason: "wait_timed_out"`）で、まだ終わっていないことを表す 2 です。

| `code` | 主な発生条件 |
| --- | --- |
| `not_found` | タスク・ゴール・プロジェクト・スキル・レシピ・入力ファイル・Vault が見つからない、`running` が 0 件 |
| `ambiguous` | `running` / `title:` / ゴール / プロジェクトが 2 件以上一致（`candidates` 付き）、複数タイマー／複製で `--instance` 指定が必要、[終えた実行が、どのタスクの物か決められない](#終えた実行がどのタスクの物か決められない時)（`candidates` 付き） |
| `readonly` | `TCO_READONLY=1` により書き込みを拒否（`plannedWrites` 付き） |
| `invalid_argument` | 引数・オプションの形式や組合せ不正、空の `title:`、Vault 外パス、非 Obsidian フォルダ |
| `ai_task` | AI タスクへの `--timer-only` 無し `start`、AI タスクへの `comment`、非 AI タスクへの `ai schedule` / `ai link` / `ai unlink` / `ai report` / `ai wait`・`--ai` 無し AI オプション編集 |
| `goal_feature_off` | プラグインのゴール機能がオフ、または `goalsFolder` 未設定 |
| `conflict` | 対象はあるが状態が合わない（未実行への `stop` / `comment`、完了済みへの `start`、計測中の行の `delete` / `move --date`、終えた行の `move --slot`、循環親ゴール、作成競合、読んだ後にほかの誰かが変えたノート、`running` が計測中のノートと別のノートに当たる時、`running` が指す計測が複製の物だけの時の `delete` / `move` 等） |
| `io_error` | ファイル I/O・権限（`EACCES` 等）・JSON / frontmatter 破損・読み戻しやロールバックの失敗 |
| `internal_error` | 読み取り専用コマンドによる想定外の書き込み計画、その他未分類の内部エラー |

#### 同じ名前のタスクが 2 つ以上ある時

`title:` は、予定日がいつの物でも、当たるタスクが 2 つ以上あると断ります。`--parent`・`--action-ai`・`--task` の値に渡した時も同じです。

```json
{
  "success": false,
  "error": "Multiple tasks match title \"定例\": \"定例\" (tc-task-aaaa1111, TaskChute/Task/定例.md, planned for 2026-03-10), \"定例\" (tc-task-bbbb2222, TaskChute/Task/会議/定例.md, a routine). Specify a taskId.",
  "code": "ambiguous",
  "candidates": [
    { "taskId": "tc-task-aaaa1111", "title": "定例", "filePath": "TaskChute/Task/定例.md" },
    { "taskId": "tc-task-bbbb2222", "title": "定例", "filePath": "TaskChute/Task/会議/定例.md" }
  ]
}
```

- `error` には、当たったタスクが 1 つずつ、`taskId`・場所・予定日の順に出ます。予定日の所は、`planned for <日付>`、ルーチンなら `a routine`、予定日が無ければ `no planned day`（作った日が分かれば `made on <日付>` も）、ノートが無ければ `tco finds no note of it` です。
- 場所と予定日でどれかを決めて、その `taskId` で指し直します。
- `taskId` の無いノートも 1 つと数えますが、`error` に `no taskId`（tco が使えない値なら `a taskId tco cannot use`）と出るだけで、`candidates` には入りません。**`candidates` が 1 つだけでも、それが指したいタスクとは限りません。**

#### ノートが途中で変わった時（`reason: "note_changed"`）

`tco edit`・`tco remind`・`tco routinize`・`tco move --date`・`tco ai link`・`tco ai unlink`・`tco ai schedule`・過去の日からの `tco start`・`tco goal log`・`tco goal edit`・`tco project edit` は、ノートを、最初に読んだ時のままの時だけ書きます。`tco delete --permanent` も、探した時のままの時だけゴミ箱へ移します。読んでから書くまでの間に、Obsidian・同期・別の tco がそのノートを変えていたら、その変更を残し、書かずに exit 1 で終わります。

```json
{
  "success": false,
  "error": "TaskChute/Task/朝のレビュー.md was changed, moved or removed while tco was updating it, so tco did not write it. Look at the note as it is now before you run the command again.",
  "code": "conflict",
  "reason": "note_changed"
}
```

- 過去の日からの `tco start` は一覧の後、`tco goal log` はゴールを決めた後、`running` で指したコマンドはタイマーからタスクを決めた後に、ノートを読み直します。その読み直しまでの変更は、今の中身として扱います。
- `title:<表示名>` で指した時は、その時に選んだノートにだけ書きます。書くまでの間に選んだノートが動いたり変わったりしていたら、同じ `taskId` のノートがほかにあっても、そちらには書かずに終わります。
- `tco edit` は、`--body-file -`・`--prompt-file -` の標準入力を待つ前にノートを読みます。待っている間に変わったノートも、書かずに終わります。
- ノートの中身は読めても更新時刻が取れない時は、変わっていないと確かめられないので、`note_changed` か `io_error` で、書かずに終わります。
- tco は自動では書き直しません。ノートの今の中身を見て、それでもよければ同じコマンドを打ち直します。
- `tco move --date` は、日の状態を書き始める前にも確かめます。日の状態を書いている間にノートが変わった時は、自分が日の状態に書いた所だけを取り消し、エラーに `Nothing was moved` と出します。取り消せなかった時は、`part of it may still be there` と、その日と理由を出します。`--slot` と一緒に打って計測の時間帯を取り消せなかった時は、`could not put the time slot of the timer back` と理由も出します（途中で本人が止めた・変えた計測は、上書きせずにそのまま残します）。日を取り消せなかった時は、ルーチンがどちらの日にも出ないことがあります。ノートと `tco list <その日>` を確かめます。`--slot` を付けた行がすでに完了していれば、打ち直しません。それ以外は動かしてよければ同じコマンドを打ち直します。
- 過去の日からの `tco start` は、足したタイマーを取り消し、今日の消した印を戻していれば、それも元に戻します（[`tco start`](#tco-start---タスクを開始)）。取り消せたか確かめられない時は `io_error` で、`reason` は付きません。
- `reason` の無い `conflict` は、ほかの理由です。
- 確かめるのは書き換える直前までです。最後の確かめと置き換えの間の、ごくわずかな時間に入った変更は、消えることがあります。また、書き換えの途中でタスクのフォルダの名前が変わると、そのフォルダに `.<ノート名>.tmp-…` という一時ファイルが残ることがあります（ノートは元のままです）。
- `tco goal edit`・`tco project edit` は、書くノートの全部（`--order` で番号が変わる兄弟のゴール・AI への指示のノートも）を、書き始める前に確かめます。1 枚でも変わっていれば何も書きません。書いている途中で変わった時は、先に書いたノートを元に戻します。戻す前にほかの誰かがそのノートも変えていたら、戻さずに残し、`io_error` でそのパスを出します。この時は、tco が書いた内容が残っています。`tco project edit --instructions` が作った AI の部屋も同じで、ほかの誰かが変えたファイルと、同じ場所に置き換えた別のファイルやリンクは、中身が同じでも消さずに残し、パスを出します。消す前に、今の中身を見ます。
- `tco comment`・`tco stop --comment`・`tco review --comment` は、コメントを保存してから、プロジェクトのノートへ書き写します。書き写す間にノートが変わった時は、変わった後の中身に足し直します。10 回続けて変わった時だけ `note_changed` で終わります。コメントは保存済みなので、同じコメントをもう一度付けません。エラーの文に次の手が出ます。`--dry-run` と `TCO_READONLY=1` の時は、ノートが変わっていても `note_changed` にはならず、計画（`plannedWrites`）を出します。`tco goal edit`・`tco project edit` とタスクのノートを書くコマンドは、`--dry-run` でも `note_changed` で終わります。
  - `tco comment`：書き写しは残っていません。要るなら、`tco list <日付> --json` でコメントを見て、ノートに手で書きます。
  - `tco review`：ノートは前のままです。コメントを変えた時・消した時は、前のコメントが残っています。`tco log <日付> --json` で今のコメントを見て、ノートを手で直します。
  - `tco stop`：タイマーは止まり、実行の記録・コメント・集中度・元気度も保存済みです。`tco stop` を打ち直しません（その計測はもう無いので `not running` で exit 1 になります。`running` で指した時などに、ほかの計測が動いていれば、それを止めてしまいます）。書き写しだけが残っていないので、要るなら、付けたコメントをノートに手で書きます。
  - 権限（`EACCES`）などほかの理由で書き写せない時も、コメントは保存済みです。`io_error` などで終わり、`reason` は付きません。エラーの文は、元の理由の後に、保存済みであることと次の手を出します。`tco comment` と `tco review` の次の手は、上と同じです（打ち直さず、ノートを手で直す）。`tco stop` だけは逆で、タイマーを残して止まります（`did not stop its timer`）。原因を直し、`tco today --json` の `runningTasks` で同じ計測（`instanceId` と `startTime`）がまだ動いているのを見てから、エラーに出た `tco stop …` を、前と同じ `--comment`・`--focus`・`--energy` を付けて打ちます。付けないと、後の記録にそれが無く、プラグインが月の記録を組み直す時に消えることがあります。`<instanceId>` には、エラーの終わりの `instanceId: ` より後ろの全部を、引用符で囲んで入れます（Obsidian で始めた計測ではノートのパスを含み、空白があることがあります。ID の中に `'` がある時は、その 1 つずつを、bash と zsh では `'\''`、PowerShell では `''` と書きます。Windows の cmd.exe では、二重引用符 `"` で囲みます）。書き写しもこの時に終わるので、先にノートへ手で足しません（2 件になります）。終わりの時刻は、打ち直した時になります。`running-task.json` に書けない時の `tco stop` も同じです。エラーに `Do not run the same command again` とある時だけは、同じコマンドを打ちません（[`tco stop`](#tco-stop---タスクを終了) の、同じ文の所を見ます）。
  - コメントや記録を保存した後で、月の状態ファイル（`YYYY-MM-state.json`）に触れない時の `tco stop`・`tco review` も、保存済みと出します。`tco stop` は、タイマーも止まっています。エラーに `project note does not have the comment` とあれば、ノートにコメントを手で足します。この文が無ければ、足す前にノートを見て、もうあれば足しません（ふつうは書き写してあります。書き写す先のノートが見つからなかった時は、ありません）。`tco review` は、まだノートへ書き写していないので、手で直します。どちらも打ち直しません。

#### `running` が計測中のノートに当たらない時

`running` は、計測中のタイマーから `taskId` を取り、その `taskId` を持つノートのうち、タスクのフォルダの一覧で先頭の 1 枚を相手にします。ノートを複製して同じ `taskId` が 2 枚になると、計測しているノートとは別のノートに当たることがあります。次のコマンドは、その時に何も書かず、Obsidian にも頼まずに exit 1 で終わります。`--dry-run` と `TCO_READONLY=1` でも同じです。

`edit`・`remind`・`routinize`・`move`・`delete`・`duplicate`・`ai link`・`ai unlink`・`ai schedule`・`ai start`・`ai stop`・`ai close`

`tco comment` は、`running` だけでなく `taskId` で指した時も同じ文で断ることがあります（[`tco comment`](#tco-comment---実行中コメント今日のコメント)）。

```json
{
  "success": false,
  "error": "2 notes have the same taskId, tc-task-abc12345: TaskChute/Task/議事録 1.md, TaskChute/Task/議事録.md. The running timer points at TaskChute/Task/議事録.md, but tco would take TaskChute/Task/議事録 1.md by its taskId, so it did nothing. Do not run the command again with the taskId or title:, which may take another note.",
  "code": "conflict"
}
```

| タイマーが指すノート | 同じ `taskId` のノートが 1 枚 | 2 枚以上 |
| --- | --- | --- |
| 相手にするノートと同じファイル（場所の書き方だけが違う時も） | 通る | 通る |
| 別のファイル（`taskId` の行が消えたノート・タスクのフォルダの外のノートなど） | 断る（`conflict`） | 断る（`conflict`） |
| タイマーと違う `taskId` のノート（別のタスクが同じ名前を取った時など。LEV-577）。タイマーの `taskId` のノートが 1 枚も無い時も | 断る（`conflict`） | 断る（`conflict`） |
| 前の場所にもう無い（名前の変更・移動の後など）。同じファイルかを調べられない時も | 通る | 断る（`conflict`） |
| あるのに読めない（権限・壊れた frontmatter など） | 断る（`io_error`） | 断る（`io_error`） |

`ai start`・`ai stop`・`ai close` だけは、同じ `taskId` のノートが 2 枚以上あれば、どれを計測していても断ります。tco は `taskId` だけを渡し、Obsidian が自分の順で先頭のノートを探すので、どちらに当たるか tco には分からないためです。

タイマーが 2 件以上ある時は、1 件でも断る方に当たれば断ります。

エラーに `the note there now has another taskId than the timer's` とある時は、下の「計測の場所のノートの `taskId` が、タイマーと違う時」のとおりにします。ほかの時は、次のとおりです。

- **`taskId` でも `title:` でも打ち直しません。** どちらも、一覧で先頭のノートに書きます（前からの制限で、断りません）。
- `ai start` は、Obsidian で目当てのノートの ▶ を押します。
- `ai stop`・`ai close` は、実行の `runId` が分かっていれば、`tco ai stop --run <runId>`・`tco ai close --run <runId>` で、その実行だけを指せます。`tco ai logs --task` で探した `runId` は使いません（別のノートの実行のことがあります）。分からなければ、Obsidian の画面で止めます。
- 同じ `taskId` のノートが 2 枚ある時は、次の順に直します。
  1. 計測を止めます（Obsidian の ■。人間タスクなら `tco stop running` でも、計測しているノートの記録として止まります）。止めずに次へ進むと、タイマーとノートの結び付きが切れます。新しい `taskId` が付いた後は、`tco stop running` が `is not a timer of` で失敗し、`running` でタスクを変えるコマンドも断ります（`tco stop <古い taskId>` なら止まります。前の日からの計測なら `--date <計測の日>` も付けます）。
  2. 複製した方のノートから `taskId` の行を消します。消す前に、その値を控えます（消す方を間違えても戻せます）。古い `taskchuteId` の行があれば、それも消します（残すと、プラグインが同じ ID をまた使います）。どちらが複製かは、tco には分かりません。計測しているノートが複製とも、先頭のノートが元とも限りません。この `taskId` で AI タスクを指す設定（`--action-ai`）は、残した方のノートを始めるようになります。
  3. Obsidian を開き直します。プラグインが起動の時に、ID の無いノートへ新しい `taskId` を付けます。
- それまでの実行の記録（AI の実行と報告も）や日の状態（時間帯の移動・一時削除など）には古い `taskId` が残ります。どちらのノートの物でも、`taskId` を残した方の物として扱われることがあります。
- 計測しているノートから `taskId` の行が消えている時も、同じ `taskId` のノートがもう 1 枚あります（エラーの `would take` の後の場所）。どちらが元かを決め、先に計測を止めます。計測しているノートが元なら、開き直す前に、消えた `taskId` の行を戻し、もう 1 枚の方から消します。それから Obsidian を開き直します。
- 計測しているノートがタスクのフォルダの外（`Archive/` など）にある時は、Obsidian を開き直しても直りません。
- ノートを読めない時は、エラーの終わりの理由（壊れた frontmatter・権限など）に合わせて、読めるように直します。

**計測の場所のノートの `taskId` が、タイマーと違う時**（LEV-577。エラーに `the note there now has another taskId than the timer's` とある時）：

計測しているノートの名前が変わった後に別のタスクのノートが同じ名前を取った時と、計測しているノートの `taskId` を付け直した時に起きます。tco にはこの 2 つを見分けられないので、どちらのノートも書き換えません。違うタスクの計測がほかにある時も、`ambiguous` ではなく、この形で断ります。

1. **どのノートの事かを確かめてから打ちます。** 1 つはエラーに出た場所のノート、もう 1 つはタイマーの `taskId`（エラーの `tco stop` の後の値）のノートです。後の方の場所は、`tco show <タイマーの taskId> --json` の `filePath` で分かります（`not_found` なら、もうありません）。
2. エラーに出た `tco stop` の `<instanceId>` を、エラーの終わりの `instanceId:` の後ろの値（引用符で囲みます）に置き換えて打ちます。計測は、タイマーの `taskId` の記録として残ります。`tco stop running` は、この時は失敗します。`tco stop` は計測だけを止め、AI は止めません。
3. 同じ `taskId` のノートが 2 枚ある時は、先に ID の重なりを直します（上の直し方の 2 と 3）。直さずに `taskId` で打つと、一覧で先頭のノートに書きます。
4. 目当てのノートの `taskId` を、`running` の代わりに渡して打ち直します。`delete` には `--date <計測の日>`、`move` には `--from <計測の日>` も付けます（エラーに日付が出ます）。付けないと、今日の行が相手になります。その日にそのタスクの終えた行しか無い時は、`move --slot` は断ります（終えた行の時間帯は動かせません）。場所のノートがルーチンの時は、その行を `delete` か `move --date` で外すと、同じ場所で計測したタイマーの記録の行も、その日の一覧から一緒に消えます（実行ログには残ります）。

別のタスクの実行が同じ `instanceId` で残っている時は、止めるとどちらかの記録を上書きするので、エラーは `tco stop` を案内しません。エラーのとおり、両方の時刻とコメントを控えてから、Obsidian で直します。`ai start`・`ai stop`・`ai close` も `tco stop` を案内しません。`ai start` は Obsidian で目当てのノートの ▶ を押し、`ai stop`・`ai close` は `--run <runId>` で指すか、Obsidian で操作します。

タイマーか場所のノートのどちらかに正しい `taskId` が無い時は、この形ではなく、上の表のほかの行のとおりです。

タイマーとその場所のノートで `taskId` が違う時は、`tco review running --comment …` も `conflict` で止まります。その日に別のタスクが終わっていても、コメントは書き換えません。`tco log <日付>` で対象の実行を確かめ、目当ての `taskId` を指定してください。

分かっている制限（同じ `taskId` のノートが 2 枚ある時。どれも前からの動きです）：

- `ai start`・`ai stop`・`ai close` を `taskId` や `title:` で指した時は断りません。Obsidian が先頭と見たノートに当たるので、tco の一覧の先頭とも違うことがあります。もう 1 枚がその日の一覧に出ていなければ、下の `tco list --json` の確認でも見つかりません。
- 違うタスクの計測が 2 件以上動いていると、`running` は（計測の場所のノートの `taskId` がタイマーと違う時を除いて）`ambiguous` で終わり、候補に `taskId` と `filePath` を出します。その `taskId` で打ち直すと、一覧で先頭のノートに書きます。候補の `filePath` は、ふつうは計測しているノートですが、そのノートの名前が変わった時や読めない時は、`taskId` で探した先頭のノートです。打ち直す前に、`tco today --json` の `runningTasks` から同じ `taskId` の物を探し、その `taskPath`（記録のままの場所）を `tco show <taskId> --json` の `filePath` と比べます。違う時、同じ `taskId` の物が 2 件以上ある時、見つからない時は、打ち直しません。同じでも、`duplicate`（計測していない方を先に選びます）と `ai start`・`ai stop`・`ai close`（Obsidian がノートを探します）は、もう 1 枚の方に当たることがあります。`ai stop`・`ai close` は、`runId` が分かっていれば `--run` で指します。それ以外は `tco list --json`（`duplicate --date` なら、その日の一覧）も見て、同じ `taskId` の `filePath` が 2 種類以上あれば打ち直しません。計測しているノートの名前が変わり、複製がその名前を取った時は、記録に場所しか残らないので、`running` でもこの確かめ方でも見分けられません。
- `delete <taskId>` の削除の記録は `taskId` で照らすので、もう 1 枚もその日の一覧から消えます（`--permanent` でも、ゴミ箱へ移すのは先頭のノートだけです）。`delete running` は、計測中のタスクを消さないので、先頭のノートでも、前の日からの計測でも、複製だけの計測でも断ります（[`tco delete`](#tco-delete---タスク削除)）。通る時の `move --slot running` も、時間帯の移動を `taskId` で記録するので、もう 1 枚の時間帯も動かします。
- 計測しているノートの名前が変わり、新しい場所で読めない時（壊れた frontmatter など）は、読めるもう 1 枚だけが見つかるので、そちらを相手にします。

ノートが 1 枚でも断る、壊れた記録があります：`running-task.json` の `taskPath` が空か、Vault の外の場所（`../` や `/` で始まる物など）の時は、どのノートを計測しているか分からないので `io_error` で断ります。手で直したか、壊れた記録だけで起きます。

次の物は、同じ `taskId` のノートが 2 枚あり、計測しているのが先頭でない方の時です：

- `show`・`context`・`ai logs --task` は、先頭のノートを出します。`show running` は、計測中の行を出せない時、標準エラーに警告を出します（[`tco show`](#tco-show---タスク-1-つの全容)）。
- `tco stop --comment` と `tco review --comment` は、計測したノートのプロジェクトに書き写します。`tco comment` は、計測しているノートと別のノートとして書き写すことになる時は断ります（LEV-708。前は、先頭のノートのプロジェクトに書き写すことがありました）。
- `goal log --task running`・`add` と `edit` の `--parent running` は、先頭のノートへのリンクを書きます。`--action-ai running` は `taskId` を書くので、どちらの AI タスクが始まるかはプラグインが決めます。
- `restore running` は、`taskId` のある削除の記録を、どちらのノートの物でも戻します。`taskId` の無い古い記録は、先頭のノートの物だけを戻します。
- `ai report running` は、どの実行の報告かを、先頭のノートの名前で照らします。
- `tco ai stop --run <runId> --timer` は断りません。プラグインは `taskId` でノートを探してタイマーを止めるので、別のノートのタイマーに当たることがあります。同じ `taskId` のノートが 2 枚ある時は、`--timer` を付けません。
- 計測しているノートが前の場所に無く、同じ `taskId` のノートが 1 枚だけある時は、名前を変えた物と見て、その 1 枚を相手にします。計測しているノートを消して、複製だけが残った時も同じです。

#### 実行ログを読めない時

次のコマンドは、対象の日の実行ログをもとに相手を決めるか、終えたかを出します。その月の `YYYY-MM-tasks.json` か自分の inbox のファイル（`TaskChute/Log/inbox/<deviceId>/YYYY-MM.jsonl`）が、あるのに読めない・壊れている時と、inbox のファイルの最後の行が切れている時と、`~/.tcorc` が壊れていて自分の inbox がどれか分からない時は、何も書かず、標準入力も読まず、Obsidian にも頼まずに exit 1（`code: "io_error"`）で終わります。`YYYY-MM-tasks.json` が JSON として切れている時と、inbox の最後の行が JSON として読めない時は、書いている途中を読んだのかもしれないので、少し（0.3 秒）待って 1 回だけ読み直し、それでも読めない時（読み直した時に無くなっていた時も）に止まります。`--dry-run` と `TCO_READONLY=1` でも同じです。エラーには `Execution log snapshot is broken` か `Execution log inbox cannot be read` と、ファイルの場所（`~/.tcorc` の時はそのパス）が出ます。

| 止まる時 | コマンド | 読めないまま進むと |
| --- | --- | --- |
| `title:<表示名>` で指した時 | `<taskId>` を受け取る全部のコマンド（`show`・`context`・`ai logs --task` などの読むだけの物も）と、`add`・`edit` の `--parent`・`--action-ai`、`goal log` の `--task` | 実行ログだけに出るタスクが一覧から消え、`ambiguous` で断るはずの所で、同じ名前の別のタスクに決まる |
| どう指した時も | `review`・`start`・`reset`・`ai schedule` | Obsidian で直したコメントが古い値に戻る、終えた実行の時刻を上書きする、今日もう動いた AI タスクを `ai schedule` が予約する、など |
| 動かす日に、そのタスクの複製がある時 | `move --date` | もう動いた複製まで移り、計測の時間と記録が、本人の物と取り違えられる |
| そのタスクが計測中の時 | `delete`（`--permanent` も）・`move --date` | 先に打つ `tco stop` を案内し、同じ `instanceId` の別のタスクの終えた記録があると、止めた時に上書きする |
| `running` で指して、[計測の場所のノートの `taskId` が、タイマーと違う時](#running-が計測中のノートに当たらない時) | タスクを変えるコマンド（`ai start`・`ai stop`・`ai close` を除く） | 先に打つ `tco stop` を案内し、同じ `instanceId` の別のタスクの終えた記録があると、止めた時に上書きする。`taskId` が違う事は、ログを直した後の `error` に出る |
| どう指した時も | `move --slot` | 終えた行が未着手に見え、動いていないのに成功と返す |
| いつも | `list`・`today`・`show`（読むだけ。`show` は `taskId`・`running` で指した時も） | 終えたタスクを `idle` と出し、`today` の `yesterdayUnfinished` にも入れる。exit 0 で `warnings` も空なので、AI は終えた仕事をもう一度始める |

```json
{
  "success": false,
  "error": "Execution log snapshot is broken: TaskChute/Log/2026-12-tasks.json (Unexpected end of JSON input)",
  "code": "io_error"
}
```

- ファイルを消しません。終えた実行の記録がそこにあります。
- 同期や Obsidian の書きかけを読んだだけのことがあります。`title:` で指した時は、少し待って、`title:` のまま打ち直します（`tco review`・`tco reset` を除く）。何も書かずに止まっているので、二重にはなりません。前に見た `taskId` に替えて打ち直すと、同じ名前の別のタスクを指すことがあります。`taskId` で指すのは、その場で確かめた時だけにします。`title:` が止まる間は、同じ月の `tco list` も同じ `error` で止まるので、確かめるのに使えません。打ち直す前に、次の 2 つを確かめます（AI エージェントは、当たる時は打ち直さずに本人に聞きます）。
  - 待つ間に日付が変わっていないか。ノートを消したタスクは、「今日」の終えた実行の記録でしか見つかりません。日付が変わると候補から抜けて、同じ名前の別のタスクに決まることがあります。探す日を `--date`（`move` は `--from`）に `2026-12-17` の形で渡していた時は、変わりません。`tomorrow` などは、指す日が変わります。`move`・`add` の `--date` は、探す日ではありません。
  - 今ある値を置き換える・消すコマンド（`edit` の本文など）では、指すタスクと今の値が、最初に打った時と違わないか。`tco show title:… --json` で見ます（探す日を渡していたら、`show` の `--date` に同じ日を付けます。`--parent`・`--action-ai` の値で指していたら、書き換える方のタスクも見ます）。待つ間に書かれた本文を `tco edit --body` が置き換えたりするためです。違わなければ、出た `taskId` に替えず、`title:` のまま打ち直します。
- `taskId` か `running` で指した `tco start`・`tco ai schedule`・`tco move`・`tco delete` は、少し待って、エラーに出た月の日付で `tco log <日付>` を打ち、読めたら、同じコマンドを打ち直します。
- `tco review`・`tco reset` は、どう指した時も、打ち直さずに、感想や取り消しを Obsidian でします。待つ間に計測や記録が変わると、同じコマンドが別の実行に効き、感想や記録が消えるためです。AI エージェントは打ち直さず、本人に任せます。
- 待っても読めない時と、`tco log` は読めるのに同じエラーがもう一度出る時（その日の記録の形が違う時。`tco log` は記録が無い日として出します）は、エラーの理由（権限・壊れた JSON など）に合わせて、ファイルを読めるように直します。
- inbox の最後の行が切れているか壊れている時（`error` に `the last line is cut short or broken`）は、tco が足す途中で止まったか、同期の事故で壊れています。見るのは、空でない最後の行です。その行が改行で終わっていても、JSON として読めなければ同じエラーになります。直前の `tco stop` が失敗していた時は、タイマーが残っているので、同じ `tco stop` を打ち直します。切れた行の後ろで改行してから同じ実行を書き直すので、何も失いません（切れた断片は途中の行になり、飛ばされます）。プラグインが畳む前に切れた時は、プラグインも読めない行を飛ばすので、その行の実行は Obsidian にも入りません。待っても止まる時は、そのファイルをエディタで開き、空でない最後の行（後ろに空の行があれば、その手前の行）だけを直します。切れていない行は、`{` で始まり、`}` が 2 つ続く `}}` で終わります。
  - 行の中に `}}` があり、その後ろに見えない文字（NUL）だけが続く時：行は残し、最後の `}}` より後ろだけを、行の終わりまで消します。その行の記録は読めます。NUL が見えないエディタもあるので、`}}` で終わって見える時も、まずこれを試します。
  - ほかの時と、上を試しても同じエラーが出る時：その 1 行だけを丸ごと消します。`}` 1 つで終わる行は、途中で切れているので消してかまいません。NUL だけの行や、同期の印の行も消します。
  - 1 行消してもまだ同じエラーが出る時は、新しく最後になった行も壊れているので、同じに直します。ファイルと、ほかの行は消しません。

  ほかの行に、まだ Obsidian が畳んでいない実行があります。切れた行の実行は戻らないので、必要なら Obsidian で記録し直します。切れている間も、taskId か `running` で指した `tco stop` は動いているタイマーを止めて inbox に足せます（`title:` で指すと、名前を決めるのに実行ログを厳しく読むので止まります）。足すと切れた行は途中の行になり、前と同じに飛ばされます（その実行は終えていないと出ます）。`tco stop` が足すのは、止める実行の日の月の inbox だけです。前の月の inbox の最後の行が切れている時は足されないので、その行を消すまで、その月を読むコマンドは止まり続けます。
- `~/.tcorc` が壊れている時（`error` が `Execution log inbox cannot be read: <~/.tcorc のパス>` で始まる）は、`--vault` か `TCO_VAULT_PATH` で Vault は分かっても、自分の inbox（`deviceId`）が分からないので止まります。`~/.tcorc` を JSON として直します。`Invalid deviceId` の時は、`deviceId` を前の値に戻します（新しい値にすると、前の inbox を tco が読めなくなります）。見えている `deviceId` を残してよい時と、inbox のどのフォルダ名を使うか（`tc-dev-tco-…` か、手で付けた名前）は、[Vault の初期化](#vault-の初期化)のとおりです（ログのフォルダを替えていれば、その下の `inbox/` を見ます）。`~/.tcorc` は消しません。`deviceId` を失い、まだ Obsidian が畳んでいない実行を tco が読めなくなります。`tco init` は、`deviceId` がそのまま読める時は引き継ぎますが、決まらない時は止まり、空のファイルなどは `deviceId` 無しで書き直すので（[Vault の初期化](#vault-の初期化)）、先に手で直します。ホームのフォルダに入る権限が無くて `~/.tcorc` を見られない時も、同じに止まります（LEV-646 から。前は、`--vault` を付けた `tco today` などが、inbox を黙って読まずに成功していました）。権限を直します。`~/.tcorc` が無い時と `deviceId` がまだ無い時は、tco で止めた実行がまだ無いので、止まりません。`tco stop` と、終えた実行の `tco review`・`tco reset` は前から同じ時に止まります。計測中の `tco reset` は、LEV-626 から止まります。動いているタイマーは、`~/.tcorc` を直すか Obsidian で止めるまで残ります。`tco doctor` の `device-id` も、同じ「消さずに直す」の文を出します。
- その間の `tco list`・`tco today`・`tco show`（`taskId`・`running` で指した時も）も止まります。終えた実行を「終えていない」と出さないためです。`tco list` と `tco show` は対象の日（`tco show` は `--date` の日、無ければ今日。`running` で指した時は、今日の日付のタイマーが無ければタイマーの日付）の月、`tco today` は今日の月のファイルと、前日のやり残しの候補（前日の一覧に載る、ルーチンでなく、外していない・計測中でない・今日終えていない・今日の一覧に未完了で出ていないタスク）がある時は前日の月のファイルも読みます。月の 1 日に前月のファイルだけが読めなくても、候補が無ければ止まりません。`tco show running` も止まるので、対象の日の月のファイルが読めない間は、計測中のタスクを `show` で見られません。
- ファイルがまだ無い時（新しい Vault・月の初め）は、エラーではありません。記録が無い日として扱います。`title:` で選ぶ時に見るのは、`--date`・`--from` の日、無ければ今日の月だけで、ほかの月のファイルが読めなくても選べます（過去の日からの `start` は、選んだ後に今日の月も見ます）。
- 上の表のほかのコマンドは、`taskId` か `running` で指せば、実行ログを読めない間も原則として動きます。`duplicate` は、読めない月を記録の無い月と見て進みます。目印の付いたタスクが既にある `tco add --source` は、親や開始時アクションを見ずに `alreadyExists: true` を返すので、`--parent title:…` を付けていても止まりません。
- 計測中の `tco comment` も通常は読めない月を記録の無い月として扱います。ただし、ノートの改名後、ほかに読めないノートがあるなどの理由で書き写し先だけが不明な時は、その計測だけにコメントを残せるか実行ログで確かめます。この確認に必要な月の記録・inbox・`~/.tcorc` が読めない時は、何も書かずに `io_error` で止まります。
- ただし `tco stop` は、別のタスクの記録を置き換えるおそれがある時、月の記録（`YYYY-MM-tasks.json`）が読めない間は `io_error` で止まり、計測を残します。Obsidian で始めたパス由来の行 ID などが該当します。月の記録を読めるようにしてから、同じ計測を止めてください。tco の通常の行と、行 ID・作成時刻・元のタスクがその日の複製記録と一致する tco の複製は、月の記録が読めなくても停止できます。

#### 日の状態ファイルを読めない・形が違う時

その月の日の状態ファイル（`TaskChute/Log/YYYY-MM-state.json`）が、壊れた JSON・想定と違う形（ルートや `days` が配列・`null`、日の値が文字列や配列、`metadata` がオブジェクト以外、既知の配列項目 `hiddenRoutines`・`deletedInstances`・`duplicatedInstances`・`comments` が配列以外、既知のマップ項目 `slotOverrides`・`slotOverridesMeta`・`orders`・`ordersMeta`・`recipeProgress` がオブジェクト以外など）・同じ名前のフォルダ・権限エラー・不正な UTF-8 バイト列の時は、ファイルを直したり消したり上書きしたりせず、どのファイルのどこが違うかを出して `code: "io_error"`（exit 1）で止まります。`--dry-run` と `TCO_READONLY=1` でも同じです。

- 読むだけのコマンド（`list`・`today`・`show`）も、状態ファイルを読み書きするコマンド（`comment`・`duplicate`・`move`・`delete`（`--permanent` を含む）・`restore`・`reset`・`review`・`start`・`ai schedule`）も、`title:<表示名>` で指す全部のコマンドも、`io_error` で止まります。計測の場所のノートの `taskId` がタイマーと違う時は、`running` でタスクを変えるほかのコマンド（`edit` など。`ai start`・`ai stop`・`ai close` を除く）も同じです。`tco doctor` は `state-json` チェックを `ok: false` として理由を出します。ただし `tco doctor` が見るのは今月のファイルだけで、ほかの月のファイルが壊れていても `ok: true` と出ます。`error` の月が今月でない時に直ったかどうかは、読むだけの `tco list <その月の日付> --json` で確かめます。exit 0 になれば直っています。`error` に `Execution log` とある `io_error` が出た時は、上の「実行ログを読めない時」に従います。
- プラグインや tco が書いたことのある互換形式（空の `{}`、`days` や `metadata` や各日の項目が省かれた形、未知のキー、`comments: null`、旧形式の文字列 `hiddenRoutines`）と、ファイルがまだ無い時（`ENOENT`）は、従来どおり通ります。
- `tco stop <taskId>` は、状態ファイルを読めず「動いているタイマーがタスクそのものの計測か、複製（`duplicatedInstances`）の計測か」を見分けられない時（Obsidian の ▶ で始めたタイマーや複製のタイマーが候補にある時）に、止めずに `code: "io_error"`（exit 1）で断ります。エラーには、状態ファイルを読めない理由に加えて、候補タイマーごとの表示名・`--instance` に渡す `instanceId`・開始時刻を並べます。
  - `tco` で始めた本人のタイマー（`<taskId>::<date>`）や `instanceId` の無い古い記録は、ID の形だけで非複製と分かるため、状態ファイルが読めないままでも `tco stop <taskId>`（および `tco start <taskId>` の `alreadyRunning: true`）が従来どおり通ります。
  - `tco stop <taskId> --instance <instanceId>` と `tco stop running`（`--instance` 付きも含む）も、状態ファイルが読めない・形が違うままでも止まり、壊れた状態ファイルには触れずにそのまま残します。
  - `tco start <taskId>` も、対象タスクの複製や Obsidian 開始タイマーが動いていてその日の状態ファイルを読めない時は、`alreadyRunning: true` と誤認せずに `io_error` で止まります（別タスクの別月の状態ファイルが壊れていても影響しません）。

```json
{
  "success": false,
  "error": "Cannot tell whether a running timer of tc-task-daily-001 on 2026-02-26 is a duplicate because the day state file could not be read: Failed to parse day state file: TaskChute/Log/2026-02-state.json. Unexpected end of JSON input. Running: \"朝のレビュー\" (instance tc-task-daily-001_2026-02-26_dup-abc12345, started 10:05:00). Pass --instance <instanceId> to pick a specific timer, or fix the day state file.",
  "code": "io_error"
}
```

- 状態ファイルを消しません。一時削除・複製・コメント・時間帯の上書きがそこにあります。同期や Obsidian の書きかけを読んだだけなら少し待って打ち直し（`tco review`・`tco reset` を除く。Obsidian でします）、形が違う・読めないままならエラーに出た場所を直します。

#### 終えた実行が、どのタスクの物か決められない時

`list`・`today`・`show`・`review`・`reset`・`start`・`ai schedule` は、実行ログの 1 件ごとに、どのタスクの物かを同じ決め方で見ます。記録に `taskId` があれば `taskId` だけで、無ければ記録の場所（`taskPath`）で決めます。同じ名前や同じ場所でも、`taskId` が違うタスクの物とは見ません。

`taskId` が無く、場所も無い（または、その場所にノートがもう無い）古い記録は、名前で決めます。同じ名前のタスクが 2 つ以上あるか（ファイル名と frontmatter の `title` の両方で数え、その日のログに同じ名前で別の `taskId` の記録がある時も数えます）を先に確かめ、1 つだけならそのノートの物とします（一覧での 1 枚のノートへの紐付けは、プラグインと同じくファイル名で見ます）。2 つ以上のタスクのノートがある時や、同じ名前のタスクがログも含めて 2 つ以上ある時（終えた後にノートを消した・改名したタスク。現在その名前のノートが 0 枚になっていても同じです）は、決められません。一覧は、そのうちの 1 件に出します（Obsidian の画面と同じ行です）。`tco review`・`tco reset`・`tco start`・`tco ai schedule` は、その名前のどのタスクを指しても、何も書かずに `ambiguous` で exit 1 です。ほかの名前のタスクは止まりません。

```json
{
  "success": false,
  "error": "The run of \"定例\" on 2026-03-10 (10:00:00-10:30:00) is logged without a taskId and without a path, so tco cannot tell which of these tasks it is of, and wrote nothing: \"定例\" (tc-task-aaaa1111, TaskChute/Task/定例.md, planned for 2026-03-10), \"定例\" (tc-task-bbbb2222, TaskChute/Task/会議/定例.md, planned for 2026-03-10). Reset it in Obsidian. --instance names another run of the task.",
  "code": "ambiguous",
  "candidates": [
    { "taskId": "tc-task-aaaa1111", "title": "定例", "filePath": "TaskChute/Task/定例.md" },
    { "taskId": "tc-task-bbbb2222", "title": "定例", "filePath": "TaskChute/Task/会議/定例.md" }
  ]
}
```

- 候補の `taskId` で打ち直しても、同じ理由で断ります。その実行を直すのは、Obsidian の画面で行います。
- そのタスクのほかの実行は、`--instance <instanceId>`（`tco list --json` に出ます）で名指しすれば、`review`・`reset` できます。
- `start` で、まだ終えていないと分かっている時は、エラーに出るコマンド（`tco duplicate` と `tco start --instance`。過去の日から始める時は、先に `tco move`）を順に打って、複製を始めます。
- `taskId` の無いノートと、ノートがもう無いタスク（`tco finds no note of it`）は `error` にだけ出て、`candidates` には入りません。

---

## Commands

### `tco today` - 今日の全体像

今日のタスク（効くゴール → プロジェクト別の組み分け）、各ゴールの達成ライン要約、実行中のタスク、今日予約されている AI タスクと一番新しい実行（ログと AI の報告）、前日のやり残し候補タスクを 1 回でまとめて返します。読むだけで、Vault にも `~/.tcorc` にも何も書きません。

```bash
# 今日の全体像を人向け表示で出す
tco today

# AI エージェント向けに JSON で出す
tco today --json
```

- 今日のタスクは `tco list --json` と同じフィールド（外の予定の目印 `externalSource`・`externalId` も）・同じ並び順（各プロジェクト組の中）で返ります。
- ゴール機能がオンのときは効くゴール（タスク自身の `goal`、無ければプロジェクトの `goal`）ごとに `compareGoals` 順で並び、ゴールなしの組が末尾に付きます。各ゴールの `purpose` / `successLine` は 160 文字超のとき先頭 160 文字＋`…` に短縮されます。
- ゴール機能がオフ（`goalFeatureEnabled` がオフ）の Vault でもエラーにせず exit 0（`goalFeature: "off"`）でプロジェクト単位にまとめて返します（人向け表示ではゴール見出しを省きます）。
- `scheduledAiTasks` は今日が対象日で `obsidian_sync` 連動でない予約済み AI タスク（予定時刻あり・有効。まだ始めておらず、今日の一覧から消した・隠した物は、同じ場所にあった別のタスクの削除の記録で画面に出ない物も含めて除く）と、その一番新しい実行（`lastRun`。無ければ `null`）を時刻順に返します。
  - `lastRun` の項目・値・読めない報告の警告は、[`tco show`](#tco-show---タスク-1-つの全容) の `lastAiRun` と同じです。`runId`・`outcome`・`summary`・`artifacts` は [`tco ai report`](commands-ai-goals.md#tco-ai-report---ai-の実行の終わりを-1-回だけ報告する) の報告で、無ければ `null`・`null`・`[]` です（`runId` はログの `run_id`）。
  - `status` は AI のプロセスの終わり方で、仕事の結果ではありません。ターミナルで動いた AI が仕事を終えた後にタブを閉じると、`status` は `stopped` になります。仕事の結果は `outcome` で見ます。`outcome` が `null` なら、`status` が何でも、仕事が終わったかは分かりません。
  - 人向けの表示では、報告がある時だけ、`last: stopped at …` の下に `reported   succeeded: <要約>` の行を出します。
  - 実行ログのフォルダを読めない時（同じ名前のファイルがある時など）は、stderr に警告を 1 行出し、`lastRun` を `null` にします（exit 0）。ただし、ログのフォルダか、その中の月のフォルダを読む権限が無い時は、ログより先に Vault 全体のノートを一覧する所で止まるので、`tco today` 全体が `code: "io_error"` で失敗します（exit 1）。
  - 今日、別のタスク（ノートを消した・改名した・移したタスク）が終えた場所に、今この AI タスクのノートがある時は、`state` は `idle` のままで、stderr に警告を 1 行出します。プラグインは場所で見るので、今日はこの AI タスクを自動で始めません。
  - `state` は、タスクの複製も数えます。複製だけを終えた日は、`groups` の元のタスクが `idle` でも、ここでは `done` です。今日はもう自動で始まらない、という意味です（手で始めることはできます）。
- `yesterdayUnfinished` は、前日 1 日分のやり残しです。`tco list <前日>` に、複製でない物（`isDuplicate` が `false`）が `idle` で出ている、ルーチンでないタスクを返します。日の決め方は `tco list` と同じなので、`target_date` が前日のタスクに加えて、`target_date` が無く前日に作ったタスクも入ります。次のタスクは入りません。
  - 前日か今日の完了ログがあるタスクと、今タイマーが動いているタスク。ただし、ログとノートの `taskId` が違えば別のタスクの物と見ます（終えて消したタスクと同じ名前で、前日の日付のタスクを作り直した時など）。このため、同期した 2 台が同じノートに別々の `taskId` を付けると、前日か今日に終えたタスクが `yesterdayUnfinished` にも出ることがあります。
  - 今日の一覧に未完了で出ているタスク（今日の一覧に複製した、など）。今日の分は `groups` にあります。
  - 前日の一覧に、複製だけが未完了で残っているタスク。`tco list <前日>` には出ますが、`yesterdayUnfinished` には出ません。
- 終えた後に一覧から消したタスクも、`yesterdayUnfinished` には出ません（`tco delete` は完了ログを残すためです）。今日終えて今日の一覧から消したタスクは、ノート自身の日（`target_date`、無ければ作った日）が前日のままなら、前日の一覧には `idle` で出ています。
- 終えたかどうかは、完了ログ 1 件ごとに、どのノートの物かを 1 つに決めて見ます。ログのパスにあるノートです。ただし、ログの `taskId` を持つノートが別の場所にだけある時（移動・改名の後など）は、そのノートです。表示名では探しません。`tco list` は、終えた後にノートを改名すると、終えた実行をそのノートに付けられず、そのタスクを未実行としても出します（改名の後に作った複製も終えた時は、出ません）（[LEV-517](https://linear.app/leversco/issue/LEV-517)）。`taskId` も場所も無い古い記録は名前で付けます。前日に複製だけを終えたタスクも、`tco list <前日>` には未着手で出ますが、複製の完了ログがあるので `yesterdayUnfinished` には出ません。この 3 つの時は、答えが違います。
- 完了ログは前日と今日の分だけを見ます。もっと前に終えた `target_date` の無いタスクでも、ノートの作成時刻が前日に変わると（tco の外で写した時など。「`tco list`」の節）、`tco list <前日>` に `idle` で出て、`yesterdayUnfinished` にも入ります。
- `yesterdayUnfinished` の `targetDate` は、やり残した日です。いつも `yesterdayDate` と同じ日付が入ります。ノートに `target_date` が無いタスクにも入るので、ノートに予定日がある印にはなりません。ノートの予定日は `tco show <taskId> --json` の `targetDate`（無ければ `null`）で確かめます。
- 今日の月の実行ログ（`YYYY-MM-tasks.json` か自分の inbox）か、前日のやり残しの候補がある時の前日の月の実行ログが、あるのに読めない・壊れている時は、終えたタスクを `idle` と出さずに exit 1（`code: "io_error"`）で終わります（[実行ログを読めない時](#実行ログを読めない時)）。

**JSON出力例：**

```json
{
  "success": true,
  "date": "2026-12-10",
  "yesterdayDate": "2026-12-09",
  "goalFeature": "on",
  "taskCount": 2,
  "dayComments": [],
  "groups": [
    {
      "goal": {
        "path": "TaskChute/Goals/Goal - 公開する.md",
        "name": "公開する",
        "status": "in-progress",
        "due": "2026-12-31",
        "purpose": "新コマンドを届ける",
        "successLine": "E2E まで全部通る"
      },
      "projects": [
        {
          "project": {
            "path": "TaskChute/Projects/Project - CLI.md",
            "name": "CLI 整備",
            "status": "in-progress"
          },
          "tasks": [
            {
              "taskId": "tc-task-abc12345",
              "name": "今日の作業",
              "title": "今日の作業",
              "scheduledTime": "09:00",
              "slotKey": "8:00-12:00",
              "instanceId": "tc-task-abc12345::2026-12-10",
              "state": "running",
              "isAiTask": false
            }
          ]
        }
      ]
    }
  ],
  "runningTasks": [
    {
      "taskId": "tc-task-abc12345",
      "title": "今日の作業",
      "taskTitle": "今日の作業",
      "taskPath": "TaskChute/Task/今日の作業.md",
      "date": "2026-12-10",
      "startTime": "2026-12-10T00:05:00.000Z",
      "instanceId": "tc-task-abc12345::2026-12-10",
      "slotKey": "8:00-12:00",
      "isAiTask": false
    }
  ],
  "scheduledAiTasks": [
    {
      "taskId": "tc-task-ai-001",
      "name": "AI定時チェック",
      "title": "AI 定時チェック",
      "filePath": "TaskChute/Task/AI定時チェック.md",
      "scheduledTime": "18:00",
      "aiHost": "claude",
      "state": "idle",
      "lastRun": {
        "logPath": "TaskChute/AI/Logs/2026-12/20261209-180000-AI定時チェック.md",
        "status": "succeeded",
        "mode": "headless",
        "startedAt": "2026-12-09T09:00:00.000Z",
        "endedAt": "2026-12-09T09:01:00.000Z",
        "exitCode": 0,
        "costUsd": 0.05,
        "numTurns": 3,
        "error": null,
        "runId": "ai-run-1796806800000-1",
        "outcome": "succeeded",
        "summary": "受信箱の 12 件を 3 つに分けた",
        "artifacts": []
      }
    }
  ],
  "yesterdayUnfinished": [
    {
      "taskId": "tc-task-y-001",
      "name": "昨日の残り",
      "title": "昨日の残り",
      "filePath": "TaskChute/Task/昨日の残り.md",
      "targetDate": "2026-12-09",
      "scheduledTime": "15:00",
      "estimatedMinutes": 30,
      "project": null,
      "isAiTask": false
    }
  ],
  "warnings": []
}
```

### `tco list` - タスク一覧

指定した日付のタスクを一覧表示します。

タスクが出る日は、プラグインの画面と同じ決め方で決めます。ルーチンは規則で出る日、ほかのタスクは `target_date` の日に出ます。`target_date` の無いタスク（プラグインの「Clear destination」で予定日を消したタスクなど。値が空・`null`・`false`・`0` の時も）は、ノートのファイルを作った日に出ます。`target_date` が日付でない値（`someday` など）のタスクは、どの日にも出ません（プラグインと同じです。`createdMillis` があればその日に出ます）。作った日は、Obsidian が `ctime` として返すファイルの作成時刻（`birthtime`）の、tco を動かす機械のローカルの日付です。frontmatter に `createdMillis`（数）があるノートは、今までどおりその日に出ます（プラグインは `createdMillis` を読まないので、日が違うことがあります。`createdMillis: 0` なら時刻 0 の日です）。ただし、プラグインがタスクと見ないノート（本文に `#task` が無く、`tags` に `task` が無く、`estimatedMinutes` も無いノート）は、作った日には出ません（プラグインはこのノートを一覧に出しません。tco は今までどおり、`target_date` があればその日に出します）。作成時刻を読めないノートは、どの日にも出ません（プラグインと同じです）。作成時刻は機械ごとのファイルの値です。同期した別の機械では日が違うことがあります。

`target_date` の無いタスクのノートを、tco が日を変えずに書き直しても（`tco edit`・`tco remind`・`tco ai link`・`tco ai unlink`）、タスクは元の日のままです。日を保つ方法は OS で違います。tco は新しいファイルに書いてから置き換えるためです（Obsidian の書き込みはその場で書くので、作成時刻は変わりません）。

- macOS（APFS・HFS+ のディスク）では、元の作成時刻を引き継ぐので、元の日のままです。次の時は引き継がずに書くので、書き直した日に移ります。
  - ディスクが exFAT か FAT の時（ネットワークのドライブでどうなるかは、確かめていません）。
  - 元の作成時刻が今より後の時（時計がずれていた時など）。
  - 書いた直後に時刻を読めない時と、時刻の設定を断られ、更新時刻が古くなっていないと確かめられた時。
- macOS で、書いたファイルの更新時刻を元に戻せない時と、古くなっていないかを確かめられない時は、そのファイルを置き換えず、exit 1 にします。`tco edit`・`tco remind`・`tco ai link`・`tco ai unlink` なら、そのノートは書く前のままで、日も移っていません。複数のファイルを書くコマンド（`tco start`・`tco comment` など）では、先に書いた分が残ることがあります。
- Linux と Windows では、作成時刻を引き継げません。そのままだと書き直した日に移るので、tco は、書き直す直前に一覧に出ていた日を `target_date` としてノートに書きます（[LEV-534](https://linear.app/leversco/issue/LEV-534)）。
  - **消した予定日が、ノートを作った日の日付でまた付きます。** プラグインの「Clear destination」や、ゴールの画面で予定日を消したタスクも同じです。出る日は変わりません。もう一度予定日を消すと、書き直した日に移ります。
  - 書いた時は、`--json` の `warnings` に次の 1 件が付き、人向けの出力には同じ `message` が `Warning:` で出ます。`--dry-run` でも出ます（`message` は `tco would write …` になります）。書かなかった時は付きません。

    ```json
    { "code": "target-date-written", "path": "TaskChute/Task/下書き.md", "message": "tco wrote target_date 2026-12-23 into TaskChute/Task/下書き.md, so that the task's day stays 2026-12-23. …", "targetDate": "2026-12-23" }
    ```

  - 書くのは、書き直すと出る日が変わる時だけです。今日作ったタスク、予定日のあるタスク、ルーチン、値が同じで書き直さない時には書きません。
  - 作成時刻を読めない時（ディスクが作成時刻を持たない時も）は、日を推測せずに、`target_date` を書かないで書き直します。
  - frontmatter が特殊な書き方（全体が 1 行の `{ … }`、キーが全部字下げ、途中に `---` で始まる行があるなど）で、`target_date` を正しく足せないノートでは、頼まれた変更だけを書くので、書き直した日に移ります。
  - `createdMillis`（数）のあるノートには書きません。tco の一覧では元の日のままですが、プラグインは `createdMillis` を読まないので、プラグインの画面では書き直した日に移ります。
- 日を変える操作（`tco move --date`、過去の日からの `tco start`、ルーチンでないタスクの `tco ai schedule`）は、どの OS でも `target_date` を書くので、その日に移ります。過去の日からの `tco start` は、タイマーを保存できなければノートに触れないので、失敗しても元の日のままです。
- tco の外で作成時刻が変わると、macOS でも日が移ります（macOS で、`cp`・`rsync -a` で複製したノートと、`git switch` で中身が変わったノートの作成時刻が、その時の時刻になりました）。
- すでに移ったノートは、元の日に戻りません（元の作成時刻はノートに残っていません）。元の日が分かれば、`tco move <taskId> --from <今出ている日> --date <元の日>` で戻せます。ノートに `target_date` が付きます。

その日の月の実行ログ（`YYYY-MM-tasks.json` か自分の inbox）が、あるのに読めない・壊れている時は、終えたタスクを `idle` と出さずに exit 1（`code: "io_error"`）で終わります（[実行ログを読めない時](#実行ログを読めない時)）。ファイルがまだ無い月は、記録の無い日として出します。

```bash
# 今日のタスクを表示
tco list

# 明日のタスクを表示
tco list tomorrow

# 日付を指定して表示
tco list 2026-03-01

# スロットでフィルタリング
tco list --slot "8:00-12:00"

# AI タスク（TaskChute Pro）だけ／それ以外だけ（プラグインのボード表示 AI / 人間と同じ）
tco list --ai
tco list --human

# JSON形式で出力
tco list --json
```

**出力例（テーブル形式）：**

```
Tasks for 2026-02-27 (3 tasks):

#     Time    Name                              Slot              State                     TaskId
------------------------------------------------------------------------------------------------------------------
1     09:00   朝のメールチェック                  8:00-12:00        done 09:02-09:17 (15m)    tc-task-abc12345...
2     10:30   プロジェクトMTG                     8:00-12:00        running 10:31             tc-task-def67890...
3     --:--   買い物リスト作成                     -                 idle                      tc-task-ghi24680...
```

`state` は `idle`（未着手）・`running`（実行中）・`done`（終了）。同じ日に 2 回実行したタスクは、実行ごとに 1 件ずつ出ます。

`name` はタスクノートのファイル名、`title` は TaskChute の表示名（frontmatter の `title`、無ければ `name`）です。人向けの表示と `start` / `stop` / `duplicate` のメッセージは `title` を出します。終えた実行は、TaskChute の画面では実行ログに残った名前（終えた時の表示名）が出るので、後から title を変えると `title` と食い違います。

**JSON出力例：**

```json
{
  "date": "2026-02-27",
  "tasks": [
    {
      "taskId": "tc-task-abc12345",
      "instanceId": "tc-task-abc12345::2026-02-27",
      "name": "朝のメールチェック",
      "title": "朝のメールチェック",
      "scheduledTime": "09:00",
      "estimatedMinutes": 15,
      "slotKey": "8:00-12:00",
      "state": "done",
      "startTime": "09:02:10",
      "stopTime": "09:17:40",
      "actualMinutes": 15,
      "durationSec": 930,
      "project": "Daily",
      "comments": [
        { "id": "tc-comment-…", "at": 1772154000000, "text": "返信 3 件目まで" }
      ],
      "executionComment": "思ったより早く終わった",
      "focusLevel": 4,
      "energyLevel": 3,
      "isDuplicate": false,
      "isAiTask": false,
      "externalSource": null,
      "externalId": null
    }
  ],
  "count": 3,
  "dayComments": [
    { "id": "tc-comment-…", "at": 1772150000000, "text": "今日は午前に集中する" }
  ]
}
```

`startTime`・`stopTime`（`HH:mm:ss`）・`actualMinutes`・`durationSec` は、`idle` では `null`、`running` では `startTime` だけが入ります。

`comments` はその実行（instanceId）に付いた実行中コメント、`dayComments` はその日のコメント（どちらも消されていない物だけ、古い順。`at` はミリ秒の時刻）。`executionComment`・`focusLevel`・`energyLevel` は実行後コメント（`tco review`）で、付いていなければ `null`。`isDuplicate` は `tco duplicate`（プラグインの「Duplicate selected task」）で足した複製なら `true`。`isAiTask` は frontmatter が `ai_task: true`（TaskChute Pro の AI タスク）のノートなら `true`（文字列の `"true"` などは `false`）で、表の形式では名前の前に `🤖` が付きます。`aiHost` は AI タスクにだけ付き、プラグインが動かす CLI（`claude`・`codex`・`cursor`・`antigravity`。`ai_task_host` が無い・知らない値なら `claude`）です。表の形式では、コメントの件数だけを行末の `💬2` と `Comments for the day: 1` で出します。`externalSource`・`externalId` は `tco add --source --source-id` で付けた目印（frontmatter の `external_source`・`external_id`）で、Obsidian の読み（YAML 1.2）でどちらも文字列の時だけ入り、無ければ `null` です（表の形式には出ません）。

---

### `tco show` - タスク 1 つの全容

1 つのタスクについて、ノートの frontmatter と本文、ルーチンの規則、その日の状態（`tco list` に出る物）とコメントを 1 回で出します。読むだけで、Vault にも `~/.tcorc` にも何も書きません。

「その日」は `--date` の日、無ければ今日です。`running` で指した時だけは、今日の日付のタイマーが無ければ、タイマーの日付（計測が載っている日）になります。タイマーの日付が前の日なら、`--json` の `date` がその日で、`instances` に計測中の実行が入ります（LEV-637 より前は `date` が今日で、`instances` は今日の分だけでした）。`taskId` や `title:` で指した時は、前の日から動いていても今日の分です。

`running` で指した計測の行が `instances` に無い時は、exit 0 のまま、標準エラーに警告を 1 行出します（LEV-708）。計測中の行を画面で消した・隠した時や、同じ `taskId` のノートが 2 枚あって、もう 1 枚の方が計測中の時です。後の時は、出ているノートの行が `running` と出ることがあります（2 枚の行の `instanceId` が同じため）。その行は計測中の物ではないので、警告します。計測していたノートが前の場所にもう無い時は、`instanceId` と始めた時刻だけで見ます。`--json` の項目は変わりません。同じタスクの複製の行が出ていても、指した計測の行が無ければ警告します。`taskId` や `title:` で指した時は出しません。

```text
Warning: The running row of tc-task-abc12345 on 2026-02-27, whose timer points at TaskChute/Task/議事録.md, is not among the rows shown here.
```

計測は動いたままです。止める時は `tco stop running` を打ちます。

その日の月の実行ログ（`YYYY-MM-tasks.json` か自分の inbox）が、あるのに読めない・壊れている時は、`taskId` や `running` で指しても、終えた実行を `idle` と出さずに exit 1（`code: "io_error"`）で終わります（[実行ログを読めない時](#実行ログを読めない時)）。

```bash
# 今日の状態と一緒に表示
tco show tc-task-abc12345

# 日付を指定（その日に出ないタスクなら instances は空）
tco show tc-task-abc12345 --date 2026-03-01

# 計測中のタスクを、計測が載っている日の状態と一緒に表示
tco show running

# JSON形式で出力
tco show tc-task-abc12345 --json
```

**出力例（人向け）：**

```
weekly-routine
  taskId     tc-task-weekly-001
  path       TaskChute/Task/weekly-routine.md
  scheduled  14:00
  estimate   -
  project    -
  reminder   -
  target     -
  routine    Every week on Thu, from 2026-01-01

On 2026-02-26:
  idle  [12:00-16:00]

Body:
  # Weekly Routine (Thursday)
```

本文は先頭 20 行まで出し、残りは `… (+N lines)` と行数だけ出します。

**JSON出力例：**

```json
{
  "success": true,
  "taskId": "tc-task-weekly-001",
  "name": "weekly-routine",
  "title": "weekly-routine",
  "filePath": "TaskChute/Task/weekly-routine.md",
  "frontmatter": { "taskId": "tc-task-weekly-001", "isRoutine": true, "routine_type": "weekly", "routine_weekday": 4, "…": "…" },
  "body": "\n# Weekly Routine (Thursday)\n",
  "scheduledTime": "14:00",
  "estimatedMinutes": null,
  "project": null,
  "projectPath": null,
  "reminderTime": null,
  "isRoutine": true,
  "isAiTask": false,
  "routine": { "type": "weekly", "interval": 1, "start": "2026-01-01", "enabled": true, "weekday": 4 },
  "targetDate": null,
  "date": "2026-02-26",
  "instances": [
    { "taskId": "tc-task-weekly-001", "instanceId": "tc-task-weekly-001::2026-02-26", "state": "idle", "comments": [], "…": "…" }
  ],
  "shownOnDate": true,
  "ai": null,
  "lastAiRun": null,
  "actions": [],
  "parent": null,
  "subtasks": [],
  "externalSource": null,
  "externalId": null
}
```

- `frontmatter` はノートの frontmatter を書いたままの値で出します（引用符なしの日付・時刻も `"2026-02-26"`・`"09:55"` のように書いた文字列のまま）。`body` は frontmatter を除いた本文で、改行は LF、末尾の改行は 1 つにそろえます（本文が無ければ `""`）。
- `parent` はこのタスクの親タスク（`{ taskId, title, filePath }`、親無し・リンク切れ・タスクフォルダ外・自己参照・循環時は `null`）、`subtasks` はこのタスクの直下の子タスク配列（プラグインの `GoalTreeModel.nestTasks` と同じく `goal_order` → 対象日のボード対象（`isToday`） → 日本語ロケール名順。0 件なら `[]`）。人向けの表示では親があれば `parent` 行、子があれば `subtasks` 行を出します。
- `actions` は開始時アクション（⚡ `task_actions`）の配列（プラグインの `readTaskActions` と同じ読み方：`{ type: "open_url", url, openIn: "obsidian" | "browser" }` / `{ type: "run_ai_task", taskId }`、未設定なら `[]`）。人向けの表示では 1 件以上ある時だけ `actions` 行を出します。
- `routine` はルーチンの規則（`type`・`interval`・`start`・`end`・`enabled` と、種類に応じて `weekday`・`weekdaySet`・`week`・`monthWeekday`・`weekSet`・`monthWeekdaySet`・`monthDay`・`monthDaySet`）。使わないキーは出ません。ルーチンでなければ `null`。
- `date` は状態を出した日（上の「その日」）、`instances` はその日の `tco list --json` に出る物のうち、このタスクの物（同じ形）。ノートの名前を変える前の実行も入ります。`shownOnDate` はその日の一覧に出るかどうか。
- `ai` は AI タスク（`ai_task: true`）の時だけ出て、人間タスクは `null`。`{ host, args, cwd, recipe, prompt, promptMarkers, linked }` で、プラグインが読むのと同じ読み方です（`host` が無い・知らない値なら `claude`、`args` は文字列ならシェル風に区切った配列、`recipe` は Vault のパス、`prompt` は `## Prompt` 節のマーカーの間、`promptMarkers` はマーカーの間から読んだか、`linked` は `obsidian_sync` の `{ enabled, taskTitle, matchType }` で無い・壊れていれば `null`）。
- `lastAiRun` は `TaskChute/AI/Logs` にプラグインが残した実行ログのうち、このノートの一番新しい物（`{ logPath, status, mode, startedAt, endedAt, exitCode, costUsd, numTurns, error, runId, outcome, summary, artifacts }`。後ろの 4 つは [`tco ai report`](commands-ai-goals.md#tco-ai-report---ai-の実行の終わりを-1-回だけ報告する) の報告で、読み方は `tco ai logs` と同じ）。どのログがこのタスクの物かは [`tco ai logs --task`](commands-ai-goals.md#tco-ai-logs---ai-の実行ログを一覧する) と同じ決まりで、`task_id` のあるログなら、ノートの名前や場所を変えた後も出ます。無ければ・AI タスクでなければ `null`。人向けの表示では、AI タスクなら host・cwd・連動先・最新の実行（状態と時刻）とその報告（`reported`。ある時だけ）・プロンプトの先頭 5 行を出します。tco は AI を起動しません。
- `externalSource`・`externalId` は `tco list` に出る物と同じ目印（無ければ `null`）。人向けの表示では、目印がある時だけ `source` 行（`gcal <ID>`）を出します。目印はこの 2 つで読みます。`frontmatter` の `external_id` は tco のほかのキーと同じ読み（YAML 1.1）なので、プラグインが引用符を外した `1_000` などは数に見えます。
- 同じ taskId のノートが 2 つある時（Obsidian でノートを複製した時など）は、ほかのコマンドと同じく先に見つかった方を出します。ログの `task_id` では、どちらのノートの実行か見分けられないので、`lastAiRun`・`tco ai logs --task`・`tco today` の `lastRun` には、両方のノートの実行が出ます。ノートの `taskId` を書き換えても、`task_id` のある前の実行は前の ID の物のままです。そのため、重なりを直した後は、複製した方の前の実行が、前の ID を残した方のノートに出ます。前の実行を新しい ID で `tco ai report` すると、`run_task_mismatch` で断ります。
- 無い taskId は `{ "success": false, "error": "Task not found: …" }` で exit 1。

---

### `tco log` - 実行ログと日次サマリー

その日の実行記録（開始・終了・実績分・実行後コメント）と日次サマリーを出します。`--month` なら、月の各日のサマリーと月の合計です。読むだけで、Vault にも `~/.tcorc` にも何も書きません。

```bash
# 今日（today・yesterday・YYYY-MM-DD も可）
tco log
tco log 2026-02-26

# 月まとめ
tco log --month 2026-02

# JSON形式で出力
tco log 2026-02-26 --json
```

**出力例（人向け）：**

```
Log for 2026-02-26 (2 executions):

Time         Min    Task                            Comment
-----------  ---    ----                            -------
09:00-09:25  25     企画書を書く
10:00-10:30  30     クライアントMTG                       よく進んだ

Summary: 55m, 2/3 completed (67%), 1 procrastinated (snapshot)
```

**JSON出力例：**

```json
{
  "success": true,
  "date": "2026-02-26",
  "executions": [
    {
      "instanceId": "tc-task-abc12345::2026-02-26",
      "taskId": "tc-task-abc12345",
      "taskTitle": "企画書を書く",
      "taskPath": "TaskChute/Task/企画書を書く.md",
      "slotKey": "8:00-12:00",
      "startTime": "09:00:00",
      "stopTime": "09:25:00",
      "durationSec": 1500,
      "actualMinutes": 25,
      "isCompleted": true,
      "executionComment": null,
      "focusLevel": null,
      "energyLevel": null
    }
  ],
  "summary": { "totalMinutes": 55, "totalTasks": 3, "completedTasks": 2, "procrastinatedTasks": 1, "completionRate": 0.6666666666666666 },
  "summarySource": "snapshot"
}
```

`tco log --month 2026-02 --json` は `{ "success": true, "month": "2026-02", "days": [ { "date", "summary", "executionCount" } …日付順 ], "total": { "totalMinutes", "executionCount", "completedTasks" } }` です。

- 記録は `tco list` の done と同じ読み方です（プラグインの実行ログ `YYYY-MM-tasks.json` に、tco が止めてまだプラグインが取り込んでいない分を重ねる）。`executions` は開始時刻順で、`startTime`・`stopTime` は `HH:mm:ss`、無い値は `null`。
- `summary` は、プラグインが書いた日次サマリーがあればそれ（`summarySource: "snapshot"`）。無い時と、tco の取り込まれていない記録がその日を変えている時は、プラグインと同じ式で計算します（`"computed"`）。
- `totalTasks`（その日の一覧にあったタスク数）はプラグインが画面から書く値で、日次サマリーにある値をそのまま出し、無ければ `null`。プラグインは画面が書く前に計算し直すと「完了数と記録数の大きい方」を仮に入れて残すので、その値のこともあります（プラグインと同じく、その後に増えた完了で `completionRate` が 1 を超えることがあります）。`null` の時の `procrastinatedTasks`・`completionRate` は、プラグインと同じく「完了数と記録数の大きい方」を全体として数えた値です。
- `summary.totalMinutes` はプラグインと同じく、各記録の `durationSec`（無ければ旧形式の `duration`）を分に切り捨てて足した値です。どちらも無い記録は 0 分と数え、各実行の `actualMinutes` は開始〜終了から出すので、合計が合わないことがあります（tco の `stop` は必ず `durationSec` を書きます）。
- `--month` の `days` は、記録か日次サマリーがある日だけです。記録の無い日・月は `executions: []`・`days: []` と 0 で exit 0。
- 実行ログのファイルが壊れている時は、ファイル名を出して exit 1。日付と `--month` を両方付けても exit 1。

---

### `tco add` - タスク追加

新しいタスクを作成します。

TaskChute Plus 3.1.10 は、タスクフォルダ内のノートの追加・削除やプロパティの変更を Obsidian が検知すると、開いている日の一覧を更新します。`tco edit` で変えた表示名や予定時刻も対象です。本文だけの編集で一覧に関わる情報が変わらない時は、通常は更新しません。行をドラッグ中なら、手を離して少し待ちます。3.1.9 以前や、待っても出ない時は、足し直す前に `tco list <日付>` で確かめ、[その日の一覧を開き直します](../README.md#足したタスクや直した所が-obsidian-の画面に出ない時)。

```bash
# シンプルにタスクを追加
tco add "企画書を書く"

# 時刻・見積もり・プロジェクトを指定（プロジェクトは、tco project list --json の linkValue を渡す）
tco add "クライアントMTG" --time 14:00 --estimate 60 --project "[[Project - ProjectA]]"

# 明日のタスクとして追加
tco add "レポート提出" --date tomorrow --time 10:00

# リマインダー付きで追加（開始15分前に通知）
tco add "面接" --time 13:00 --remind 15

# JSON形式で結果を取得
tco add "資料準備" --json

# ゴールにつなぐ（ゴール機能がオンの Vault）。ゴールは表示名・ノート名・Vault からのパスで
tco add "講座の台本を書く" --goal "講座で見せる" --json

# 親タスクのサブタスクとして追加（tc-task-<id> / running / title:<表示名>）
tco add "見出し案を作る" --parent "title:講座の台本を書く" --json

# AI タスク（TaskChute Pro）として追加。プロンプトはファイルから
tco add "受信箱の要約" --ai --host claude --args "--model sonnet" --time 07:30 --prompt-file prompt.md --json

# 開始時アクション（⚡ task_actions）を付けて追加（複数可・指定順を保持）
tco add "朝会" --action-url https://zoom.us/j/1 --open-in browser --action-ai "title:議事録AI" --json

# カレンダーの予定を、目印（出どころと ID）付きで取り込む。同じ日にもう一度打っても 1 つのまま
tco add "定例会議" --date 2026-12-14 --time 10:00 --estimate 60 --source gcal --source-id 7kq2m9v4qa1b_20261214T010000Z --json
```

**外の項目の目印（`--source` / `--source-id`）：** カレンダーの予定やほかのツールの項目など TaskChute の外にある物から作るタスクに、どこの何から来たかを残し、同じ日に二重に作らないための目印です。AI 向けの手順は、カレンダーの予定なら `tco skills get calendar`、コネクター（MCP）でつないだほかのツールの項目なら `tco skills get import` にあります。

- 2 つは対で付けます。片方だけ、`--source` が英小文字・数字・`-` 以外（先頭は英小文字か数字、64 文字まで）、`--source-id` が空・前後に空白（全角の空白・NBSP・U+FEFF など `trim` が外す文字も）・制御文字・1024 文字超（Unicode のコードポイントで数えます。`😀` は 1 文字）は、`invalid_argument` で exit 1。タスクのノートを探す前で、何も書きません（Vault の場所とプラグインの設定は、その前に読みます）。
- 目印を付ける時、名前が空か `.` で始まると `invalid_argument` で exit 1（何も書きません）。そういう名前のノートは隠しファイルになり、`tco list` もプラグインも数えないので、次の取り込みでまた作ってしまうためです。見える名前に直して打ち直します。目印を付けない add は今までどおりです。
- frontmatter の最後に `external_source: <出どころ>` と `external_id: <ID>` を書きます。ID は渡したまま 1 文字も変えず（ゼロ幅スペースなどの見えない文字も ID の一部として比べます）、`12345`・`2026-12-14`・`true` のように YAML が数・日付・真偽に読む物は引用符で囲み、文字列のまま残します。
- 突き合わせは日ごとです。`--date`（既定は今日）の日に、同じ出どころと ID のタスクがあれば何も書かずに exit 0 で、そのタスクの今の値を返します（`alreadyExists: true`。渡した名前・時刻・オプションは使いません）。「その日にある」はタスクの予定の日（`tco list` が予定として出す判定。`tco move` で動かした先の日、ルーチンは出る日ごと、`target_date` の無いタスクはノートのファイルを作った日）で決め、その日の一覧から消したタスクも数えます。実行の記録だけでその日に出るタスク（終えた後で別の日へ動かしたタスクの、終えた日の分など）は数えません。
- 別の日にある同じ目印のタスクは数えず、その日に新しく作ります。別の日のタスクには触りません（別の日へ動いた予定を取りこぼさないため）。
- 「何も書かない」の範囲：タスクのノートを 1 回目に探した時（ロックを取る前）に見つかれば、ディスクに何も作らず何も変えません。同時に打って、1 回目に探した後で先の add が作った時は、後の add はロックファイルを作って消します（ノートは変えませんが、タスクフォルダの更新時刻は変わります）。exit 1 で止まった時（`conflict`・`io_error`）の「何も書かない」はノートのことで、ロックを取った後や待った後に止まった時は、ロックのファイル（と `.break`）を作って消したり、止まった tco が残したロックを外したりしていることがあります。タスクフォルダがまだ無い Vault では、ロックを置くためにタスクフォルダを作るので、その後にノートを書かずに止まっても、空のタスクフォルダが残ります。
- 同じ目印で同時に打っても 1 つしか作りません。目印を付けた add は、タスクフォルダの隠しファイル `.tco-add.lock`（中身は持ち主の pid と乱数）で、1 台の機械の中で 1 つずつ通ります（目印が違っても、同じフォルダなら順番です）。
  - 動いている tco が持っている間は、どれだけ長くても取りません。待つ側は 30 秒待ってから、もう 1 度だけ探し、その間に前の tco が作っていれば `alreadyExists: true` で exit 0、無ければ `conflict` で何も書かずに exit 1。
  - 止まった tco（Ctrl-C など）が残したロックは、持ち主の pid がもうこの機械で動いていない時だけ、待つ側が外して進みます。動いているかは、待った時間やファイルの時刻では決めません。この tco と同じ pid のロックも、動いている pid の物として取りません（前に同じ pid をもらって止まった tco の物なら、30 秒で `conflict`）。
  - `conflict` の文は、最後に見た事実（待った秒数、ロックの pid とその pid のプロセスが動いているか、トークンがまだ無いか、残った `.break` など）だけを書き、どのプログラムか・tco が書いている最中か止まったのかのように tco に分からない所は、分からないと書きます。tco のトークンの形の物（空・書きかけ・止まった pid）なら、tco が動いていなければ人が消して打ち直せます。
  - ロックの場所（と、止まったロックを外す時の `.break` の場所）に tco が作らない物（シンボリックリンク・フォルダ・FIFO などの特別なファイル・トークンでない中身のファイル・ハードリンクで名前が 2 つ以上あるファイル）があれば、変えず・消さずに、待たずにすぐ `conflict` でそのパスを示して exit 1。リンク・フォルダ・FIFO は開かず、小さいファイルは中身を読んで決めます。中身を確かめ、要らなければタスクフォルダの外へ移してから打ち直します。
  - 待っている間・ロックを持っている間に、タスクフォルダが動かされた・消された・リンクに替えられた・見られなくなった時は（tco はどれかを見分けません）、そこで何も作らず消さずに `conflict` で止まります（ロックを持った後なら、ロックを外す前に気づくので、タスクを書いたか、既にあって何も書かなかったかを文で示し、ロックのファイルは消しません。打ち直すと、あればそれを返します）。tco は消す・作る直前に確かめますが、確かめた後の一瞬の差し替えは見分けられません（`docs/architecture.md` の LEV-474「守る範囲」の N1）。
  - 以前の版が残した `.tco-add-<32 桁>.lock` は、もう使わず、消しもしません（害はありません。消してかまいません）。
- その日に同じ目印があるかを決めるための読みは、全部読めたか、止まるかのどちらかです。次の時は、別の場所を探したり「無い」と見たりせず、`io_error` でそのパスと直し方を示し、ノートを書かずに exit 1。プラグインの設定（`.obsidian/plugins/taskchute-plus/data.json`）が、在るのに（在るかを確かめられない時も）読めない・JSON として読めない・UTF-8 として読めないバイトがある時（タスクフォルダの場所を決めるため。読めないバイトは、ほかの読みでは別の文字（U+FFFD）になり、別のフォルダの名前になるため。無い時と、JSON でもオブジェクトでない時は、プラグインと同じく既定の場所です。ほかのコマンドと目印の無い add は、今までどおり既定の値で進みます（読めないバイトは U+FFFD として読みます）。設定のパスを Vault の中で解決できない（I/O エラー）時は、今までどおりどのコマンドも止まり、そのパスと直し方を示します）。タスクフォルダ（`Task`・`Tasks` のどちらを使うかを決める時に見るフォルダも）が在るのに見られない・中を列挙できない・Vault の中のパスを解決できない時（無いフォルダは「タスク無し」）。タスクフォルダの中に、フォルダか `.md` の名前のファイルへ行く、隠しの名前でないリンクがある時（tco はリンクの先を一覧に入れず、Obsidian は入れることがあるため。tco はリンクの先がフォルダかファイルかの種類だけを確かめ、中身は読みも書きもしません。種類を確かめられない時は止まります。画像などへのリンクと行き先の無いリンクでは止まりません）。読めないノート（権限が無い・読み込みの失敗、frontmatter に UTF-8 として読めないバイトがある。最初の行（BOM と開きの `---` の行）にある時と、閉じの `---` が決まらない時は、ノートのどこにあっても。frontmatter の後の本文だけにある時は止まりません）がある時。Obsidian が frontmatter を読めないノートで、frontmatter のどこかに `external_` の文字か、キーを綴れるエスケープ（`"external\x5fsource"` の `\x5f` のように文字を作る物か、行末の `\`）がある物も同じです（キーは `{external_source: gcal, …}` のようなフローの形でも書けるため）（タスクとして読めたノートなら、`tco list`・`tco show` ではそのノートの `externalSource`・`externalId` は `null`。タスクとして読めないノートは、今までどおり `tco list` に出ず、`tco show` では `not_found` です）。tco のタスクの読み（gray-matter）が frontmatter の最上位に `external_source` か `external_id` を読み、Obsidian の読みがどちらも読まないノート（`--- ` のように区切りの `---` の後ろに空白がある、閉じの `---` が無いなど、2 つの読みがブロックを別の所に見ている物。本文にキーの例を書いただけのノートは対象にしません）も同じです（`tco list`・`tco show` では `null`）。`---` で始まり、閉じの行が壊れている（`--` になっている、無くて本文が続く）ために、2 つの読みがどちらも frontmatter を読めないノートで、ノートのどこかに `external_` の文字かキーを綴れるエスケープがある物も同じです（閉じがどこか決められないため。このノートはタスクとして読めないので、今までどおり `tco list` に出ず、`tco show` では `not_found` です）。1 行目の `---` の後ろに印が付いたノート（`---yaml` など。frontmatter の無いノートとして読みます）で、ノートのどこかに同じ文字がある物も同じです。探している目印を持つノートで、tco のタスクの読み（gray-matter）と Obsidian の読み（YAML 1.2）で frontmatter の最上位のキー（日付や数のキーを除く、ただの名前のキー）が違う物（`---other: 1` のような行で tco の読みが途中で切れる物）も同じです。探している目印を持ち `target_date` の無いノートで、作成時刻（そのノートが出る日）を読めない物も同じです（`tco list` では、どの日にも出ません）。探している間に消えたノートは数えません。`tco list` の扱いは変えていません（読めないノートとリンクは飛ばします）。
- 同じ日に同じ目印のタスクが 2 つ以上ある時（2 台の端末で取り込んで同期で合わさった時など）は、パスの順で最初の 1 つを返し、`warnings` に `duplicate-external-marker` を出します。どれも書き換えません。
- 既にあると分かれば、`--goal`・`--parent`・`--action-ai`・`--recipe` の先を探さず、`--prompt-file -` の stdin も読みません（大きなプロンプトをパイプで渡す側は、読まれずに閉じられて SIGPIPE を受けることがあります。`set -o pipefail` のスクリプトでは、tco の終了コードと結果の JSON で判断します）。`--dry-run` と `TCO_READONLY=1` でも、既にある物は exit 0 で返ります。

新しく作った時の `--json` には `alreadyExists: false`・`externalSource`・`externalId` が足され、`scheduledTime`・`reminderTime` も無ければ `null` で必ず出ます（既にあった時と同じキー。目印を付けない時は今までどおり）。既にあった時の出力：

```json
{
  "success": true,
  "taskId": "tc-task-a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "name": "定例会議",
  "filePath": "TaskChute/Task/定例会議.md",
  "date": "2026-12-14",
  "scheduledTime": "10:00",
  "reminderTime": null,
  "alreadyExists": true,
  "externalSource": "gcal",
  "externalId": "7kq2m9v4qa1b_20261214T010000Z"
}
```

`name` は TaskChute に出る名前（`title` があればそれ、無ければファイル名）です。同じ名前のノートが既にあるとファイル名に ` (1)` などが付くので、作った時の `name`（渡した名前）と違うことがあります。既にあった時のキーは上のものだけ（2 つ以上あれば `warnings` も）で、作った時に付く `goal`・`parent`・`actions`・`isAiTask`・`ai` は出ません。ノートの今の値は `tco show <taskId> --json` で読みます。`taskId` の無いノート（手で作ったノートなど）では `taskId` が `null` です。その時は `filePath` を人に示し、`taskId` が付くまで（Obsidian を開くと、プラグインがタスクフォルダのノートに付けます）そのタスクを tco で直したり戻したりしません。`title:<名前>` で指しても直せず、`not_found` か、同じ名前の別のタスクがあれば `ambiguous` になります。この時の `candidates` は別のタスクなので、その `taskId` で指し直しません。人向けの表示は `Already exists: 定例会議` から始まり、`Source: gcal <ID>` 行が付きます。

**ファイル名：** ノートは `<名前>.md` に作ります。同じ名前のノートがあるか、同じ名前のタスクをその日に消した時（一時削除も `--permanent` も、TaskChute の画面で消した時も）は、`<名前> (1).md`、`<名前> (2).md` … の空いている名前に作ります。作った場所は `--json` の `filePath` で分かります。

**サブタスクとして追加（`--parent`）：** プラグイン（v3.1.3）と同じ形式で frontmatter に `parent_task: "[[<linktext>]]"` を書きます（多段ネスト対応、ゴール機能がオフの Vault でも動作）。

- `<taskId>` は `tc-task-<id>`・`running`・`title:<表示名>` で指定できます。親タスクが見つからない時は `not_found`、ファイル名に `#` 等を含みリンクが親に戻らない時は `conflict` で何も書かずに exit 1。
- `--project` も `--goal` も明示指定しなかった場合、親タスクの `project`（または `project_path` の解決先）を引き継ぎ、さらにゴール機能がオンで親タスク自身が直接 `goal` を持っている（`source: "task"`）時はその `goal` も引き継ぎます（ゴールの木にそのまま入れ子で表示させるため）。`--project` や `--goal` を明示した場合は暗黙の引き継ぎは行いません。
- `--parent` 指定時だけ、`--json` の出力に `parent: { taskId, title, filePath }`（人向けは `Parent:` 行）が足されます。

**開始時アクション（⚡ `--action-url` / `--open-in` / `--action-ai`）：** プラグインの「⚡ Actions」と同じ形式の `task_actions` を frontmatter に書きます（Obsidian の `processFrontMatter` と同じ YAML 表現）。

- `--action-url <url>`（複数可）：タスク開始時に開く URL（`https:` / `http:` / `obsidian:` / `zoommtg:` / `msteams:` / `shortcuts:` / `mailto:` / `file:` 等。`javascript:`・`data:`・`vbscript:`・スキーム無し・制御文字は `invalid_argument` で拒否）。
- `--open-in <obsidian|browser>`（複数可）：直前の `--action-url` の開き先（既定 `obsidian` は `open_in` キーを書かず、`browser` の時だけ `open_in: browser` を書く）。先頭に 1 つだけ置いた場合は全 `--action-url` の既定値になります。`--action-url` が無い時や `--action-ai` の直後など曖昧な並びは exit 1。
- `--action-ai <taskId>`（複数可）：開始時に起動する既存 AI タスク（`tc-task-<id>` / `running` / `title:<表示名>`）。存在しなければ `not_found`、人間タスクなら `ai_task` で何も書かずに exit 1。
- アクションを指定した時だけ、`--json` の出力に `actions` 配列（人向けは `Actions:` 行）が足されます。

**AI タスク（`--ai`）：** プラグインの「タスクを追加」の AI モードと同じ形のノート（frontmatter に `ai_task: true`・`ai_task_host`・`ai_task_args`・`ai_task_cwd`・`recipe`、本文に `## Prompt` とマーカーで囲んだプロンプト）を作ります。tco はノートを書くだけで、AI は起動しません。動かすのは Obsidian の TaskChute（Pro 設定で AI タスクを有効化）の ▶ か、`--time` の時刻にプラグインが行う自動実行です。

- `--host <claude|codex|cursor|antigravity>`（既定 `claude`）、`--prompt <text>` か `--prompt-file <path|->`（`-` は stdin。Windows PowerShell 5.1 では使わず、パスで渡す。ファイルの最後の改行 1 つは含めない）、`--args <text>`（シェル風の 1 本の文字列。引用符でまとめた単位ごとにリストへ書く）、`--cwd <path>`（相対パスはプラグインが Vault からの相対として読む）、`--recipe <path>`（プラグインのレシピのフォルダ（既定 `TaskChute/Recipes/`）の中の既存のノートを、Vault からのパスで。`[[Vault からのパス]]`・`.md` 省略も可。大文字小文字も合わせる。無ければ exit 1）。
- これらを `--ai` 無しで付けると exit 1。
- `--json` の出力に `isAiTask: true` と `ai: { host, args, cwd, recipe, promptLength }` が足されます。

**ゴールにつなぐ（`--goal`）：** プラグインがタスクをゴールにつなぐ時（`setNoteGoal`）と同じ形で、frontmatter の最後に `goal: "[[Goal - 講座で見せる]]"` を書きます。プラグインのゴールの木の、そのゴールの下にタスクが出ます。

- `<ゴール>` は `tco goal show` と同じ探し方（Vault からのパス・ノート名・表示名。`.md` は省略可）。無ければ exit 1、2 つ以上に合えば exit 1 で `candidates` に候補を出します。ゴール機能（`goalFeatureEnabled`）がオフの Vault も exit 1。どれも何も書きません。
- リンクの中身は、Vault の中にそのノート名（大文字小文字は問わない）の `.md` が 1 つならノート名だけ、2 つ以上なら Vault からのパス（`.md` なし）です（Obsidian の `fileToLinktext` の「最短」と同じ）。
- `--project` のプロジェクトのノートに別のゴールがあれば、書いた上で `warnings` に `project-goal-not-inherited` を出します（タスク自身のゴールが勝ち、プロジェクトのゴールは受け継がない。`tco edit --goal` でも、書き換えない 2 回目でも同じ warning が出ます）。プロジェクトのゴールが `--goal` と同じなら、プラグインの「タスクを追加」と同じく `goal` は書かず、タスクはプロジェクトから受け継ぎます。
- `--json` の出力に `goal: { path, name }` と `warnings` が足されます。

**JSON出力例：**

```json
{
  "success": true,
  "taskId": "tc-task-a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "filePath": "TaskChute/Task/企画書を書く.md",
  "action": "add"
}
```

---

### `tco edit` - タスクを直す

作ったタスクの表示名・予定時刻・見積・プロジェクト・本文と、AI タスクの設定を直します。表示名は frontmatter の `title`。ファイル名は変わりません（改名は後回し）。

```bash
# 表示名・時刻・見積・プロジェクトを直す（プロジェクトは、tco project list --json の linkValue を渡す）
tco edit tc-task-abc12345 --title "企画書（第2版）" --time 10:30 --estimate 45 --project "[[Project - ProjectA]]"

# 消す（--no-time / --no-estimate / --no-project）
tco edit tc-task-abc12345 --no-time

# ゴールを付け替える・外す（外すとプロジェクトのゴールを受け継ぐ）
tco edit tc-task-abc12345 --goal "講座で見せる"
tco edit tc-task-abc12345 --no-goal

# 親タスクを付け替える・外す（--no-parent でトップレベルタスクに戻す）
tco edit tc-task-abc12345 --parent tc-task-parent-001
tco edit tc-task-abc12345 --no-parent

# 開始時アクション（⚡ task_actions）を置き換える・すべて外す
tco edit tc-task-abc12345 --action-url https://zoom.us/j/1 --open-in browser --action-ai tc-task-ai-001
tco edit tc-task-abc12345 --no-action

# 本文を丸ごと置き換える（frontmatter はそのまま）
tco edit tc-task-abc12345 --body "# 手順"
tco edit tc-task-abc12345 --body-file notes.md
```

- ルーチンでは、その日だけでなく全部の日が変わります（`isRoutine` は `tco show` で見られます）。
- 書き換えるのは指定したキーの行（その行の末尾のコメントも）だけで、ほかのキー・順序・書き方（引用符の有無など）と本文はそのまま残します。
- `--time` は `scheduled_time` を書き、古い `開始時刻` があれば外します。`--no-time` は両方を外し、リマインダー（`reminder_time`）は残します（プラグインの「開始時刻を変更」と同じ）。
- `--project` は `tco add` と同じく名前をそのまま `project` に書き、`project_path` があれば外します（プラグインと同じ。古いパスが残ると前のプロジェクトを指したままになるため）。すでにそのプロジェクト（`[[名前]]` も含む）なら書き換えません。
- `--goal` はタスク自身の `goal` を `tco add --goal` と同じ形で書きます（行があればその場で、無ければ最後に足す）。今の `goal` がもうそのゴールに解けるなら、書き方が違っても書き換えません。プロジェクトに別のゴールがあれば `warnings` を出します（プラグインのゴールの選択と同じく、同じゴールでも書きます）。`--no-goal` は `goal` の行だけを外します。ゴール機能がオフの Vault ではどちらも exit 1。
- `--parent <taskId>` は `parent_task` 行だけを追加・更新します（`project`・`goal`・`goal_order` 等の他行は 1 バイトも書き換えません。既に同じ親に解けるなら書き換えず `changed: []`）。自分自身や自分の子孫（循環）の指定は `code: "conflict"` で拒否します。`--no-parent` は `parent_task` 行だけを削除します（リンク切れでも削除。最初から無ければ `changed: []`）。`--parent` と `--no-parent` の同時指定は exit 1。
- `--action-url` / `--open-in` / `--action-ai` は既存の `task_actions` を指定したアクション列で置き換えます（冪等。既に同じ並びなら書き換えず `changed: []`）。`--no-action` は `task_actions` キーを削除します（`--action-url` / `--open-in` / `--action-ai` との同時指定は exit 1）。`--action-ai` に自分自身のタスクを指定すると `code: "conflict"` で拒否します。
- `--body` / `--body-file` は frontmatter の後ろを全部置き換えます。末尾に改行が無ければ 1 つ足し、改行はノートに合わせます（CRLF のノートなら CRLF）。`--body-file` は通常のファイルか `-`（パイプした stdin）だけで、1 MiB まで。空のファイル・空の stdin は exit 1（本文を空にするのは `--body ''` だけ）。
- Windows PowerShell 5.1 では `-` を使わず、UTF-8 のファイルをパスで渡します（`--prompt-file`・`--instructions-file` も同じ）。パイプで渡した日本語は、化けたまま成功として書かれます。文をパイプで渡したい時は、[README の「Windows で PowerShell を使う人へ」](../README.md#windows-で-powershell-を使う人へ) の 1 行を先に打ちます。
- 同じ項目の書く／消す（`--time` と `--no-time` など）を両方指定、何も指定しない、`--body` と `--body-file` の両方は exit 1。検査で落ちた時は何も書きません。
- 直した後にプラグインがそのノートをタスクと見なさなくなる変更（`task` タグも `#task` も無いノートの見積を消すなど）は exit 1。
- 値が今と同じなら書かず、`changed` は空。実行中・終えた実行とルーチンの規則には触りません。

**JSON出力例：**

```json
{
  "success": true,
  "action": "edit",
  "taskId": "tc-task-abc12345",
  "filePath": "TaskChute/Task/企画書を書く.md",
  "changed": ["title", "scheduled_time", "body"],
  "before": { "title": null, "scheduledTime": "09:00", "estimatedMinutes": 30, "project": null, "goal": null, "bodyLength": 12, "bodyHead": ["# 企画書を書く"] },
  "after": { "title": "企画書（第2版）", "scheduledTime": "10:30", "estimatedMinutes": 30, "project": null, "goal": null, "bodyLength": 40, "bodyHead": ["# 手順", "1. 目次", "2. 本文"] }
}
```

- `changed` は値が変わった frontmatter のキー（`title`・`scheduled_time`・`開始時刻`・`estimatedMinutes`・`project`・`project_path`・`goal`・`parent_task`、AI のキー `ai_task`・`ai_task_host`・`ai_task_args`・`ai_task_cwd`・`obsidian_sync`、`task_actions`）と、本文が変わったら `body`（`--body` でも、プロンプトや Prompt 節を書いた時でも）。Linux と Windows で、タスクを元の日に保つために `target_date` を書いた時は、最後に `target_date` が入ります（「[`tco list`](#tco-list---タスク一覧)」の節）。
- `before` / `after` の `parentTask` は編集前後の生の `parent_task` 文字列（無ければ `null`）。`--parent` / `--no-parent` を付けた時は、トップレベルにも `parent`（`{ taskId, title, filePath } | null`）が足されます。
- `before` / `after` の `actions` は編集前後の開始時アクション配列（`[]` 含む）。`--action-url` / `--action-ai` / `--no-action` を付けた時は、トップレベルにも編集後の `actions` が足されます。
- `before` / `after` の `bodyLength` は本文の文字数（`tco show` の `body` と同じ数え方）、`bodyHead` は先頭の空行を飛ばした最初の 3 行、`promptLength` はプラグインが読むプロンプトの文字数（無ければ 0）。人向けの表示は `title: 旧 → 新`、本文は `body: 12 chars → 40 chars`。
- `ai` は直した後の AI タスクの設定 `{ host, args, cwd, recipe, promptLength }`。人間タスクなら `null`。
- `before` / `after` の `goal` はタスク自身の `goal` の書かれたままの値（無ければ `null`。プロジェクトから受け継ぐゴールは入らない）。`--goal` / `--no-goal` を付けた時だけ、`goal`（`--goal` のゴールの `{ path, name }`、`--no-goal` なら `null`）と `warnings`（`[{ code, path, message }]`）が足されます。`target_date` を書いた時は、`--goal` が無くても `warnings` が付きます（`--goal` の警告があれば、その後ろに足します）。

**AI タスクの設定を直す：** プラグインの「AI タスクの設定を編集」「タスクの種類を変更」と同じ規則で、AI のキーの行とプロンプトのマーカーの間だけを書き換えます。tco は書くだけで、AI は起動しません。

```bash
# 人間タスクを AI タスクにする（ai_task: true と ai_task_host。本文に Prompt 節が無ければ最後に足す）
tco edit tc-task-abc12345 --ai --host codex --prompt "受信箱を要約して"

# AI タスクの設定を直す（AI タスクでなければ exit 1）
tco edit tc-task-abc12345 --args '--model "o 3"' --cwd repo
tco edit tc-task-abc12345 --prompt-file prompt.md
tco edit tc-task-abc12345 --args '' --cwd ''   # 外す

# 人間タスクに戻す（本文の Prompt 節・予定時刻・ルーチン・レシピは残る）
tco edit tc-task-abc12345 --no-ai
```

- `--host <claude|codex|cursor|antigravity>`・`--args <text>`（シェル風の 1 本。`''` で外す。空白だけは exit 1）・`--cwd <path>`（`''` で外す。空白だけは exit 1）・`--prompt <text>`（`''` で空にする）・`--prompt-file <path|->`（ファイルの最後の改行 1 つは含めない。空のファイルは exit 1）は、そのキーの行かマーカーの間だけを書き換えます。人間タスクには `--ai` と一緒の時だけ使えます。
- `--prompt` は、マーカーが無く `## Prompt` 見出しだけのノートなら見出しのすぐ下にマーカー付きで入れ、前からの文はその下に残します（プラグインと同じ）。マーカーが片方だけ・順が逆、終了マーカーが 2 つ以上ある（`--body` で Prompt 節を書き直してください）、マーカーが `## Prompt` 節の外にあってプラグインが読めない、プロンプトにマーカーと同じ行がある、はどれも exit 1 で何も書きません。`--prompt-file` の中身が空白と改行だけでも exit 1（空にするのは `--prompt ''`）。
- `--ai` はすでに AI タスクなら何もしません。`--no-ai` は `ai_task`・`ai_task_host`・`ai_task_args`・`ai_task_cwd`・`obsidian_sync` だけを外し、すでに人間タスクなら何もしません。
- `--ai` と `--no-ai` の両方、`--no-ai` と AI のオプションの両方は exit 1。計測中のタスクの種類を変える（`--ai` / `--no-ai`）のも exit 1（プラグインも実行中は種類を変えません）。
- プラグインは人間→AI の変更の時、その日の自動実行を飛ばします（その印は Obsidian の端末ごとの保存場所にあり、tco は付けられません）。そのため `--ai` で AI にしたノートに予定時刻があり、今日の盤面に出ている時は、出力に `warning` が付きます。時刻が過ぎていれば「Obsidian が開いて Pro が有効なら 60 秒以内に AI の実行が始まりうる」、まだなら「その時刻に始まる」と、避け方（`--no-time` で時刻を消すか `--time HH:mm` で動かす）です。`--ai --no-time` のように一緒に渡せば起きません。

---

### `tco move` - タスク移動

タスクを別の日付やスロットに移動します。

```bash
# タスクを明日に移動
tco move tc-task-abc12345 --date 2026-03-01

# タスクのスロットを変更
tco move tc-task-abc12345 --slot "12:00-16:00"

# 日付とスロットを同時に変更
tco move tc-task-abc12345 --date 2026-03-01 --slot "8:00-12:00"

# ソース日付を指定して移動（デフォルトは今日）
tco move tc-task-abc12345 --date 2026-03-01 --from 2026-02-27
```

- `tco move running --date` は、計測中のタスクを別の日へ動かさず、`conflict` で exit 1 です。成功と返るのは、行き先が元の日（`--from`、無ければ今日）と同じで、タスク自身がその日に計測中の時だけです。日は変わらず、`--slot` があれば時間帯だけが動きます。断る形は、下のとおりです。
  - 開始が途中で切れ、1 回限りのタスクや停止中のルーチンの予定が計測と別の日に残っている時は、`--date` に計測の日を指定しても `conflict` で止まります。予定を計測の日にそろえるには、`running` をエラーに出る `taskId` に替え、`--from <予定の残っている日>` を付けます。`running` のままでは、その日に計測を探すためです。
- `running` が指す計測が複製の物だけの時は、`--date` でも `--slot` でも、何も書かずに `conflict` で exit 1 です（LEV-708。前は、計測していないタスク自身の行を動かして成功と返りました）。`--from` を付ければその日の計測、付けなければ全部の日の計測で決めます。エラーの文のとおりに `tco stop` を打つと、続けて、エラーに出る `taskId` と `--from <date>` でタスク自身の行を動かせます。`<date>` には、タスク自身の行が `tco list` に出る日を入れます（複製の計測の日とは限りません）。複製の行を別の日や時間帯へ動かすコマンドはありません。
- タスク自身の計測が今日の物でない時に `--from` を付けず、`--date` に計測の日を渡した時も、何も書かずに `conflict` で exit 1 です（`--slot` を付けた時も、複製が今日計測中の時も。LEV-708。前は、計測していない今日の行をその日へ動かして成功と返りました）。計測の行は、もうその日にあります。今日の一覧にタスク自身の行（複製でない行）がある時だけ、エラーに出る `taskId` と `--from <今日>` で、その行を動かせます。無い時に打っても、今日の行は動かないのに成功と返り、`--slot` があると計測の日の行の時間帯が変わります。計測は止めなくて構いません。
- 計測中の行は、別の日へ動かしません。`--dry-run` でも、何も書かずに `code: "conflict"` で exit 1 です（LEV-750。前は成功と返り、計測だけが元の日に残っていました）。先に `tco stop`（記録を残す）か `tco reset`（計測を取り消す）を打ちます。打ち方はエラーの文に出ます（`<instanceId>` の所には、文の終わりの `instanceId:` の後ろを引用符で囲んで入れます）。その後で、同じ `tco move` を打てます。
  - `running` で指していた時は、止めた後は `running` では指せないので、エラーの文に出る `taskId` と `--from <計測の日>` で打ちます。
  - 見るのは、複製でない計測です。1 回限りのタスク、停止中のルーチン（`routine_enabled: false`）と、`--from` を付けない `running` は、どの日の計測でも断ります。有効なルーチンを `taskId` か `title:` で指した時は、動かす日（`--from`、無ければ今日）の計測だけを見ます。
  - 行き先の日で計測中の時は、日だけなら移動できます。計測とタスクが同じ日にそろうためです（途中で切れた開始の直し方。[`tco start`](#tco-start---タスクを開始)）。
- 行き先の日でそのタスクを消していた時（`tco delete` でも、TaskChute の画面でも）は、その印を戻すので、行き先の一覧に出ます。1 回限りのタスクが、ルーチンだった時に付いた隠す印で画面に出ない時も、同じに戻します。複製だけを消した印は戻しません（LEV-752。前は、画面で消した複製の行が、行き先の画面に出直すことがありました）。
- ルーチンは、元の日を隠す印を 1 つ付けます。同じ印がもう効いていれば足しません（LEV-752。前は動かすたびに増えました）。動かしたタスクを元の日に戻すのは、`tco restore` ではなく、`tco move <taskId> --from <行き先> --date <元の日>` です。
- `--slot` は、タスク自身の行（複製でない行）を、その日の別の時間帯へ動かします。
  - 別のタスクの計測がその行に出る時、同じ `taskId` のノートが複数あって計測を区別できない時、日も変えようとして行き先の計測が一覧に出ていない時は、何も書かずに `conflict` で止まります。
  - 計測中の行も動きます。変わるのは時間帯だけで、計測の時間は続きます。止めた後の記録も、動かした先の時間帯に付きます（LEV-751。前は成功と返り、行は動きませんでした）。前の日から続く計測は、`running` で指すか、`--from <計測の日>` を付けます。付けずに `taskId` で指すと、今日に行が無ければ `conflict` で exit 1 で、付ける日を案内します。`running` は、タスク自身の計測がある日の行を動かします（今日と前の日の両方で計測中なら、今日の行）。複製も計測中の時は、タスク自身の行です。
  - 終えた行は動かしません。何も書かずに `conflict` で exit 1 です。未着手の複製が横にあっても同じです。TaskChute の画面でも、終えた行は動かせません。
  - `--date` と一緒に渡した時は、行き先の日の行で決めます。どちらかを断る時は、日も時間帯も書きません。計測の記録を書き換えられずに止まった時も、日は元のままです。最後に日の状態へ時間帯を書く所だけが失敗した時は、日も計測も動いた後に失敗と返ります。計測を終えていれば打ち直しません。計測が続いていれば同じコマンドを打ち直します。
- 計測の記録（`running-task.json`）が空か、途中で切れている時、`--date` は `io_error` で止まり、何も書きません。`--slot` は、記録か実行ログが読めない時に同じに止まります。
- 複製（`tco duplicate`）は、まだ動いていない物だけが一緒に移ります。計測中の複製と終えた複製は、計測と記録がある元の日に残ります（LEV-721。前は一緒に移り、移動先に未実行で出ていました）。計測中の複製は `tco stop <taskId> --date <元の日> --instance <instanceId>` で止め、記録は元の日に付きます。TaskChute の画面で元の行を動かした時は、動いていない複製も元の日に残ります。
- 複製のあるタスクで、動かす日の実行ログか `running-task.json` が読めない時は、どの複製が動いたか分からないので、`--dry-run` でも、何も書かずに `io_error` で exit 1 です。次の手は[実行ログを読めない時](#実行ログを読めない時)にあります。`running-task.json` の時は、少し待って `tco today` で見てから打ち直します。

---

### `tco delete` - タスク削除

タスクを削除します。デフォルトでは一時削除（復元可能）です。

```bash
# 一時削除（DayStateに記録、復元可能）
tco delete tc-task-abc12345

# 完全削除（.trash/ に移動）
tco delete tc-task-abc12345 --permanent

# 日付を指定して削除
tco delete tc-task-abc12345 --date 2026-02-28
```

- 一時削除は、その日にあるタスク自身の行（未着手も、終えた物も）を、tco の一覧からも TaskChute の画面からも外します。ノートと実行の記録は残り、[`tco restore`](#tco-restore---一時削除を戻す) で同じ行に戻ります。`tco duplicate` などで作った複製の行は、そのまま残ります。
- TaskChute の画面で 1 回限りのタスクの行を消すと、ふつうはノートもごみ箱へ移りますが、`--permanent` の無い `tco delete` ではノートが残ります（ルーチンと複製は、画面で消してもノートが残ります）。
- 消したタスクを TaskChute の画面で消した日へ戻しても、画面には出ません。戻すには `tco restore` を打ちます。
- 消したタスクと同じ名前で、同じ日に `tco add` すると、ファイル名に ` (1)` などが付きます（[`tco add`](#tco-add---タスク追加)）。新しいタスクは tco の一覧にも画面にも出て、消したタスクの行は出直しません。
- 一時削除したタスクの場所に、今は別のタスクのノートがあり、それを `tco move` でその日へ動かすと、tco の一覧にも画面にも出ます（消したのがルーチンだった時も。LEV-752）。ただし、画面の ▶ で始めて終えてから消したタスクの場所の時は、`tco list` には出ますが、画面には出ません。
- 計測中の行は消しません。`--dry-run` でも、何も書かずに `code: "conflict"` で exit 1 です。先に `tco stop`（記録を残す）か `tco reset`（計測を取り消す）を打ちます。打ち方はエラーの文に出ます（`<instanceId>` の所には、文の終わりの `instanceId:` の後ろを引用符で囲んで入れます）。
  - `taskId` か `title:` で指した一時削除で見るのは、その日の、複製でない計測だけです。複製だけが計測中の時は、元の行を消し、複製の計測は続きます。
  - `tco delete running` は、いつも断ります。計測中の行は消さず、計測中なのが複製だけの時に消えるのは、計測していないタスク自身の行だからです（LEV-708。前は、複製だけの時に、その行を消して成功と返りました）。`--date` を付けない時は、ほかの日の計測（夜中をまたいだ、前の日からの計測など）でも断ります。止めた後は `running` では指せないので、エラーの文に出る `taskId` と `--date <計測の日>` で打ちます。計測中なのが複製だけの時は、文は日を決めずに `--date <date>` と出すので、タスク自身の行が `tco list` に出る日を入れます。
  - 実行の記録がもう保存されている計測では、`tco stop` だけを案内します。`tco reset` は、保存した記録も外すためです。
  - 別のタスクの、その日の終えた記録か計測が、同じ `instanceId` の時は、打つコマンドを案内しません。どちらかを止めると、もう片方の記録を書き換えるためです。先に両方の時刻とコメントを控え、その後で Obsidian で片付けます。終えた記録の時刻と感想は `tco log <日付>`、計測中に付けたコメントは `tco list <日付> --json` の `comments`、動いている計測の始めた時刻は `tco today` に出ます（`tco move`・`tco reset` の同じ案内も同じ。LEV-745）。
  - 計測の日の実行ログが、あるのに読めない・壊れている時は、`tco stop` を打ってよいか分からないので、案内を出さずに `io_error` で止まります（`tco move --date` も同じ。[実行ログを読めない時](#実行ログを読めない時)）。
  - `--permanent` はノートを動かすので、別の日の計測と複製の計測も見ます。
  - 計測の記録（`running-task.json`）が空か、途中で切れている時は、`io_error` で止まり、ノートも動かしません。
- 1 回限りのタスクで、消しても TaskChute の画面に残ってしまう実行がその日にある時は、一時削除をせずに exit 1 です。`instanceId` の無い古い記録（`conflict`）と、どのタスクの物か決められない記録（`ambiguous`）です。TaskChute の画面で消しますが、画面ではノートもごみ箱へ移ります。どのタスクの物か決められない記録は、別のタスクの下に出ている事もあるので、消す前に見ます。実行の記録が読めない時も、残る実行があるか分からないので、`io_error` で止まります。
- 1 回限りのタスクで、今このノートがある場所に前にあった別のタスクを、その日に画面の ▶ で始めて終え、TaskChute の画面を開いたまま名前を変えていた時も、`conflict` で exit 1 です。2 つの行の ID が同じで、消すと別のタスクの終えた行も画面から消えるためです。`--permanent` なら、このタスクだけを消せます（ノートはごみ箱へ移り、どの日からも消えます）。
- ルーチンは、この 2 つの実行があっても、ふつうは消せます。ノートの名前を変えたルーチンで、前の名前のままの記録がこのどちらかの時だけは、同じく断ります。
- ほかの月の状態ファイル（`YYYY-MM-state.json`）が読めないか、そのフォルダの一覧を取れず、その日の実行が複製の物か見分けられない時も、`io_error` で止まります。そのファイルを直すか、同期が終わるのを待ってから、打ち直します。前の日の一覧から ▶ で始めた実行のように、ID の形だけでタスク自身の物と分かる時は、止まらずに消します（LEV-746）。

---

### `tco routinize` - ルーチン化

単発タスクをルーチン（繰り返しタスク）に変換します。

```bash
# 毎日繰り返し
tco routinize tc-task-abc12345 --type daily

# 2日おきに繰り返し（開始日が必要）
tco routinize tc-task-abc12345 --type daily --interval 2 --start 2026-03-01

# 毎週月曜日に繰り返し
tco routinize tc-task-abc12345 --type weekly --weekday 1

# 毎月第2火曜日に繰り返し
tco routinize tc-task-abc12345 --type monthly --week 2 --weekday 2

# 毎月15日に繰り返し
tco routinize tc-task-abc12345 --type monthly_date --monthday 15

# 毎月末日に繰り返し
tco routinize tc-task-abc12345 --type monthly_date --monthday last

# 終了日を指定
tco routinize tc-task-abc12345 --type daily --end 2026-12-31
```

**前の決まりが残るノート：** `tco routinize` は、前の決まりの項目を全部消してから、新しい決まりを書きます。プラグインの古い項目（`monthly_week`・`monthly_weekday`・`monthly_weeks`・`monthly_weekdays`）も消します。前の版の tco では `monthly_weeks`・`monthly_weekdays` が残り、`--type monthly` で頼んだ日でなく古い決まりの日に出ることがありました。その時は、同じコマンドを打ち直すと直ります。ノートにまだ先の予定日も残っている時は、下の「前の版の `tco routinize` で予定日が残ったルーチン」のとおりに `--start` を付けます（省くと、予定日より前の日にも出始めます）。

**予定日のあるタスク：** `tco routinize` は、ノートの予定日（`target_date`）を必ず消します。残すと、決まりに合わなくてもその日に出るためです。

| `--start` を省いて打つノート | 開始日（`routine_start`） | 終了日（`routine_end`） |
|------|------|------|
| まだルーチンでない | 予定日になる（予定日より前には出ない）。前に外した時の開始日が残っていて、それが予定日より後なら、その日のまま | `--end` の日。省くと、前に外した時に残った終了日を消す（`--start` を付けた時も同じ） |
| もうルーチン | 変えない（無ければ、無いまま） | `--end` の日。省くと変えない |

- 予定日を消して出る日が変わる時は、`warnings`（人向けは `Warning:` の行）で伝えます。もう過ぎた予定日では、表の初めの 2 つは出ません。

| `code` | 出る時 | 直し方 |
|------|------|------|
| `planned-day-not-due` | 消した予定日が新しい決まりに合わず、その日には「やる物」として出なくなる（済ませた記録は残る）。`tco move` で動かした 1 回分も同じで、動かす前の日にも戻らない | その日にもやるなら、別のタスクとして足す |
| `earlier-days-due` | もうルーチンのノートで、今日から予定日の前の日までに、決まりに合う日がある（開始日があっても無くても。開始日と予定日が同じ物は、動かした物と見ず、伝えない）。動かした先（または予定日）が消えて元の決まりに戻るので、その日にも出る。隠してある日（`tco move` が隠した、動かす前の日も）には出ない | 直す物は無い。その日に出るかは `tco list <日付>` で見る |
| `no-due-day` | 開始日から終了日までに決まりに合う日が無く、どの日にも出ない。調べるのは開始日から 1 年ほどで、その先に終了日があり、見つからなければ何も伝えない | 文に出る「決まりに合う次の日」（終了日より後で、今日以後。1 年ほどの内に無ければ出ない）を `--end` にして打ち直す。その日を隠してあれば（`tco move` が隠した、動かす前の日も）出ないので、もっと後の日にする |

- まだルーチンでないタスクで、`--end` が、開始日にする予定日より前の時は、何も書かずに `invalid_argument` で exit 1 です。`--end` を予定日以後にするか、`--start` を付けて打ち直します。
- 前の版の `tco routinize` で予定日が残ったルーチン（決まりに合わない元の予定日にも出る物）は、同じコマンドに `--start <元の予定日>` を付けて打ち直すと直ります。`--start` を省いても直りますが、元の予定日がまだ先なら、その前の日にも出始めます。終了日が元の予定日より前の物では、`--start` を付けると、どの日にも出なくなるか、`--end` も付けていれば断られるので、省きます。

**ルーチンタイプ一覧：**

| タイプ | 説明 | 必須オプション |
|-------|------|---------------|
| `daily` | 毎日（または N日おき） | `--start`（interval > 1 の場合） |
| `weekly` | 毎週の特定曜日 | `--weekday` |
| `monthly` | 毎月の第N週・曜日 | `--week`, `--weekday` |
| `monthly_date` | 毎月の特定日 | `--monthday` |

**曜日の指定（`--weekday`）：**

| 値 | 曜日 |
|----|------|
| 0 | 日曜日 |
| 1 | 月曜日 |
| 2 | 火曜日 |
| 3 | 水曜日 |
| 4 | 木曜日 |
| 5 | 金曜日 |
| 6 | 土曜日 |

---

### `tco remind` - リマインダー設定

タスクにリマインダーを設定・解除します。ルーチンでは、その日だけでなく全部の日が変わります。

```bash
# リマインダーを設定（9:00に通知）
tco remind tc-task-abc12345 --time 09:00

# リマインダーを解除
tco remind tc-task-abc12345 --clear
```

Linux と Windows で、予定日の無いタスクを元の日に保つために `target_date` を書いた時は、`warnings` が付きます（「[`tco list`](#tco-list---タスク一覧)」の節）。

---

### `tco start` - タスクを開始

タスクのタイマーを始めます。Obsidian の TaskChute ビューを開いていれば、0.5 秒ほどで実行中として表示されます。

```bash
# 今日のタスクを開始
tco start tc-task-abc12345

# 過去の日に残っているタスクを開始（プラグインと同じく、今日に移してから開始）
tco start tc-task-abc12345 --date 2026-02-26

# tco duplicate で足した複製を開始
tco start tc-task-abc12345 --instance tc-task-abc12345_2026-02-27_dup-mm2ran40-e4235ae2
```

- 実行中のタイマーは今の時刻の時間帯（slot）に入ります。
- もう実行中なら（日付をまたいで動いているタイマーも含む）何も足さず、`alreadyRunning: true` で成功します。同じタスクを 2 つの tco がほぼ同時に始めた時は、ふだんは後の方がこの答えか `conflict` になります（下の「順番にならない時」は、両方が「始めた」と返ることがあります）。
- 1 台の機械の中の `tco start`・`tco stop`・`tco reset`・計測中の行への `tco move --slot` は、ふだんは、`TaskChute/Log` の隠しファイル `.tco-timers.lock` で、タイマーのファイルを 1 つずつ順番に書きます。ふつうは数ミリ秒で消えます（同期している Vault では、この隠しファイルが一瞬できます）。止まった tco が残した物や、同期で別の機械から届いた物は、tco が見分けて消します（最初の 1 回だけ 2 秒ほど待つことがあります）。消せない時も、コマンドは止まりません。
- 順番にならない時もあります。このロックを取れなかった時、書いている tco が遅く、待っている tco が 2 秒でロックを外した時、2 台の機械で同時に打った時、Obsidian・同期ソフトが同じ瞬間にタイマーのファイルを書いた時です。この時は、成功と返っても、始めたタイマーが残らないことや、止めたタイマーが戻ることがあります。`alreadyRunning: true` の答えでも、そのタイマーを足した過去の日からの開始が、この後でノートを書けずに失敗すると、タイマーは取り消されて残りません。`tco list <今日>` で確かめ、`running` でも `done` でもなければ始め直します（ノートが過去の日のままなら、`--date <その日>` を付けます）。
- `TaskChute/Log/running-task.json` がほかの書き込みで変わり続けて足せなかった時は、何も書かずに `conflict` です。そのまま打ち直せます。
- `running-task.json` が空か、途中で切れている時（`error` に `running-task.json is empty` か `Failed to parse …running-task.json`）は、0.3 秒待って 1 回だけ読み直し、それでも読めなければ、`io_error` で exit 1 です。計測が動いているかをもとに書くか、出すコマンドは、どれも同じに止まります（`start`・`stop`・`reset`・`delete`・`move`・`review`・実行中の `comment`・`duplicate`・`ai schedule`・`edit --ai`・`list`・`today`・`show` と、`running` か `title:` で指した時）。`must contain a JSON array` が出た時も止まります。ファイルを消しません。ほかの書き手の書きかけを読んだだけのことがあり、消すと、実行中のタイマーが全部無くなります。少し待って、`tco today --json` で読めるかを見ます（exit 1 を返す間は、読めていないものとして扱います）。
  - コマンドの途中でファイルが無くなった時（同期が消して作り直す間など）も、0.3 秒待って 1 回だけ読み直します。戻っていればそれを使い、まだ無ければ、実行中のタイマーは無いものとします。
  - 空のまま残っている時は、Obsidian で TaskChute のタスクを 1 つ開始すると、プラグインがファイルを書き直します。
  - 途中で切れたまま残っている時は、先にファイルの中身を見て、動いていた計測を書き留めます。Obsidian で TaskChute のタスクを 1 つ開始するとファイルは書き直されますが、切れたファイルに見えているほかの日のタイマーは無くなります。
  - どちらも、前に動いていた計測が全部戻るとは限りません。プラグインが書き戻すのは、開いている日の画面で実行中の物だけです。ほかの日の物と、ファイルが読めない間に画面を読み直した時の物は、戻らないことがあります。書き直した後は `tco today --json` の `runningTasks` を見て、動いていたはずの計測が抜けていないかを、計測していた本人に確かめます。`runningTasks` に無いことだけで、止めたとは決めません。
  - `stop`・`reset` は、実行の記録を書いた後や外した後で、このエラーになることがあります。その時は `error` に `so tco took no timer out of it` と出ます。打ち直さずに、`kept changing` の `conflict` の時と同じに確かめます（下の `tco stop`）。
- `startTime` は `stop`・`list` と同じ現地時刻の `HH:mm:ss` です（日付は `date`）。
- 開始する日の実行ログが、あるのに読めない・壊れている時は、何も書かずに `io_error` で exit 1 です（過去の日からの開始では、今日の実行ログも見ます）。もう終えた実行かを確かめられず、始めて止めると、その記録を上書きするためです。次の手は[実行ログを読めない時](#実行ログを読めない時)にあります。もう実行中のタスクには、`taskId` か `running` で指せば、実行ログを読めなくても `alreadyRunning: true` を返します（`title:` は、どのタスクかを確かめられないので `io_error` です）。前の日から動いている複製は、`--instance` と一緒に `--date <その日>` を付けた時です（付けないと `io_error`。実行ログを読める時も、付けないと `not_found` です）。`taskId` の無いタイマー（古いプラグインの形）は、読めない間は `io_error` です。
- 未来の日は開始できません（exit 1）。同じ日に終えたタスクをもう一度開始すると exit 1 で、`tco duplicate <taskId>` と `tco start <taskId> --instance <複製の instanceId>` の 2 行を案内します。終えた後でノートの名前や場所を変えると、一覧に未実行としても出ることがありますが、今日の一覧から始める時は、tco で計測した記録がその日にあれば同じに断ります（始めると、前の記録を上書きするためです。記録がその過去の日にだけある時に `--date` でそこから始めると、今日の記録になるので始まり、前の記録も残ります。今日の記録もあれば断ります。その記録が複製の物だけなら、断らずに始まることがあります）。記録が Obsidian で計測した物だけなら、その未実行のタスクが始まり、記録は 2 件とも残ります。終えた実行が、このタスクの物か同じ名前の別のタスクの物か決められない時は、`ambiguous` で同じ 2 行（過去の日から始める時は、先に打つ `tco move` も）を案内します（[終えた実行が、どのタスクの物か決められない時](#終えた実行がどのタスクの物か決められない時)）。
- `--instance` を付けなければ、タスクそのもの（複製でない方）を開始します。複製を開始するときは、`tco duplicate` が出した `instanceId` を `--instance` に渡します。複製はその日のうちだけ開始できます（過去の日の複製は exit 1）。
- 過去の日から開始する時は、タイマーを先に保存し、保存できた時だけノートを今日へ動かします（`target_date` を今日にします）。予定日の無いタスク・予定日のあるタスク・ルーチンのどれも同じです。
  - タイマーを保存できなかった時（`TaskChute/Log/running-task.json` に書けないなど）は exit 1 です。ノートには触れないので、一覧も目印の照合の答えも、開始の前と同じです。
  - 今日そのタスクを消していた時（`tco delete` でも、TaskChute の画面でも）は、`tco move` と同じく、その印を戻してから始めるので、今日の一覧に `running` で出ます（LEV-752。前は成功と返り、計測は動いているのに、今日のどの一覧にも出ませんでした）。印を戻すのはタイマーを保存した後です。複製だけを消した印は戻しません。今日の分を画面の ▶ で終えてから `tco delete` で消していた時は、その終えた行も一覧に出直します（`tco move` と同じ。終えた記録が見えないままにしないため）。
  - 印を戻せなかった時（今月の状態のファイルに書けないなど）は、足したタイマーを取り消して exit 1 です。ノートには触れません。
  - ノートを書けなかった時は、足したタイマーを取り消し、戻した印も元に戻して exit 1 です。ほかのタイマーや、その間に始め直されたタイマーは残します。印を元に戻せなかった時は、エラーに「tco could not put back the marks that kept … off <今日>」と出ます。計測は残っていません。`tco list <今日>` に消したはずのタスクが出ていて、要らなければ、`tco delete <taskId> --date <今日>` でもう一度消します。
  - 足したタイマーがもう無く、同じタスクの別のタイマーがある時は、エラーに「a timer of … that this start did not add is there」と出ます。tco はそのタイマーに触れません。別の開始の正しいタイマーのことも、途中で止まった開始が残した物のこともあるので、`tco list <今日>` で確かめます。
  - タイマーを取り消せたか確かめられない時は `io_error` で、エラーに元の原因と、確かめられなかった理由、「A timer of … may still be running」、タスクとノートのパスが出ます。消した印をもう戻していれば、残ったタイマーが見えるように、そのままにします。印を戻せずに止まった時は、今日消していたタスクのタイマーは `tco list <今日>` に出ません（下の強制終了の時と同じ手順で直します）。`tco list <今日>` で `running` でも、すぐに `tco reset` を打ちません。別の開始の正しいタイマーのことがあります。要らない計測だと確かめられた時（ほかに始めた物が無いなど）だけ、`tco reset <taskId> --date <今日>` で取り消します（「今日」は、エラーに出る日付。取り消した計測の時間は、記録に残りません）。
- 過去の日のタスクを選んでからタイマーを保存するまでの間に、ほかの誰か（別の tco・Obsidian・同期）の変更で、その日のそのタスクでなくなっていた時は、何も書かずに `conflict` で止まります。AI タスクになっていた時は、下の AI タスクの断り方です。まだその日のタスクなら、変わった後の内容のまま始めます。タイマーを保存した後でノートが変わっていた時は、相手の内容を残し、足したタイマーを取り消して `conflict` です。ノートの変更が原因の時は、どちらも [`reason: "note_changed"`](#ノートが途中で変わった時reason-note_changed) が付きます。どちらも `tco list <その日>` で確かめてから打ち直します。ノートを読み直せなかった時は、何も書かずに `io_error` です。
- 過去の日からの開始が、タイマーの保存とノートの書き込みの間で強制終了されると（`kill -9`・電源断など）、タイマーだけが残り、ノートは元の日のままです。`tco list <元の日>` にタスクが残り、`tco list <今日>` では `running` です（今日そのタスクを消していて、印を戻す前に切れた時は、今日の一覧には出ません。下の「計測を続ける」を打つと、印も戻って出ます）。もう一度 `tco start` を打っても `alreadyRunning: true` が返るだけで、二重には計測しません（ノートも動かしません）。同じ形は、途中で切れていなくても、ルーチンの前の日の分が残っている時や、わざと元の日へ戻したタスクでも出ます。途中で切れた物なら、次のどちらかで直します。
  - 計測を続ける：`tco move <taskId> --from <元の日> --date <今日>`。先に `tco stop` で止めた後でも、同じコマンドで元の日から外せます。`--from <元の日>` は省きません。省くと打った日からの移動になり、元の日の行が残ります。予定日が別の 1 回限りのタスクを今日から今日へ動かそうとすると、`conflict` で元の日を案内します。
  - 始める前に戻す：`tco reset <taskId>`（今までの計測の時間は、記録に残りません）。その後で、同じ `tco start <taskId> --date <元の日>` を打てます。今日そのタスクを消していて、`reset` が `conflict` で断られた時は、先に `tco restore <taskId>` を打ってから `reset` します。今日の一覧に要らなければ、`tco delete <taskId>` でもう一度消します。
  - 日付が変わってから直す時の「今日」は、開始した日（`alreadyRunning` の答えの `date`）です。`tco stop`・`tco reset`・`tco restore`・`tco delete` には `--date <開始した日>` を付けます。
- タイマーとノートを書いた後で、今月の状態のファイル（`TaskChute/Log/<YYYY-MM>-state.json`）だけを書けなかった時も exit 1 ですが、タイマーは動いていて、過去の日のタスクは今日へ動いています。

**AI タスクの注意**：frontmatter が `ai_task: true` のノート（TaskChute Pro の AI タスク）は、既定では開始しません。何も書かずに exit 1 で、`--json` なら `reason: "ai-task"` と `isAiTask: true` が付きます。計測だけ始めると、プラグインがその行を idle に戻し、その日の AI の自動実行も止まるためです。AI を動かすのは Obsidian の ▶ か、`tco ai schedule` の予約です。計測だけでよければ `--timer-only` を付けます。

```bash
# AI タスクの計測だけを始める（AI は動かない。出力に timerOnly: true と warning が付く）
tco start tc-task-abc12345 --timer-only
```

**JSON出力例：**

```json
{
  "success": true,
  "action": "start",
  "taskId": "tc-task-abc12345",
  "title": "朝のメールチェック",
  "instanceId": "tc-task-abc12345::2026-02-27",
  "date": "2026-02-27",
  "startTime": "10:02:10",
  "slotKey": "8:00-12:00",
  "alreadyRunning": false
}
```

---

### `tco stop` - タスクを終了

実行中のタスクを止めて、実績時間を実行ログに残します。

```bash
# 今日のタイマーを止める
tco stop tc-task-abc12345

# 日付を指定（日付をまたいで動いているタイマーは、開始した日を指定）
tco stop tc-task-abc12345 --date 2026-02-26

# 止めると同時に実行後コメントと集中度・元気度（0〜5）を残す
tco stop tc-task-abc12345 --comment "思ったより早く終わった" --focus 4 --energy 3
```

- 実行中でなければ exit 1（`not running`）。別の日に動いているなら、その日付をエラーに出します。
- エラーに `so tco took no timer out of it` とあれば、タイマーを外せておらず、まだ動いているかもしれません。`running-task.json kept changing` の `conflict`（途中でノートの名前やタイマーの日付が変わった時も出ます）と、ファイルが空か途中で切れていた時の `io_error` で出ます。実行の記録とコメントは、もう保存されています。すぐに打ち直しません（打ち直すと、記録の終了時刻が、打ち直した時刻に変わります）。この後で `tco reset` を打つと、保存した記録とコメントも実行ログから外れることがあります（その記録の日の `reset` の時）。
  - ほかの書き手（別の tco・Obsidian・同期）が終わってから、次の 3 つを見ます。
    - `tco today --json`：`runningTasks` に、全部の日のタイマーが出ます。対象の `taskId`・`instanceId`・`startTime`（UTC。現地時刻に直して見ます）の物があれば、まだ動いています。ファイルが空か途中で切れている間は、`runningTasks` を出さずに exit 1 です。まだ何も分からないので、読めるようになってから見ます（[空か、途中で切れている時](#tco-start---タスクを開始)）。
    - `tco list <日付>`：タイマーが残っていれば、その `date` の日を見ます（途中で変わっていることがあります）。その日に非表示・削除済みのタスクなどは出ないので、ここに無くても、止まったとは言えません。
    - `tco log <日付>`：`tco stop` の記録は、タイマーの日付ではなく、開始した日（現地時刻）に入ります。
  - 同じ計測が残っていることを確認したら、同じ `--instance` とコメントを指定して止め直せます。転記済みの印が残っていれば、同じプロジェクトに同じコメントをもう一度書きません。転記前に失敗していた場合は、止め直した時に書き写します。別の計測では同じ文でも書き写します。
  - エラーに `Do not run the same command again` とある時は、前の `tco stop` がノートに書き写したかを、tco が決められません（元の理由は、`Cannot tell whether the previous stop copied the comment`・`Unrecognized stop record`・`The stop record at … changed`・`Expected a regular file at …` などです）。この文が無ければ、`Expected a regular file at …` でも、エラーに出た `tco stop …` を打ちます（先にノートへ手で足しません）。この文がある時も、記録とコメントは保存済みで、タイマーは残っています。同じコマンドを打っても、ふつうはまた止まります。`.tco-stop-…` のファイルを消して打ち直すと、ノートのコメントが 2 件になることがあります。tco で止めるなら、次の順にします。
    1. `tco log <計測を始めた日> --json` で、同じコメントの実行を数えます（このタスクと複製のほか、同じプロジェクトの同じ題のタスクも。ノートは題でまとまるためです。今回の分も入っています）。ノートのその日・その題（題を変えた日は、前の題も）の下がそれより少なければ、1 件だけ手で足します。わざと消したかもしれないなど、決められなければ足しません。終わりに、ノートの件数を控えます。形は tco と同じ（`✓` の付いた行）で、見出し（`## ログ` か `## Log`）・日付（計測を始めた日）・タスクの行がもうあれば、その下に足します。

       ```markdown
       ## ログ

       - [[2026-02-26]]
           - タスクの名前
               - ✓ コメントの 1 行目
                   - コメントの 2 行目
       ```

    2. `--comment` を付けずに、同じ計測を `tco stop <taskId> --date <日付> --instance '<instanceId>'` で止めます（`<instanceId>` は `tco today --json` の `runningTasks` で見ます）。エラーに `The timer is stopped` と出ても、タイマーは止まっています。`running-task.json` に書けずに失敗した時は、原因を直してから、`--comment` を付けずに同じ物を打ちます（エラーの文が同じ `--comment` を付けるよう言っていても、この時は付けません）。
    3. すぐに `tco review <taskId> --date <計測を始めた日> --instance '<instanceId>' --comment … --focus … --energy …` で、前と同じ物を付け直します。付け直さないと、プラグインが月の記録を組み直す時に、記録からコメントが消えることがあります。
    4. もう一度ノートを見て、控えた件数より増えた分だけ外します（2 と 3 の間にプラグインが月の記録を組み直すと、3 が 1 件足すためです）。`tco log` とは比べません。

    先にノートへ足すのは、途中でやめても、コメントが実行の記録とノートの両方から消える時間を作らないためです。
  - エラーに `The timer is stopped` と出た場合は、一時記録の片付けに失敗しています。月次ファイルの更新にも失敗した場合は、両方のエラーが出ます。タイマーは解除済みなので止め直しません。
- 別の日に移した計測で、コメントの転記後にタイマーの解除だけが失敗した時は、開始時刻を変えて止め直すと `conflict` になることがあります。エラーには保存済みの開始時刻が出ません。月の記録が読めない時は、先に読めるようにします。`tco log <計測を始めた日> --json` で同じ `instanceId` の `startTime` を確認できますが、表示は秒までです。転記済みかどうかはミリ秒まで照合します。同じプロジェクトに同じコメントが重なるおそれがあるので、元の開始時刻を正確に確かめられない時は打ち直しません。同じ計測だと確認でき、開始時刻を正確に戻せた時だけ、`--date <移動先の日付>` を付けて止め直します。前回指定した `--instance`・`--comment`・`--focus`・`--energy` は同じ値にします。
- `--instance <instanceId>` でその実行のタイマーを止めます。付けなければタスクそのもののタイマー（複製でない方）で、複製だけが動いているときは exit 1 でその `instanceId` を案内します。状態ファイル（`YYYY-MM-state.json`）を読めず、動いているタイマーが本人か複製か見分けられない時は、`tco` で始めた `<taskId>::<date>` のタイマーや `instanceId` の無い古い記録を除き、止めずに `io_error` で候補の表示名・`instanceId`・開始時刻を出します（`--instance` と `tco stop running` は状態ファイルが読めなくても止まり、状態ファイルは変更しません。[日の状態ファイルを読めない・形が違う時](#日の状態ファイルを読めない形が違う時)）。
- 日付をまたいだ実行も、開始から終了までの時間で数えます。
- `--comment`・`--focus`・`--energy` は `tco review` と同じ物を、止める実行に一緒に書きます（実行ログの 1 行）。出力の `executionComment`・`focusLevel`・`energyLevel` は、付けなければ `null`。
- コメントを書き写す間にプロジェクトのノートが変わり続けて `reason: "note_changed"`（exit 1）で終わった時も、タイマーは止まり、実行の記録とコメントは保存済みです。打ち直しません。[ノートが途中で変わった時](#ノートが途中で変わった時reason-note_changed)を見ます。権限などほかの理由で書き写せなかった時は、タイマーを残して失敗します。
- `--comment` に空でない文字列を渡し、タスクにプロジェクト（`project_path` または `project`）がつながっているときは、プラグインと同じ形でそのプロジェクトノートの `## ログ` 節（見出しが無ければ末尾に作成）にも `        - ✓ <コメント>` を書き写します（複数行は 2 行目以降を 4 スペース下げた子箇条書き）。日付ブロックは実行開始日で降順です。リンク先のプロジェクトノートが見つからない、または旧指示ノート（`taskchute_kind: project-instructions`）のときはコマンドを失敗させず、`warnings`（人向けは `Warning:` の行）に `project-not-found` を出します。
- AI タスク（`ai_task: true`）でも計測はいつもどおり止めますが、AI の実行（ペインのターミナル）は止まりません。出力に `warning`（人向けは `Warning:` の 1 行）が付きます。止めるのは Obsidian の ■ かタブの × です。

**JSON出力例：**

```json
{
  "success": true,
  "action": "stop",
  "taskId": "tc-task-abc12345",
  "title": "朝のメールチェック",
  "instanceId": "tc-task-abc12345::2026-02-27",
  "date": "2026-02-27",
  "startTime": "10:02:10",
  "stopTime": "10:17:40",
  "durationSec": 930,
  "actualMinutes": 15,
  "executionComment": null,
  "focusLevel": null,
  "energyLevel": null
}
```

---

### `tco comment` - 実行中コメント・今日のコメント

実行中のタスクに、やりながらのメモを残します（プラグインの「実行中のタスクにコメントを残す」）。`--day` ならタスクではなくその日のコメント（プラグインの「今日のコメント」）です。

```bash
# 実行中のタスクにコメント
tco comment tc-task-abc12345 "返信 3 件目まで"

# 今日のコメント（送った時刻の日に残る）
tco comment --day "今日は午前に集中する"

# 日を指定（実行中コメントはタイマーが動いている日、--day は残す日）
tco comment --day "前日の振り返り" --date 2026-02-26
```

- 実行中でなければ exit 1（プラグインも実行中のタスクにしか付けられません）。複製の実行中タスクには `--instance <instanceId>` を付けます。その日に消した・隠した実行中タスクと、AI タスク（`ai_task: true`）も exit 1 です。
- 同じ `taskId` のノートが 2 枚以上あり、計測しているノートと別のノートとして書き写すことになる時は、`running` でも `taskId` でも、何も書かずに `conflict` で exit 1 です（LEV-708）。2 枚が同じプロジェクトの時も断ります（書き写す見出しが、計測していない方のタスク名になるため）。計測しているノートの名前が変わった時など、前の場所に無くてどれか決められない時も同じです。計測していたノートの場所に今は別のタスクのノートがあり、そのノートとして書き写すことになる時も、`taskId` のノートの枚数によらず断ります（エラーの文は `another task's note is there now`）。書き写しが無くても断る形が 2 つあります。その別のタスクのノートにだけプロジェクトがある時と、計測しているノートの `taskId` の行が無くなり、同じ `taskId` の、当たったノートとは別のノートにだけプロジェクトがある時です。
- ノートが 1 枚だけの時、計測しているノートに正しく当たる時、書き写しが無い時（計測しているノートにも、当たったノートにもプロジェクトが無い時。計測しているノートが前の場所に無い時は、同じ `taskId` のどのノートにも無い時）は、上の 2 つの形のほかは断りません。計測しているノートに権限が無くて読めない時は `io_error` です。直し方は[`running` が計測中のノートに当たらない時](#running-が計測中のノートに当たらない時)にあります。
- 一覧の行と計測が一意に対応し、次のどちらかに当てはまる時は、その計測にだけコメントを保存します。プロジェクトの指定があれば、書き写さずに `project-not-found` で知らせます。保存済みなので打ち直しません。
  - 計測に残る `taskId` がノートから消え、同じ ID のノートがほかに無い時。
  - 改名後、同じ `taskId` で読めるノートがその行の 1 枚だけで、その日の実行ログに同じ `instanceId` の記録が無く、書き写し先だけが確かめられない時。
- 同じ行に複数の計測が重なるなど、どの計測か決められない時は保存前に `conflict` で止まります。
- 改名後にタスクのノートを特定できず書き写しを見送った時は、`project-not-found` の `path` に改名前の場所が出ます。原因となった読めないフォルダやノートの場所までは、警告から分からないことがあります。
- 空のコメントは exit 1。前後の空白は取ります。`<taskId>` の後に引用符なしで続けた語は、空白でつないで 1 つのコメントにします（`--day` のコメントは引用符で囲みます）。`-` で始まるコメントは、`tco comment --json -- tc-task-abc12345 "-5分で終わりそう"` のように `--` の後に置きます（オプションは `--` より前に。PowerShell の `tco` では `'--'` と書きます）。
- 日次状態（`YYYY-MM-state.json`）のその日の `comments` に 1 件足します。ほかのコメントと、tco が知らないプラグインの項目もそのまま保ちます（書く直前にファイルを読み直します）。
- 実行中コメントでタスクにプロジェクト（`project_path` または `project`）がつながっているときは、プラグインと同じ形でそのプロジェクトノートの `## ログ` 節（見出しが無ければ末尾に作成）にも `        - HH:MM <コメント>` を書き写します（複数行は 2 行目以降を 4 スペース下げた子箇条書き）。リンク先が見つからない、または旧指示ノートのときはコマンドを失敗させず、`warnings`（人向けは `Warning:` の行）に `project-not-found` を出します（`--day` のコメントはプロジェクトノートに書きません）。
- 計測しているノートの frontmatter が YAML として壊れている時（閉じていない `"`、`title: a: b` など）は、プロジェクトがあるか分からないので、コメントを残して `warnings` に `invalid-frontmatter`（`path` はそのノート）を出し、どこにも書き写しません。AI タスクかどうかも分からないので、AI タスクのノートでも断らず、同じ扱いです。`tco stop --comment` と `tco review --comment` も同じです。`tco comment` だけは、同じ `taskId` の別のノートにプロジェクトがあれば、何も書かずに `io_error` で exit 1 です。

**JSON出力例：**

```json
{
  "success": true,
  "action": "comment",
  "taskId": "tc-task-abc12345",
  "instanceId": "tc-task-abc12345::2026-02-27",
  "date": "2026-02-27",
  "comment": { "id": "tc-comment-…", "at": 1772154000000, "text": "返信 3 件目まで" }
}
```

`--day` では `taskId`・`instanceId` が付きません。

---

### `tco review` - 実行後コメント

終えた実行に、振り返りのコメントと集中度・元気度（0〜5 の整数）を残します（プラグインの「コメントを残す」）。

```bash
# 今日いちばん最後に終えた実行に
tco review tc-task-abc12345 --comment "次は先にテストを書く" --focus 4 --energy 3

# 日と実行を指定（同じ日に何度か実行したとき）
tco review tc-task-abc12345 --date 2026-02-26 --instance tc-task-abc12345::2026-02-26 --energy 2
```

- `--comment`・`--focus`・`--energy` のどれか 1 つは必須。指定した物だけ書き換え、指定しない物は今の値を保ちます。`--comment ""` でコメントを空にできます。
- 0〜5 の整数以外（`6`・`-1`・`1.5` など）は exit 1 で、何も書きません。
- その日に終えた実行が無ければ exit 1。対象は `tco list` に done で出る実行だけです（Obsidian で消した・隠した実行には付けません）。同じ名前の別のタスクが終えた実行には付けません。どのタスクの物か決められない時は `ambiguous` です（[終えた実行が、どのタスクの物か決められない時](#終えた実行がどのタスクの物か決められない時)）。
- その日の実行ログが、あるのに読めない・壊れている時は、何も書かずに `io_error` で exit 1 です（[実行ログを読めない時](#実行ログを読めない時)）。
- 実行ログには自分の inbox に 1 行足すだけで、プラグインが次に読み込んだときに取り込みます。
- `--comment` を渡したとき、タスクにプロジェクト（`project_path` または `project`）がつながっていれば、プロジェクトノートの `## ログ` 節にもプラグインと同じ形で書き写します（以前の実行後コメントがあればその場で置換、前と同じコメントなら書き込みなし、`--comment ""` なら該当エントリと空になったタスク行・日付ブロックを削除し、`## ログ` 見出しが無いノートには空の見出しを作りません）。`--focus`・`--energy` だけのときはプロジェクトノートに触りません。前と同じコメントを渡して、ノートのその日の記録にそれが無ければ、足さずに成功し、`warnings` に `comment-not-in-project-note`（`path` はプロジェクトノート）を出します。要るなら手で足します。同じ日のほかのタスクの下に同じコメントがある時は、タスクの題を変えた後かもしれないので、出しません。字下げの幅が違う時と、コメントの下に行を足してある時も、出しません。リンク先が見つからない、または旧指示ノートのときはコマンドを失敗させず、`warnings`（人向けは `Warning:` の行）に `project-not-found` を出します。
- `--comment` を渡したとき（消すコメントが無い `--comment ""` は除く）、タスクのノートの frontmatter が YAML として壊れていれば、記録は残し、どこにも書き写さずに、`warnings` に `invalid-frontmatter`（`path` はそのノート）を出します。前のコメントがあった実行では、プロジェクトノートに残った `✓` の行の直し方（その実行の行と分かる時だけ置き換える・取り除く）を、無かった実行では、ノートに無い時だけ手で足すことを、`message` で伝えます。

**JSON出力例：**

```json
{
  "success": true,
  "action": "review",
  "taskId": "tc-task-abc12345",
  "instanceId": "tc-task-abc12345::2026-02-27",
  "date": "2026-02-27",
  "executionComment": "次は先にテストを書く",
  "focusLevel": 4,
  "energyLevel": 3
}
```

---

### `tco reset` - 未実行に戻す

間違えて始めた・終えたタスクを、その日の未実行（idle）に戻します（プラグインの「Reset selected task」）。

```bash
# 今日の実行を取り消す
tco reset tc-task-abc12345

# 日と実行を指定（同じ日に何度か実行したとき）
tco reset tc-task-abc12345 --date 2026-02-26 --instance tc-task-abc12345::2026-02-26
```

- 実行中なら `running-task.json` の記録を外し、終えた実行なら自分の inbox に `op: "delete"` の 1 行を足します。プラグインは次に読み込んだとき、その実行を実行ログから外します。
- 実行中と終えた実行が 1 つずつあれば両方を戻します。終えた実行（または実行中）が 2 つ以上あれば `--instance` が必要で、無ければ exit 1 で候補の instanceId を出します。
- `--instance` が無ければ、複製の実行は戻しません。複製だけが動いた日は `ambiguous` で exit 1 で、候補の instanceId を出します。前の版の `tco move` が複製の登録を別の日へ移していても同じです（LEV-721）。ほかの月の状態ファイル（`YYYY-MM-state.json`）が読めず、複製の実行か見分けられない時は、何も書かずに `io_error` で exit 1 です。
- 別のタスクの計測と、終えた記録は外しません（LEV-745）。計測と同じ `instanceId` の別のタスクの記録がある時（同じ場所のノートを終えてから消した、など）は、計測だけを外します。計測中のタスクのノートを捨てて、同じ名前で別のタスクを作った時などは、残った計測が新しいタスクの行に出ます。その行の `reset` は、何も書かずに `conflict` で exit 1 です。計測の持ち主の `taskId` と、先に打つ `tco stop`（記録を残す）は、エラーの文に出ます。`<instanceId>` の所には、文の終わりの `instanceId:` の後ろを引用符で囲んで入れます。新しいタスクが同じ日に終えていれば、その実行だけを `--instance` で戻せます。ただし、その実行と残った計測の `instanceId` が同じ時は戻せず、両方の時刻とコメントを控えてから Obsidian で片付ける案内が出ます。
- 未実行しか無ければ何もせず exit 0（`was: "idle"`）。何度打っても同じです。同じ名前の別のタスクが終えた実行は戻しません。どのタスクの物か決められない時は `ambiguous` です（[終えた実行が、どのタスクの物か決められない時](#終えた実行がどのタスクの物か決められない時)）。
- その日の実行ログが、あるのに読めない・壊れている時は、何も書かずに `io_error` で exit 1 です（タイマーも外しません）。戻す実行を選べないためです。次の手は[実行ログを読めない時](#実行ログを読めない時)にあります。
- プロジェクトのノートの `## ログ` に書き写したコメントは残ります（プラグインの「未実行に戻す」と同じ）。要らなければ手で消します。
- その日に削除・非表示にされたタスクは戻さず exit 1（先に `tco restore`）。
- その日は未実行で、ほかの日（日付をまたいだ実行中）に走っているときは exit 1 でその日付を案内します（`--date` で指定）。
- エラーに `so tco took no timer out of it` とあれば、タイマーを外せておらず、まだ動いているかもしれません。`running-task.json kept changing` の `conflict`（途中でノートの名前やタイマーの日付が変わった時も出ます）と、ファイルが空か途中で切れていた時の `io_error` で出ます。すぐに打ち直しません（その間にほかの書き手が書いた完了の記録も消すことがあります）。
  - この `reset` の対象の実行の記録が、対象の日（`--date`。無ければ、`running` はタイマーの日付、ほかは今日）の実行ログにあれば、それはもう外れています（外した時は、エラーに `is out of it already` と出ます）。対象は、`--instance` を付ければその実行、`running` で指せばそのタイマーの実行（複製のこともあります）、`taskId` か `title:` だけなら複製でない実行です。ほかの実行の記録は残ります（例：元のタスクを終えた後、複製だけを `--instance` で戻した時の、元のタスクの記録とコメント）。
  - ほかの書き手が終わってから、`tco today --json`・`tco list <日付>`・`tco log <日付>` を見ます（見方は `tco stop` の同じ所）。
- 過去の日から `tco start` して今日へ動いたタスクは、reset しても今日に残ります（プラグインと同じ）。元の日へは `tco move` で戻します。

**JSON出力例：**

```json
{
  "success": true,
  "action": "reset",
  "taskId": "tc-task-abc12345",
  "instanceId": "tc-task-abc12345::2026-02-27",
  "date": "2026-02-27",
  "was": "done",
  "resetInstances": [
    { "instanceId": "tc-task-abc12345::2026-02-27", "was": "done" }
  ]
}
```

`instanceId` と `was` は戻した中の実行中だった方（無ければ終えた方）、`resetInstances` は戻した全部（未実行なら `[]`）。未実行のとき `instanceId` はその日のタスクの instanceId で、その日の一覧に出ないタスク（その日が対象でないルーチンなど）では `null`。

---

### `tco restore` - 一時削除を戻す

`tco delete`（`--permanent` なし）やプラグインでその日から外したタスクを、その日に戻します。

```bash
tco restore tc-task-abc12345
tco restore tc-task-abc12345 --date 2026-02-26
```

- `tco delete` は、消した行ごとに削除の記録を書きます。`restore` はそれをまとめて戻し、`restored.deletedInstances` には 1 回の削除を 1 と数えます。
- 前に同じ場所（同じ名前）にあった別のタスクの削除の記録で、このタスクの行が画面に出ていない時は、その記録も戻します。別のタスクの終えた行がその記録で消えている時は、その行が出直すので戻しません（`tco move` でその日へ動かした時も同じ）。
- 日次状態の `deletedInstances` の削除の記録と、ルーチンの `hiddenRoutines` のうち、削除に伴ってその日を隠した印と元の行を名指す印に `restoredAt` を立てます。複製だけを隠した印や、別の日に動かした時の印は戻しません。記録は消さないので、ほかの端末にも同期で伝わります。
- 完全削除（`--permanent`、プラグインでの通常タスクの削除）はノートが `.trash/` にあるので戻さず、exit 1 で場所を案内します。ノートを手で戻した後に打てば、その日の削除の記録も戻します。
- 戻す物が無ければ何もせず exit 0（`restored` が両方 0）。

**JSON出力例：**

```json
{
  "success": true,
  "action": "restore",
  "taskId": "tc-task-abc12345",
  "date": "2026-02-27",
  "restored": { "deletedInstances": 1, "hiddenRoutines": 0 }
}
```

### `tco doctor` - 使う Vault と書き先の確認

tco がどの Vault を使い、どこを読み書きするかを、何も書かずに出します（deviceId も作りません）。

```bash
tco doctor
tco doctor --json
tco doctor --skill-file ./CLAUDE.md --json
```

出す物：

| キー | 中身 |
| --- | --- |
| `vault` | 使う Vault の絶対パス `path`、どこから来たか `source`（`--vault` / `TCO_VAULT_PATH` / `~/.tcorc`）、`~/.tcorc` のパス `configPath` |
| `plugin` | `installed`、`manifest.json` の `version`（無ければ `null`）、`data.json` の `locationMode` / `specifiedFolder`、タスクのフォルダ `taskFolder` とログのフォルダ `logDataPath`（それぞれ `{ path, exists }`） |
| `device` | `~/.tcorc` の `deviceId`（無ければ `null`）と、その `inbox`（`{ path, exists, monthFile, lines }`。今月のファイルの行数） |
| `log` | 今月 `month` の `stateJson` / `tasksJson` / `runningTaskJson`（それぞれ `{ path, exists }`）、`runningRecords`（`running-task.json` の記録の数）、`processedCursor`（スナップショットの `meta.processedCursor[自分の deviceId]`）、`unfoldedLines`（プラグインがまだ畳んでいない行の数） |
| `checks` | `[{ id, ok, message }]`。`vault-exists` `obsidian-vault` `paths-inside-vault` `plugin-installed` `plugin-settings` `task-folder` `frontmatter-dates`（`target_date`・`routine_start`・`routine_end` が `YYYY-MM-DDT…` の日時になっているノートの数。読むだけ） `log-writable` `running-task-json` `state-json` `tasks-json` `device-id` `inbox`（deviceId がある時だけ。今月の inbox のファイルを読めない時と、最後の行が切れているか壊れている時は `ok: false` で、`list` と同じ文を出す。その時の `device.inbox` は `null`） `readonly`、AI タスクの `ai-setting`（`aiTaskEnabled` の値。情報） `ai-logs`（`TaskChute/AI/Logs` の月とノートの数） `ai-tasks`（AI タスク・連動・自動実行の候補の数） `ai-prompt-markers`（プラグインがプロンプトを書き換えられないマーカーの壊れたノートの数。0 でなければ ok: false） `ai-host`（`ai_task_host` が無い・知らない値のノートの数。情報）、ゴール機能の `goals`（`goalFeatureEnabled` の on/off、`goalsFolder` の有無、ゴール数、親が見つからない・不正・循環の数）、手引きの版の `skill-version`（`--skill-file <path>` で指定したファイル、または既定の `~/.claude/skills/tco/SKILL.md`・`~/.agents/skills/tco/SKILL.md` が存在する時だけ。単独行の `<!-- tco-skill <版> -->` / `<!-- tco-skill <名前> <版> -->` が今の tco の版と全て一致するか。版ズレ・目印欠落・ファイル不在・読取不可は `ok: false` で `tco skills get tco` を案内）。`frontmatter-dates` と `ai-tasks` `ai-prompt-markers` `ai-host` はタスクのフォルダがある時だけ（読めなければ `frontmatter-dates` だけが NG）。AI の check はライセンスを見ず、AI も起動しません |
| `tco` | `version`、`node`（Node.js の版）、`readonly`（`TCO_READONLY=1` か） |

人向けの出力は、上の要約と、ok でない check を先頭にした表です。Vault が無い・Obsidian の Vault でない・プラグインの設定やフォルダが Vault の外を指す（どのコマンドも動かない）時、または `--skill-file` に空文字・制御文字を渡した時は `success: false` と `error` を付けて exit 1、それ以外（プラグインが無い、ログのフォルダに書けない、JSON が壊れている、`skill-version` が古い・見つからない等）は check に出して exit 0 です。Vault が無い時は `plugin` と `log` が `null` です（`skill-version` は `tco init` 前でも `checks` に出ます）。

---

### `tco duplicate` - 同じ日にもう 1 回やる

その日にタスクのインスタンスをもう 1 つ作ります（プラグインの「Duplicate selected task」）。同じ日に終えたタスクをもう一度やるときに使います。

```bash
# 今日の一覧にあるタスクを複製し、その複製を開始・終了する
tco duplicate tc-task-abc12345 --json
tco start tc-task-abc12345 --instance <instanceId>
tco stop tc-task-abc12345 --instance <instanceId>

# 複製の予定時刻（その時刻の時間帯に入る）や時間帯を指定
tco duplicate tc-task-abc12345 --time 15:30
tco duplicate tc-task-abc12345 --date 2026-02-26 --slot "16:00-0:00"
```

- その日の `tco list` にそのタスクが出ていなければ exit 1。元にするのは、タスクそのもの（無ければ複製）です。
- 日次状態（`YYYY-MM-state.json`）のその日の `duplicatedInstances` に 1 件と、元のすぐ後ろに来る並び順（`orders`・`ordersMeta`）を足します。ほかの項目はそのまま保ちます。Obsidian を開いていれば、画面に 2 行目が出ます。
- 時間帯は `--slot`、無ければ `--time` の時刻の時間帯、どちらも無ければ、元にした物が一覧で入っている時間帯です。
- 打つたびに複製が 1 つ増えます（プラグインと同じ）。
- 複製だけを終えても、元のタスクは未着手のまま一覧に残り、`tco start <taskId>` で始められます（LEV-747。TaskChute も 3.1.11 から同じです）。
- TaskChute の画面でルーチンの複製だけを消しても、元のルーチンは同じく一覧に残り、`tco start <taskId>` で始められます（LEV-754。前は元の行も一覧から消えました）。消した複製は `tco restore` では戻りません。もう 1 回やる時は、もう一度 `tco duplicate` を打ちます。

**JSON出力例：**

```json
{
  "success": true,
  "action": "duplicate",
  "taskId": "tc-task-abc12345",
  "title": "朝のメールチェック",
  "instanceId": "tc-task-abc12345_2026-02-27_dup-mm2ran40-e4235ae2",
  "sourceInstanceId": "tc-task-abc12345::2026-02-27",
  "date": "2026-02-27",
  "slotKey": "8:00-12:00",
  "scheduledTime": "09:00"
}
```

`scheduledTime` は複製の予定時刻（`--time` が無ければ元のタスクの物、無ければ `null`）。

---

`tco ai`・`tco goal`・`tco project`・`tco context`・`tco skills` は [commands-ai-goals.md](commands-ai-goals.md) にあります。

## AI Agent Integration

`tco` は AIエージェントからの利用を想定して設計されています。

### JSON モード

`--json` フラグを付けると、すべてのコマンドが機械可読なJSON形式で出力します。

```bash
# AIエージェントが今日のタスクを取得
tco list --json

# タスクを追加して結果をパース
tco add "新しいタスク" --time 10:00 --json

# エラー時もJSON形式
tco move invalid-id --date 2026-03-01 --json
# => { "success": false, "error": "Task not found: invalid-id" }
```

### 環境変数でのセットアップ

AIエージェントの設定ファイルに環境変数を追加することで、`--vault` オプションを省略できます。

```bash
export TCO_VAULT_PATH=/path/to/your/obsidian-vault
```

### ワークフロー例

```bash
# 0. この版の tco の使い方と安全弁を読む
tco skills get tco

# 1. 今日のタスクを確認
tco list --json

# 2. 新しいタスクを追加
tco add "議事録を書く" --time 15:00 --estimate 30 --project "[[Project - 会議]]" --json

# 3. タスクを明日に延期
tco move tc-task-xxx --date tomorrow --json

# 4. このタスクが何のためかを読む（プラグインが AI への依頼文の頭に付ける文面）
tco context tc-task-www --format prompt

# 5. タスクを始めて、終えたら止める
tco start tc-task-www --json
tco comment tc-task-www "ここまでで半分" --json
tco stop tc-task-www --comment "見積もりより 10 分長かった" --focus 4 --energy 3 --json

# 6. 完了したタスクをルーチン化
tco routinize tc-task-yyy --type daily --json

# 7. 不要なタスクを削除
tco delete tc-task-zzz --json

# 8. 間違えたら戻す（実行を未実行に、一時削除を元に）
tco reset tc-task-www --json
tco restore tc-task-zzz --json
```

## Data Structure

tco は以下の Vault 内データを操作します。

```
YourVault/
├── .obsidian/
│   └── plugins/
│       └── taskchute-plus/
│           └── data.json              # プラグイン設定
├── TaskChute/
│   ├── Task/
│   │   ├── 朝のメールチェック.md       # タスクファイル（frontmatter + 本文）
│   │   ├── プロジェクトMTG.md
│   │   └── ...
│   └── Log/
│       ├── 2026-02-state.json          # DayState（月次の日別状態）
│       ├── running-task.json           # 実行中のタイマー（start が足し、stop が外す）
│       ├── 2026-02-tasks.json          # 実行ログ（プラグインが書く。tco は読むだけ）
│       ├── inbox/<deviceId>/2026-02.jsonl  # 実行ログの差分（stop が 1 行足し、プラグインが取り込む）
│       └── ...
```

`deviceId` は、初めて inbox に書くとき（`tco stop` か、終えた実行の `tco review`・`tco reset`）に `tc-dev-tco-<uuid>` を作って `~/.tcorc` に保存します。`tco start` と `tco comment`、計測中の `tco reset` では作りません。
