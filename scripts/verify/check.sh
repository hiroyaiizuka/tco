#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
unset ZDOTDIR HISTFILE
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
export HOME="$scratch" USERPROFILE="$scratch" TCO_VAULT_PATH="$scratch/vault"
nice -n 15 node -e 'const assert = require("node:assert/strict")
  assert.equal(require("node:os").homedir(), process.env.USERPROFILE)
  assert.deepEqual(require("node:fs").readdirSync(process.env.HOME), [])'
mkdir -p artifacts/verify
out=$(mktemp -d artifacts/verify/run.XXXXXXXX)
echo "Evidence: $out"
case "${1:-preview}" in
  preview|save)
    nice -n 15 node esbuild.config.mjs
    nice -n 15 node scripts/verify/drive.mjs "${1:-preview}" "$out"
    test -s "$out/cli.jsonl" ;;
  map)
    nice -n 15 node esbuild.config.mjs
    nice -n 15 node scripts/verify/map.mjs "$out" ${2:+"$2.md"} ;;
  model)
    nice -n 15 node scripts/verify/table.mjs "$scratch" > "$out/decisions.json"
    nice -n 15 python3 scripts/verify/retry.py "$out/decisions.json" | tee "$out/model.txt" ;;
  media)
    nice -n 15 node scripts/verify/media.mjs | tee "$out/media.txt" ;;
  *) exit 2 ;;
esac
