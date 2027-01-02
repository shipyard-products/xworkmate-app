#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo_root"
eval "$(python3 "$repo_root/scripts/ci/build_version.py" --format shell)"
platform="${1:?platform is required}"
arch="${2:?arch is required}"
package_kind="${3:-}"
should_release="${4:-false}"

if [[ "$platform" != "cloud-web" ]]; then
  flutter pub get
fi

case "$platform" in
  linux)
    bash ./scripts/package-linux.sh
    ;;
  macos)
    case "$package_kind" in
      dmg)
        bash ./scripts/package-flutter-mac-app.sh
        mkdir -p dist/macos
        find dist -maxdepth 1 -name '*.dmg' -exec mv {} dist/macos/ \;
        ;;
      app-store-pkg)
        bash ./scripts/package-macos-app-store-pkg.sh
        mkdir -p dist/macos-app-store
        find dist -maxdepth 1 -name '*.pkg' -exec mv {} dist/macos-app-store/ \;
        ;;
      *)
        echo "Unsupported macOS package kind: $package_kind" >&2
        exit 1
        ;;
    esac
    ;;
  windows)
    flutter build windows --release \
      --build-name="$PLATFORM_RELEASE_VERSION" \
      --build-number="$BUILD_NUMBER"
    pwsh -File ./scripts/package-windows-msi.ps1 -Arch "$arch"
    ;;
  cloud-web)
    bash ./scripts/package-cloud-web.sh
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
