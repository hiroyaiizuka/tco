# The steps of docs/windows-check.md that need no person, typed in PowerShell as a
# student types them: install the npm tarball, then init, doctor, list, add, start
# and stop on a new vault. HOME, USERPROFILE, the npm prefix and cache and the vault
# are all in a new temp folder; the script stops before installing if Node would
# still take another folder as the home folder. Runs in Windows PowerShell 5.1 and
# PowerShell 7. Saved as UTF-8 with a BOM: without one, Windows PowerShell reads the
# Japanese names below in the ANSI code page.
#
# No --vault and no TCO_VAULT_PATH, on purpose: doctor has to find the vault through
# the ~/.tcorc that init wrote, as a student's does. The temp HOME and USERPROFILE and
# the home-folder check keep the real ~/.tcorc out of reach. The temp folder is left in
# place for a look after a failure. Run by hand, use a PowerShell window you close
# afterwards: HOME, USERPROFILE, PATH, the npm settings and the execution policy of the
# window stay pointed at the temp folder.
#
#   scripts/install-smoke/smoke.ps1 -Tarball <tco tarball> -Version <expected version>
param(
  [Parameter(Mandatory = $true)][string]$Tarball,
  [Parameter(Mandatory = $true)][string]$Version
)
# Windows PowerShell turns what a native command writes to stderr into errors; with
# 'Stop' npm's warnings would end the script. Exit codes are checked by hand instead.
$ErrorActionPreference = 'Continue'
$script:failures = 0

function Pass([string]$what) { Write-Host "ok   $what" }
function Fail([string]$what) { Write-Host "FAIL $what"; $script:failures++ }
function Check([string]$what, [scriptblock]$test) {
  try { if (& $test) { Pass $what } else { Fail $what } } catch { Fail "$what ($_)" }
}
# Windows PowerShell hands ConvertFrom-Json one line at a time; JSON spans many.
function Json { ($input | Out-String) | ConvertFrom-Json }
function Utf8([string]$path) { [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8) }

$root = Join-Path ([IO.Path]::GetTempPath()) ('tco-smoke-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$homeDir = Join-Path $root 'home'
$prefix = Join-Path $root 'prefix'
$vault = Join-Path $root 'テスト 用 Vault'
$tasks = Join-Path $vault 'TaskChute\Tasks'
$logs = Join-Path $vault 'TaskChute\Logs'
$plugin = Join-Path $vault '.obsidian\plugins\taskchute-plus'
Write-Host "working in $root"
New-Item -ItemType Directory -Force -Path $homeDir, $tasks, $logs, $plugin | Out-Null
[IO.File]::WriteAllText((Join-Path $plugin 'data.json'), '{"locationMode":"vaultRoot"}')

$env:HOME = $homeDir
$env:USERPROFILE = $homeDir
$env:npm_config_prefix = $prefix
$env:npm_config_cache = Join-Path $root 'npm-cache'
$env:npm_config_update_notifier = 'false'
$env:npm_config_audit = 'false'
$env:npm_config_fund = 'false'
Remove-Item Env:TCO_VAULT_PATH, Env:TCO_READONLY -ErrorAction SilentlyContinue

$nodeHome = node -e 'process.stdout.write(require(''os'').homedir())'
if ($nodeHome -ne $homeDir) {
  Write-Host "Node takes $nodeHome as the home folder, not $homeDir; tco init would write the real ~/.tcorc. Stopping."
  exit 2
}
$env:PATH = "$prefix;$env:PATH"
# PowerShell reads what tco prints in the console's encoding; tco prints UTF-8.
$consoleEncoding = [Console]::OutputEncoding
$consoleInput = [Console]::InputEncoding
[Console]::OutputEncoding = [Text.Encoding]::UTF8

Write-Host "== PowerShell $($PSVersionTable.PSVersion) ($($PSVersionTable.PSEdition)), console output encoding $($consoleEncoding.WebName)"

Write-Host '== 1. node and npm'
node -v
npm -v
Write-Host "npm is $((Get-Command npm).Source)"

Write-Host '== 2. install'
npm install -g $Tarball
if ($LASTEXITCODE -ne 0) { Write-Host 'npm install -g failed; stopping before another tco on PATH answers for it'; exit 2 }
$installed = Get-Command tco -ErrorAction SilentlyContinue
if (-not $installed -or -not $installed.Source.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
  Write-Host "tco resolves to $($installed.Source), not the one installed in $prefix. Stopping."
  exit 2
}
Write-Host "tco is $((Get-Command tco).Source)"
Check "tco --version prints $Version" { (tco --version) -eq $Version }
Check 'tco --help prints the usage' { (tco --help | Out-String) -match 'Usage: tco' }

Write-Host '== execution policy'
Write-Host (Get-ExecutionPolicy -List | Out-String)
$viaScript = (Get-Command tco).Source -like '*.ps1'
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Restricted -Force
$blocked = $false
try { $ErrorActionPreference = 'Stop'; tco --version | Out-Null } catch { $blocked = $true; Write-Host "with Restricted, tco says: $($_.Exception.Message)" } finally { $ErrorActionPreference = 'Continue' }
if ($viaScript) { Check 'with Restricted, tco (tco.ps1) is refused as a student on a new Windows sees it' { $blocked } }
else { Write-Host 'tco does not resolve to tco.ps1, so Restricted cannot stop it' }
$npmBlocked = $false
try { $ErrorActionPreference = 'Stop'; npm -v | Out-Null } catch { $npmBlocked = $true } finally { $ErrorActionPreference = 'Continue' }
Write-Host "with Restricted, npm is refused: $npmBlocked"
Check 'with Restricted, tco.cmd still runs' { (tco.cmd --version) -eq $Version }
Set-ExecutionPolicy -Scope Process -ExecutionPolicy RemoteSigned -Force
Check 'with RemoteSigned, tco runs' { (tco --version) -eq $Version }

Write-Host '== 4. init and doctor'
Check 'tco init takes the Windows path' { (tco init $vault --json | Json).vaultPath -eq $vault }
$doctor = tco doctor --json | Json
Check 'tco doctor finds the vault through ~/.tcorc' { $doctor.vault.source -eq '~/.tcorc' -and $doctor.vault.path -eq $vault }
Check 'tco doctor reads TaskChute/Tasks of a new vault' { $doctor.plugin.taskFolder.path -eq 'TaskChute/Tasks' -and $doctor.plugin.taskFolder.exists }
Check 'tco doctor has no NG check' { @($doctor.checks).Count -gt 0 -and @($doctor.checks | Where-Object { -not $_.ok }).Count -eq 0 }

Write-Host '== 6. add'
Check 'tco add --dry-run writes nothing' { (tco add 'テスト' --dry-run --json | Json).dryRun -and @(Get-ChildItem $tasks).Count -eq 0 }
$name = 'テスト 日本語のタスク'
$id = (tco add $name --json | Json).taskId
Check 'tco add writes the note under its Japanese name' { Test-Path -LiteralPath (Join-Path $tasks "$name.md") }

Write-Host '== 5. list'
# Japanese Windows starts the console in Shift_JIS (code page 932). Reported, not checked:
# docs/windows-check.md step 5 has a person see it on a real Japanese Windows.
try {
  [Console]::OutputEncoding = [Text.Encoding]::GetEncoding(932)
  $sjis = (tco list --json | Out-String) -match [regex]::Escape($name)
  Write-Host "with the console in Shift_JIS as on Japanese Windows, the Japanese name read back is intact: $sjis"
} catch { Write-Host "could not put the console in Shift_JIS: $_" }
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Check 'tco list --json carries the Japanese name' { (tco list --json | Json).tasks[0].name -eq $name }

Write-Host '== 7. start and stop'
Check 'tco start' { (tco start $id --json | Json).success }
$comment = '日本語のコメント'
Check 'tco stop --comment' { (tco stop $id --comment $comment --json | Json).success }
Check 'the comment is in the log in UTF-8' {
  @(Get-ChildItem -LiteralPath $logs -Recurse -File | Where-Object { (Utf8 $_.FullName).Contains($comment) }).Count -gt 0
}

# README tells Windows students to type in the Command Prompt: cmd.exe runs tco.cmd.
# The Japanese words reach cmd.exe through environment variables, so the batch file
# itself stays ASCII whatever code page cmd.exe reads it in.
Write-Host '== Command Prompt'
$batch = Join-Path $root 'step.cmd'
function InCmd([string]$line) {
  [IO.File]::WriteAllText($batch, "@call $line`r`n")
  cmd /d /c $batch
}
$env:SMOKE_VAULT = $vault
$env:SMOKE_NAME = 'コマンドプロンプト のタスク'
Check 'tco init in the Command Prompt takes the Japanese path' { (InCmd 'tco init "%SMOKE_VAULT%" --json' | Json).vaultPath -eq $vault }
Check 'tco doctor in the Command Prompt finds the vault' { (InCmd 'tco doctor --json' | Json).vault.path -eq $vault }
Check 'tco add in the Command Prompt takes the Japanese name' { (InCmd 'tco add "%SMOKE_NAME%" --json' | Json).name -eq $env:SMOKE_NAME }
Check 'tco list in the Command Prompt carries it' { @((InCmd 'tco list --json' | Json).tasks | Where-Object { $_.name -eq $env:SMOKE_NAME }).Count -eq 1 }

Write-Host '== file replacement, three more times'
foreach ($n in 1..3) {
  $again = (tco add "くり返し $n" --json | Json).taskId
  Check "add, start and stop round $n" { (tco start $again --json | Json).success -and (tco stop $again --json | Json).success }
}

Write-Host '== CRLF note'
$crlfName = '改行 CRLF'
tco add $crlfName --json | Out-Null
$crlf = Join-Path $tasks "$crlfName.md"
[IO.File]::WriteAllText($crlf, ((Utf8 $crlf) -replace "`r?`n", "`r`n"), (New-Object Text.UTF8Encoding $false))
Check 'the note has CRLF line ends' { (Utf8 $crlf).Contains("`r`n") }
Check 'tco show reads a CRLF note' { (tco show "title:$crlfName" --json | Json).name -eq $crlfName }
Check 'tco edit writes a CRLF note' {
  (tco edit "title:$crlfName" --estimate 15 --json | Json).success -and (tco show "title:$crlfName" --json | Json).estimatedMinutes -eq 15
}

Write-Host '== long output'
foreach ($n in 1..30) { tco add "長い一覧 $n" --json | Out-Null }
Check 'tco list --json through a pipe holds all 30 of the long list' { @((tco list --json | Json).tasks | Where-Object { $_.name.StartsWith('長い一覧 ') }).Count -eq 30 }

# LEV-636, measuring only: what reaches tco's stdin, and then the note, when Japanese text is piped to it.
Write-Host '== Japanese text through a pipe (reported, not checked)'
function Show([string]$text) {
  -join ($text.ToCharArray() | ForEach-Object {
    $code = [int]$_
    if ($code -eq 13) { '\r' } elseif ($code -eq 10) { '\n' } elseif ($code -lt 32 -or $code -gt 126) { '\u{0:x4}' -f $code } else { $_ }
  })
}
function Describe($encoding) { "$($encoding.WebName) (preamble $($encoding.GetPreamble().Length))" }
Write-Host "this process: `$OutputEncoding $(Describe $OutputEncoding), [Console]::InputEncoding $(Describe $consoleInput), [Console]::OutputEncoding $(Describe $consoleEncoding), [Text.Encoding]::Default $(Describe ([Text.Encoding]::Default))"
$shellExe = (Get-Process -Id $PID).Path
& $shellExe -NoProfile -Command '''a new window: $OutputEncoding '' + $OutputEncoding.WebName + '', in '' + [Console]::InputEncoding.WebName + '', out '' + [Console]::OutputEncoding.WebName'
$stdinHex = Join-Path $root 'stdin-hex.js'
[IO.File]::WriteAllText($stdinHex, "const c = []; process.stdin.on('data', d => c.push(d)).on('end', () => console.log(Buffer.concat(c).toString('hex')));")
$pipeName = 'pipe target'
$pipeId = (tco add $pipeName --json | Json).taskId
$pipeNote = Join-Path $tasks "$pipeName.md"
function NoteBody { ((Utf8 $pipeNote) -split '(?m)^---\r?\n', 3)[2] }
function Report([string]$label, [scriptblock]$edit) {
  tco edit $pipeId --body 'before' --json | Out-Null
  $global:LASTEXITCODE = $null
  $said = (& $edit 2>&1 | Out-String) -replace '\s+', ' '
  $exit = $LASTEXITCODE
  $why = if ($exit -ne 0) { " said $(Show $said)" } else { '' }
  Write-Host "  $label -> exit $exit, body [$(Show (NoteBody))]$why"
}
$one = '日本語の本文'
$two = '一行目', '二行目'
$withLf = "一行目`n二行目"
Write-Host "  expected: [$(Show $one)], [$(Show ($two -join '|'))]"
$utf8 = [Text.Encoding]::UTF8
$noBom = New-Object Text.UTF8Encoding $false
# PowerShell 7 knows code page 932 on its own too; the console check above has already used it.
$shiftJis = [Text.Encoding]::GetEncoding(932)
$defaultOut = $OutputEncoding
$settings = @(
  @{ name = 'nothing typed'; out = $defaultOut; conIn = $consoleInput; conOut = $consoleEncoding },
  @{ name = 'nothing typed, console 932'; out = $defaultOut; conIn = $shiftJis; conOut = $shiftJis },
  @{ name = 'only [Console]::OutputEncoding = UTF8'; out = $defaultOut; conIn = $consoleInput; conOut = $utf8 },
  @{ name = 'only $OutputEncoding = UTF8'; out = $utf8; conIn = $consoleInput; conOut = $consoleEncoding },
  @{ name = 'only $OutputEncoding = UTF8, console 932'; out = $utf8; conIn = $shiftJis; conOut = $shiftJis },
  @{ name = '$OutputEncoding = [Console]::OutputEncoding = UTF8, console input 932'; out = $utf8; conIn = $shiftJis; conOut = $utf8 },
  @{ name = '$OutputEncoding = UTF8, console 65001 both'; out = $utf8; conIn = $utf8; conOut = $utf8 },
  @{ name = '$OutputEncoding = UTF8 without BOM, console 65001 both'; out = $noBom; conIn = $utf8; conOut = $utf8 }
)
foreach ($setting in $settings) {
  try {
    [Console]::InputEncoding = $setting.conIn
    [Console]::OutputEncoding = $setting.conOut
    $OutputEncoding = $setting.out
    Write-Host "-- $($setting.name): `$OutputEncoding $(Describe $OutputEncoding), in $(Describe ([Console]::InputEncoding)), out $(Describe ([Console]::OutputEncoding))"
    Write-Host "  bytes, one string: $($one | node $stdinHex)"
    Write-Host "  bytes, two lines: $($two | node $stdinHex)"
    Report 'one string | tco' { $one | tco edit $pipeId --body-file - --json }
    Report 'one string | tco.cmd' { $one | tco.cmd edit $pipeId --body-file - --json }
    Report 'two lines | tco' { $two | tco edit $pipeId --body-file - --json }
    Report 'one string with LF inside | tco' { $withLf | tco edit $pipeId --body-file - --json }
  } catch { Write-Host "  could not run: $_" }
}
$OutputEncoding = $defaultOut
[Console]::InputEncoding = $consoleInput
[Console]::OutputEncoding = $utf8

Write-Host '-- a file, then --body-file <path>, nothing typed'
$file = Join-Path $root 'body.md'
$writers = [ordered]@{
  'Out-File' = { $two | Out-File $file }
  '>' = { $two > $file }
  'Set-Content' = { $two | Set-Content $file }
  'Out-File -Encoding UTF8' = { $two | Out-File -Encoding UTF8 $file }
  'Set-Content -Encoding UTF8' = { $two | Set-Content -Encoding UTF8 $file }
  'Shift_JIS bytes, as Set-Content would write them on a Japanese Windows' = { [IO.File]::WriteAllText($file, ($two -join "`r`n"), $shiftJis) }
  'UTF-8 without a BOM, as an editor saves it' = { [IO.File]::WriteAllText($file, ($two -join "`r`n"), $noBom) }
}
foreach ($writer in $writers.Keys) {
  & $writers[$writer]
  Report $writer { tco edit $pipeId --body-file $file --json }
}
Write-Host '-- that last file through Get-Content and a pipe'
$OutputEncoding = $utf8
Report 'Get-Content | tco, $OutputEncoding = UTF8' { Get-Content $file | tco edit $pipeId --body-file - --json }
Report 'Get-Content -Encoding UTF8 | tco, $OutputEncoding = UTF8' { Get-Content -Encoding UTF8 $file | tco edit $pipeId --body-file - --json }
$OutputEncoding = $defaultOut
Report 'Get-Content -Encoding UTF8 | tco, nothing typed' { Get-Content -Encoding UTF8 $file | tco edit $pipeId --body-file - --json }

Write-Host '-- the vault path tco init asks for, through a pipe'
$said = ($vault | tco init --json 2>&1 | Out-String) -replace '\s+', ' '
Write-Host "  nothing typed -> exit $LASTEXITCODE, said $(Show $said)"
Write-Host "  ~/.tcorc: $(Show (Utf8 (Join-Path $homeDir '.tcorc')))"
tco init $vault --json | Out-Null

Write-Host '-- the quoting skills/import.md describes for PowerShell'
$today = (Get-Date).ToString('yyyy-MM-dd')
foreach ($command in 'tco', 'tco.cmd') {
  $dry = & $command add 'ISS-12 設計''の下書き' --date $today --source tracker --source-id 'it''s ISS-12#設計の 下書き' --dry-run --json | Json
  Write-Host "  $command, quote and # -> id intact $($dry.externalId -ceq 'it''s ISS-12#設計の 下書き'), name intact $($dry.name -ceq 'ISS-12 設計''の下書き')"
}
$said = (tco add --date $today --source tracker --source-id 'dash' --dry-run --json -- '-1日 締切の確認' 2>&1 | Out-String) -replace '\s+', ' '
Write-Host "  tco -- -> exit $LASTEXITCODE, said $(Show $said)"
$said = (tco.cmd add --date $today --source tracker --source-id 'dash' --dry-run --json -- '-1日 締切の確認' 2>&1 | Out-String) -replace '\s+', ' '
Write-Host "  tco.cmd -- -> exit $LASTEXITCODE, said $(Show $said)"
$said = (tco add --date $today --source tracker --source-id 'dash' --dry-run --json '--' '-1日 締切の確認' 2>&1 | Out-String) -replace '\s+', ' '
Write-Host "  tco '--' -> exit $LASTEXITCODE, said $(Show $said)"

[Console]::OutputEncoding = $consoleEncoding
if ($script:failures -gt 0) {
  Write-Host "$($script:failures) check(s) failed"
  exit 1
}
Write-Host 'all checks passed'
