#!/usr/bin/env bash
# The steps of docs/windows-check.md that need no person, typed in bash as a
# student types them in Git Bash: install the npm tarball, then init, doctor,
# list, add, start and stop on a new vault. HOME, USERPROFILE, the npm prefix and
# cache and the vault are all in a new temp folder; the script stops before
# installing if Node would still take another folder as the home folder.
#
# No --vault and no TCO_VAULT_PATH, on purpose: doctor has to find the vault
# through the ~/.tcorc that init wrote, as a student's does. The temp HOME and
# the home-folder check keep the real ~/.tcorc out of reach. The temp folder is
# left in place for a look after a failure.
#
#   scripts/install-smoke/smoke.sh <tco tarball> <expected version>
# No -e: a failing command shows up as a FAIL line, and the checks after it still run.
set -uo pipefail

tarball=$1
version=$2
windows=false
case "$(uname -s)" in MINGW* | MSYS* | CYGWIN*) windows=true ;; esac

# Node on Windows takes paths in Windows form; Git Bash hands them over in POSIX form.
native() { if $windows; then cygpath -w "$1"; else printf '%s' "$1"; fi; }

failures=0
pass() { printf 'ok   %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; failures=$((failures + 1)); }
check() { if eval "$2"; then pass "$1"; else fail "$1"; fi; }
# Reads a field of the JSON on stdin, e.g. field '.vault.path'.
field() { node -e '
  let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
    let v = JSON.parse(s);
    for (const k of process.argv[1].split(".").filter(Boolean)) v = v?.[k];
    process.stdout.write(typeof v === "string" ? v : JSON.stringify(v ?? null));
  });' "$1"; }

root=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/tco-smoke-XXXXXX")" && pwd) || exit 2
echo "working in $root"
home="$root/home"
prefix="$root/prefix"
vault="$root/テスト 用 Vault"
mkdir -p "$home" "$vault/.obsidian/plugins/taskchute-plus" "$vault/TaskChute/Tasks" "$vault/TaskChute/Logs"
printf '{"locationMode":"vaultRoot"}\n' > "$vault/.obsidian/plugins/taskchute-plus/data.json"

export HOME="$home"
export USERPROFILE
USERPROFILE=$(native "$home")
export npm_config_prefix
npm_config_prefix=$(native "$prefix")
export npm_config_cache
npm_config_cache=$(native "$root/npm-cache")
export npm_config_update_notifier=false npm_config_audit=false npm_config_fund=false
unset TCO_VAULT_PATH TCO_READONLY

homedir=$(node -e 'process.stdout.write(require("os").homedir())')
if [ "$homedir" != "$USERPROFILE" ]; then
  echo "Node takes $homedir as the home folder, not $USERPROFILE; tco init would write the real ~/.tcorc. Stopping." >&2
  exit 2
fi
if $windows; then export PATH="$prefix:$PATH"; else export PATH="$prefix/bin:$PATH"; fi

echo "== 1. node and npm"
node -v
npm -v

echo "== 2. install"
if ! npm install -g "$tarball"; then
  echo "npm install -g failed; stopping before another tco on PATH answers for it" >&2
  exit 2
fi
case "$(command -v tco)" in
  "$prefix"/*) ;;
  *) echo "tco resolves to $(command -v tco), not the one installed in $prefix. Stopping." >&2; exit 2 ;;
esac
echo "tco is $(command -v tco)"
check "tco --version prints $version" '[ "$(tco --version)" = "$version" ]'
check 'tco --help prints the usage' 'tco --help | grep -q "Usage: tco"'

echo "== 4. init and doctor"
want=$(native "$vault")
check 'tco init takes the vault path in POSIX form' 'tco init "$vault" --json | field .vaultPath | grep -qxF "$want"'
if $windows; then
  mixed=$(cygpath -m "$vault")
  drive=$(printf '%s' "${mixed:0:1}" | tr '[:upper:]' '[:lower:]')
  check 'tco init takes the vault path in /c/ form' 'tco init "/$drive/${mixed:3}" --json | field .vaultPath | grep -qxF "$want"'
  check 'tco init takes the vault path in C:/ form' 'tco init "$(cygpath -m "$vault")" --json | field .success | grep -qx true'
fi
doctor=$(tco doctor --json)
check 'tco doctor finds the vault through ~/.tcorc' '[ "$(field .vault.source <<<"$doctor")" = "~/.tcorc" ] && [ "$(field .vault.path <<<"$doctor")" = "$want" ]'
check 'tco doctor reads TaskChute/Tasks of a new vault' '[ "$(field .plugin.taskFolder.path <<<"$doctor")" = TaskChute/Tasks ] && [ "$(field .plugin.taskFolder.exists <<<"$doctor")" = true ]'
check 'tco doctor has no NG check' '[ "$(node -e "process.stdout.write(String(JSON.parse(process.argv[1]).checks.length > 0 && JSON.parse(process.argv[1]).checks.every(c => c.ok)))" "$doctor")" = true ]'

echo "== 6. add"
check 'tco add --dry-run writes nothing' 'tco add "テスト" --dry-run --json | field .dryRun | grep -qx true && [ -z "$(ls "$vault/TaskChute/Tasks")" ]'
added=$(tco add "テスト 日本語のタスク" --json)
id=$(field .taskId <<<"$added")
check 'tco add writes the note under its Japanese name' '[ -f "$vault/TaskChute/Tasks/テスト 日本語のタスク.md" ]'

echo "== 5. list"
check 'tco list --json carries the Japanese name' 'tco list --json | field .tasks.0.name | grep -qxF "テスト 日本語のタスク"'

echo "== 7. start and stop"
check 'tco start' 'tco start "$id" --json | field .success | grep -qx true'
check 'tco stop --comment' 'tco stop "$id" --comment "日本語のコメント" --json | field .success | grep -qx true'
check 'the comment is in the log in UTF-8' 'grep -rqF "日本語のコメント" "$vault/TaskChute/Logs"'

echo "== file replacement, three more times"
for n in 1 2 3; do
  again=$(tco add "くり返し $n" --json | field .taskId)
  check "add, start and stop round $n" 'tco start "$again" --json >/dev/null && tco stop "$again" --json >/dev/null'
done

echo "== CRLF note"
crlf="$vault/TaskChute/Tasks/改行 CRLF.md"
tco add "改行 CRLF" --json >/dev/null
node -e 'const fs = require("fs"); const p = process.argv[1]; fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace(/\r?\n/g, "\r\n"));' "$(native "$crlf")"
check 'the note has CRLF line ends' 'node -e "process.exit(require(\"fs\").readFileSync(process.argv[1], \"utf8\").includes(\"\\r\\n\") ? 0 : 1)" "$(native "$crlf")"'
check 'tco show reads a CRLF note' 'tco show "title:改行 CRLF" --json | field .name | grep -qxF "改行 CRLF"'
check 'tco edit writes a CRLF note' 'tco edit "title:改行 CRLF" --estimate 15 --json | field .success | grep -qx true && tco show "title:改行 CRLF" --json | field .estimatedMinutes | grep -qx 15'

echo "== long output"
for n in $(seq 1 30); do tco add "長い一覧 $n" --json >/dev/null; done
check 'tco list --json through a pipe holds all 30 of the long list' '[ "$(tco list --json | node -e "let s = \"\"; process.stdin.on(\"data\", d => s += d).on(\"end\", () => process.stdout.write(String(JSON.parse(s).tasks.filter(t => t.name.startsWith(\"長い一覧 \")).length)))")" = 30 ]'

if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "all checks passed"
