#!/usr/bin/env bash
set -euo pipefail

PRODUCT="${1:?product required}"
TAG="${2:?tag required}"
DIST_DIR="${3:?dist dir required}"
CHANNEL="${4:-}"

if [[ -z "$CHANNEL" ]]; then
  if [[ "$TAG" == *-* ]]; then
    CHANNEL="latest"
  else
    CHANNEL="stable"
  fi
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="${GITHUB_REPOSITORY:-shipyard-products/xworkmate-app}"
COMMIT_SHA="${GITHUB_SHA:-}"
WORKFLOW_RUN_URL="${WORKFLOW_RUN_URL:-}"
if [[ -z "$WORKFLOW_RUN_URL" && -n "${GITHUB_RUN_ID:-}" ]]; then
  WORKFLOW_RUN_URL="https://github.com/${REPO}/actions/runs/${GITHUB_RUN_ID}"
fi

if ! find "$DIST_DIR" -maxdepth 1 -type f ! -name 'SHA256SUMS*' ! -name 'release-matrix.json' ! -name 'release-manifest.json' | grep -q .; then
  echo "No release artifacts found in $DIST_DIR" >&2
  exit 1
fi

(cd "$DIST_DIR" && sha256sum $(find . -maxdepth 1 -type f ! -name 'SHA256SUMS*' ! -name 'release-matrix.json' ! -name 'release-manifest.json' -printf '%f\n' | sort) > SHA256SUMS)

EXISTING_MATRIX="/tmp/${PRODUCT}-existing-release-matrix.json"
rm -f "$EXISTING_MATRIX"
curl -fsSL --max-time 10 "https://dl.svc.plus/releases/${PRODUCT}/release-matrix.json" -o "$EXISTING_MATRIX" || true

R2_SYNCED="false"
OSS_SYNCED="false"

if [[ -n "${R2_ACCESS_KEY_ID:-}" && -n "${R2_SECRET_ACCESS_KEY:-}" && -n "${R2_ENDPOINT:-}" ]]; then
  R2_BUCKET="${R2_BUCKET:-xconnect-dl-global}"
  AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
  AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
  AWS_DEFAULT_REGION="auto" \
  aws s3 sync "$DIST_DIR" "s3://${R2_BUCKET}/releases/${PRODUCT}/${TAG}/" \
    --endpoint-url "$R2_ENDPOINT" \
    --exclude "release-matrix.json" --exclude "release-manifest.json" --no-progress
  AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
  AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
  AWS_DEFAULT_REGION="auto" \
  aws s3 sync "$DIST_DIR" "s3://${R2_BUCKET}/releases/${PRODUCT}/latest/" \
    --endpoint-url "$R2_ENDPOINT" \
    --exclude "release-matrix.json" --exclude "release-manifest.json" --no-progress
  R2_SYNCED="true"
else
  echo "::warning title=R2 Sync Skipped::Skipping R2 sync (credentials not loaded)"
fi

if [[ -n "${OSS_ACCESS_KEY_ID:-}" && -n "${OSS_ACCESS_KEY_SECRET:-}" && -n "${OSS_ENDPOINT:-}" ]]; then
  OSS_BUCKET="${OSS_BUCKET:-xconnect-dl-cn-hk}"
  if ! command -v ossutil >/dev/null 2>&1; then
    curl -fsSL "https://gosspublic.alicdn.com/ossutil/1.7.19/ossutil-v1.7.19-linux-amd64.zip" -o /tmp/ossutil.zip
    unzip -oq /tmp/ossutil.zip -d /tmp/ossutil-bin
    chmod +x /tmp/ossutil-bin/ossutil-v1.7.19-linux-amd64/ossutil
    export PATH="/tmp/ossutil-bin/ossutil-v1.7.19-linux-amd64:${PATH}"
  fi
  ossutil config -e "$OSS_ENDPOINT" -i "$OSS_ACCESS_KEY_ID" -k "$OSS_ACCESS_KEY_SECRET" -L EN >/dev/null
  ossutil cp -rf "${DIST_DIR}/" "oss://${OSS_BUCKET}/releases/${PRODUCT}/${TAG}/" \
    --exclude "release-matrix.json" --exclude "release-manifest.json"
  ossutil cp -rf "${DIST_DIR}/" "oss://${OSS_BUCKET}/releases/${PRODUCT}/latest/" \
    --exclude "release-matrix.json" --exclude "release-manifest.json"
  OSS_SYNCED="true"
else
  echo "::warning title=OSS Sync Skipped::Skipping OSS sync (credentials not loaded)"
fi

python3 "${SCRIPT_DIR}/build_release_matrix.py" \
  --product "$PRODUCT" \
  --tag "$TAG" \
  --channel "$CHANNEL" \
  --dist-dir "$DIST_DIR" \
  --output "${DIST_DIR}/release-matrix.json" \
  --manifest-output "${DIST_DIR}/release-manifest.json" \
  --existing-matrix "$EXISTING_MATRIX" \
  --repo "$REPO" \
  --commit-sha "$COMMIT_SHA" \
  --workflow-run-url "$WORKFLOW_RUN_URL" \
  --global-synced "$R2_SYNCED" \
  --cn-synced "$OSS_SYNCED"

if [[ "$R2_SYNCED" == "true" ]]; then
  AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
  AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
  AWS_DEFAULT_REGION="auto" \
  aws s3 cp "${DIST_DIR}/release-manifest.json" "s3://${R2_BUCKET}/releases/${PRODUCT}/${TAG}/release-manifest.json" \
    --endpoint-url "$R2_ENDPOINT" \
    --content-type "application/json" --cache-control "max-age=300"
  AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
  AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
  AWS_DEFAULT_REGION="auto" \
  aws s3 cp "${DIST_DIR}/release-matrix.json" "s3://${R2_BUCKET}/releases/${PRODUCT}/release-matrix.json" \
    --endpoint-url "$R2_ENDPOINT" \
    --content-type "application/json" --cache-control "max-age=60"
fi

if [[ "$OSS_SYNCED" == "true" ]]; then
  ossutil cp -f "${DIST_DIR}/release-manifest.json" "oss://${OSS_BUCKET}/releases/${PRODUCT}/${TAG}/release-manifest.json" \
    --meta "Content-Type:application/json#Cache-Control:max-age=300"
  ossutil cp -f "${DIST_DIR}/release-matrix.json" "oss://${OSS_BUCKET}/releases/${PRODUCT}/release-matrix.json" \
    --meta "Content-Type:application/json#Cache-Control:max-age=60"
fi

if [[ -n "${DISPATCH_TOKEN:-}" ]]; then
  http_status="$(curl -sS -o /tmp/dispatch_resp.txt -w '%{http_code}' -X POST \
    -H "Accept: application/vnd.github+json" \
    -H "Authorization: Bearer ${DISPATCH_TOKEN}" \
    "https://api.github.com/repos/shipyard-kit/distribution/dispatches" \
    -d "{\"event_type\":\"product-release\",\"client_payload\":{\"product\":\"${PRODUCT}\",\"tag\":\"${TAG}\",\"channel\":\"${CHANNEL}\"}}" || echo "000")"
  if [[ "$http_status" != "204" && "$http_status" != "200" ]]; then
    echo "::warning title=Distribution Dispatch::Distribution hub dispatch returned HTTP ${http_status}; release artifacts and mirrors are intact. Response: $(cat /tmp/dispatch_resp.txt 2>/dev/null || true)"
  else
    echo "Dispatched product-release (${PRODUCT} ${TAG}, channel=${CHANNEL}) to shipyard-kit/distribution"
  fi
else
  echo "::warning title=Distribution Dispatch Skipped::Skipping distribution dispatch (DISPATCH_TOKEN not set)"
fi
