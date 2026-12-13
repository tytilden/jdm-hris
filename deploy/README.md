# JDM HRIS — Azure Ubuntu Deployment Guide

## Single-Script Installation

On a fresh Ubuntu 22.04 LTS or 24.04 LTS Azure VM (with ports `22`, `80`, and `443` open in the Azure Network Security Group):

```bash
curl -fsSL https://raw.githubusercontent.com/<your-org>/<your-repo>/main/deploy/deploy-ubuntu.sh -o deploy-ubuntu.sh
sudo bash deploy-ubuntu.sh \
  --domain hris.yourcompany.org \
  --email ops@yourcompany.org \
  --repo https://github.com/<your-org>/<your-repo>.git \
  --branch main
```

### What `deploy-ubuntu.sh` Configures
- **Runtime & Database**: Node.js 22 LTS, `sqlite3` + `libsqlite3-dev`, `build-essential`, `python3`.
- **Secrets (`/etc/jdm-hris/.env`)**: Auto-generates 256-bit `HRIS_ENCRYPTION_KEY`, `SESSION_SECRET`, and `/etc/jdm-hris/backup.key` with strict file permissions.
- **Process Supervision**: `jdm-hris.service` via `systemd` running under dedicated unprivileged user `jdmhris`.
- **Reverse Proxy & SSL**: Nginx reverse proxy on ports 80/443 + Let's Encrypt Certbot SSL auto-renewal.
- **Automated Daily Backups**: `/usr/local/bin/jdm-hris-backup` runs nightly at 02:00 via `/etc/cron.d/jdm-hris-backup`, taking an atomic SQLite WAL `.backup` snapshot plus the encrypted vault and encrypting the archive with AES-256-CBC (30-day retention).
- **CLI Updater**: Installs `/usr/local/bin/jdm-hris-update` to pull updates from GitHub, take a pre-update backup, rebuild, restart, and roll back automatically if the health check fails.

## Updating from GitHub

```bash
sudo jdm-hris-update
```
