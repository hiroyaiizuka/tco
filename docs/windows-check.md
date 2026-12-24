# Windows の実機で tco を確かめる台本（LEV-494）

講座（2026-12-23）の受講生が Windows で「Node.js を入れる → tco を入れる → `tco init` → `tco doctor` → Claude Code に頼む」まで詰まらずに進めるかを、Windows 11 の実機で確かめるための台本です。受講生と同じ順に並べてあります。上から順に、コマンドをコピーして貼り、Enter を押してください。

- かかる時間は 80〜90 分くらいです（OneDrive の手順 10 を除くと 70〜80 分）。
- 結果は、いちばん下の「結果の表」に ○・×・― で書き込みます。× の時は、画面のスクリーンショットと、出た文字（コピーできれば文字のまま）を添えてください。
- 打つ場所は 3 つあります。**PowerShell**（スタートメニューで「PowerShell」と打って出る「Windows PowerShell」。管理者ではなく普通に開く）、**Git Bash**（Git for Windows に入っている）、**コマンドプロンプト**（README が受講生に案内している場所。手順 1・2・4・5 だけ）。Git for Windows が無い PC では、Git Bash の列は ― にしてください。
- コマンドのブロックに「PowerShell」「Git Bash」「コマンドプロンプト」と書いてある時は、そのウィンドウで打ちます。
- 手順 1 で PowerShell の `npm -v` が止まった人は、PowerShell を開き直すたびに、手順 1 の `Set-ExecutionPolicy -Scope Process RemoteSigned -Force` を先に打ちます（手順 2 で止まるのを見る時と、手順 9 で Claude Code を開くウィンドウを除く）。

## 守ること

- 普段使っている Vault（保管庫）には tco を使いません。この台本では、試すための新しい Vault を作ります。
- tco は、使う Vault の場所を `C:\Users\<あなたの名前>\.tcorc` に書きます。もう `.tcorc` がある PC では、始める前に名前を変えて退避し、終わったら戻します（手順 0）。
- tco は外と通信しません。npm で入れる時と Claude Code を除き、ネットワークは使いません。

## この台本で見ること（Windows で気をつける所）

不具合と決まったわけではなく、Windows で起きうることです。どの手順で確かめるかを並べます。

| 何 | 起きうること | 確かめる手順 |
| --- | --- | --- |
| PowerShell の実行ポリシー | 新しい Windows の既定（Restricted）では、npm が作る `npm.ps1`・`tco.ps1` が「スクリプトの実行が無効」で止まる | 手順 1 の `npm -v`、手順 2 の `tco --version`・`tco.cmd --version`、手順 9 の PowerShell ツール |
| 日本語の文字化け | tco は UTF-8 で出す。PowerShell が出力を受け取る時は、コンソールの文字コード（日本語の Windows では Shift_JIS）で読むので化けることがある | 手順 5 の最後の 1 行、手順 9 の PowerShell ツール |
| Git Bash のパス | `/c/Users/...` の形のパスが渡る | 手順 4 の Git Bash（`/c/...` と `C:/...` の両方） |
| コマンドプロンプト | README は Windows の受講生にコマンドプロンプトで打つよう案内している。ここでは `tco.cmd` が動く | 手順 1・2・4・5 のコマンドプロンプト |
| ファイルの置き換え | tco は一時ファイルを書いてから置き換える。ウイルス対策や OneDrive がファイルをつかんでいると、`EPERM`・`EBUSY` で止まることがある。tco はやり直さない | 手順 7 のくり返し、手順 10 |
| OneDrive | 「ドキュメント」が OneDrive に入っている人が多い。クラウドにだけあるファイルもある | 手順 10（「空き領域を増やす」でクラウドにだけ置いたノートも読む） |
| 改行 | Windows のエディタで書いたノートは改行が CRLF のことがある | 手順 8 の後の「CRLF のノート」 |
| パスの名前 | ユーザー名や Vault の名前に日本語・空白が入る | 手順 3〜8（Vault の名前 `tco 確認 Vault`） |
| 長い出力 | `--json` の出力が長いと、受け取る側で途中で切れることがある | 手順 9（41 個、Git Bash が無い PC では 37 個のタスク） |

## 手順 0. 始める前に（5 分）

用意する物：

- Windows 11 の PC（日本語の Windows）
- インターネットにつながること（手順 2 で、tco を npm から入れます）
- まだ npm に出していない版を確かめる時だけ、依頼と一緒に受け取った tgz（手順 2）
- Obsidian（デスクトップ版）
- Claude Code（ネイティブ版。入っていなければ PowerShell で `irm https://claude.ai/install.ps1 | iex`。ログインまで済ませる）
- あれば Git for Windows（Git Bash）

PowerShell を開き、次を打って、出た物を「結果の表」の上の「環境」に写します。

```powershell
[Environment]::OSVersion.Version
$PSVersionTable.PSVersion
[Console]::OutputEncoding.WebName
Get-ExecutionPolicy -List
[Environment]::GetFolderPath('MyDocuments')
$env:USERNAME
Test-Path "$HOME\.tcorc"
Get-Command tco -ErrorAction SilentlyContinue
```

- `MyDocuments` が `C:\Users\<名前>\OneDrive\...` なら、「ドキュメント」が OneDrive に入っています（手順 10 で使います）。
- 最後のコマンドが何かを出したら、もう tco が入っています。手順 2 で上書きし、手順 11 で外すので、何も外さずに、出た物を書き写して先に知らせ、ここで止めて返事を待ってください（名前が `tco` だった頃の tco が、`npm link` か `npm install -g` で入っていると、手順 2 の `npm install -g` が `EEXIST` で止まります）。
- `Test-Path` が `True` なら、もう `.tcorc` があります。次の 1 行で退避します（終わったら手順 11 で戻します）。

```powershell
Rename-Item "$HOME\.tcorc" .tcorc.before-check
```

## 手順 1. Node.js を入れる（5 分）

1. <https://nodejs.org/ja> から LTS（推奨版）の Windows Installer（`.msi`）を入れます。途中の選択はすべて既定のまま進めます。もう入っている人は入れ直しません（版だけ書きます）。
2. 開いていた PowerShell と Git Bash を、全部閉じてから開き直します（開き直さないと `node` が見つかりません）。
3. PowerShell・Git Bash・コマンドプロンプトの 3 つで打ちます。

```bash
node -v
npm -v
```

確かめる所：

- `node -v` が `v18` 以上を出す。
- PowerShell の `npm -v` が「このシステムではスクリプトの実行が無効になっているため、ファイル ...\npm.ps1 を読み込むことができません」で止まるか。**止まったら、その文をそのまま「結果の表」に写してから**、次の 1 行を打ち、`npm -v` をもう一度打ちます。この 1 行は、今の PowerShell のウィンドウの中だけでスクリプトを動かせるようにします。PC の設定は変えません（手順 9 で、受講生と同じ既定の設定のまま Claude Code が tco を打つところを見るためです）。PowerShell を閉じて開き直した時は、もう一度打ちます。

```powershell
Set-ExecutionPolicy -Scope Process RemoteSigned -Force
```

## 手順 2. tco を入れる（8 分）

受講生と同じく、npm から入れます。版は `@` の後ろで決めます（依頼に別の版が書いてあれば、下の 2 つの `0.1.0` をその版に変えて打ちます）。受講生は版を付けずに `npm install -g @hiroyaiizuka/tco` と打つので、その時に入る版を、PowerShell の最初の `npm view` で見ます。まだ npm に出していない版を tgz で受け取った人は、この手順の最後の「まだ npm に出していない版の時だけ」を先に読みます。

PowerShell：

```powershell
npm view @hiroyaiizuka/tco version
npm install -g @hiroyaiizuka/tco@0.1.0
tco --version
tco --help
(Get-Command tco).Source
tco.cmd --version
```

Git Bash（もう一度入れます。何度入れても壊れません）：

```bash
npm install -g @hiroyaiizuka/tco@0.1.0
tco --version
tco --help
which tco
```

コマンドプロンプト（入れ直さずに、入った tco を打ちます）：

```bat
tco --version
tco --help
where tco
```

確かめる所：

- `tco --version` が依頼に書いた版（`0.1.0` など）、`tco --help` が `Usage: tco` で始まる説明を出す。
- `npm view` が出す版（受講生に入る版）が、依頼に書いた版と同じか。違う時は、両方を書き写し、進めずに知らせてください。
- PowerShell の `(Get-Command tco).Source` が `...\npm\tco.ps1` か `...\npm\tco.cmd` か（書き写す）。
- 手順 1 で `npm -v` が止まった人は、PowerShell をもう 1 つ開き、`Set-ExecutionPolicy` を打たずに `tco --version` と `tco.cmd --version` を打ちます。`tco --version` が「スクリプトの実行が無効」で止まるか、`tco.cmd --version` が依頼に書いた版を出すかを書きます。

### まだ npm に出していない版の時だけ

依頼と一緒に tgz（例：`hiroyaiizuka-tco-0.1.1.tgz`）を受け取った時だけ読みます。tgz は「ダウンロード」フォルダに置き、PowerShell で `Get-FileHash ~/Downloads/<tgz の名前>` を打って、`Hash` が依頼に書いた SHA-256 と同じかを見ます（違う時は、進めずに知らせてください）。同じなら、上の PowerShell と Git Bash のそれぞれで、`npm install -g @hiroyaiizuka/tco@0.1.0` の行（`0.1.0` を変えていれば、変えた行）の代わりに、次の 2 行を打ちます（`<tgz の名前>` は受け取ったファイルの名前に変えます）。PowerShell の `npm view` は飛ばし、`npm view` の版は比べません。

```bash
cd ~/Downloads
npm install -g ./<tgz の名前>
```

## 手順 3. 新しい Vault を作り、TaskChute を入れる（10 分）

1. Obsidian で「保管庫を管理」→「新しい保管庫を作成」。名前は **`tco 確認 Vault`**（日本語と空白をわざと入れます）、場所は `C:\Users\<あなたの名前>` にします。
2. 設定 → コミュニティプラグイン → 「TaskChute Plus」を入れて有効にします。版は 3.1.1 以上です（設定 → コミュニティプラグインの一覧で見られます）。
3. TaskChute の設定 → 「ゴール」→「ゴール機能を有効化」をオンにします。
4. TaskChute の画面で、今日のタスクを 2 つ（例：`朝のメール`・`資料を読む`）、プロジェクトを 1 つ（例：`講座の準備`）、ゴールを 1 つ（例：`講座を成功させる`）作ります。`資料を読む` をゴールにつなぎます。
5. エクスプローラーで Vault のフォルダを開き、`TaskChute\Tasks` と `TaskChute\Logs` があることを見ます（新しい Vault なので、名前は複数形です）。

## 手順 4. `tco init` → `tco doctor`（8 分）

エクスプローラーで Vault のフォルダを開き、アドレス欄のパスをコピーします。以下の `C:\Users\<名前>\tco 確認 Vault` は、コピーしたパスに置き換えて打ちます。

PowerShell：

```powershell
tco init "C:\Users\<名前>\tco 確認 Vault"
tco doctor
tco doctor --json
```

Git Bash（同じ Vault を、パスの 2 つの書き方で指します。`/c/...` の形は、コピーしたパスの `C:\` を `/c/` に、残りの `\` を `/` に変えた物です）：

```bash
tco init "/c/Users/<名前>/tco 確認 Vault"
tco doctor --json
tco init "C:/Users/<名前>/tco 確認 Vault"
tco doctor --json
```

コマンドプロンプト：

```bat
tco init "C:\Users\<名前>\tco 確認 Vault"
tco doctor
```

確かめる所：

- `tco doctor` の表に `NG` の行が無い。
- `tco doctor --json` の `vault.path` が `C:\Users\<名前>\tco 確認 Vault`、`vault.source` が `~/.tcorc`、`plugin.version` が入れた版、`plugin.taskFolder` が `{"path": "TaskChute/Tasks", "exists": true}`。
- 最後の `checks` の `goals` が、ゴール機能オン・ゴールのフォルダありと出る。
- 日本語（`確認`）が化けていない。

## 手順 5. `tco list`（5 分）

PowerShell・Git Bash・コマンドプロンプトの 3 つで打ちます。

```bash
tco list
tco list --json
```

PowerShell では続けて、出力を PowerShell が受け取った時に化けないかを見ます（Claude Code の PowerShell ツールも、出力をこう受け取ります）。

```powershell
tco list --json | Out-String | ConvertFrom-Json | Select-Object -ExpandProperty tasks | Format-Table name, taskId
```

確かめる所：

- `朝のメール`・`資料を読む` が化けずに出る。
- PowerShell の最後の 1 行で名前が化けた時や、エラーになった時は、その様子を写してから、次の 1 行（README の「Windows で PowerShell を使う人へ」と同じ）を打ってもう一度最後の 1 行を打ち、直るかを書きます。この 1 行は、tco の出力を受け取る時と、tco にパイプで文を渡す時の両方に、そのウィンドウを閉じるまで効きます。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new()
```

## 手順 6. `tco add`（5 分）

Obsidian で今日の一覧を開いたまま、1 行ずつ打ちます。`--dry-run` の後に何も増えないことを確かめてから、次の行を打ちます。

PowerShell：

```powershell
tco add "テスト PowerShell" --dry-run
tco add "テスト PowerShell"
```

Git Bash：

```bash
tco add "テスト Git Bash" --dry-run
tco add "テスト Git Bash"
```

確かめる所：

- `--dry-run` の後は `tco list` にも今日の画面にもタスクが増えない。
- 実際に追加した後、TaskChute Plus 3.1.10 では開いたままの一覧に `テスト PowerShell`・`テスト Git Bash` がそれぞれ出る。行をドラッグ中なら、手を離して少し待つ。

3.1.9 以前や、待っても出ない時は、足し直さず `tco list` で確かめます。一覧にあれば、コマンドパレット（`Ctrl`+`P`）を開いて「今日のタスクを表示」と打ち（英語の画面では `Show today` と打ち）、出てきた「TaskChute Plus: 今日のタスクを表示」（英語の画面では「TaskChute Plus: Show today's tasks」）を選びます。TaskChute のタブを閉じて開き直してもかまいません。再表示が必要だった時は結果の表に書きます。

## 手順 7. `tco start` → `tco stop`（5 分）

PowerShell：

```powershell
tco start "title:テスト PowerShell"
tco stop "title:テスト PowerShell" --comment "PowerShell から止めた"
```

Git Bash：

```bash
tco start "title:テスト Git Bash"
tco stop "title:テスト Git Bash" --comment "Git Bash から止めた"
```

確かめる所：

- `tco start` の後、Obsidian でそのタスクが実行中になる。
- `tco stop` の後、Obsidian でそのタスクが終わり、実行時間とコメントが出る（ログの画面でも見る）。

続けて、ファイルの置き換えが Windows で止まらないかを見るため、3 回くり返します。`EPERM`・`EBUSY`・`EACCES` が 1 回でも出たら、その文を写してください。

PowerShell：

```powershell
1..3 | ForEach-Object { tco add "くり返し PS $_"; tco start "title:くり返し PS $_"; tco stop "title:くり返し PS $_" }
```

Git Bash：

```bash
for n in 1 2 3; do tco add "くり返し Bash $n"; tco start "title:くり返し Bash $n"; tco stop "title:くり返し Bash $n"; done
```

## 手順 8. ゴールのコマンド（5 分）

PowerShell と Git Bash の両方で打ちます。

```bash
tco goal tree
tco goal tree --json
tco context "title:資料を読む" --format prompt
```

確かめる所：

- `tco goal tree` に `講座を成功させる` が化けずに出る。
- `tco context` が、`資料を読む` のゴール（`講座を成功させる`）を日本語で出す。

### 手順 8 の後に：CRLF のノート（5 分）

手順 4 の Vault のまま、PowerShell で打ちます。2 行目の `C:\Users\<名前>\tco 確認 Vault` は、手順 4 でコピーしたパスに置き換えます。

```powershell
tco add "改行 CRLF"
$p = "C:\Users\<名前>\tco 確認 Vault\TaskChute\Tasks\改行 CRLF.md"
[IO.File]::WriteAllText($p, ([IO.File]::ReadAllText($p) -replace "`r?`n", "`r`n"))
tco show "title:改行 CRLF"
tco edit "title:改行 CRLF" --estimate 15
tco show "title:改行 CRLF"
```

確かめる所：

- 1 回目の `tco show` がタスクを出し、`tco edit` が通る。
- 見積が 15 分になったかは、2 回目の `tco show` の `estimate` が `15m` か、Obsidian でそのノートを開いてプロパティの `estimatedMinutes` が `15` かで見ます。TaskChute Plus の今日の一覧には、見積を出す所がありません（3.1.8 で確かめました）。

## 手順 9. Claude Code に頼む（15 分）

1. 30 件以上のタスクで長い出力も見るため、手順 8 まで使った PowerShell のウィンドウで、次の 1 行を打ってタスクを 30 個足します（1〜2 分かかります）。

   ```powershell
   1..30 | ForEach-Object { tco add "長い一覧 $_" }
   ```

2. PowerShell を新しく開き、**`Set-ExecutionPolicy` は打たずに**、`cd ~` してから `claude` で Claude Code を開きます。手順 1 の 1 行を打ったウィンドウから開くと、その設定が Claude Code にも受け継がれ、受講生と同じ条件で見られません。ここから先は、この Claude Code で進めます。
3. README の「Claude Code に使い方を教える」のとおり、`~/.claude/skills/tco/SKILL.md` を作ります。README の該当のブロックを Claude Code に貼り、「この中身で `~/.claude/skills/tco/SKILL.md` を作って」と頼みます（[README の「Claude Code に使い方を教える」](https://github.com/hiroyaiizuka/tco/blob/main/README.md#claude-code-に使い方を教える)）。Claude Code がファイルを作ってよいかを聞いてきたら、許可します（`claude -p` で頼むと許可を聞けないので、ファイルを作れずに終わります。`claude` で開いた対話の画面で頼みます）。
4. 次の 3 つを順に頼みます。それぞれ、Claude Code がどのツール（Bash か PowerShell）で tco を打ったか、日本語のタスク名が化けずに返ってきたかを書きます。
   - 「今日のタスクを見て」
   - 「tco list --json を PowerShell ツールで打って、今日のタスクの数と、名前が『長い一覧』で始まるタスクの数を数えて」（どちらのツールを使うかは Claude Code が決めます。PowerShell で受けた時を必ず見るため、ツールを名指しします）
   - 「tco list --json を Bash ツールで打って、同じく数えて」（Git for Windows が無い PC では ―）
5. PowerShell ツールで打った時に「スクリプトの実行が無効」で止まったかを書きます。Claude Code の公式文書には、PowerShell ツールは実行ポリシーを Bypass にして PowerShell を起動するとあるので、止まらないはずです。止まった時は、Claude Code が何をしたか（`tco.cmd` に変えた、`Set-ExecutionPolicy` を打とうとした、など）も書きます。手順 0 の `CurrentUser` と `LocalMachine` が `Undefined`・`Restricted` の PC なら、README の「Windows で PowerShell を使う人へ」の 1 行を打っていない受講生と同じ条件です（打った受講生は、`CurrentUser` が `RemoteSigned` になり、Claude Code の外の PowerShell でも止まりません）。
6. 数が合うかを見ます。今日のタスクは、手順 3 の 2 つ・手順 6 の 2 つ・手順 7 のくり返し 6 つ・CRLF のノート 1 つ・長い一覧 30 個で、41 個です。Git Bash が無い PC では、手順 6・7 の Git Bash の分（4 つ）が無いので 37 個です（タスクを足し引きした時は、その分を足し引きします）。

## 手順 10. OneDrive の中の Vault（12 分）

手順 0 で `MyDocuments` が OneDrive の下だった人だけです。そうでない人は「結果の表」を ― にします。

1. Obsidian で、場所を「ドキュメント」（OneDrive の中）にして、新しい保管庫 `tco OneDrive Vault` を作り、手順 3 の 2〜3 と同じく TaskChute を入れて、タスクを 1 つ作ります。
2. PowerShell で、手順 4〜7 をこの Vault でくり返します。

```powershell
tco init "$([Environment]::GetFolderPath('MyDocuments'))\tco OneDrive Vault"
tco doctor --json
tco list --json
tco add "OneDrive テスト"
tco start "title:OneDrive テスト"
tco stop "title:OneDrive テスト" --comment "OneDrive の中で止めた"
1..3 | ForEach-Object { tco add "OneDrive くり返し $_"; tco start "title:OneDrive くり返し $_"; tco stop "title:OneDrive くり返し $_" }
```

続けて、クラウドにだけあるノートを読めるかを見ます。開いたままの Obsidian がノートを手元に戻してしまわないよう、Obsidian では先に別の保管庫（`tco 確認 Vault`）に切り替えておきます。

1. エクスプローラーでこの Vault の `TaskChute\Tasks` を開き、`OneDrive テスト.md` を右クリック →「空き領域を増やす」を選びます。同期が終わるまで、このメニューは出ないことがあります。
2. 状態のアイコンが雲だけになったのを見てから、PowerShell で `tco list --json` を打ちます。
3. もう一度 `OneDrive テスト.md` で「空き領域を増やす」をして、雲だけになったのを見てから、`tco show "title:OneDrive テスト"` を打ちます（1 回読むとファイルが手元に戻るので、打つ前ごとにクラウドだけにします）。

```powershell
tco list --json
tco show "title:OneDrive テスト"
```

確かめる所：手順 4〜7 と同じです。`EPERM`・`EBUSY`・`EACCES` が出たら、その文を写してください。「空き領域を増やす」の後も、`tco list` と `tco show` が `OneDrive テスト` を出すかを書きます。

## 手順 11. 片づける（3 分）

PowerShell：

```powershell
npm rm -g @hiroyaiizuka/tco
Remove-Item "$HOME\.tcorc"
```

- 手順 0 で `.tcorc` を退避した人は、続けて `Rename-Item "$HOME\.tcorc.before-check" .tcorc` で戻します。
- 手順 1 の実行ポリシーは、PowerShell のウィンドウを閉じれば元に戻っています。
- 試しに作った Vault（`tco 確認 Vault`・`tco OneDrive Vault`）は、Obsidian の「保管庫を管理」から外し、フォルダを消してかまいません。
- `~/.claude/skills/tco/SKILL.md` は、残しても消してもかまいません。

## CI で先に通している所

実機の前に、GitHub Actions の `windows-latest`（英語の Windows Server）で、この台本の人の要らない所を毎回流しています（`.github/workflows/check.yml` の `install-smoke`、中身は `scripts/install-smoke/`）。npm pack した tgz を、一時フォルダの HOME と新しい Vault（名前に日本語と空白）に入れ、Windows PowerShell 5.1・PowerShell 7・Git Bash のそれぞれで、手順 2・4・5・6・7・CRLF のノート・30 件の長い出力を打ちます。Git Bash では `/tmp/...`・`/c/...`・`C:/...` の 3 つの形で `tco init` します。PowerShell からは、コマンドプロンプト（`cmd.exe`）でも `tco init`・`tco doctor`・`tco add`・`tco list` を日本語の名前で打ちます。実行ポリシーは、PowerShell の中だけ Restricted にして、`tco.ps1` が止まり `tco.cmd` が通ることを見ます。CI が入れるのは、そのコミットから npm pack した tgz で、npm に出た物そのものではありません（npm から入れて動くかは、実機の手順 2 で見ます）。CI のログには、作った tgz の SHA-256 も出るので、まだ npm に出していない版を tgz で実機に渡す時は、同じ物かを見比べられます。

CI の PowerShell は、出力を UTF-8 で受け取る設定で動いています。日本語の Windows と同じ Shift_JIS（コードページ 932）に切り替えて `tco list --json` を受け取ると、Windows PowerShell 5.1 でも PowerShell 7 でも日本語の名前が化けました（2026-12-18 の CI。CI はこれを落ちとせず、記録だけします）。実機の手順 5 の最後の 1 行と、手順 9 の PowerShell ツールで、同じことが起きるかを見てください。日本語の本文をパイプで tco に渡す形も毎回打ちます。README の「Windows で PowerShell を使う人へ」の 1 行を先に打てばそのまま書かれることは、違えば落とします。何も打たずに渡した時（Windows PowerShell 5.1 では `?` に変わりました。2026-12-24 の CI）は、本文がそのまま書かれたかを記録するだけです。

CI では見られないのは、日本語の Windows そのもの、Obsidian の画面、Claude Code、OneDrive、ウイルス対策です。実機ではここを中心に見てください。

## 結果の表

環境（手順 0 と手順 2 で写した物）：

| 項目 | 値 |
| --- | --- |
| Windows の版（`OSVersion`） | |
| Windows PowerShell の版（`PSVersion`） | |
| コンソールの文字コード（`OutputEncoding`） | |
| 実行ポリシー（`Get-ExecutionPolicy -List` の `CurrentUser` と `LocalMachine`） | |
| Node.js の版（`node -v`）・npm の版（`npm -v`） | |
| もとから入っていた tco（手順 0 の `Get-Command tco` が出した物。無ければ ―） | |
| 入れた tco の版（手順 2 の `tco --version`）と入れ方（npm か tgz か。npm なら `npm view` の版、tgz なら `Get-FileHash` の `Hash`） | |
| Git for Windows の版（Git Bash で `git --version`） | |
| Claude Code の版（`claude --version`） | |
| ユーザー名に日本語・空白があるか | |
| 「ドキュメント」が OneDrive の中か | |
| ウイルス対策（Defender 以外があれば名前） | |
| TaskChute Plus の版 | |

結果（○ 通った・× 止まった・― 試していない）：

| 手順 | PowerShell | Git Bash | コマンドプロンプト | Claude Code | メモ（× の時は出た文字とスクリーンショット） |
| --- | --- | --- | --- | --- | --- |
| 1. Node.js（`node -v`・`npm -v`、実行ポリシーで止まったか） | | | | ― | |
| 2. tco を入れる（`--version`・`--help`、`tco.ps1` か `tco.cmd` か） | | | | ― | |
| 3. 新しい Vault・TaskChute・ゴール機能オン | ― | ― | ― | ― | Obsidian の画面で |
| 4. `tco init` → `tco doctor`（Git Bash は `/c/...` と `C:/...`） | | | | ― | |
| 5. `tco list`（画面・`--json`・PowerShell が受け取った時） | | | | ― | |
| 6. `tco add`（`--dry-run` で増えない・追加後は自動で出たか、再表示が必要だったか） | | | ― | ― | |
| 7. `tco start` → `tco stop`（画面とログ・3 回のくり返し） | | | ― | ― | |
| 8. `tco goal tree`・`tco context --format prompt` | | | ― | ― | |
| 9. 「今日のタスクを見て」（化けたか） | ― | ― | ― | | どのツールで打ったか |
| 9. PowerShell ツールで 41 個（37 個）を数える（実行ポリシーで止まったか） | ― | ― | ― | | |
| 9. Bash ツールで 41 個を数える | ― | ― | ― | | |
| 10. OneDrive の中の Vault で 4〜7、「空き領域を増やす」の後の `list`・`show` | | ― | ― | ― | |
| CRLF のノート（`tco show`・`tco edit`・見積 `15m`） | | ― | ― | ― | |
| 11. 片づけ | | ― | ― | ― | |
