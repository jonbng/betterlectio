#!/usr/bin/env bash
# Copy the shared Lectio test corpus into test-corpus/ (plain vendored copy,
# no submodule). Usage: tools/corpus/sync-test-corpus.sh [path/to/lectio-corpus]
set -euo pipefail
src="${1:-../lectio-corpus}"
dest="$(cd "$(dirname "$0")/../.." && pwd)/test-corpus"
test -f "$src/manifest.json" || { echo "no manifest.json in $src" >&2; exit 1; }
rm -rf "$dest"
mkdir -p "$dest"
cp -R "$src/fixtures" "$src/goldens" "$dest/"
cp "$src/manifest.json" "$src/SCHEMA.md" "$src/README.md" "$dest/"
git -C "$src" rev-parse HEAD > "$dest/VERSION" 2>/dev/null || echo unknown > "$dest/VERSION"
echo "synced $(grep -c '"fixture"' "$dest/manifest.json") fixtures from $src ($(cat "$dest/VERSION"))"
