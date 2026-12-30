#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
distro_dir="$repo_root/dsh-distro"
deploy_dir="$repo_root/deploy/cloud-web"

eval "$(python3 "$repo_root/scripts/ci/build_version.py" --format shell)"
package_name="xworkmate-cloud-web-${PLATFORM_RELEASE_VERSION}-linux-amd64"
stage_root="$repo_root/build/cloud-web/stage"
stage_dir="$stage_root/$package_name"
out_dir="$repo_root/dist/cloud-web"
out_file="$out_dir/${package_name}.tar.gz"

if ! command -v pnpm >/dev/null 2>&1; then
  echo "pnpm is required to package Cloud-Web (enable via corepack enable)." >&2
  exit 1
fi

if [[ ! -f "$distro_dir/profile/cordis.patch.cloud-web.yml" ]]; then
  echo "Missing $distro_dir/profile/cordis.patch.cloud-web.yml" >&2
  exit 1
fi

echo "Building dsh-distro workspace for Cloud-Web ${PLATFORM_RELEASE_VERSION}..."
pnpm --dir "$distro_dir" install --frozen-lockfile
pnpm --dir "$distro_dir" run build

rm -rf "$stage_dir"
mkdir -p "$stage_dir/profile" "$stage_dir/deploy/cloud-web"

cp "$distro_dir/profile/cordis.patch.cloud-web.yml" "$stage_dir/profile/"
cp "$distro_dir/profile/compatibility.json" "$stage_dir/profile/"
cp "$distro_dir/profile/package.json" "$stage_dir/profile/"
if [[ -f "$distro_dir/profile/cordis.yml" ]]; then
  cp "$distro_dir/profile/cordis.yml" "$stage_dir/profile/"
fi

if [[ -f "$distro_dir/distro.manifest.json" ]]; then
  cp "$distro_dir/distro.manifest.json" "$stage_dir/"
fi
if [[ -f "$distro_dir/dist/host.mjs" ]]; then
  mkdir -p "$stage_dir/dist"
  cp "$distro_dir/dist/host.mjs" "$stage_dir/dist/"
fi

cp "$distro_dir/package.json" "$stage_dir/"
if [[ -f "$distro_dir/pnpm-lock.yaml" ]]; then
  cp "$distro_dir/pnpm-lock.yaml" "$stage_dir/"
fi
if [[ -f "$distro_dir/pnpm-workspace.yaml" ]]; then
  cp "$distro_dir/pnpm-workspace.yaml" "$stage_dir/"
fi

if [[ -d "$distro_dir/docs/scenarios" ]]; then
  mkdir -p "$stage_dir/docs"
  COPYFILE_DISABLE=1 tar -C "$distro_dir/docs" \
    --exclude='._*' --exclude='.DS_Store' \
    --exclude='.env' --exclude='.env.*' \
    -cf - scenarios | tar -C "$stage_dir/docs" -xf -
fi

COPYFILE_DISABLE=1 tar -C "$distro_dir" \
  --exclude='node_modules' \
  --exclude='._*' \
  --exclude='.DS_Store' \
  --exclude='.env' \
  --exclude='.env.*' \
  -cf - packages | tar -C "$stage_dir" -xf -

if [[ -d "$distro_dir/patches" ]]; then
  COPYFILE_DISABLE=1 tar -C "$distro_dir" \
    --exclude='._*' --exclude='.DS_Store' \
    --exclude='.env' --exclude='.env.*' \
    -cf - patches | tar -C "$stage_dir" -xf -
fi

cp "$deploy_dir/xworkmate-web.service.example" "$stage_dir/deploy/cloud-web/"
cp "$deploy_dir/install-cloud-web.sh" "$stage_dir/deploy/cloud-web/"
chmod 0755 "$stage_dir/deploy/cloud-web/install-cloud-web.sh"

mkdir -p "$out_dir"
rm -f "$out_file"
COPYFILE_DISABLE=1 tar --exclude='._*' --exclude='.DS_Store' -czf "$out_file" -C "$stage_root" "$package_name"

if tar -tzf "$out_file" | grep -qE '(^|/)\._|(^|/)\.DS_Store$'; then
  echo "Unexpected macOS metadata files found in $out_file" >&2
  exit 1
fi

echo "Cloud-Web tarball: $out_file"
