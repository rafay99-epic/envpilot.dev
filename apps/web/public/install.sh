#!/bin/sh
# Installs the Envpilot CLI for macOS and Linux. Needs no Node.js.
#
#   curl -fsSL https://www.envpilot.dev/install.sh | sh
#
# ENVPILOT_INSTALL_DIR   where to put it (default: ~/.local/bin)
# ENVPILOT_VERSION       a specific version (default: the latest)
set -eu

RELEASES="${ENVPILOT_RELEASES:-https://github.com/rafay99-epic/envpilot.dev/releases/download}"
INSTALL_DIR="${ENVPILOT_INSTALL_DIR:-$HOME/.local/bin}"

fail() {
  echo "envpilot: $1" >&2
  exit 1
}

platform() {
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) fail "this script supports macOS and Linux. For Windows see https://docs.envpilot.dev/cli/overview" ;;
  esac
  case "$(uname -m)" in
    arm64 | aarch64) arch=arm64 ;;
    x86_64 | amd64) arch=x64 ;;
    *) fail "no build for $(uname -m). Use npm install -g @envpilot/cli" ;;
  esac
  # A terminal under Rosetta says x86_64 on an Apple Silicon Mac.
  if [ "$os" = darwin ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
    arch=arm64
  fi
  if [ "$os" = linux ] && [ -e /etc/alpine-release ]; then
    fail "no build for Alpine yet. Use npm install -g @envpilot/cli"
  fi
  echo "$os-$arch"
}

checksum() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  else
    shasum -a 256 "$1" | cut -d ' ' -f 1
  fi
}

# In a function, so a download cut short runs nothing.
main() {
  command -v curl >/dev/null 2>&1 || fail "curl is needed"
  target="$(platform)"
  # Written only once every file of that release is up.
  version="${ENVPILOT_VERSION:-$(curl -fsSL "$RELEASES/cli-latest/VERSION" | tr -cd '0-9.')}"
  [ -n "$version" ] || fail "could not find the latest version"

  file="envpilot-$target.tar.gz"
  from="$RELEASES/cli-v$version"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT

  echo "Downloading envpilot $version ($target)..."
  curl -fsSL "$from/$file" -o "$tmp/$file" || fail "could not download $from/$file"
  curl -fsSL "$from/SHA256SUMS" -o "$tmp/SHA256SUMS" || fail "could not download the checksums"
  expected="$(sed -n "s/^\([0-9a-f]*\) [ *]$file\$/\1/p" "$tmp/SHA256SUMS")"
  [ -n "$expected" ] || fail "no checksum for $file"
  [ "$(checksum "$tmp/$file")" = "$expected" ] || fail "the checksum does not match, so nothing was installed"

  tar -xzf "$tmp/$file" -C "$tmp"
  mkdir -p "$INSTALL_DIR"
  # Moved into place in one step, so a running copy is never half replaced.
  cp "$tmp/envpilot" "$INSTALL_DIR/.envpilot.$$"
  chmod 755 "$INSTALL_DIR/.envpilot.$$"
  mv -f "$INSTALL_DIR/.envpilot.$$" "$INSTALL_DIR/envpilot"

  echo "Installed $("$INSTALL_DIR/envpilot" --version) to $INSTALL_DIR/envpilot"
  found="$(command -v envpilot || true)"
  if [ -z "$found" ]; then
    echo "Add it to your PATH:  export PATH=\"$INSTALL_DIR:\$PATH\""
  elif [ "$found" != "$INSTALL_DIR/envpilot" ]; then
    echo "Note: $found comes first on your PATH, so that copy still runs."
  fi
}

main
