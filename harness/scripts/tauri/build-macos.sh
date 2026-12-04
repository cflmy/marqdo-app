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
# The staged runtime archive is the only build input the bundler needs from the
# workspace tree; dropping the install tree here keeps the runner inside its
# disk budget before the Rust/tauri build.
rm -rf node_modules
if [ ! -f src-tauri/icons/icon.icns ]; then tauri icon apps/desktop/resources/icon.png --output src-tauri/icons >/dev/null; fi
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
node scripts/tauri/collect-installer.mjs --installer "$final" dmg "$target"
# Smoke the mounted app on the native host.
mount="$(mktemp -d)"
hdiutil attach -nobrowse -readonly -mountpoint "$mount" "$final" >/dev/null
app="$(find "$mount" -maxdepth 2 -name 'MQDH.app' | head -1)"
test -n "$app"
"$app/Contents/MacOS/mqdh-desktop" --version
smoke_home="$(mktemp -d)"
if ! MQDH_HOME="$smoke_home" "$app/Contents/MacOS/mqdh-desktop" --smoke; then
    echo "--- mqdh desktop log ---" >&2
    cat "$smoke_home/logs/mqdh-desktop.log" >&2 || true
    exit 1
fi
hdiutil detach "$mount" >/dev/null
if [ "$signed" = "1" ]; then
    codesign --verify --deep --strict "$app"
    spctl --assess --type execute "$app"
fi
echo "build-macos: OK $final (signed=$signed)"
