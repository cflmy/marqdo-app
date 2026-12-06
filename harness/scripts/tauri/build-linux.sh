#!/usr/bin/env bash
# Build the Linux `.deb` MQDH installer from one frozen source SHA.
#
# Requires the `mqdh-tauri-build` image (Rust 1.100 + WebKitGTK + Tauri CLI) and
# the locked Node workspace already installed/built by the CI lanes.
set -euo pipefail
cd "$(dirname "$0")/../.."

version="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' packages/marqdo/harness/package.json | head -1)"
test -n "$version"
target="x86_64-unknown-linux-gnu"
out="${MARQDO_CI_OUT:-.ci}"
mkdir -p "$out"

archive="$out/marqdo-harness-${version}-${target}.tar.gz"
if [ ! -f "$archive" ]; then
    MQDH_PACKAGE_WORK="${MQDH_PACKAGE_WORK:-/tmp/mqdh-package}" bash scripts/package.sh
fi
test -f "$archive"
node scripts/tauri/runtime-dependency.mjs "$archive" "$target"
runtime_archive="$(cat "$out/runtime-dependency-$target.txt")"

if [ ! -f src-tauri/icons/icon.ico ] || [ ! -f src-tauri/icons/icon.icns ]; then
    tauri icon src-tauri/icons/icon.png --output src-tauri/icons >/dev/null
fi

export MQDH_SOURCE_SHA="${MQDH_SOURCE_SHA:-$(git rev-parse HEAD)}"
export DSH_CLIENT_TITLE="${DSH_CLIENT_TITLE:-Marqdo Harness}"
# Tauri 2.13 downloads a GStreamer asset plugin at deb bundle time. The app does
# not enable the asset protocol (`app.security.assetProtocol.enable=false`).
# GitHub-hosted runners reach github.com directly, so the reviewed internal
# mirror is only the default for local China-network build hosts.
if [ "${MQDH_CI_PROVIDER:-}" = "github-actions" ]; then
    unset TAURI_BUNDLER_TOOLS_GITHUB_MIRROR
else
    export TAURI_BUNDLER_TOOLS_GITHUB_MIRROR="${TAURI_BUNDLER_TOOLS_GITHUB_MIRROR:-https://ghproxy.cflmy.top/}"
fi
tauri build --bundles deb --config "{\"version\":\"$version\"}"

deb="$(find src-tauri/target/release/bundle/deb -maxdepth 1 -name '*.deb' | head -1)"
test -n "$deb"
final="$out/mqdh-${version}-linux-x86_64.deb"
cp "$deb" "$final"

node scripts/tauri/attach-installers.mjs --installer "$final" deb "$target"

smoke="$(mktemp -d)"
trap 'rm -rf "$smoke"' EXIT
if [ "${MQDH_CI_PROVIDER:-}" = "github-actions" ]; then
    package="$(dpkg-deb -f "$final" Package)"
    if dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null | grep -qx installed; then
        echo "build-linux: native smoke requires a clean package state: $package" >&2
        exit 1
    fi
    trap 'sudo dpkg -r "$package" || true; rm -rf "$smoke"' EXIT
    sudo dpkg -i "$final"
    binary="$(dpkg-query -L "$package" | awk '/\/mqdh-desktop$/ { print }')"
else
    dpkg-deb -x "$final" "$smoke/root"
    binary="$(find "$smoke/root" -type f -name mqdh-desktop -print -quit)"
fi
test -x "$binary"
"$binary" --version | grep -F -- "$version"
smoke_home="$smoke/MQDH Home"
MQDH_HOME="$smoke_home" MQDH_TAURI_RUNTIME_ARCHIVE="$runtime_archive" "$binary" --smoke
# Seed user config and private knowledge to prove overwrite upgrade & uninstall preserve MQDH_HOME.
mkdir -p "$smoke_home/config" "$smoke_home/knowledge/sources"
printf '{"sentinel":"preserve-linux"}\n' > "$smoke_home/config/user-sentinel.json"
printf '# Private Note\n' > "$smoke_home/knowledge/sources/sentinel.md"
if [ "${MQDH_CI_PROVIDER:-}" = "github-actions" ]; then
    echo "build-linux: overwrite upgrade"
    sudo dpkg -i "$final"
    "$binary" --version | grep -F -- "$version"
    MQDH_HOME="$smoke_home" MQDH_TAURI_RUNTIME_ARCHIVE="$runtime_archive" "$binary" --smoke
    grep -Fx '{"sentinel":"preserve-linux"}' "$smoke_home/config/user-sentinel.json"
    grep -Fx '# Private Note' "$smoke_home/knowledge/sources/sentinel.md"
    sudo dpkg -r "$package"
    test ! -e "$binary"
    grep -Fx '{"sentinel":"preserve-linux"}' "$smoke_home/config/user-sentinel.json"
    grep -Fx '# Private Note' "$smoke_home/knowledge/sources/sentinel.md"
    trap 'rm -rf "$smoke"' EXIT
fi
echo "build-linux: OK $final"
ls -l "$final" "$out"/mqdh-release.json "$out"/release-evidence.json
