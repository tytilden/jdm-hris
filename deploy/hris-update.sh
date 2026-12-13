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
BRANCH="${1:-main}"

if [[ ! -d "${APP_DIR}/.git" ]]; then
  echo "Error: ${APP_DIR} is not a git repository." >&2
  exit 1
fi

echo "==> [1/5] Creating pre-update encrypted backup..."
/usr/local/bin/jdm-hris-backup

PREV_COMMIT="$(git -C "${APP_DIR}" rev-parse HEAD)"
echo "==> Current commit: ${PREV_COMMIT}"

rollback() {
  echo "!! Update verification failed. Rolling back to ${PREV_COMMIT}..." >&2
  git -C "${APP_DIR}" reset --hard "${PREV_COMMIT}"
  cd "${APP_DIR}"
  npm ci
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
npm ci || rollback
npm run build || rollback
chown -R "${APP_USER}:${APP_USER}" "${APP_DIR}"

echo "==> [4/5] Restarting ${APP_NAME}.service..."
systemctl restart "${APP_NAME}"
sleep 3

echo "==> [5/5] Verifying application health endpoint..."
if curl -fsS http://127.0.0.1:3000/api/health >/dev/null; then
  echo "Update succeeded: ${PREV_COMMIT:0:8} -> ${NEW_COMMIT:0:8}"
else
  rollback
fi
