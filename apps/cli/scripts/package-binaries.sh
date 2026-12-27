#!/usr/bin/env bash
# Packs binaries/<name>/ into the files a release carries, with checksums.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../binaries"

rm -rf release && mkdir release
for dir in envpilot-*/; do
  name="${dir%/}"
  if [[ "$name" == *windows* ]]; then
    (cd "$name" && zip -q "../release/$name.zip" envpilot.exe)
  else
    tar -czf "release/$name.tar.gz" -C "$name" envpilot
  fi
done
cd release
if command -v sha256sum >/dev/null; then sha256sum ./*; else shasum -a 256 ./*; fi |
  sed 's# \./# #' > /tmp/SHA256SUMS.$$
mv /tmp/SHA256SUMS.$$ SHA256SUMS
cat SHA256SUMS
