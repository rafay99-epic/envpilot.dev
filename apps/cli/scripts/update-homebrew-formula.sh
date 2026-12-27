#!/usr/bin/env bash
# Writes the Homebrew formula for a released CLI version.
#
#   ./update-homebrew-formula.sh <version> [--tap-dir <path>]
#
# With --tap-dir it writes Formula/envpilot.rb in that checkout of the public
# tap (rafay99-epic/homebrew-apps). Without, it prints the formula.
set -euo pipefail

VERSION="${1:?Usage: $0 <version> [--tap-dir <path>]}"
TAP_DIR=""
if [ "${2:-}" = "--tap-dir" ] && [ -n "${3:-}" ]; then
  TAP_DIR="$3"
fi

RELEASE="${ENVPILOT_RELEASES:-https://github.com/rafay99-epic/envpilot.dev/releases/download}/cli-v${VERSION}"
SUMS="$(curl -fsSL --retry 5 --retry-all-errors "$RELEASE/SHA256SUMS")"

sha() {
  local sum
  sum="$(awk -v file="envpilot-$1.tar.gz" '$2 == file { print $1 }' <<< "$SUMS")"
  if ! [[ "$sum" =~ ^[0-9a-f]{64}$ ]]; then
    echo "::error::No checksum for envpilot-$1.tar.gz in $RELEASE/SHA256SUMS" >&2
    exit 1
  fi
  echo "$sum"
}
DARWIN_ARM64="$(sha darwin-arm64)"
DARWIN_X64="$(sha darwin-x64)"
LINUX_ARM64="$(sha linux-arm64)"
LINUX_X64="$(sha linux-x64)"

FORMULA="$(cat << RUBY
class Envpilot < Formula
  desc "Sync and manage environment variables from the terminal"
  homepage "https://www.envpilot.dev"
  version "${VERSION}"
  license "UNLICENSED"

  on_macos do
    on_arm do
      url "${RELEASE}/envpilot-darwin-arm64.tar.gz"
      sha256 "${DARWIN_ARM64}"
    end
    on_intel do
      url "${RELEASE}/envpilot-darwin-x64.tar.gz"
      sha256 "${DARWIN_X64}"
    end
  end

  on_linux do
    on_arm do
      url "${RELEASE}/envpilot-linux-arm64.tar.gz"
      sha256 "${LINUX_ARM64}"
    end
    on_intel do
      url "${RELEASE}/envpilot-linux-x64.tar.gz"
      sha256 "${LINUX_X64}"
    end
  end

  def install
    bin.install "envpilot"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/envpilot --version")
  end
end
RUBY
)"

if [ -n "$TAP_DIR" ]; then
  mkdir -p "$TAP_DIR/Formula"
  printf "%s\n" "$FORMULA" > "$TAP_DIR/Formula/envpilot.rb"
  echo "==> Written $TAP_DIR/Formula/envpilot.rb" >&2
else
  printf "%s\n" "$FORMULA"
fi
