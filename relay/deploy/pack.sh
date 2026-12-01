#!/usr/bin/env bash
# hub-pipe: make one release file from the committed tree.
# Run in the repository (Git Bash on Windows, or any Linux or macOS shell):
#
#   ./deploy/pack.sh            writes deploy/release/hubpipe-<version>-<commit>.tar.gz
#   ./deploy/pack.sh <folder>   writes it into <folder> instead
#
# The file holds only what the server runs: package.json, package-lock.json,
# src/ and deploy/. No tests, no scripts, no .git, no node_modules (the
# install runs "npm ci" on the server against the lock file).
# Only committed code is packed; uncommitted changes are refused.
set -euo pipefail

die() { echo "pack: $*" >&2; exit 1; }

cd "$(dirname "${BASH_SOURCE[0]}")/.."
git rev-parse --git-dir >/dev/null 2>&1 || die "not inside the hub-pipe repository"
[ -z "$(git status --porcelain -- package.json package-lock.json src deploy)" ] \
  || die "commit your changes first; only committed code is packed"

VERSION="$(sed -n 's/^  "version": "\([^"]*\)".*/\1/p' package.json | head -n1)"
[ -n "$VERSION" ] || die "no version in package.json"
COMMIT="$(git rev-parse --short=7 HEAD)"
NAME="hubpipe-$VERSION-$COMMIT"
OUT="${1:-deploy/release}"
mkdir -p "$OUT"
FILE="$OUT/$NAME.tar.gz"

git archive --format=tar.gz --prefix="$NAME/" -o "$FILE" HEAD \
  package.json package-lock.json src deploy \
  ':(exclude)deploy/.gitignore'

echo "$FILE"
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$FILE"
fi
