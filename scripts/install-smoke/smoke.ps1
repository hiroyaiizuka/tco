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

# Windows PowerShell pipes to a command in ASCII until $OutputEncoding says otherwise, so Japanese
# text reaches the note as '?' (LEV-636). README.md has one line to type first. Every option that
# takes '-' reads stdin through src/utils/textInput.ts, so --body-file - stands for all of them.
Write-Host '== Japanese text through a pipe'
$body = '# 日本語の本文', '二行目'
$pipeId = (tco add 'パイプ' --json | Json).taskId
$pipeNote = Join-Path $tasks 'パイプ.md'
$bodyFile = Join-Path $root 'body.md'
# Ordinal: a culture-aware comparison does not see a U+FEFF left at the start of the body.
function BodyArrived { (Utf8 $pipeNote).EndsWith("---`n$($body -join "`n")`n", [StringComparison]::Ordinal) }
function ResetBody { tco edit $pipeId --body 'before' --json | Out-Null }

# Reported, not checked, like the console in Shift_JIS above.
$body | tco edit $pipeId --body-file - --json | Out-Null
Write-Host "with `$OutputEncoding as it starts ($($OutputEncoding.WebName)), tco exits $LASTEXITCODE and the Japanese body is intact: $(BodyArrived)"

$line = '$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new()'
Check 'README.md gives the line typed next' { (Utf8 (Join-Path $PSScriptRoot '..\..\README.md')).Contains("`n$line`n") }
$startEncoding = $OutputEncoding
# Asked of Windows: [Console] answers with the encoding it was last given.
Add-Type -Namespace Smoke -Name Console -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern uint GetConsoleCP();
[DllImport("kernel32.dll")] public static extern uint GetConsoleOutputCP();
'@
# 932 is the console of Japanese Windows; in 65001 Windows PowerShell puts a BOM of its own in the pipe.
foreach ($codePage in 932, 65001) {
  $OutputEncoding = $startEncoding
  [Console]::InputEncoding = [Console]::OutputEncoding = [Text.Encoding]::GetEncoding($codePage)
  Check "the console is in $codePage" { [Smoke.Console]::GetConsoleCP() -eq $codePage -and [Smoke.Console]::GetConsoleOutputCP() -eq $codePage }
  . ([scriptblock]::Create($line))
  foreach ($command in 'tco', 'tco.cmd') {
    ResetBody
    $body | & $command edit $pipeId --body-file - --json | Out-Null
    Check "after that line, $command writes the piped body as it is (console $codePage)" { BodyArrived }
  }
  Check "after that line, PowerShell reads the Japanese tco prints (console $codePage)" { (tco show $pipeId --json | Json).name -ceq 'パイプ' }
}
$OutputEncoding = $startEncoding
[Console]::InputEncoding = $consoleInput

$body | Out-File $bodyFile
ResetBody
tco edit $pipeId --body-file $bodyFile --json | Out-Null
Write-Host "a file from Out-File without -Encoding: tco exits $LASTEXITCODE and the Japanese body is intact: $(BodyArrived)"
Check 'a file from Out-File -Encoding UTF8 is written as it is by --body-file <path>' {
  ResetBody
  $body | Out-File -Encoding UTF8 $bodyFile
  tco edit $pipeId --body-file $bodyFile --json | Out-Null
  BodyArrived
}
Check 'a file from Set-Content -Encoding UTF8 is written as it is by --body-file <path>' {
  ResetBody
  $body | Set-Content -Encoding UTF8 $bodyFile
  tco edit $pipeId --body-file $bodyFile --json | Out-Null
  BodyArrived
}
$env:SMOKE_BODY = $bodyFile
$env:SMOKE_TASK = $pipeId
Check 'the Command Prompt hands over that file by its path' {
  ResetBody
  InCmd 'tco edit "%SMOKE_TASK%" --body-file "%SMOKE_BODY%" --json' | Out-Null
  BodyArrived
}
Check 'the Command Prompt pipes that file as it is' {
  ResetBody
  InCmd 'type "%SMOKE_BODY%" | tco edit "%SMOKE_TASK%" --body-file - --json' | Out-Null
  BodyArrived
}

# skills/import.md: in PowerShell, single quotes, with '' for a quote inside.
Check 'a quoted --source-id keeps its quote, # and space' {
  $dry = tco add 'ISS-12 設計' --source tracker --source-id 'it''s ISS-12#設計の 下書き' --dry-run --json | Json
  $dry.externalId -ceq 'it''s ISS-12#設計の 下書き'
}

# skills/tco.md, skills/import.md and docs/commands.md: text that starts with '-' goes after '--', in quotes
# for tco (PowerShell drops a bare -- on its way to tco.ps1) and bare for tco.cmd. Each check reads the text back.
Write-Host '== text that starts with -'
function Same([string]$got, [string]$want) { [string]::Equals($got, $want, [StringComparison]::Ordinal) }
$dashName = '-1日 締切の確認'
Check 'tco add takes a name that starts with - after ''--''' {
  Same (tco add --source tracker --source-id 'ISS-13' --dry-run --json '--' '-1日 締切の確認' | Json).name $dashName
}
Check 'tco.cmd add takes it after a bare --' {
  Same (tco.cmd add --source tracker --source-id 'ISS-13' --dry-run --json -- '-1日 締切の確認' | Json).name $dashName
}
Check 'tco start before that comment' { (tco start $pipeId --json | Json).success }
# Two spaces: a text that arrived as separate words would be joined with one.
Check 'tco comment takes a text that starts with - after ''--''' {
  $said = tco comment --json '--' $pipeId '- 半分  まで' | Json
  $said.success -and (Same $said.taskId $pipeId) -and (Same $said.comment.text '- 半分  まで')
}
# The vault has no such project: the answer has to name it as it was typed.
function NotFoundAsTyped($none) { $none.code -ceq 'not_found' -and $none.error.StartsWith('Project not found: "-1日 プロジェクト"', [StringComparison]::Ordinal) }
Check 'tco project show takes a project that starts with - after ''--''' { NotFoundAsTyped (tco project show --json '--' '-1日 プロジェクト' | Json) }
Check 'tco.cmd project show takes it after a bare --' { NotFoundAsTyped (tco.cmd project show --json -- '-1日 プロジェクト' | Json) }

[Console]::OutputEncoding = $consoleEncoding
if ($script:failures -gt 0) {
  Write-Host "$($script:failures) check(s) failed"
  exit 1
}
Write-Host 'all checks passed'
# GitHub ends the step with $LASTEXITCODE, still 1 from a tco that was meant to fail above.
exit 0
