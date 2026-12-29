# ハーネスと検証手順

E2E は 2 段ある。ビルド済みの `dist/tco.js` を一時フォルダに複製した見本 Vault に対して子プロセスで動かす CLI E2E（`e2e/`、手元と CI）と、本物の Obsidian に TaskChute プラグインを入れて、tco が書いた物が画面に出るかを見る実機 E2E（`e2e-plugin/`、CI だけ）。

## テストの層

毎PRの Check → verify で、[CLI の表示と保存](../.agents/skills/verify/SKILL.md)と[目印付き追加の競合](../.agents/skills/marked-add/SKILL.md)を調べる。実行記録は同じ run の artifact `verify` に残る。

`src/`・見本 Vault・`package.json` などを変えた PR と main への push では、別の workflow「TCO write order」も走り、[保存順と再試行](../.agents/skills/tco-write-order/SKILL.md)を調べる（対象のパスは `.github/workflows/tco-write-order.yml`。docs だけの変更では走らない）。

| 層 | コマンド | どこで回るか | 何を見るか |
| --- | --- | --- | --- |
| 整形 | （自動） / `npm run format` | Claude の編集後フック、pre-commit | `eslint --fix`（`@stylistic`：2 スペース・シングルクォート・セミコロン） |
| lint | `npm run lint` | pre-commit（ステージ分）、CI | `@eslint/js`＋`typescript-eslint` の推奨＋整形 |
| 型 | `npm run typecheck` | CI | `src/`（`tsconfig.json`）と `tests/`・`e2e/`（`tsconfig.test.json`） |
| 単体・結合 | `npm test` | CI | jest（ts-jest）。`tests/**/*.test.ts`。services は `tests/fixtures/vault` を読み、書く物は一時フォルダで |
| build | `npm run build` | CI | esbuild で `dist/tco.js` を作る |
| CLI E2E | `npm run test:e2e` | CI（e2e ジョブ）、手元 | `dist/tco.js` を子プロセスで動かし、出力・exit code・Vault の変化を見る |
| 状態 × コマンドの表 | `npm run test:combos` | CI（combos ジョブ、Linux だけ） | タスクの状態とコマンドの組ごとに、答えとファイルが合うか・頼んでいない物が変わらないか（[状態 × コマンドの表](#状態--コマンドの表combos)） |
| 実機 E2E | `npm run test:plugin-e2e` | CI（plugin-e2e ジョブ）だけ | 本物の Obsidian＋TaskChute プラグインの画面に、tco の start / stop / comment / review / reset / delete / restore が出るか、AI タスクの行が出て start で崩れないか、`add --ai` のノートがプラグインに AI タスクとして読まれるか、`--goal` でつないだタスクがゴールの木に出るか、`goal add` がプラグインのモーダルとバイト一致し `goal edit` の変更がゴールの木と AI タスク依頼文に出るか、`project add` のノートがプラグインのボードが作るノートとバイト単位で同じか、作った AI の部屋をプラグインが読むか、`project edit` の変更（状態・ゴール・指示・部屋作成・旧指示ノート移行）がボード・ゴールの木・編集ダイアログ・依頼文に出るか、`add --source --source-id` のタスクが画面で動き、Obsidian が frontmatter を書き直しても目印が同じ文字列のままか、プラグインが `target_date` を消したタスクが作った日に画面と `tco list` の両方に出て `add` が同じタスクを返すか |

`npm run check` は上から build までを順に回す。`npm run test:e2e` は先に build してから E2E を回す。実機 E2E は `npm run check` に入れず、CI の別ジョブで回す。

## 3 つの OS（CI）

- CI の `check` と `e2e` は `ubuntu-latest`・`windows-latest`・`macos-latest` で回る（`fail-fast: false`。1 つの OS が落ちても、ほかの OS の結果が出る）。`plugin-e2e` と `combos` は ubuntu だけで回る。`plugin-e2e` は Obsidian の AppImage を使い、`combos` は OS で変わらない規則を見るため。
- CI の `install-smoke` は windows-latest で、`npm pack` の tgz を一時フォルダの HOME・npm の prefix と新しい Vault（名前に日本語と空白）に入れ、受講生と同じく Windows PowerShell 5.1・PowerShell 7・Git Bash のそれぞれで `--version`・`init`・`doctor`・`list`・`add`・`start`・`stop`・CRLF のノート・30 件の `list --json` を打つ（`scripts/install-smoke/`。台本 `docs/windows-check.md` の人の要らない所）。PowerShell からは、README が受講生に案内するコマンドプロンプト（`cmd.exe` → `tco.cmd`）でも、日本語の Vault と名前で `init`・`doctor`・`add`・`list` を打つ（日本語は環境変数で渡し、バッチは ASCII のまま）。PowerShell の中だけ実行ポリシーを Restricted にして、`tco.ps1` が止まり `tco.cmd` が通ることも見る。日本語の本文のパイプ・UTF-8 のファイル（パスと、コマンドプロンプトの `type`）・`--source-id` の引用・`-` で始まる文（`tco` は `'--'`、`tco.cmd` は `--` の後ろ）も見る。PowerShell からのパイプは、README の「Windows で PowerShell を使う人へ」の 1 行を打った後だけを判定し、何も打たずに渡した時は記録だけする。README のその 1 行の文面を変えると落ちるので、`smoke.ps1` の `$line` と、`docs/windows-check.md` の手順 5 の同じ 1 行も一緒に変える（台本の方は、違っていても落ちない）。pack のステップは tgz の SHA-256 を出す（まだ npm に出していない版を tgz で実機に渡す時に見比べる）。`smoke.ps1` は BOM 付きの UTF-8（無いと Windows PowerShell 5.1 が日本語を ANSI で読む）。`smoke.sh` は手元の Mac でも回せる（`scripts/install-smoke/smoke.sh <tgz> <版>`。HOME も一時フォルダにし、`os.homedir()` が一時フォルダでなければ入れる前に止まる）。
- Windows の結果は CI でしか見られない（手元は Mac）。push して `gh run view <id> --log-failed` で読む。macOS の結果は手元の `npm run check`・`npm run test:e2e` で先に分かる。
- `.gitattributes` の `* text=auto eol=lf` で、Windows の checkout でも見本 Vault・期待値・手引きは LF のまま。CRLF を試すテストは、CRLF を文字列で組む。
- OS の絶対パス（`plannedWrites` の `path` など）は OS の区切りで出る。テストで比べる時は `posixRelative`（`tests/integration/execution-sandbox.ts`）で `/` にそろえるか、期待値を `path.join`・`path.resolve` で組む。`/tmp/...` を絶対パスとして決め打ちしない（Windows では `D:\tmp\...` になる）。Vault の中のパス（`TaskChute/Task/…`）は、どの OS でも `/`。
- Windows の `chmod` は、ファイルの読み取り専用属性を立て外しするだけ。フォルダは書けて一覧も読め、ファイルは読め、ほかのモードは残らない。フォルダの書き込み・一覧を止める、ファイルを読めなくする、モードが残るかを見る、のどれかのテストは `itWithPosixPermissions`（`tests/permissions.ts`）で書き、root と Windows では飛ばす（Windows で回しても、止めたつもりの道を通らずに緑になるだけ）。ファイルを `0o444` にして書き込みの失敗を見るテストは `itUnlessRoot` で書き、Windows でも回す。本当の書き込みのエラーは Windows では `EACCES` ではなく `EPERM`、`--dry-run` の判定（`permissionDenied`）は OS に依らず `EACCES`。

Windows で飛ばすテストは、`tests/` と `e2e/` を `itWithPosixPermissions` と `'win32'` で探す（`'win32'` は、飛ばすのと関係ない所にも当たる）。権限とモードの物を飛ばす理由は `tests/permissions.ts` にある。リンクの物を飛ばすのは、Windows ではリンクを作るのに特権が要るため。FIFO の物を飛ばすのは、Windows に FIFO が無いため。ほかの理由で飛ばす物もあり、それはそのテストを見る。

macOS だけで回すテスト（`tests/birthTime.ts` の `itOnMac`。Linux と Windows では飛ばす）：`tests/services/vaultBirthTime.test.ts` と `e2e/birth-time.test.ts` の、作成時刻を引き継ぐことを見る物（LEV-520）。ほかの OS では tco が作成時刻を引き継がない。`tests/integration/task-note-changed.test.ts` › running › with one note of the task (LEV-555) › writes it when the timer spells its name in other code points (NFC for NFD) も同じ。Linux と Windows のディスクは、濁点の書き方（NFC と NFD）が違う名前を別のファイルと見る。

Linux では別のジョブで回すテスト（`tests/birthTime.ts` の `describeWithOlderFiles`）：`e2e/keep-day.test.ts`（LEV-534）。作成時刻が前の日のファイルを、ディスクの本物の値で作る（macOS は `utimes`、Windows は PowerShell、Linux は機械の時計を戻している間に作り直す）。時計を動かすとほかのテストと重なるので、Linux では CI の `keep-day` ジョブが、使い捨ての機械でこのテストだけを回す（`TCO_E2E_SET_CLOCK=1` と GitHub の機械の時だけ時計に触る。`TCO_E2E_SET_CLOCK=1` なのに時計に触れない時は、飛ばさずに落ちる）。`e2e` ジョブと手元の Linux では飛ばす。

Linux だけで飛ばすテスト（`tests/birthTime.ts` の `itWhereCaseIsIgnored`）：同じ describe の writes it when the timer spells its name in another letter case。Linux のディスクは、大文字と小文字が違う名前を別のファイルと見る。リンクのフォルダのテストは、どの OS でも回る（Windows では junction を作る）。

## CLI E2E

- 置き場：`e2e/**/*.test.ts`、設定は `jest.e2e.config.ts`（ランナーは jest のまま）。
- 単体テスト（`npm test`）は `tests/setup-home.ts` が `os.homedir()` を一時フォルダに向ける。jest はテストファイルごとに `process.env` の写しを渡すので、`process.env.HOME` を変えるだけでは `os.homedir()` は本物のホームのままになる（`~/.tcorc` を書くテストが本物に書いてしまう）。
- 各テストの前に `tests/fixtures/vault` を `os.tmpdir()` の下の一時フォルダ（`tco-e2e-*`）に複製し、終わったら消す。
- 子プロセスに渡すのは、`--vault <複製のパス>`、`TCO_VAULT_PATH=<複製のパス>`、`HOME=<一時フォルダ>`（`~/.tcorc` を読ませないため）。ほかに渡すのは `PATH`・`USERPROFILE`（`HOME` と同じ一時フォルダ）・`TZ=Asia/Tokyo` だけで、ランナーの環境変数（本物の `HOME` や `TCO_VAULT_PATH`）は持ち込まない（`e2e/tco.ts` の `Sandbox`）。
- 日本時間の 0 時まで 3 分を切っている時は、テストのファイルを読み込む前に、0 時を過ぎるまで待つ（LEV-741。`e2e/setup-midnight.ts`、待つ長さは `e2e/midnight.ts` の `waitForMidnight`）。「今日」を覚えてから tco を何度か起動するテストが、途中で日付が変わって落ちるため。ファイルの頭や `beforeAll` で「今日」を決めていても効き、テストの時間切れには数えない。それ以外の時刻では待たない。待った時はログに `Waiting … s for midnight in Japan` と出る。何ファイルも流す時は、jest がそのファイルの終わりまでログを溜めるので、待っている間は何も出ず、最長で 3 分ほど止まって見える（1 ファイルだけの時は、待ち始めに出る）。
  - 3 分は、「今日」を使うファイルのうち一番遅い物（CI で見た中では、Windows の `note-changed` の 92 秒）より長く、待っても CI のジョブの時間切れに当たらない長さ（一番遅かった `e2e` は 548 秒で上限 15 分、`combos` は 133 秒で上限 6 分）。`combos` は時計を止めてあるので待つ必要は無いが、設定が同じなので一緒に待つ。
  - 1 ファイルが 3 分を超えて「今日」を使うようになると、また落ちうる。その時はファイルを分ける。手で `TCO_PARALLEL_ROUNDS` を増やして長く流す時も、0 時をまたがない時刻に始める。
- なぜ：`~/.tcorc` の `vaultPath` は本物の Vault（Evergreens）を指していて、Evergreens の bot が毎日 tco を使っている。`--vault` の付け忘れ一つで本物の Vault に書くので、三つとも一時フォルダに向けて二重三重に塞ぐ。

### E2E ケース一覧

どのファイルが何を確かめるかは、`e2e/*.test.ts` の頭の注釈（ある物だけ）と、`describe`・`it` の題を見る。同時の `start`・`stop`・`reset` を多い回数や別の版で測る方法は、`e2e/start-parallel.test.ts` の頭の注釈。

### 手引き（`tco skills`）のずれ防止

- `tests/services/skillGuides.test.ts`：手引きのコードスパンとコードブロックの `tco …` を全部抜き出し（引用符の中の `;` や `|` では切らない）、`createProgram()` の `commands` を辿って作った「コマンド → 使えるオプション」に無いコマンド・オプションがあれば落ちる。`--…` だけのコードスパンは、同じ行に `tco …` があれば（早見表の行など）その行のどれかのコマンドに、無ければどれかのコマンドにあるかを見る。`--` の後ろの語は値として読み、そのコマンドのオプションと同じ綴りの語が `--` の後ろにあれば落ちる（オプションのつもりで書いた物が値になるため。引用符で囲んだ `'-x'` などは通る）。サブコマンドより前の `--` も落ちる（`tco project -- show --json` のように、`--` の後ろのオプションが読まれなくなるため）。`tco` の手引きにはコマンドが全部出ていること（新しいコマンドを足したら早見表に足す）、見本の `skills/SKILL.md` が README にそのまま載っていることも見る。`calendar` と `import` の手引きは、`sh` のコードブロックの書くコマンドごとに、それより前の `sh` のコードブロックか行に、引数とオプションまで同じで `--dry-run` だけを足した物が無ければ落ちる（読むだけのコマンドは `READ_COMMANDS` に並べる。新しい読むだけのコマンドを手引きに書いたら足す）。
- `e2e/skills.test.ts` の単体実行：`dist/tco.js` 1 ファイルを写した先で手引きが出ることを見る。実行時に `skills/` を読む作りに変えると落ちる。

### README と docs のリンク

- `tests/docs/markdownLinks.test.ts`：`README.md`・`AGENTS.md`・`docs/*.md`・`skills/*.md` の Markdown のリンク（`[文](先)`・画像・参照形式の `[名前]: 先`。コードブロックとコードスパンの中は除く）を全部抜き出す。HTML の `<a href>` は見ない（使っていない）。相対パスと `https://github.com/hiroyaiizuka/tco/blob/main/…` の URL は、手元にそのファイルが在ること。`#…` は、相手のファイルの見出しから GitHub と同じ規則（小文字にし、文字・結合文字・10 進の数字・`_`・`-`・空白のほかを落とし（`①` や `²` も落ちる）、空白を `-` に。同じ見出しの 2 つ目からは `-1`）で作った ID に在ること。README は npm のパッケージのページでも読まれるので、相対リンクが 1 つでもあれば落ちる。README から `docs/commands.md`・`docs/commands-ai-goals.md`・`docs/development.md` へのリンクが欠けても落ちる（利用者向けの docs を足したら、この期待値と README のリンクを足す）。
- 見出しの ID の規則は、push 済みの 8 ファイル・105 個の見出しで、GitHub が出した ID（`gh api 'repos/hiroyaiizuka/tco/contents/<path>?ref=<branch>' -H 'Accept: application/vnd.github.html'` の `id="user-content-…"`）と一致することを確かめた（2026-12-09）。`①`・`²`・`Ⓐ` のような文字は、GitHub に合わせて作られた github-slugger 2.0.0 と照らした。`docs/commands*.md` の見出しを変えると、README の早見表のリンクが切れてこのテストが落ちる。
- README のリンクは `main` の docs を指す。npm のページの README は公開した時のままなので、公開の後に docs の見出しを変えると、npm のページの早見表のリンクは見出しでなく文書の先頭に開く（ファイルの名前を変えなければ、文書は開く）。次の公開で揃う。

## 状態 × コマンドの表（combos）

タスクの状態ごとに、意味のあるコマンドを 1 つずつ打ち、どの組も同じ決まりで見る（LEV-748、`e2e/combos/`）。1 組で tco を何度も起動するので、CI の `combos` ジョブ（Linux だけ）で回し、`npm run test:e2e` では回さない（ファイルの名前が `*.spec.ts`）。

- 流し方：`npm run test:combos`（build から）。同時に動かす tco の数は `TCO_COMBOS_JOBS`（既定は CPU の数。1 以上の整数でなければ始めに止まる）。1 組だけ見る時は、build の後に `npx jest -c jest.e2e.config.ts --testMatch '**/e2e/combos/*.spec.ts' -t '^only the duplicate done start$'`。
- 決まり（`judge.ts`）。落ちた時は、反した番号と中身が出る。
  1. ① 成功と返ったら、`list`・`show`・`log` と Vault のファイルが答えと合い、期待どおりに変わっている（`claims.ts`）。期待は、打つ前の Vault と固定の時計から作る（答えと記録を互いに比べるだけだと、両方が同じだけずれた時に通る）。`list` に出る行は、画面にも出る（`board.ts`。規則は `tests/integration/plugin-board.ts` を使う）。
  2. ② 計測・終えた記録・時刻・コメントが、頼んでいないのに消えない・変わらない。元の行と複製の両方が計測中の状態（`both started`・`both started in Obsidian`）では、片方を止めても・取り消しても、もう片方の計測が、始めた時刻も含めて同じまま。`both started` では、もう片方のコメントも同じまま。計測を始める順は、2 つの状態で逆にしてある（ファイルの中の順番で選ぶ壊れ方を落とすため）（LEV-766）。
  3. ③ ほかのタスク・日・行と、プラグインだけが使う項目が変わらない。
  4. ④ 失敗したら何も書いていない。書いてから断る組（`says`）は、書いた事と、エラーの文に出る事の両方を求める。
  5. ⑤ もう一度打っても、二重にも消えもせず、答えの `code` も決まっている（成功でない時は `again`）。
  6. ⑥ 読むだけのコマンドと `--dry-run` は書かず、`--dry-run` は本番と同じ答えになる（毎回作る ID は `makes` に書く）。
- 組の足し方：`table.ts` の状態の所に、コマンドと期待を 1 つ書く。`ok()` は成功、`no('conflict')` は断って何も書かない。そのコマンドがいつも変える物は `commands.ts` にあり、その状態でだけ変わる物を `ok('+mark today hidden own')` のように足す。`+` は 1 つ増える、`-` は 1 つ消える、`~` は項目が変わる（`~note own target_date` のように、ノートは本文 `body` と frontmatter の 1 キーずつ、記録とタイマーも 1 項目ずつ。名前は `facts.ts`）。2 つ目（`#2`）は、`#2` まで書いた時だけ許す。期待は `docs/commands.md` とプラグインの動きから書き、今の出力を写さない。
- 状態の足し方：`oneOffStates.ts` か `otherStates.ts` に、作り方と、一覧に出るはずの行を書く。Obsidian が残す記録は `obsidian.ts` の関数で作る（形の取り元のクラス名を注釈に書く）。
- 今ある不具合に当たる組は、`stillFails('LEV-…', 直った後の期待, 出る文…)` で入れる。出る文が 1 つでも違うと落ち、直った時も、印を外すまで落ちる。直す PR で `ok()` か `no(…)` に書き換える。
- **「まだ落ちる」組の不具合を直したら、印を外して手元で流す**（`npm run check` と `npm run test:e2e` では流れないので、push するまで気付けない）。当たる組は `grep -n 'LEV-…' e2e/combos/table.ts` で探し、書き換えた後に `npm run test:combos`。
- 時計は、tco を 1 回起動するごとに、決まった日時で止める（`box.ts` の `CLOCK`）。いつ流しても同じ日になり、0 時をまたいでも落ちない。`claims.ts` は、次の時刻を、打つ前の状態とこの時計から作った期待と、幅を持たせずに比べる：`start` の計測の始まり、`stop` の記録の始まり・終わり・長さ（`actualMinutes` も）と `recordedAt`、途中のコメントの時刻。ほかの時刻（コメントの `updatedAt`、`reset` の `recordedAt`、削除と戻しの印、複製の作成時刻、`slotOverridesMeta` の `updatedAt`）は比べていない。遅い実行機でも同じ結果になる（LEV-766。前は時計が進み、60 秒までのずれを通していた）。日時には 0 でない秒とミリ秒を入れてあり、秒を切り捨てる壊れ方も落ちる。1 回の起動の中で時計を 2 度読み、その間に進んだ分だけずれる壊れ方は、この表では見えない。
- `tco today` の `yesterdayUnfinished` は、打つ前の Vault の昨日の一覧・記録・計測から作った期待と比べる（`claims.ts` の `leftFromYesterday`）。昨日の未着手がある状態は `left from yesterday`。残りが 2 件と、残りに入らない物（今日終えた・今日の一覧に未着手で出ている・昨日の一覧から消した）が 1 件ずつある。並び順は見ない。
- `tco move --date` は、別の時間帯へ動かしてあった行（`in another slot`）で、時間帯の上書きが行き先の日に付いてきて、元の日に残らない事も見る。
- `combos` ジョブは、始めから終わりまで 3 分以内に保つ。日本時間の 0 時の直前には最長 181 秒の待ち（[CLI E2E](#cli-e2e)）が足されるので、3 分まで伸びると上限の 6 分を超える（今の最長 133 秒なら、余りは 46 秒）。伸びてきたら、`combos` だけ待ちを外す（時計を止めてあるので、待たなくてよい）か、`check.yml` の上限を上げる。

## 実機 E2E（plugin-e2e）

tco は、プラグインが読み戻すファイルに書き、月の `-state.json` を突いて（poke）開いているビューに読み直させる作り。ファイルの形だけでは「画面に出る」ことまでは分からないので、本物の Obsidian で確かめる。

- 置き場：`e2e-plugin/`（Playwright。設定は `e2e-plugin/playwright.config.ts`）。起動まわり（`e2e-plugin/obsidian/`）は [obsidian-plugin-harness](https://github.com/hiroyaiizuka/obsidian-plugin-harness) の `e2e/obsidian/` の写し。`launch-plan.ts` の試験は `tests/e2e-plugin/launch-plan.test.ts`（`npm test` で回る）。
- 1 テストごとに：`tests/fixtures/vault` を `os.tmpdir()` の下に複製 → `.obsidian/plugins/taskchute-plus/` に固定版のプラグインを置き、`community-plugins.json` と信頼の印を入れて Obsidian を起動 → `tco add` → TaskChute のビューを開く → tco を子プロセスで実行（`e2e/tco.ts` の `runTco`。`--vault`・`TCO_VAULT_PATH`・`HOME` は一時フォルダ）→ 画面が変わるのを待つ（10 秒以内）→ 確かめる。Obsidian の console にエラーが出たら、そのテストは落ちる。
- tco と Obsidian はどちらも `TZ=Asia/Tokyo` で動かす（「今日」を揃えるため）。

どの spec が何を確かめるかは、`e2e-plugin/specs/*.spec.ts` の頭の注釈（ある物だけ）と、`test` の題を見る。

### CI だけで回す

手元（Mac）では回さない。`npm run test:plugin-e2e` は macOS と Windows では、`PLUGIN_E2E_ALLOW_LOCAL_DISPLAY=1` が無ければ何も作らずに止まる（`launch-plan.ts` の `assertLocalRunAllowed`）。この変数を手元で付けない。確かめは push して CI の `plugin-e2e` の結果で見る。失敗したら、スクリーンショット・console・Vault の `TaskChute/Log`（または `TaskChute/Logs`）が artifact `plugin-e2e-results` に上がる。

`persistence.spec.ts` のコメントが消えて落ちた時は、まず時刻を見る。前の固定版の TaskChute 3.1.3 は、時間帯の境目（見本の設定では日本時間 0:00・8:00・12:00・16:00。UTC の 15:00・23:00・3:00・7:00）をまたぐと、日の記録を手元の古い内容で書くことがある（原因は LEV-665。直しは 3.1.11 から入り、今の固定版にもある。今の版で同じ落ち方をしたら、ほかの原因も調べる）。流し直す時は、落ちた理由を PR の結果コメントに残す。

- なぜ：2026-11-29、プラグインの実機 E2E が起動した Obsidian が本物の HOME を使い、起動のたびに `~/.obsidian-cli.sock` を作り直し、終わるときに消していた。オーナーの Obsidian の CLI が切れ、それを使う bot が止まった。テストの Obsidian のウィンドウもオーナーの画面に出た。なので起動する Obsidian は必ず専用の一時 HOME と専用の `--user-data-dir` を持ち（本物の HOME を渡す選択肢は無い）、手元では起動しない。
- 起動する Obsidian に渡す環境変数は、`launch-plan.ts` の許可した物だけ（`HOME`・`XDG_*`・`APPDATA` は一時 HOME の下を指す）。

### 固定版の上げ方

- Obsidian：`e2e-plugin/obsidian/paths.ts` の `OBSIDIAN_VERSION` と `OBSIDIAN_APPIMAGE_SHA256` を一緒に変える（値は `gh release view v<版> -R obsidianmd/obsidian-releases --json assets` の `digest`）。AppImage がある版だけ（Android だけのタグがある）。
- TaskChute プラグイン：同じファイルの `PLUGIN_RELEASE`。`tag` と、3 ファイルの `sha256` を一緒に変える。値は `gh release view <tag> -R hiroyaiizuka/taskchute-for-obsidian --json assets` の `digest`。digest が違うと global-setup が止まる（差し替えられた物を黙って試さない）。現在は `3.2.0-beta.15`。3.2.0 が公開されたら、その版に変えて流し直す（LEV-597）。
- どちらも、CI のキャッシュの鍵は `paths.ts`・`libs.ts` のハッシュと OS なので、上げれば取り直す。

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

npm の `@hiroyaiizuka/tco` を出す手順。打つのはオーナー。エージェントは `npm publish` を打たない（`--dry-run` も）。取り消せないのは 7 の `npm publish` だけ（同じ版は二度と出せない）なので、ほかを全部済ませてから最後に打つ。

1. main が最新で、CI の 11 ジョブ（`verify`・`check`×3・`e2e`×3・`keep-day`・`combos`・`install-smoke (windows-latest)`・`plugin-e2e`）が緑であることを確かめる（`git fetch origin` の後に `gh run list --workflow check.yml --branch main --commit "$(git rev-parse origin/main)" --json headSha,status,conclusion`。`completed` と `success` が出れば緑。`[]` はまだ走っていない。`--workflow` が無いと、別の短い workflow の成功を緑と読み違える。`.github/workflows/check.yml` は main への push でも 11 ジョブを全部回す）。手元が main で、同じコミットにいる事を `git status -sb` の 1 行目で見る（`## main...origin/main` だけなら同じ。`[behind N]` だけが付けば `git pull --ff-only` で揃え、新しい先端の CI から見直す。`ahead` が付けば止まり、余分なコミットを `git log origin/main..HEAD` で見る。別のブランチや detached なら、main に切り替えて見直す）。
2. 1 で緑を見たコミットが手元の HEAD のままの時に（`npm version` は HEAD の上に版のコミットを作る）、版を上げる：`npm version patch`（機能を足した版は `minor`）。作業ツリーがきれいでないと止まる。`package.json` と `package-lock.json` の版を上げ、`"version"` スクリプト（`scripts/sync-skill-version.mjs`）が `skills/SKILL.md` と `README.md` の `<!-- tco-skill <版> -->` を新しい版へ同期して `git add` した上でコミットし、タグ（`0.1.1` の形。`.npmrc` の `tag-version-prefix=""` で `v` なし）を打つ。`tco --version`・`tco doctor`・同梱手引きの版の目印はビルドが `package.json` の版を埋め、`skills/SKILL.md` と `README.md` の同期漏れは `tests/services/skillGuides.test.ts` が検知する（テストが版を決め打ちすると `tests/utils/version.test.ts` が落ちる）。
3. `npm ci` で `node_modules` を `package-lock.json` に揃えてから、`npm run check`（`npm publish` の `prepublishOnly` でも走るが、先に手で見る）。束ねる依存（commander・gray-matter・js-yaml とその下）の版が `package-lock.json` と違うと、ビルドが `run npm ci` で止まる（CI が試していない版を `dist/tco.js` に入れて配らないため）。落ちたら、2 のコミットとタグを手元で戻し（`git tag -d <版>` → `git reset --hard HEAD~1`）、直す PR を通してから 1 に戻る。
4. `npm pack --dry-run` で中身を確かめる。`dist/tco.js`・`README.md`・`LICENSE`・`package.json` の 4 つだけ。
5. （任意。`e2e/package.test.ts` が同じことをしている）一時フォルダに入れて版を見る。

   ```sh
   tmp=$(mktemp -d)
   npm pack --pack-destination "$tmp"
   HOME="$tmp" npm_config_cache="$tmp/cache" npm install -g "$tmp"/hiroyaiizuka-tco-*.tgz --prefix "$tmp/prefix"
   HOME="$tmp" TCO_VAULT_PATH="$tmp" "$tmp/prefix/bin/tco" --version
   ```

6. `git push --atomic origin main --follow-tags`。main が先に進んでいて拒まれたら、3 と同じに版のコミットとタグを戻して 1 に戻る（npm にはまだ何も出ていない）。`--atomic` が無いと、main が拒まれてもタグだけが GitHub に残る（2026-12-09 に手元の bare リポジトリで確かめた）。
7. 6 で push した版のコミットで、CI の 11 ジョブが緑になるのを待つ（1 と同じコマンドの `--commit` を、その版のコミットの `"$(git rev-parse HEAD)"` にして見る。`prepublishOnly` が回すのは `npm run check` だけで、tgz の中身を見る `npm run test:e2e`・`install-smoke` と `plugin-e2e` は回らない）。赤なら `npm publish` を打たない。直す PR を通してから、次の版（`npm version patch`）で 1 からやり直す（GitHub に残った版のタグは、npm に出なかった版の印としてそのままでよい）。緑なら `npm login`（`hiroyaiizuka` のアカウント。2FA）→ `npm publish`。`publishConfig.access: public` が効くので `--access public` は要らない。`prepublishOnly` が `npm run check`（build まで）を回してから包む。
8. 本番の実行ファイル（`~/tco`。iCloud の同期の外に置いた git の clone で、開発用の `~/orca/tco` とは別）を本人が更新する。Evergreens の bot が `tco` を打たない時に打つ（入れ替えの一瞬、書きかけの `dist/tco.js` を読む事がある）。流している間は `~/tco` を触らない。エージェントは次のスクリプトを `~/tco` の外のファイルに置き、オーナーには `zsh <ファイル>` の 1 行だけを渡す（長い 1 行は、貼り付けで崩れたり読めなかったりする）。変えるのは `SHA` と `check` の中だけ。

   ```zsh
   SHA=<SHA>
   check() { # $1 は確かめる tco、$T/v は一時フォルダの見本 Vault
     has 'that no note links to' "$1" project add --help &&
     has 'and its memory' "$1" project show --help &&
     printf '{"taskExecutions":' > "$T/v/TaskChute/Log/$(date +%Y-%m)-tasks.json" &&
     has 'Execution log snapshot is broken' "$1" list --vault "$T/v" --json &&
     has 'Wait until the AI runs of tasks end' "$1" ai wait --help &&
     has 'Leave one question for a person' "$1" ask --help &&
     has 'tco-skill import' "$1" skills get import
   }

   # ここから下は変えない
   D=~/tco OLD= WAS= T= SWAP=
   has() { # 一時の HOME と見本 Vault で打ち、出力に $1 の文があるかを見る
     local want=$1 out; shift
     out=$(HOME="$T" USERPROFILE="$T" TCO_VAULT_PATH="$T/v" TCO_DISABLE_LIVE_URI=1 "$@" 2>&1 </dev/null | LC_ALL=C tr -s ' \n' ' ')
     [[ $out == *"$want"* ]] || { echo "見つからない：$want"; return 1; }
   }
   git_alone() { # Ctrl-C と端末を閉じた知らせが届かない別のセッションで、git を最後まで動かす
     perl -MPOSIX -e 'setsid() or die "setsid: $!\n"; exec @ARGV or die "$ARGV[0]: $!\n"' git -C "$D" "$@"
   }
   at() { # ~/tco の HEAD が $1 で、git status（追っていないファイルは $2）が $3 と同じか
     # 中断を無視にしてから呼ぶ。$( ) の中には無視が効かないので、ファイルに書いてから読む
     git_alone rev-parse HEAD > "$T/head" && git_alone status --porcelain --untracked-files=$2 > "$T/status" &&
       [ "$(<"$T/head")" = "$1" ] && [ "$(<"$T/status")" = "$3" ]
   }
   tco_path() { # PATH の tco の実体。nodenv の shim なら、shim が選ぶ物の実体
     local p=$(whence -p tco)
     [[ $p != */shims/tco ]] || p=$(NODENV_ROOT=${p:h:h} nodenv which tco)
     print -r -- ${p:A}
   }
   stop() {
     trap '' INT TERM HUP # 戻している途中では止めない
     echo
     if [ -n "$SWAP" ]; then
       if cp "$T/old.js" "$D/dist/tco.js" && cp "$T/old.js.map" "$D/dist/tco.js.map" &&
         chmod +x "$D/dist/tco.js"; then
         if at "$OLD" all "$WAS"; then
           echo "前の版に戻しました。"
         else
           echo "tco は前の版に戻しました。~/tco の git のファイルは、始めた時と違うか、読めません（手元の変更は消していません）。"
           echo "この画面をそのまま見せてください。今の HEAD：$(<"$T/head")"
         fi
       else
         echo "前の版に戻せませんでした。この画面をそのまま見せてください。"
         echo "止まった理由：$1"
         git_alone rev-parse HEAD > "$T/head"
         echo "前の版：$OLD、写し：$T/old.js と old.js.map、今の HEAD：$(<"$T/head")"; exit 1
       fi
     fi
     echo "止まりました：$1"
     [ -z "$T" ] || echo "一時フォルダは残してあります：$T"
     [ -z "$OLD" ] || echo "tco は前の版（${OLD:0:8}）のまま使えます。"
     exit 1
   }
   trap 'stop "途中で中断されました"' INT TERM HUP

   [[ $SHA =~ '^[0-9a-f]{40}$' ]] || stop "SHA が 40 桁ではありません：$SHA"
   cd "$D" && [ -x dist/tco.js ] || stop "~/tco に、今の版の dist/tco.js がありません"
   [ "$(tco_path)" = "${D:A}/dist/tco.js" ] || stop "PATH の tco が ~/tco/dist/tco.js ではありません：$(tco_path)"
   OLD=$(git rev-parse HEAD) || stop "~/tco の今のコミットを読めません"
   [ -z "$(git status --porcelain --untracked-files=no)" ] || { git status --short --untracked-files=no; stop "~/tco のファイルに手を入れた跡があります"; }
   WAS=$(git status --porcelain --untracked-files=all) || stop "~/tco の今の状態を読めません"
   git fetch origin || stop "GitHub から新しい版を取れません"
   [ "$(git rev-parse "$SHA^{commit}")" = "$SHA" ] || stop "SHA が、GitHub にあるコミットの物ではありません（タグの ID は使えません）：$SHA"
   git merge-base --is-ancestor "$SHA" origin/main || stop "SHA が、GitHub の main に入っているコミットではありません：$SHA"
   T=$(mktemp -d) && mkdir "$T/new" && git archive -o "$T/new.tar" "$SHA" && tar -xf "$T/new.tar" -C "$T/new" &&
     cp -R "$T/new/tests/fixtures/vault" "$T/v" || stop "一時フォルダに新しい版を置けません"
   (cd "$T/new" && npm ci && npm run build && chmod +x dist/tco.js) || stop "新しい版を組み立てられません"
   check "$T/new/dist/tco.js" || stop "組み立てた版が、確認に通りません"
   cp dist/tco.js "$T/old.js" && cp dist/tco.js.map "$T/old.js.map" || stop "今の版のコピーを取れません"
   SWAP=1
   cp "$T/new/dist/tco.js" dist/tco.js && cp "$T/new/dist/tco.js.map" dist/tco.js.map && chmod +x dist/tco.js || stop "新しい版に入れ替えられません"
   check tco || stop "入れ替えた後の tco が、確認に通りません"
   trap '' INT TERM HUP # ここからは、中断されても最後まで進む
   at "$OLD" all "$WAS" || stop "~/tco が始めた時と違うか、読めません"
   git_alone checkout -q --detach "$SHA" && at "$SHA" no "" || stop "~/tco の git を新しい版にできません"
   echo; echo "できました：tco は ${SHA:0:8} になりました（前は $OLD）"
   echo "一時フォルダは残してあります：$T"
   ```

   - 一時フォルダで build と確認を済ませ、`dist/` の 2 ファイルを入れ替え、PATH の `tco` で同じ確認をしてから、最後に `~/tco` のコミットを替える。コミットを替える前に失敗するか Ctrl-C で止めると、前の版のまま、または `dist/` を写しから戻して「止まりました」と出る（戻せなかった時だけ「前の版に戻せませんでした」と出る）。コミットを替える間の Ctrl-C は効かず、最後まで進む。
   - `~/tco` の git は、始めた時のままの時だけ、`-f` なしの checkout で替える。流している間に手が入っていたら、触らずに止まる。その checkout が途中で失敗した時は、`tco` は前の版で動き、git のファイルは混ざったまま残る（画面に「始めた時と違うか、読めません」と今の HEAD が出る）。人が見て直す。前の版へ戻すファイルも、手の入ったファイルがあると止まるので、混ざったファイルを直してから使う。この後に打ち直すと、画面の「前の版」は、HEAD から読むので動いている版と違うことがある。動いている版は、最初に止まった画面の 8 桁で見る。前の版へ戻す時も、最初に作った戻すためのファイルを使う。リンクと `~/tco/node_modules` は触らない（`dist/tco.js` は依存を束ねてあるので使わない）。
   - `SHA` は反映するコミットの 40 桁（ブランチの名前は、fetch で動かない手元のブランチを指すので使わない。注釈付きタグの ID も 40 桁だが、コミットではないので止まる。main に入っていないコミットでも止まる）。`check` は前の回の確認（上は 2026-12-24 の反映の物）を残し、その回で増えた動きを足す。足すのは、読むだけの物か `$T/v` に向けた物だけ。
   - 戻すためのファイルも一緒に作っておく。同じスクリプトの `SHA` を前のコミット（反映の前の `git -C ~/tco rev-parse HEAD`。これも main に入っている事）にし、`check` から前の版に無い確認を外した物。反映の前に 1 度だけ作り、checkout が途中で失敗した後も、最初に作った物を使う（作り直すと、HEAD が新しい版になっていて、戻す先を間違える）。
   - 渡す前に、一時の HOME に本番と同じ形（前の版を build した clone と、下の 4 本のリンク）を作り、成功・もう一度・戻す・途中の失敗（build、`dist/` の入れ替えの途中、入れ替えた後の確認、最後の `git checkout`）・それぞれの間の Ctrl-C・確認の間の `~/tco` の編集・GitHub につながらない・始める前から手元に変更がある・端末を閉じた・前の版に戻す事もできない、を流す。オーナーの端末に近い形（`LANG=ja_JP.UTF-8`、疑似端末）で流し、どの場面でも終了コードと最後の文を見て、黙って終わる物が無い事を確かめる。
   - `~/tco` には何も置かない。移す前の置き場 `~/Desktop/tco` は 2026-12-24 の時点でもう無い（作り直さない）。npm で入れる形（`npm install -g @hiroyaiizuka/tco@<版>`）への切り替えは確かめていない。
   - `~/tco` もリンクも無い所に初めて置く時だけ、次を打つ。clone の後で失敗したら、そのまま打ち直しても clone で止まるので、できかけの `~/tco` を消してから打つ。`SHA` が main に入っているかを見るのは上の更新のスクリプトだけで、このブロックは見ない。打つ前に、main のコミットの 40 桁かを自分で確かめる。新しく build した `dist/tco.js` には実行の権限が無いので、`chmod +x` が要る。`npm link` は、`bin/tco` が既にあると `EEXIST` で止まるので使わない。`~/tco` を直に指すリンクは 22.23.4 の `bin/tco` と 20.8.0 の `lib/node_modules/tco` の 2 本で、残りの 2 本は後者をたどる。

     ```zsh
     (SHA=<SHA> V22=~/.nodenv/versions/22.23.4 V20=~/.nodenv/versions/20.8.0 &&
       git clone https://github.com/hiroyaiizuka/tco.git ~/tco && cd ~/tco && git checkout --detach "$SHA" &&
       npm ci && npm run build && chmod +x dist/tco.js && dist/tco.js --version &&
       ln -sfn ~/tco/dist/tco.js "$V22/bin/tco" && ln -sfn ~/tco "$V20/lib/node_modules/tco" &&
       ln -sfn "$V20/lib/node_modules/tco" "$V22/lib/node_modules/tco" && ln -sfn ../lib/node_modules/tco/dist/tco.js "$V20/bin/tco" &&
       "$V22/bin/tco" --version && "$V20/bin/tco" --version && nodenv rehash && tco --version)
     ```
9. 公開後：`npm view @hiroyaiizuka/tco version` が上げた版。npm の staged publishing では、仮の版 `0.0.0-stage` も `npm view @hiroyaiizuka/tco versions` の一覧に残るが、`latest`（`npm view @hiroyaiizuka/tco dist-tags`）は出した版になり、`npm install -g @hiroyaiizuka/tco` はその版を入れる（2026-12-19 に 0.1.0 を出した時に確かめた）。
