#!/usr/bin/env bash
# MQDH Tauri macOS DMG build (native macOS only).
#
# Signing/notarization uses the standard Apple Developer ID environment when
# present. Without credentials the build is explicitly unsigned; it is never
# reported as notarized and cannot be a `supported` release by itself.
set -euo pipefail
cd "$(dirname "$0")/../.."
[ "$(uname -s)" = "Darwin" ] || { echo "build-macos.sh requires a native macOS agent" >&2; exit 1; }

version="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' packages/marqdo/harness/package.json | head -1)"
test -n "$version"
target="aarch64-apple-darwin"
out="${MARQDO_CI_OUT:-.ci}"
mkdir -p "$out"
# pnpm/action-setup already provides the pinned pnpm on GitHub-hosted runners;
# only fall back to corepack on a bare build host.
if ! command -v pnpm >/dev/null 2>&1; then
    corepack enable
    corepack prepare pnpm@11.28.5 --activate
fi
pnpm install --frozen-lockfile
# Type checking runs in the same-SHA Linux lane; native lanes only need the
# build artifacts plus the staged runtime tree.
DSH_CLIENT_TITLE="${DSH_CLIENT_TITLE:-Marqdo Harness}" pnpm run build:artifacts
bash scripts/tauri/stage-tree.sh
node scripts/tauri/runtime-dependency.mjs src-tauri/resources/mqdh-runtime.archive "$target"
runtime_archive="$(cat "$out/runtime-dependency-$target.txt")"
rm -rf src-tauri/resources
# The staged runtime archive is distributed separately; dropping the install
# tree here keeps the runner inside its disk budget before the Rust/tauri build.
rm -rf node_modules
if [ ! -f src-tauri/icons/icon.icns ]; then tauri icon src-tauri/icons/icon.png --output src-tauri/icons >/dev/null; fi
export MQDH_SOURCE_SHA="${MQDH_SOURCE_SHA:-$(git rev-parse HEAD)}"
export DSH_CLIENT_TITLE="${DSH_CLIENT_TITLE:-Marqdo Harness}"
export CI=true
if [ -n "${APPLE_SIGNING_IDENTITY:-}" ] && [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_PASSWORD:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ]; then
    tauri build --bundles dmg --config "{\"version\":\"$version\"}" --target "$target"
    signed=1
else
    tauri build --bundles dmg --config "{\"version\":\"$version\"}" --target "$target"
    signed=0
    echo "build-macos: no Developer ID credentials; building explicitly unsigned" >&2
fi
dmg="$(find src-tauri/target/"$target"/release/bundle/dmg -maxdepth 1 -name '*.dmg' | head -1)"
test -n "$dmg"
final="$out/mqdh-${version}-macos-aarch64.dmg"
cp "$dmg" "$final"
sig_state="unsigned"
if [ "$signed" = "1" ]; then sig_state="signed"; fi
node scripts/tauri/collect-installer.mjs --installer "$final" dmg "$target" --signature "$sig_state"
# Install the app from the DMG before exercising its declared runtime.
# Resolve /var -> /private/var on macOS so MQDH_HOME does not cross a symlink.
smoke="$(cd "$(mktemp -d)" && pwd -P)"
mount="$smoke/mount"
mkdir "$mount"
trap 'hdiutil detach "$mount" >/dev/null 2>&1 || true; rm -rf "$smoke"' EXIT
hdiutil attach -nobrowse -readonly -mountpoint "$mount" "$final" >/dev/null
app="$(find "$mount" -maxdepth 2 -name 'MQDH.app' | head -1)"
test -n "$app"
mkdir "$smoke/Applications"
installed="$smoke/Applications/MQDH.app"
ditto "$app" "$installed"
hdiutil detach "$mount" >/dev/null
binary="$installed/Contents/MacOS/mqdh-desktop"
"$binary" --version | grep -F -- "$version"
smoke_home="$smoke/MQDH Home"
if ! MQDH_HOME="$smoke_home" MQDH_TAURI_RUNTIME_ARCHIVE="$runtime_archive" "$binary" --smoke; then
    echo "--- mqdh desktop log ---" >&2
    cat "$smoke_home/logs/mqdh-desktop.log" >&2 || true
    exit 1
fi
# Seed user config and private knowledge, then verify overwrite upgrade & uninstall preserve MQDH_HOME.
mkdir -p "$smoke_home/config" "$smoke_home/knowledge/sources"
printf '{"sentinel":"preserve-macos"}\n' > "$smoke_home/config/user-sentinel.json"
printf '# Private Note\n' > "$smoke_home/knowledge/sources/sentinel.md"
hdiutil attach -nobrowse -readonly -mountpoint "$mount" "$final" >/dev/null
app="$(find "$mount" -maxdepth 2 -name 'MQDH.app' | head -1)"
test -n "$app"
rm -rf "$installed"
ditto "$app" "$installed"
hdiutil detach "$mount" >/dev/null
"$binary" --version | grep -F -- "$version"
if ! MQDH_HOME="$smoke_home" MQDH_TAURI_RUNTIME_ARCHIVE="$runtime_archive" "$binary" --smoke; then
    echo "--- mqdh desktop log (after overwrite upgrade) ---" >&2
    cat "$smoke_home/logs/mqdh-desktop.log" >&2 || true
    exit 1
fi
grep -Fx '{"sentinel":"preserve-macos"}' "$smoke_home/config/user-sentinel.json"
grep -Fx '# Private Note' "$smoke_home/knowledge/sources/sentinel.md"
if [ "$signed" = "1" ]; then
    codesign --verify --deep --strict "$installed"
    spctl --assess --type execute "$installed"
fi
rm -rf "$installed"
test ! -e "$binary"
grep -Fx '{"sentinel":"preserve-macos"}' "$smoke_home/config/user-sentinel.json"
grep -Fx '# Private Note' "$smoke_home/knowledge/sources/sentinel.md"
echo "build-macos: OK $final (signed=$signed)"
