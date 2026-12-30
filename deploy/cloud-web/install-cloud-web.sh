#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bundle_root="$(cd "$script_dir/../.." && pwd)"

INSTALL_DIR="${INSTALL_DIR:-/opt/xworkmate-cloud-web}"
DATA_DIR="${DATA_DIR:-/var/lib/xworkmate}"
ETC_DIR="${ETC_DIR:-/etc/xworkmate}"
ENV_FILE="$ETC_DIR/cloud-web.env"
SERVICE_USER="${SERVICE_USER:-xworkmate}"
SERVICE_GROUP="${SERVICE_GROUP:-xworkmate}"
UNIT_TARGET="/etc/systemd/system/xworkmate-web.service"
FORCE_UNIT="false"

for arg in "$@"; do
  case "$arg" in
    --force-unit)
      FORCE_UNIT="true"
      ;;
    --help|-h)
      echo "Usage: $(basename "$0") [--force-unit]"
      echo "Environment overrides: INSTALL_DIR, DATA_DIR, ETC_DIR, SERVICE_USER, SERVICE_GROUP"
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      exit 1
      ;;
  esac
done

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Please run as root (or via sudo)." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js >= 24 is required." >&2
  exit 1
fi

node_major="$(node -p "process.versions.node.split('.')[0]")"
if (( node_major < 24 )); then
  echo "Node.js >= 24 is required (found v$(node -v | sed 's/^v//'))." >&2
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "pnpm is required (enable via: corepack enable)." >&2
  exit 1
fi

if ! getent group "$SERVICE_GROUP" >/dev/null 2>&1; then
  groupadd --system "$SERVICE_GROUP"
fi
if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --gid "$SERVICE_GROUP" --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
fi

mkdir -p "$INSTALL_DIR" "$DATA_DIR" "$ETC_DIR"
chmod 0750 "$DATA_DIR" "$ETC_DIR"
chown "$SERVICE_USER:$SERVICE_GROUP" "$DATA_DIR"

echo "Installing Cloud-Web bundle into $INSTALL_DIR..."
COPYFILE_DISABLE=1 tar -C "$bundle_root" \
  --exclude='node_modules' \
  --exclude='._*' \
  --exclude='.DS_Store' \
  -cf - . | tar -C "$INSTALL_DIR" -xf -

if [[ -f "$INSTALL_DIR/pnpm-lock.yaml" ]]; then
  pnpm --dir "$INSTALL_DIR" install --frozen-lockfile --prod
else
  pnpm --dir "$INSTALL_DIR" install --prod
fi

chown -R "$SERVICE_USER:$SERVICE_GROUP" "$INSTALL_DIR"

if [[ ! -f "$ENV_FILE" ]]; then
  umask 077
  cat > "$ENV_FILE" <<'EOF'
# XWorkmate Cloud-Web runtime configuration (mode 0640, root:<service-group>, do not commit secrets).
# Populate credentials via Vault / External Secrets Operator or manually on the host.
XWORKMATE_RUNTIME_EDITION=cloud-web
DSH_HOST=127.0.0.1
DSH_PORT=19387
DSH_HOME=/var/lib/xworkmate
# DSH_PUBLIC_URL=https://xworkmate.example.com
# DSH_SLACK_TOKEN=
# DSH_SLACK_APP_TOKEN=
EOF
  chown "root:$SERVICE_GROUP" "$ENV_FILE"
  chmod 0640 "$ENV_FILE"
fi

if [[ ! -f "$UNIT_TARGET" || "$FORCE_UNIT" == "true" ]]; then
  cp "$INSTALL_DIR/deploy/cloud-web/xworkmate-web.service.example" "$UNIT_TARGET"
  chmod 0644 "$UNIT_TARGET"
fi

if command -v systemctl >/dev/null 2>&1; then
  systemctl daemon-reload
fi

cat <<EOF
Installed XWorkmate Cloud-Web:
  Bundle:  $INSTALL_DIR
  Data:    $DATA_DIR
  Env:     $ENV_FILE
  Service: $UNIT_TARGET

Next steps:
  1. Review and configure $ENV_FILE (never store plaintext secrets in git).
  2. Enable and start: systemctl enable --now xworkmate-web.service
  3. Check status:     systemctl status xworkmate-web.service
EOF
