#!/usr/bin/env bash
set -euo pipefail

platform="${1:?platform is required}"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo_root"

case "$platform" in
  linux)
    sudo apt-get update
    sudo apt-get install -y \
      clang \
      cmake \
      ninja-build \
      libgtk-3-dev \
      pkg-config \
      libx11-dev \
      libgl1-mesa-dev \
      libgl1-mesa-dri \
      libayatana-appindicator3-dev \
      dpkg-dev \
      debhelper \
      devscripts \
      dput \
      lintian \
      rpm \
      imagemagick \
      xvfb
    ;;
  macos)
    brew install cocoapods create-dmg
    if ! command -v node >/dev/null 2>&1; then
      brew install node
    fi
    if ! command -v pnpm >/dev/null 2>&1; then
      brew install pnpm
    fi
    ;;
  windows)
    dotnet tool install --global wix --version 5.0.2
    echo "$HOME/.dotnet/tools" >> "$GITHUB_PATH"
    ;;
  cloud-web)
    command -v node >/dev/null 2>&1 || { echo "node is required for cloud-web" >&2; exit 1; }
    command -v pnpm >/dev/null 2>&1 || { echo "pnpm is required for cloud-web (enable via corepack enable)" >&2; exit 1; }
    ;;
  ios|android)
    echo "Platform '$platform' builds moved to git@github.com:shipyard-products/Xworkmate-mobile.git." >&2
    exit 1
    ;;
  *)
    echo "Unsupported platform: $platform" >&2
    exit 1
    ;;
esac
