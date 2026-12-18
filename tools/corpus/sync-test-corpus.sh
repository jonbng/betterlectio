#!/usr/bin/env bash
# Copy the shared Lectio test corpus into test-corpus/ (plain vendored copy,
# no submodule) and stamp test-corpus/VERSION with where it came from.
#
# Usage: tools/corpus/sync-test-corpus.sh [path/to/lectio-corpus] [dest]
#   dest defaults to this repo's test-corpus/ (the second argument exists for
#   tests).
#
# VERSION has three lines:
#   commit=<lectio-corpus HEAD, or "unknown" outside a git checkout>
#   dirty=<true when the corpus checkout had uncommitted changes, else false>
#   sha256=<content hash of the vendored files>
# The content hash is the sha256 of the `sha256sum`-style listing
# ("<hex>  <relative path>\n", paths sorted bytewise) of every vendored file
# except VERSION. tools/corpus/corpus-version.test.ts recomputes it, so a
# hand-edited fixture or golden fails the tests until the corpus is re-synced.
set -euo pipefail
src="${1:-../lectio-corpus}"
dest="${2:-$(cd "$(dirname "$0")/../.." && pwd)/test-corpus}"
test -f "$src/manifest.json" || { echo "no manifest.json in $src" >&2; exit 1; }

if command -v sha256sum >/dev/null 2>&1; then
  sha() { sha256sum "$@"; }
else
  sha() { shasum -a 256 "$@"; }
fi

rm -rf "$dest"
mkdir -p "$dest"
cp -R "$src/fixtures" "$src/goldens" "$dest/"
cp "$src/manifest.json" "$src/SCHEMA.md" "$src/README.md" "$dest/"

commit="$(git -C "$src" rev-parse HEAD 2>/dev/null || echo unknown)"
dirty=false
if [ "$commit" != unknown ] && [ -n "$(git -C "$src" status --porcelain -- fixtures goldens manifest.json SCHEMA.md README.md 2>/dev/null)" ]; then
  dirty=true
fi
content="$(cd "$dest" && find . -type f ! -name VERSION | sed 's|^\./||' | LC_ALL=C sort | while IFS= read -r f; do sha "$f"; done | sha | cut -d' ' -f1)"

printf 'commit=%s\ndirty=%s\nsha256=%s\n' "$commit" "$dirty" "$content" > "$dest/VERSION"
echo "synced $(grep -c '"fixture"' "$dest/manifest.json") fixtures from $src (commit $commit, dirty $dirty, sha256 ${content:0:12})"
