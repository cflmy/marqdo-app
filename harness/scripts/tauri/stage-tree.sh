#!/usr/bin/env bash
# Stage the slim layered MQDH runtime archives for macOS (or Linux).
#
# Delegates to the unified cross-platform minimal-closure stager
# (scripts/tauri/stage-runtime.mjs) and enforces the <=95 MiB size budget and
# forbidden-package check (scripts/tauri/verify-runtime-budget.mjs).
set -euo pipefail
cd "$(dirname "$0")/../.."

out="${MARQDO_CI_OUT:-.ci}"
target="${MQDH_STAGE_TARGET:-aarch64-apple-darwin}"
format="${MQDH_STAGE_FORMAT:-auto}"

node scripts/tauri/stage-runtime.mjs \
    --mode layered \
    --format "$format" \
    --target "$target" \
    --out "$out"

stage_json="$out/runtime-stage-$target.json"
app_archive="$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(r.app.path)' "$stage_json")"
node_archive="$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(r.node.path)' "$stage_json")"

node scripts/tauri/verify-runtime-budget.mjs "$app_archive" "$node_archive" \
    --out "$out/runtime-budget-$target.json"

echo "stage-tree: OK app=$app_archive node=$node_archive"
