#!/usr/bin/env bash
set -euo pipefail
unset ZDOTDIR HISTFILE TCO_RUN_ID TCO_BOT_ID
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export HOME="$work" USERPROFILE="$work" TMPDIR="$work" TCO_VAULT_PATH="$work/vault" TCO_READONLY=1 TZ=Asia/Tokyo
nice -n 15 node -e 'require("node:assert/strict").equal(require("node:os").homedir(), process.argv[1])' "$work"
git diff --exit-code HEAD -- src tests/fixtures/vault
scripts=scripts/tco-write-order
mode=${2:-replay}
if [[ "$mode" == replay ]]; then
  nice -n 15 node "$scripts/replay.mjs" "$1"
  exit 0
fi
[[ "$mode" == preview || "$mode" == compare ]]
out=$(mktemp -d "${3:?provide existing evidence directory}/order.XXXXXXXX")
echo "Evidence $out"
result=0
nice -n 15 node "$scripts/replay.mjs" "$1" 2> >(tee "$out/replay.err" >&2) | tee "$out/replay.jsonl" || result=$?
if [[ "$mode" == compare ]]; then
  [[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 2
  curl -fsSL --retry 2 -o "$work/tla2tools.jar" https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar
  echo "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88  $work/tla2tools.jar" | sha256sum -c -
fi
cp "$scripts/checker.lock" "$work/package-lock.json"
(
  cd "$work"
  nice -n 15 node -e '
    const { packages } = require("./package-lock.json")
    for (const [key, pkg] of Object.entries(packages)) {
      if (key) require("node:assert").match(pkg.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/)
    }
    require("node:fs").writeFileSync("package.json", JSON.stringify(packages[""]))
  '
  nice -n 15 npm ci --ignore-scripts --no-audit --no-fund
)
model=0
nice -n 15 node "$scripts/models.mjs" "$out" "$mode" 2>&1 | tee "$out/models.log" || model=$?
echo "replay=$result models=$model mode=$mode"
if (( model > result )); then exit "$model"; fi
exit "$result"
