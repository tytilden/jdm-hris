#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# JDM HRIS — Single-Script Azure Ubuntu VM Installer (22.04 / 24.04 LTS)
# Installs Node.js 22 LTS, SQLite3, build tools, Nginx, Certbot SSL,
# systemd service, automated encrypted daily backups, and jdm-hris-update CLI.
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

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="$2"; shift 2 ;;
    --email) SSL_EMAIL="$2"; shift 2 ;;
    --repo) REPO_URL="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "${DOMAIN}" ]]; then
  read -r -p "Enter your public domain name (e.g. hris.company.org): " DOMAIN
fi
if [[ -z "${SSL_EMAIL}" ]]; then
  read -r -p "Enter admin email for Let's Encrypt SSL certificates: " SSL_EMAIL
fi
if [[ -z "${REPO_URL}" ]]; then
  read -r -p "Enter GitHub repository URL (leave blank to copy current directory): " REPO_URL
fi

echo "==> [1/8] Installing Ubuntu system dependencies, SQLite3, Nginx, and Certbot..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl git build-essential python3 sqlite3 libsqlite3-dev nginx certbot python3-certbot-nginx ufw openssl ca-certificates

if ! command -v node >/dev/null 2>&1 || [[ "$(node -v | sed 's/v//' | cut -d. -f1)" -lt 22 ]]; then
  echo "==> Installing Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

echo "==> [2/8] Creating system user and secured directories..."
if ! id -u "${APP_USER}" >/dev/null 2>&1; then
  useradd --system --home-dir "${APP_DIR}" --shell /usr/sbin/nologin "${APP_USER}"
fi

mkdir -p "${APP_DIR}" "${ENV_DIR}" "${DATA_DIR}/vault" "${BACKUP_DIR}"
chown -R "${APP_USER}:${APP_USER}" "${DATA_DIR}"
chmod 750 "${DATA_DIR}" "${BACKUP_DIR}" "${ENV_DIR}"

echo "==> [3/8] Deploying application source to ${APP_DIR}..."
if [[ -n "${REPO_URL}" ]]; then
  if [[ -d "${APP_DIR}/.git" ]]; then
    git -C "${APP_DIR}" fetch --all
    git -C "${APP_DIR}" checkout "${BRANCH}"
    git -C "${APP_DIR}" pull --ff-only origin "${BRANCH}"
  else
    rm -rf "${APP_DIR}"
    git clone --branch "${BRANCH}" "${REPO_URL}" "${APP_DIR}"
  fi
else
  SCRIPT_SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  cp -a "${SCRIPT_SRC_DIR}/." "${APP_DIR}/"
fi

echo "==> [4/8] Generating cryptographic secrets and environment config..."
if [[ ! -f "${ENV_DIR}/.env" ]]; then
  ENC_KEY="$(openssl rand -hex 32)"
  SESS_KEY="$(openssl rand -hex 32)"
  cat > "${ENV_DIR}/.env" <<EOF
NODE_ENV=production
PORT=3000
APP_URL=https://${DOMAIN}
HRIS_DATA_DIR=${DATA_DIR}
HRIS_ENCRYPTION_KEY=${ENC_KEY}
SESSION_SECRET=${SESS_KEY}
OKTA_ISSUER=
OKTA_CLIENT_ID=
OKTA_CLIENT_SECRET=
EOF
fi
chown root:"${APP_USER}" "${ENV_DIR}/.env"
chmod 640 "${ENV_DIR}/.env"

if [[ ! -f "${ENV_DIR}/backup.key" ]]; then
  openssl rand -hex 32 > "${ENV_DIR}/backup.key"
  chmod 600 "${ENV_DIR}/backup.key"
fi

echo "==> [5/8] Installing npm dependencies and building frontend..."
cd "${APP_DIR}"
npm ci
npm run build
chown -R "${APP_USER}:${APP_USER}" "${APP_DIR}"

echo "==> [6/8] Configuring systemd service..."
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
ExecStart=/usr/bin/node server.ts
Restart=always
RestartSec=5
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

echo "==> [7/8] Configuring Nginx reverse proxy, firewall, and Let's Encrypt SSL..."
cat > "/etc/nginx/sites-available/${APP_NAME}" <<EOF
server {
    listen 80;
    server_name ${DOMAIN};

    client_max_body_size 20M;

    location / {
        proxy_pass http://127.0.0.1:3000;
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
  echo "Warning: Certbot SSL provisioning failed. Verify DNS A-record points to this Azure VM and re-run: certbot --nginx -d ${DOMAIN}" >&2
}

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
tar -czf "${TAR_FILE}" -C "${TMP_STAGE}" .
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

echo ""
echo "JDM HRIS deployment complete."
echo " - URL: https://${DOMAIN}"
echo " - Service: systemctl status ${APP_NAME}"
echo " - Manual backup: /usr/local/bin/jdm-hris-backup"
echo " - Update from GitHub: /usr/local/bin/jdm-hris-update"
