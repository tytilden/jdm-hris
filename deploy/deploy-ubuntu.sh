#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# JDM HRIS — Ubuntu VM Installer (22.04 / 24.04 LTS)
# Supports both:
#   - External reverse proxy mode (centralized Caddy / Traefik / HAProxy)
#   - Built-in local Nginx + Let's Encrypt Certbot SSL mode
# Installs Node.js 22 LTS, SQLite3, build tools, systemd service,
# automated encrypted daily backups, and jdm-hris-update CLI.
# ==============================================================================

if [[ "${EUID}" -ne 0 ]]; then
  echo "Error: Please run this installer as root (sudo bash deploy-ubuntu.sh)." >&2
  exit 1
fi

APP_NAME="jdm-hris"
APP_USER="jdmhris"
APP_DIR="/opt/jdm-hris"
ENV_DIR="/etc/jdm-hris"
DATA_DIR="/var/lib/jdm-hris/data"
BACKUP_DIR="/var/backups/jdm-hris"

DOMAIN="${DOMAIN:-}"
SSL_EMAIL="${SSL_EMAIL:-}"
REPO_URL="${REPO_URL:-}"
BRANCH="${BRANCH:-main}"
PROXY_MODE="${PROXY_MODE:-}"
PORT="${PORT:-3000}"
ALLOW_FROM="${ALLOW_FROM:-}"
TRUST_PROXY="${TRUST_PROXY:-1}"

usage() {
  cat <<'EOF'
Usage: sudo bash deploy-ubuntu.sh [options]

Options:
  --proxy <external|nginx>   Reverse proxy mode:
                             'external' (or 'caddy') skips Nginx/Certbot and exposes the app port
                             for a centralized network-level Caddy/Traefik/HAProxy server.
                             'nginx' installs and configures local Nginx + Let's Encrypt Certbot.
  --no-nginx                 Alias for --proxy external
  --domain <fqdn>            Public domain name (e.g. hris.company.org)
  --email <email>            Admin email for Let's Encrypt (only used with --proxy nginx)
  --repo <git-url>           GitHub repository URL (omit to copy current directory)
  --branch <branch>          Git branch to deploy (default: main)
  --port <port>              App listen port (default: 3000)
  --allow-from <ip/cidr>     Optional UFW source IP/CIDR allowed to reach app port in external proxy mode
  --trust-proxy <value>      Express trust proxy setting (default: 1; use 2 for Cloudflare + Caddy)
  -h, --help                 Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --proxy) PROXY_MODE="$2"; shift 2 ;;
    --no-nginx) PROXY_MODE="external"; shift ;;
    --domain) DOMAIN="$2"; shift 2 ;;
    --email) SSL_EMAIL="$2"; shift 2 ;;
    --repo) REPO_URL="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --allow-from) ALLOW_FROM="$2"; shift 2 ;;
    --trust-proxy) TRUST_PROXY="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 1 ;;
  esac
done

# Normalize proxy aliases
case "${PROXY_MODE}" in
  caddy|none|external) PROXY_MODE="external" ;;
  nginx) PROXY_MODE="nginx" ;;
  "")
    echo "Select reverse proxy setup:"
    echo "  1) External reverse proxy (centralized Caddy / Traefik / HAProxy) [no local Nginx/Certbot]"
    echo "  2) Local Nginx + Let's Encrypt Certbot SSL on this VM"
    read -r -p "Choose [1/2] (default: 1): " PROXY_CHOICE
    if [[ "${PROXY_CHOICE:-1}" == "2" ]]; then
      PROXY_MODE="nginx"
    else
      PROXY_MODE="external"
    fi
    ;;
  *)
    echo "Error: Invalid --proxy value '${PROXY_MODE}'. Use 'external' (or 'caddy') or 'nginx'." >&2
    exit 1
    ;;
esac

if [[ -z "${DOMAIN}" ]]; then
  read -r -p "Enter your public domain name (e.g. hris.company.org): " DOMAIN
fi
DOMAIN="${DOMAIN#https://}"
DOMAIN="${DOMAIN#http://}"
DOMAIN="${DOMAIN%%/*}"

if [[ "${PROXY_MODE}" == "nginx" && -z "${SSL_EMAIL}" ]]; then
  read -r -p "Enter admin email for Let's Encrypt SSL certificates: " SSL_EMAIL
fi

if [[ "${PROXY_MODE}" == "external" && -z "${ALLOW_FROM}" ]]; then
  read -r -p "Optional: Enter your Caddy server IP/CIDR for UFW firewall restriction (leave blank to allow port ${PORT} on LAN): " ALLOW_FROM
fi

if [[ -z "${REPO_URL}" ]]; then
  read -r -p "Enter GitHub repository URL (leave blank to copy current directory): " REPO_URL
fi

echo "==> [1/8] Installing Ubuntu system dependencies and SQLite3 (proxy mode: ${PROXY_MODE})..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y

BASE_PACKAGES=(curl git build-essential python3 sqlite3 libsqlite3-dev ufw openssl ca-certificates)
if [[ "${PROXY_MODE}" == "nginx" ]]; then
  BASE_PACKAGES+=(nginx certbot python3-certbot-nginx)
fi
apt-get install -y "${BASE_PACKAGES[@]}"

NEED_NODE_INSTALL=false
if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  NEED_NODE_INSTALL=true
else
  NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
  if [[ "${NODE_MAJOR}" -lt 22 ]]; then
    NEED_NODE_INSTALL=true
  fi
fi

if [[ "${NEED_NODE_INSTALL}" == "true" ]]; then
  echo "==> Installing Node.js 22 LTS from NodeSource..."
  echo "    Note: If Ubuntu's older distro nodejs/npm packages were installed, apt will remove"
  echo "    those legacy node-* packages while replacing them with NodeSource Node.js 22 LTS. This is normal."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
else
  echo "==> Using existing Node.js $(node -v) and npm $(npm -v)."
fi

echo "==> [2/8] Creating system user and secured directories..."
if ! id -u "${APP_USER}" >/dev/null 2>&1; then
  useradd --system --home-dir "${APP_DIR}" --shell /usr/sbin/nologin "${APP_USER}"
fi

mkdir -p "${APP_DIR}" "${ENV_DIR}" "${DATA_DIR}/vault" "${BACKUP_DIR}"
chown -R "${APP_USER}:${APP_USER}" "${DATA_DIR}"
chmod 750 "${DATA_DIR}" "${BACKUP_DIR}" "${ENV_DIR}"

echo "==> [3/8] Deploying application source to ${APP_DIR}..."
git config --global --add safe.directory "${APP_DIR}" || true
if [[ -n "${REPO_URL}" ]]; then
  if [[ -d "${APP_DIR}/.git" ]]; then
    git -C "${APP_DIR}" config --global --add safe.directory "${APP_DIR}" || true
    git -C "${APP_DIR}" fetch --all
    git -C "${APP_DIR}" checkout "${BRANCH}"
    git -C "${APP_DIR}" pull --ff-only origin "${BRANCH}"
  else
    rm -rf "${APP_DIR}"
    git clone --branch "${BRANCH}" "${REPO_URL}" "${APP_DIR}"
    git -C "${APP_DIR}" config --global --add safe.directory "${APP_DIR}" || true
  fi
else
  SCRIPT_SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  if [[ "${SCRIPT_SRC_DIR}" != "${APP_DIR}" ]]; then
    tar -C "${SCRIPT_SRC_DIR}" \
      --exclude='./node_modules' \
      --exclude='./dist' \
      --exclude='./data' \
      --exclude='./.env' \
      -cf - . | tar -C "${APP_DIR}" -xf -
  fi
fi

echo "==> [4/8] Generating cryptographic secrets and environment config..."
if [[ ! -f "${ENV_DIR}/.env" ]]; then
  ENC_KEY="$(openssl rand -hex 32)"
  SESS_KEY="$(openssl rand -hex 32)"
  cat > "${ENV_DIR}/.env" <<EOF
NODE_ENV=production
PORT=${PORT}
APP_URL=https://${DOMAIN}
TRUST_PROXY=${TRUST_PROXY}
HRIS_DATA_DIR=${DATA_DIR}
HRIS_ENCRYPTION_KEY=${ENC_KEY}
SESSION_SECRET=${SESS_KEY}
OKTA_ISSUER=
OKTA_CLIENT_ID=
OKTA_CLIENT_SECRET=
EOF
else
  echo "    Existing ${ENV_DIR}/.env preserved."
  if ! grep -q '^TRUST_PROXY=' "${ENV_DIR}/.env"; then
    echo "TRUST_PROXY=${TRUST_PROXY}" >> "${ENV_DIR}/.env"
  fi
fi
chown root:"${APP_USER}" "${ENV_DIR}/.env"
chmod 640 "${ENV_DIR}/.env"

if [[ ! -f "${ENV_DIR}/backup.key" ]]; then
  openssl rand -hex 32 > "${ENV_DIR}/backup.key"
  chmod 600 "${ENV_DIR}/backup.key"
fi

echo "==> [5/8] Installing npm dependencies and building frontend..."
cd "${APP_DIR}"
if [[ -f "${APP_DIR}/package-lock.json" ]]; then
  npm ci --no-audit --no-fund
else
  npm install --no-package-lock --no-audit --no-fund
fi
npm run build
chown -R "${APP_USER}:${APP_USER}" "${APP_DIR}"

echo "==> [6/8] Configuring systemd service..."
NODE_BIN="$(command -v node)"
if "${NODE_BIN}" -e 'const x: number = 1; if (x !== 1) process.exit(1);' >/dev/null 2>&1; then
  EXEC_START="${NODE_BIN} server.ts"
else
  EXEC_START="${NODE_BIN} --experimental-strip-types server.ts"
fi

cat > "/etc/systemd/system/${APP_NAME}.service" <<EOF
[Unit]
Description=JDM HRIS Enterprise Application
After=network.target

[Service]
Type=simple
User=${APP_USER}
Group=${APP_USER}
WorkingDirectory=${APP_DIR}
EnvironmentFile=${ENV_DIR}/.env
ExecStart=${EXEC_START}
Restart=always
RestartSec=5
LimitNOFILE=65536
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=${DATA_DIR}

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "${APP_NAME}"
systemctl restart "${APP_NAME}"

sleep 2
if ! curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
  echo "Warning: Health check did not respond immediately; retrying..."
  sleep 3
fi
if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
  echo "    Application health check passed on http://127.0.0.1:${PORT}/api/health"
else
  echo "Error: ${APP_NAME}.service failed health check. Recent logs:" >&2
  journalctl -u "${APP_NAME}" -n 40 --no-pager >&2 || true
  exit 1
fi

if [[ "${PROXY_MODE}" == "nginx" ]]; then
  echo "==> [7/8] Configuring local Nginx reverse proxy, firewall, and Let's Encrypt SSL..."
  cat > "/etc/nginx/sites-available/${APP_NAME}" <<EOF
server {
    listen 80;
    server_name ${DOMAIN};

    client_max_body_size 20M;

    location / {
        proxy_pass http://127.0.0.1:${PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
EOF

  ln -sf "/etc/nginx/sites-available/${APP_NAME}" "/etc/nginx/sites-enabled/${APP_NAME}"
  rm -f /etc/nginx/sites-enabled/default
  nginx -t
  systemctl reload nginx

  ufw allow OpenSSH >/dev/null 2>&1 || true
  ufw allow 'Nginx Full' >/dev/null 2>&1 || true
  ufw --force enable >/dev/null 2>&1 || true

  certbot --nginx --non-interactive --agree-tos -m "${SSL_EMAIL}" -d "${DOMAIN}" --redirect || {
    echo "Warning: Certbot SSL provisioning failed. Verify DNS A-record points to this VM and re-run: certbot --nginx -d ${DOMAIN}" >&2
  }
else
  echo "==> [7/8] Skipping local Nginx/Certbot (external reverse proxy mode) and configuring UFW..."
  ufw allow OpenSSH >/dev/null 2>&1 || true
  if [[ -n "${ALLOW_FROM}" ]]; then
    ufw allow from "${ALLOW_FROM}" to any port "${PORT}" proto tcp >/dev/null 2>&1 || true
    echo "    UFW allowed port ${PORT}/tcp from ${ALLOW_FROM}"
  else
    ufw allow "${PORT}/tcp" >/dev/null 2>&1 || true
    echo "    UFW allowed port ${PORT}/tcp"
  fi
  ufw --force enable >/dev/null 2>&1 || true
fi

echo "==> [8/8] Installing automated daily encrypted backup & jdm-hris-update CLI..."
cat > /usr/local/bin/jdm-hris-backup <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="/var/lib/jdm-hris/data"
BACKUP_DIR="/var/backups/jdm-hris"
ENV_DIR="/etc/jdm-hris"
STAMP="$(date +%Y%m%d_%H%M%S)"
TMP_STAGE="$(mktemp -d)"
trap 'rm -rf "${TMP_STAGE}"' EXIT

if [[ -f "${DATA_DIR}/jdm-hris.db" ]]; then
  sqlite3 "${DATA_DIR}/jdm-hris.db" ".backup '${TMP_STAGE}/jdm-hris.db'"
fi
if [[ -d "${DATA_DIR}/vault" ]]; then
  cp -a "${DATA_DIR}/vault" "${TMP_STAGE}/vault"
fi
cp -a "${ENV_DIR}/.env" "${TMP_STAGE}/env.bak"

TAR_FILE="${TMP_STAGE}/jdm-hris-${STAMP}.tar.gz"
ENC_FILE="${BACKUP_DIR}/jdm-hris-${STAMP}.tar.gz.enc"
tar --warning=no-file-changed -czf "${TAR_FILE}" -C "${TMP_STAGE}" . || true
openssl enc -aes-256-cbc -salt -pbkdf2 -pass "file:${ENV_DIR}/backup.key" -in "${TAR_FILE}" -out "${ENC_FILE}"
chmod 600 "${ENC_FILE}"

# Retain 30 days of backups
find "${BACKUP_DIR}" -type f -name 'jdm-hris-*.tar.gz.enc' -mtime +30 -delete
echo "Backup created: ${ENC_FILE}"
EOF
chmod 750 /usr/local/bin/jdm-hris-backup

cat > /etc/cron.d/jdm-hris-backup <<'EOF'
0 2 * * * root /usr/local/bin/jdm-hris-backup >> /var/log/jdm-hris-backup.log 2>&1
EOF
chmod 644 /etc/cron.d/jdm-hris-backup

install -m 750 "${APP_DIR}/deploy/hris-update.sh" /usr/local/bin/jdm-hris-update

VM_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
VM_IP="${VM_IP:-<VM_LAN_IP>}"

echo ""
echo "JDM HRIS deployment complete."
echo " - Public URL:    https://${DOMAIN}"
echo " - Local backend: http://${VM_IP}:${PORT}"
echo " - Service:       systemctl status ${APP_NAME}"
echo " - Logs:          journalctl -u ${APP_NAME} -f"
echo " - Manual backup: /usr/local/bin/jdm-hris-backup"
echo " - Update CLI:    /usr/local/bin/jdm-hris-update"

if [[ "${PROXY_MODE}" == "external" ]]; then
  echo ""
  echo "Add this site block to your centralized Caddyfile:"
  echo "--------------------------------------------------"
  echo "${DOMAIN} {"
  echo "    reverse_proxy ${VM_IP}:${PORT}"
  echo "}"
  echo "--------------------------------------------------"
fi
