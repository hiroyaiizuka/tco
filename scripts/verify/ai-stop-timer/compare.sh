# Sourced by run.sh in its disposable HOME. Only immutable source trees run here.
pin() {
  local value
  value=$(sed -n "s/^$1: //p" "$models/SKILL.md")
  [[ $value =~ ^[0-9a-f]{40}$ ]] || return 1
  printf '%s\n' "$value"
}
base=$(pin sync)
wait_rev=$(pin wait)
sender=$(pin sender)
old=$(pin plugin)
receiver=$(pin receiver)
legacy=$(pin legacyLedger)
beforeAck=$(pin beforeAck)
beforeReady=$(pin beforeReady)
ledger=$(pin ledger)
[[ $legacy != "$ledger" && $beforeAck != "$ledger" && $beforeReady != "$ledger" ]]
head=$(git rev-parse HEAD)
joined="$work/joined"
plugin="$work/plugin"

# Build the trees in disposable repositories without changing any ref in the checkout.
combine() {
  local tree
  tree=$(git -C "$1" merge-tree --write-tree "$2" "$3")
  printf 'tree %s parents %s %s\n' "$tree" "$2" "$3"
  git -C "$1" read-tree --reset -u "$tree"
  git -C "$1" diff --exit-code "$tree" -- src
}
wait_files=(
  src/services/RunLedgerService.ts
  src/services/AiWaitService.ts
  src/services/aiWaitSettle.ts
  src/services/AiRunLogService.ts
  src/services/aiRunHistory.ts
  src/services/aiRunReport.ts
  src/services/aiRunOwner.ts
  src/services/aiRunTotals.ts
  src/services/FrontmatterService.ts
  src/services/VaultService.ts
  src/utils/security.ts
)
git diff --exit-code HEAD -- src
git diff --exit-code "$wait_rev" "$head" -- "${wait_files[@]}"
git clone -q --local --no-checkout . "$joined"
git -C "$joined" fetch -q --no-tags https://github.com/hiroyaiizuka/tco.git "$sender"
git -C "$joined" worktree add -q --detach "$work/base" 84a3fadb6091b5f9645afe125192ffbd1c6fc1f3
git -C "$work/base" diff --exit-code "$base" -- src
git -C "$joined" checkout -q --detach "$sender"
git -C "$joined" diff --exit-code "$sender" -- src scripts/verify/stop-run
ln -s "$PWD/node_modules" "$joined/node_modules"
git init -q "$plugin"
git -C "$plugin" fetch -q --no-tags --depth=48 https://github.com/hiroyaiizuka/taskchute-for-obsidian.git "$old" "$receiver" "$legacy" "$beforeAck" "$beforeReady" "$ledger"
git -C "$plugin" worktree add -q --detach "$work/old" "$old"
git -C "$plugin" checkout -q --detach "$receiver"
echo "control $base wait $wait_rev head $head plugin $old sender $sender receiver $receiver"

# Keep the old extraction, its mutations and its exact 18 traces on the old product.
(cd "$work/base" && nice -n 15 node "$scripts/replay.mjs" "$plugin") | tee "$out/replay.log"
replay() {
  nice -n 15 node "$joined/scripts/verify/stop-run/replay.mjs" "$1" "$2" "$3" | tee "$out/$3.log"
  [[ $(wc -l < "$out/$3.log") -eq 15 ]]
}
replay "$work/base" "$work/old" legacy
replay "$joined" "$work/old" unsupported
replay "$work/base" "$plugin" old-sender
replay "$joined" "$plugin" fixed

check_ledger() {
  combine "$plugin" "$receiver" "$1"
  nice -n 15 node "$scripts/ledger.mjs" "$joined" "$plugin" "$2" | tee "$out/$2-ledger.log"
}
check_ledger "$legacy" legacy
check_ledger "$beforeAck" beforeAck
check_ledger "$beforeReady" beforeReady
check_ledger "$ledger" fixed
