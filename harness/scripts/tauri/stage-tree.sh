#!/usr/bin/env bash
# Stage the production MQDH tree as one runtime archive for macOS.
#
# The Tauri shell ships the verified tree as `resources/mqdh-runtime.archive` and
# extracts it into MQDH_HOME on first start (Tauri's bundler drops symlinks, and
# pnpm node_modules is symlink-based). Linux reuses the cold-install-verified
# archive from scripts/package.sh; the Windows lane stages a flat, link-free tree
# with stage-tree-windows.ps1. This script keeps the pnpm symlink tree intact.
#
# Top-level entries are listed explicitly instead of using `--exclude=./dir`
# patterns: libarchive (macOS `tar`) strips the leading `./` and then matches the
# bare name at any depth, which silently dropped packages/core/tools and
# packages/extensions from the macOS bundle.
set -euo pipefail
cd "$(dirname "$0")/../.."
root="$PWD"
resources="src-tauri/resources"
rm -rf "$resources"
mkdir -p "$resources"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
tree="$work/mqdh"
mkdir -p "$tree"

# Repository-only top-level entries that are not part of the runtime tree.
skip=" .git .ci .build .scratch .issue-work .app-verify .integration-work .migration-work .dsh-build docs benchmarks website python examples tests tools stdlib extensions .github .agents .claude "
top=()
while IFS= read -r name; do
    [ -n "$name" ] || continue
    case "$skip" in
        *" $name "*) continue ;;
    esac
    top+=("$name")
done < <(cd "$root" && ls -A)

tar -C "$root" -cf - \
    --exclude='*.log' --exclude='*.tsbuildinfo' --exclude='node_modules/.cache' \
    --exclude='src-tauri/target' --exclude='src-tauri/resources' \
    "${top[@]}" \
    | tar -C "$tree" -xf -

source_sha="${MQDH_SOURCE_SHA:-$(git rev-parse HEAD)}"
printf '%s\n' "$source_sha" > "$tree/SOURCE_SHA"
node_name="node"
case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*) node_name="node.exe" ;;
esac
mkdir -p "$tree/runtime"
node_binary="$(command -v node)"
cp "$node_binary" "$tree/runtime/$node_name"
"$tree/runtime/$node_name" --version > "$tree/runtime/VERSION"
test -f "$tree/scripts/mqdh.mjs"
test -f "$tree/apps/cli/lib/bin.js"
test -f "$tree/apps/web/dist/index.html"
# Regression guards for the libarchive exclude bug: these workspace packages
# must survive staging or the packaged backend cannot boot.
test -f "$tree/packages/core/tools/package.json"
test -f "$tree/packages/extensions/tool-cordis/package.json"
test -f "$tree/packages/mcp/mcp-resources/node_modules/@deepseek-ai/dsh-tools/package.json"
# Gzip keeps the single bundled resource below the NSIS 2 GiB per-file limit
# and inside the native runner disk budget; the shell's `tar -xf` detects gzip.
tar -czf "$resources/mqdh-runtime.archive" -C "$work" mqdh
ls -lh "$resources/mqdh-runtime.archive"
echo "stage-tree: OK $resources/mqdh-runtime.archive"
