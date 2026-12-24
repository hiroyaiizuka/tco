#!/usr/bin/env bash
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 2
unset ZDOTDIR HISTFILE
root="$PWD"
workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT
export HOME="$workdir" USERPROFILE="$workdir" TCO_VAULT_PATH="$workdir/vault" TCO_READONLY=1
node -e "require('node:assert/strict').equal(require('node:os').homedir(), process.argv[1])" "$HOME"
cp -R tests/fixtures/vault "$TCO_VAULT_PATH"
proof="$root/scripts/verify/stop-run"
results="$root/artifacts/stop-run"
mkdir -p "$results"
control=84a3fadb6091b5f9645afe125192ffbd1c6fc1f3
base=bbdc6263e3dcbe7aca9fa87652f2a19018301b12
main=5cc385bc178f2dc78f5d453dbf0428198d8643f3
old=0edb7751a54a7ed994716b9c9e2fc229692d8968 # TaskChute 3.1.10
public=264d1fef8c00cc48c8ae1e950265eecf2fbfba13 # TaskChute 3.1.12
fixed=a4371841d8267c8748dc9ffbde9dfa8933e7efa7 # TaskChute PR #494, for 3.2.0

checkout() {
  git init -q "$1"
  git -C "$1" fetch -q --no-tags --depth=1 "https://github.com/hiroyaiizuka/$2.git" "$3"
  git -C "$1" checkout -q --detach "$3"
  git -C "$1" rev-parse HEAD
}
checkout "$workdir/control" tco "$control"
git -C "$workdir/control" fetch -q --no-tags --depth=1 https://github.com/hiroyaiizuka/tco.git "$base"
git -C "$workdir/control" diff --exit-code "$base" "$control" -- src/
checkout "$workdir/main" tco "$main"
checkout "$workdir/old" taskchute-for-obsidian "$old"
checkout "$workdir/public" taskchute-for-obsidian "$public"
checkout "$workdir/plugin" taskchute-for-obsidian "$fixed"

replay() {
  nice -n 15 node "$proof/replay.mjs" "$1" "$2" "$3" | tee "$results/$3.log"
}
replay "$workdir/control" "$workdir/old" legacy
replay "$workdir/main" "$workdir/old" legacy-main
replay "$workdir/main" "$workdir/public" legacy-main-public
replay "$root" "$workdir/old" unsupported
replay "$root" "$workdir/public" unsupported-public
replay "$workdir/control" "$workdir/plugin" old-sender
replay "$workdir/main" "$workdir/plugin" old-sender-main
replay "$root" "$workdir/plugin" fixed

cd "$workdir/control"
ln -s "$root/node_modules" node_modules
# Run #80 unchanged in its own checkout. Reuse its integrity-checked TLA-ts installation.
(
  source scripts/verify/ai-stop-timer/run.sh
  nice -n 15 node "$proof/model.mjs" "$results"
)
cp -R artifacts/ai-stop-timer "$results/control"
