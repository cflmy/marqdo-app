#!/usr/bin/env bash
# Domain entry: structural catalog/gitlink/remote acceptance. Production
# combination tests are executed by the root integration (explicit CLI and
# Bundle artifacts); this entry never downloads or executes child code.
set -eu
cd "$(dirname "$0")/.."
exec python3 scripts/check-domain.py
