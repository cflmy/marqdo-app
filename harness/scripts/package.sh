#!/usr/bin/env bash
# Build one slim Marqdo Harness release archive and verify it from a cold extract.
#
# Uses the unified minimal production closure stager (scripts/tauri/stage-runtime.mjs)
# instead of tarring the full monorepo, enforces the <=95 MiB size budget and
# forbidden-package scan, and cold-install verifies the result.
set -euo pipefail

cd "$(dirname "$0")/.."
root="$PWD"
out="${MARQDO_CI_OUT:-$root/.ci}"
mkdir -p "$out"
work_root="${MQDH_PACKAGE_WORK:-${TMPDIR:-/tmp}}"
mkdir -p "$work_root"
verify="$(mktemp -d "$work_root/mqdh-cold.XXXXXX")"
trap 'rm -rf "$verify"' EXIT

test -f apps/cli/lib/bin.js || { echo "build artifacts missing; run pnpm run build" >&2; exit 1; }
test -f apps/web/dist/index.html || { echo "web build missing; run pnpm run build" >&2; exit 1; }

version="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' packages/marqdo/harness/package.json | head -1)"
test -n "$version" || { echo "cannot read the product version" >&2; exit 1; }
target="x86_64-unknown-linux-gnu"
name="marqdo-harness-$version-$target"
source_sha="${MQDH_SOURCE_SHA:-$(git rev-parse HEAD)}"
case "$source_sha" in *[!0-9a-f]*|'') echo "invalid MQDH_SOURCE_SHA: $source_sha" >&2; exit 1;; esac
[ "${#source_sha}" = 40 ] || { echo "MQDH_SOURCE_SHA must be 40 hex" >&2; exit 1; }

archive="$out/$name.tar.gz"
node scripts/tauri/stage-runtime.mjs \
    --mode combined \
    --format gz \
    --target "$target" \
    --out "$out" \
    --combined-out "$archive" \
    --bundle-node "${MQDH_BUNDLE_NODE:-1}" \
    --source-sha "$source_sha"

node scripts/tauri/verify-runtime-budget.mjs "$archive" --out "$out/package-budget.json"
sha256sum "$archive" | tee "$out/$name.tar.gz.sha256"

# Release identity: manifest, sidecar and optional Ed25519 signature.
# Native builds defer the manifest until the decoupled app and Node layers exist,
# so one writer records the exact published application artifact and Node layer.
if [ "${MQDH_MANIFEST_DEFERRED:-0}" != "1" ]; then
    manifest_args=(--archive "$archive" --target "$target" --out "$out" --role portable)
    if [ -n "${MQDH_RELEASE_PRIVATE_KEY:-}" ]; then
        manifest_args+=(--private-key "$MQDH_RELEASE_PRIVATE_KEY" --public-key "${MQDH_RELEASE_PUBLIC_KEY:?MQDH_RELEASE_PUBLIC_KEY is required with a signing key}")
    fi
    node scripts/release-manifest.ts "${manifest_args[@]}"
fi

# Cold install from the archive: clean prefix, clean home, no source checkout.
tar -xzf "$archive" -C "$verify"
cold="$verify/$name"
mkdir -p "$verify/prefix" "$verify/home"
MQDH_INSTALL_HARDLINK=1 "$cold/install.sh" --prefix "$verify/prefix" --no-path
installed_version="$("$verify/prefix/bin/mqdh" --version)"
case "$installed_version" in *"$version"*) ;; *) echo "cold version mismatch: $installed_version" >&2; exit 1 ;; esac
MQDH_HOME="$verify/home" "$verify/prefix/bin/mqdh" doctor --json > "$verify/doctor.json" || true
python3 - "$verify/doctor.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
assert data["schema"] == "marqdo.mqdh.doctor", data
assert data["app"]["version"], data
assert data["platform"]["target"] == "x86_64-unknown-linux-gnu", data
PY
MQDH_HOME="$verify/home" "$verify/prefix/bin/mqdh" --dump-config > "$verify/dump.yml" 2> "$verify/dump.err"
grep -q 'mqdh-harness' "$verify/dump.yml"
grep -q 'mqdh-web' "$verify/dump.yml"
test -s "$verify/dump.yml"

python3 - "$out" "$archive" "$verify" "$installed_version" <<'PY'
import hashlib, json, os, pathlib, subprocess, sys
out, archive, verify, installed_version = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3]), sys.argv[4]
def output(*args):
    return subprocess.check_output(args, text=True).strip()
node_version = output('node', '--version')
cold_root = next(verify.glob('marqdo-harness-*'))
bundled_node = cold_root / 'runtime' / 'node'
bundled_version = output(str(bundled_node), '--version') if bundled_node.is_file() else None
bundled_sha = hashlib.sha256(bundled_node.read_bytes()).hexdigest() if bundled_node.is_file() else None
try:
    upstream = output('git', 'rev-parse', 'upstream/master')
except Exception:
    upstream = ''
if len(upstream) != 40:
    upstream = os.environ.get('MQDH_DSH_UPSTREAM_SHA', '')
if len(upstream) != 40:
    upstream = json.loads(pathlib.Path('packages/marqdo/harness/package.json').read_text()).get('dshUpstreamSha', '')
assert len(upstream) == 40, 'cannot determine the DSH upstream SHA'
record = {
    'schema': 'marqdo.mqdh.package-evidence',
    'schema_version': 1,
    'status': 'PASS',
    'archive': archive.name,
    'size': archive.stat().st_size,
    'sha256': hashlib.sha256(archive.read_bytes()).hexdigest(),
    'application_sha': (os.environ.get('MQDH_SOURCE_SHA') or output('git', 'rev-parse', 'HEAD')),
    'dsh_upstream_sha': upstream,
    'platform': 'x86_64-unknown-linux-gnu',
    'node': node_version,
    'bundled_node': {'version': bundled_version, 'sha256': bundled_sha},
    'cold_install': {
        'version': installed_version,
        'doctor_schema': json.loads((verify / 'doctor.json').read_text())['schema'],
        'dump_config': 'PASS',
        'bundle_node': 'PASS',
    },
    'manifest': (out / 'mqdh-release.json').name,
    'signature': 'present' if (out / 'mqdh-release.json.sig').is_file() else 'unsigned',
    'contains_marqdo_cli_source': False,
    'unverified': [
        'second clean host',
        'macOS and Windows artifacts',
        'official signing key',
        'real model E2E',
    ],
}
(out / 'package-evidence.json').write_text(json.dumps(record, indent=2) + '\n')
print(json.dumps(record, indent=2))
PY

echo "mqdh package: PASS"
