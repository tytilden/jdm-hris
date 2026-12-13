#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# JDM HRIS — GitHub CLI Updater (/usr/local/bin/jdm-hris-update)
# Takes an encrypted pre-update backup, pulls latest commits from GitHub,
# rebuilds the frontend, restarts systemd, verifies health, and rolls back on failure.
# ==============================================================================

if [[ "${EUID}" -ne 0 ]]; then
  echo "Error: Run jdm-hris-update as root (sudo jdm-hris-update)." >&2
  exit 1
fi

APP_NAME="jdm-hris"
APP_USER="jdmhris"
APP_DIR="/opt/jdm-hris"

git config --global --add safe.directory "${APP_DIR}" || true

echo "==> Stopping ${APP_NAME}.service for safe backup and update..."
systemctl stop "${APP_NAME}" || true
trap 'systemctl start "${APP_NAME}" 2>/dev/null || true' EXIT
ENV_FILE="/etc/jdm-hris/.env"
BRANCH="${1:-main}"

PORT="3000"
if [[ -f "${ENV_FILE}" ]]; then
  ENV_PORT="$(grep -E '^PORT=' "${ENV_FILE}" | tail -n 1 | cut -d= -f2- | tr -d '[:space:]"'\''')"
  if [[ -n "${ENV_PORT}" ]]; then
    PORT="${ENV_PORT}"
  fi
fi

if [[ ! -d "${APP_DIR}/.git" ]]; then
  echo "Error: ${APP_DIR} is not a git repository." >&2
  exit 1
fi

install_deps() {
  if [[ -f "${APP_DIR}/package-lock.json" ]]; then
    npm ci --no-audit --no-fund
  else
    npm install --no-package-lock --no-audit --no-fund
  fi
}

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

find "${BACKUP_DIR}" -type f -name 'jdm-hris-*.tar.gz.enc' -mtime +30 -delete
echo "Backup created: ${ENC_FILE}"
EOF
chmod 750 /usr/local/bin/jdm-hris-backup

echo "==> [1/5] Creating pre-update encrypted backup..."
/usr/local/bin/jdm-hris-backup

PREV_COMMIT="$(git -C "${APP_DIR}" rev-parse HEAD)"
echo "==> Current commit: ${PREV_COMMIT}"

rollback() {
  echo "!! Update verification failed. Rolling back to ${PREV_COMMIT}..." >&2
  git -C "${APP_DIR}" reset --hard "${PREV_COMMIT}"
  cd "${APP_DIR}"
  install_deps
  npm run build
  chown -R "${APP_USER}:${APP_USER}" "${APP_DIR}"
  systemctl restart "${APP_NAME}"
  exit 1
}

echo "==> [2/5] Fetching and pulling updates from GitHub (${BRANCH})..."
git -C "${APP_DIR}" fetch origin "${BRANCH}"
git -C "${APP_DIR}" checkout "${BRANCH}"
git -C "${APP_DIR}" pull --ff-only origin "${BRANCH}"

NEW_COMMIT="$(git -C "${APP_DIR}" rev-parse HEAD)"
if [[ "${PREV_COMMIT}" == "${NEW_COMMIT}" ]]; then
  echo "Already up to date (${NEW_COMMIT})."
  exit 0
fi

echo "==> [3/5] Installing dependencies and building production assets..."
cd "${APP_DIR}"
install_deps || rollback
npm run build || rollback
chown -R "${APP_USER}:${APP_USER}" "${APP_DIR}"

if [[ -f "${APP_DIR}/deploy/hris-update.sh" ]]; then
  install -m 750 "${APP_DIR}/deploy/hris-update.sh" /usr/local/bin/jdm-hris-update
fi

echo "==> [4/5] Restarting ${APP_NAME}.service..."
systemctl restart "${APP_NAME}"
sleep 3

echo "==> [5/5] Verifying application health endpoint..."
if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null; then
  echo "Update succeeded: ${PREV_COMMIT:0:8} -> ${NEW_COMMIT:0:8}"
else
  rollback
fi
