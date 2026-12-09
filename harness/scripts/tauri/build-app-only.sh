#!/usr/bin/env bash
# Build the application + Node layers without building or publishing a Tauri host.
#
# Ordinary UI, Harness, DSH or Marqdo integration releases use this lane: the
# application layer and its verified Node layer are enough for the updater and
# for a stable desktop host. The host installer is produced separately only when
# native host code, its security boundary or OS integration changes.
set -euo pipefail
cd "$(dirname "$0")/../.."

version="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' packages/marqdo/harness/package.json | head -1)"
test -n "$version"
target="${MQDH_TARGET:-x86_64-unknown-linux-gnu}"
out="${MARQDO_CI_OUT:-.ci}/app-only"
mkdir -p "$out"
test -f apps/cli/lib/bin.js || { echo "build-app-only: missing apps/cli/lib/bin.js; run pnpm run build" >&2; exit 1; }
test -f apps/web/dist/index.html || { echo "build-app-only: missing apps/web/dist/index.html; run pnpm run build" >&2; exit 1; }

MQDH_STAGE_FORMAT=gz MQDH_STAGE_TARGET="$target" bash scripts/tauri/stage-tree.sh
stage_json="$out/runtime-stage-$target.json"
cp ".ci/runtime-stage-$target.json" "$stage_json" 2>/dev/null || true
app_stage="$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(r.app.path)' "$stage_json")"
node_stage="$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(r.node.path)' "$stage_json")"
node_ver="$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(r.nodeVersion)' "$stage_json")"

node scripts/tauri/runtime-dependency.mjs \
    --app "$app_stage" \
    --node "$node_stage" \
    --node-version "$node_ver" \
    --target "$target"
dep_json=".ci/runtime-dependency-$target.json"
app_archive="$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(r.app.archive)' "$dep_json")"
node_archive="$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(r.node.archive)' "$dep_json")"
node scripts/tauri/verify-runtime-budget.mjs "$app_archive" "$node_archive" --out "$out/runtime-budget-$target.json"

manifest_args=(--archive "$app_archive" --target "$target" --out "$out" --role application --extension tar.gz --node-descriptor "$dep_json")
if [ -n "${MQDH_RELEASE_PRIVATE_KEY:-}" ]; then
    manifest_args+=(--private-key "$MQDH_RELEASE_PRIVATE_KEY" --public-key "${MQDH_RELEASE_PUBLIC_KEY:?MQDH_RELEASE_PUBLIC_KEY is required with a signing key}")
fi
node scripts/release-manifest.ts "${manifest_args[@]}"
cp "$app_archive" "$app_archive.sha256" "$node_archive" "$node_archive.sha256" "$out/"
printf '%s\n%s\n' "$(basename "$app_archive")" "$(basename "$node_archive")" > "$out/application-assets.txt"
echo "build-app-only: OK $app_archive + $node_archive (no Tauri build)"
