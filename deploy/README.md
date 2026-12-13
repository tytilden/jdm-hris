# JDM HRIS — Ubuntu VM Deployment Guide

## Option 1: Local VM Behind a Centralized Caddy Server (Recommended for LAN / Reverse-Proxy Networks)

Use `--proxy external` (or `--proxy caddy` / `--no-nginx`) to skip installing local Nginx and Certbot. The app listens directly on port `3000` (configurable via `--port`), honors Caddy's `X-Forwarded-*` headers via `TRUST_PROXY=1`, and opens port `3000` in UFW (optionally restricted to your Caddy server's IP/CIDR).

```bash
curl -fsSL https://raw.githubusercontent.com/<your-org>/<your-repo>/main/deploy/deploy-ubuntu.sh -o deploy-ubuntu.sh
sudo bash deploy-ubuntu.sh \
  --proxy external \
  --domain hris.yourcompany.org \
  --allow-from 192.168.1.10 \
  --repo https://github.com/<your-org>/<your-repo>.git \
  --branch main
```

> Tip: Omit `--allow-from` if you want port `3000` reachable from your whole local network, or pass a subnet like `--allow-from 10.0.0.0/24`. If you have another proxy in front of Caddy (e.g., Cloudflare -> Caddy -> VM), also pass `--trust-proxy 2`.

### Centralized `Caddyfile` Block

Caddy automatically terminates HTTPS/TLS and forwards `Host`, `X-Forwarded-Proto`, `X-Forwarded-Host`, and `X-Forwarded-For` headers (no extra header overrides required):

```caddyfile
hris.yourcompany.org {
    reverse_proxy <VM_LAN_IP>:3000
}
```

Reload Caddy after adding the block (e.g., `sudo systemctl reload caddy`).

---

## Option 2: Direct Public VM with Built-In Nginx + Let's Encrypt Certbot SSL

On a standalone public Ubuntu 22.04 / 24.04 LTS VM (with ports `22`, `80`, and `443` open):

```bash
curl -fsSL https://raw.githubusercontent.com/<your-org>/<your-repo>/main/deploy/deploy-ubuntu.sh -o deploy-ubuntu.sh
sudo bash deploy-ubuntu.sh \
  --proxy nginx \
  --domain hris.yourcompany.org \
  --email ops@yourcompany.org \
  --repo https://github.com/<your-org>/<your-repo>.git \
  --branch main
```

---

## What `deploy-ubuntu.sh` Configures

- **Runtime & Database**: Node.js 22 LTS (NodeSource), `sqlite3` + `libsqlite3-dev`, `build-essential`, `python3`.
- **Secrets (`/etc/jdm-hris/.env`)**: Auto-generates 256-bit `HRIS_ENCRYPTION_KEY`, `SESSION_SECRET`, and `/etc/jdm-hris/backup.key` with strict file permissions (`640`/`600`), plus `APP_URL=https://<domain>` and `TRUST_PROXY=1`.
- **Process Supervision**: `jdm-hris.service` via `systemd` running under dedicated unprivileged user `jdmhris`.
- **Reverse Proxy & Firewall**: Either skips Nginx/Certbot and opens port `3000` for your external Caddy server (`--proxy external`), or installs and configures Nginx + Certbot SSL (`--proxy nginx`).
- **Automated Daily Backups**: `/usr/local/bin/jdm-hris-backup` runs nightly at 02:00 via `/etc/cron.d/jdm-hris-backup`, taking an atomic SQLite WAL `.backup` snapshot plus the encrypted vault and encrypting the archive with AES-256-CBC (30-day retention).
- **CLI Updater**: Installs `/usr/local/bin/jdm-hris-update` to pull updates from GitHub, take a pre-update backup, install dependencies, rebuild, restart, and roll back automatically if the health check fails.

## Notes & Troubleshooting

- **Ubuntu `node-*` apt removals during install**: If your VM already had Ubuntu's distro `nodejs`/`npm` installed, upgrading to NodeSource Node.js 22 LTS removes Ubuntu's legacy `node-*` apt packages because NodeSource bundles `npm` inside its `nodejs` package. This is expected and does not affect the application.
- **If you previously ran an older version of the installer**: If Nginx was already installed on the VM and you are now switching to external Caddy, you can disable local Nginx with `sudo systemctl disable --now nginx`.
- **Updating from GitHub**:

```bash
sudo jdm-hris-update
```
