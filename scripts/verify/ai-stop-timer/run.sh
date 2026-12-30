#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 2
unset ZDOTDIR HISTFILE
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export HOME="$work" USERPROFILE="$work" TCO_VAULT_PATH="$work/vault" TCO_READONLY=1
node -e "require('node:assert/strict').equal(require('node:os').homedir(), process.argv[1])" "$work"
cp -R tests/fixtures/vault "$work/vault"
out="$PWD/artifacts/ai-stop-timer"
mkdir -p "$out"
scripts="$PWD/scripts/verify/ai-stop-timer"
models="$PWD/.agents/skills/ai-stop-timer"
source "$scripts/compare.sh" | tee "$out/revisions.log"
# Collect the independent model evidence even when the product loses a timer.
races=0
nice -n 15 node "$scripts/ledger.mjs" "$work/joined" "$work/plugin" races | tee "$out/races.log" || races=$?
reference=e382ec6493c60db756ec127972ad06f9b2b23ecf
comparison=snapshot
if ! git diff --quiet "$reference" -- '.agents/skills/ai-stop-timer/*.tla' '.agents/skills/ai-stop-timer/*.cfg' \
     scripts/verify/ai-stop-timer/explore.mjs ||
   ! diff -q <(git show "$reference:scripts/verify/ai-stop-timer/run.sh" | grep '^fetch_package ') <(grep '^fetch_package ' "$scripts/run.sh"); then
  comparison=tlc
fi
cp "$models"/*.tla "$models"/*.cfg "$work/"
cd "$work"
fetch_package() {
  curl -fsSL --retry 2 -o package.tgz "https://registry.npmjs.org/$1"
  [[ "$(openssl dgst -sha512 -binary package.tgz | openssl base64 -A)" == "$3" ]]
  mkdir -p "node_modules/$2"
  tar -xzf package.tgz -C "node_modules/$2" --strip-components=1
}
fetch_package tla/-/tla-0.0.24.tgz tla s02uOpbVp5R1N9en4KEKn+vpHTewPT5D1Ik/lwcE/l7OZkUYPYjw5Y4h+zY4bjoKi8QlYiGaV7EtmV3nblLx9A==
fetch_package @typescript/typescript6/-/typescript6-6.0.2.tgz @typescript/typescript6 mbCddXd+jm7hfx7w2YU64/Av4/NqqeG3GoRZgxPcgoTxYjhrcfJRw9ULch71SS4G+Q3bOXFhRvPqjguN0Hyp5w==
fetch_package typescript/-/typescript-6.0.2.tgz @typescript/old bGdAIrZ0wiGDo5l8c++HWtbaNCWTS4UTv7RaTH/ThVIgjkveJt83m74bBHMJkuCbslY8ixgLBVZJIOiQlQTjfQ==
nice -n 15 node "$scripts/inspect.mjs" "$out" | tee "$out/results.log"
nice -n 15 node "$work/joined/scripts/verify/stop-run/model.mjs" "$out" | tee "$out/observed.log"
if [[ $comparison == tlc ]]; then
  curl -fsSL --retry 2 -o tla2tools.jar https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar
  echo '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88  tla2tools.jar' | sha256sum -c -
fi
nice -n 15 node "$scripts/explore.mjs" "$out" "$comparison" | tee "$out/explored.log"
exit "$races"
