# One-Time Production Host Bootstrap (OCI Ampere ARM64)
Purpose: Step-by-step checklist to provision a fresh OCI ARM64 host from zero to running HTTPS production deployment with Make, Sentinel secrets, Let's Encrypt, and verified GitHub Org config.

## Prerequisites
- Ubuntu/Debian **ARM64** host with Docker Engine + Docker Compose v2 plugin, `git`, `make`, `openssl`, and `certbot` installed.
- Domain DNS `A` record pointing to the host's public IP, and firewall/security-list rules allowing inbound TCP `80` and `443` (and SSH `22` restricted to your IP).
- A **GitHub Organization** dedicated to sub-apps (e.g., `endoftheweekend`) and a **GitHub PAT** scoped to that org + control repo (`sunday`).
- An **OpenRouter API key**.

## 1. Clone the Control Repo
```bash
sudo mkdir -p /srv/sunday
sudo chown "$USER":"$USER" /srv/sunday
git clone https://github.com/<your-owner>/sunday.git /srv/sunday/repo
cd /srv/sunday/repo
```

> **Note:** Keep `/srv/sunday/repo` as a real `git clone` so `make cloud-upgrade SHA=<sha>` (`scripts/sunday-ctl upgrade-kernel`) works cleanly.

## 2. Create Host Directories & `.env`
```bash
sudo make cloud-init-dirs
sudo mkdir -p /etc/sunday/secrets/sentinel-rw /var/www/certbot
sudo chown 65532:65532 /etc/sunday/secrets/sentinel-rw
make cloud-env GITHUB_ORG=<your-github-org>
```

Verify `.env` contains `GITHUB_ORG=<your-github-org>` (never leave it blank or set to a placeholder).

## 3. Configure `sentinel/routes.yaml` and `sentinel/secrets.yaml`
Copy both examples (neither real file should be committed):

```bash
cp sentinel/routes.yaml.example sentinel/routes.yaml
cp sentinel/secrets.yaml.example sentinel/secrets.yaml
```

Edit `sentinel/routes.yaml` and replace the example placeholders with your **exact** GitHub org and control repo owner:

```yaml
openrouter_base_url: https://openrouter.ai/api/v1
openrouter_rpm: 60
github_api_base_url: https://api.github.com
github_git_base_url: https://github.com
github_org: <your-github-org>           # MUST match GITHUB_ORG in .env
control_repo_owner: <your-owner>
control_repo_name: sunday
secrets_dir: /run/secrets
secrets_rw_dir: /run/secrets-rw
secrets_config_path: /etc/sentinel/secrets.yaml
enforce_secret_perms: true
```

## 4. Provision Secrets (`0400`, Strict Per-Service Ownership)
Generate the internal tokens and the dedicated `/admin/secrets` TOTP secret:

```bash
S_TOK="$(openssl rand -hex 32)"
D_TOK="$(openssl rand -hex 32)"
JWT_SECRET="$(openssl rand -hex 32)"
ADMIN_TOTP="$(head -c 256 /dev/urandom | tr -dc 'A-Z2-7' | head -c 32)"

# Save ADMIN_TOTP into your authenticator app now!
echo "admin_totp_secret (save in authenticator): $ADMIN_TOTP"

# Sentinel (nonroot UID 65532)
printf '%s\n' "$S_TOK"      | sudo tee /etc/sunday/secrets/sentinel/kernel_to_sentinel_token >/dev/null
printf '%s\n' "$ADMIN_TOTP" | sudo tee /etc/sunday/secrets/sentinel/admin_totp_secret >/dev/null
sudo tee /etc/sunday/secrets/sentinel/openrouter_key >/dev/null   # paste key, then Ctrl-D
sudo tee /etc/sunday/secrets/sentinel/github_pat >/dev/null       # paste PAT, then Ctrl-D
sudo chown -R 65532:65532 /etc/sunday/secrets/sentinel
sudo chmod 0400 /etc/sunday/secrets/sentinel/*

# Kernel (UID 10001)
printf '%s\n' "$S_TOK"      | sudo tee /etc/sunday/secrets/kernel/kernel_to_sentinel_token >/dev/null
printf '%s\n' "$D_TOK"      | sudo tee /etc/sunday/secrets/kernel/kernel_to_deployer_token >/dev/null
printf '%s\n' "$JWT_SECRET" | sudo tee /etc/sunday/secrets/kernel/jwt_secret >/dev/null
sudo chown -R 10001:10001 /etc/sunday/secrets/kernel
sudo chmod 0400 /etc/sunday/secrets/kernel/*

# Deployer (root UID 0)
printf '%s\n' "$D_TOK" | sudo tee /etc/sunday/secrets/deployer/kernel_to_deployer_token >/dev/null
sudo chown 0:0 /etc/sunday/secrets/deployer/kernel_to_deployer_token
sudo chmod 0400 /etc/sunday/secrets/deployer/kernel_to_deployer_token
```

> **Tip:** After boot, rotate `openrouter_key` and `github_pat` anytime through `https://<your-domain>/admin/secrets` using the `admin_totp_secret` code (`make auth-admin-totp-cloud` prints it if you need to re-add it to an authenticator).

## 5. Initialize `apps/registry.json` & Staging Repo
```bash
if [ ! -f /srv/sunday/apps/registry.json ]; then
  printf '{\n  "apps": {}\n}\n' > /srv/sunday/apps/registry.json
  sudo chown 10001:10001 /srv/sunday/apps/registry.json
fi

if [ ! -d /srv/sunday/workspace/sunday-staging/.git ]; then
  git clone --config core.hooksPath=/dev/null \
    https://github.com/<your-owner>/sunday.git /srv/sunday/workspace/sunday-staging
  git -C /srv/sunday/workspace/sunday-staging remote set-url origin \
    "http://sentinel:8081/v1/github/git/<your-owner>/sunday.git"
  git -C /srv/sunday/workspace/sunday-staging config user.name "sunday-agent"
  git -C /srv/sunday/workspace/sunday-staging config user.email "sunday@localhost"
  sudo chown -R 10001:10001 /srv/sunday/workspace/sunday-staging
fi
```

## 6. Issue the Let's Encrypt TLS Certificate
`sunday-nginx` expects the certificate under the fixed cert name **`sunday`** (`/etc/letsencrypt/live/sunday/{fullchain.pem,privkey.pem}`), so issue it **before** starting Nginx:

```bash
sudo certbot certonly --standalone \
  --cert-name sunday \
  -d <your-domain> \
  --email <you@example.com> --agree-tos --no-eff-email
```

Configure auto-renewal to reload `sunday-nginx` without restarting:

```bash
sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-sunday-nginx.sh >/dev/null <<'EOF'
#!/usr/bin/env bash
docker exec sunday-nginx nginx -s reload
EOF
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-sunday-nginx.sh
sudo certbot renew --dry-run
```

## 7. Build & Start the Production Stack
```bash
cd /srv/sunday/repo
make cloud-up GITHUB_ORG=<your-github-org>
make cloud-ps
```

`make cloud-up` automatically runs `cloud-init-dirs` and `cloud-env` before `docker compose -f docker-compose.yml up -d --build`.

## 8. Initialize Owner Password & TOTP
```bash
make auth-reset-cloud
```

Save the generated TOTP secret in your authenticator app and confirm you can sign in at `https://<your-domain>/login`.

## 9. Enable Host Timers (Backups & Hygiene)
Install the unit files from `scripts/systemd/` (see `docs/ops-and-upgrades.md`):

```bash
sudo cp scripts/systemd/* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now sunday-backup.timer
```

## 10. Post-Bootstrap Smoke Check
- **All 4 core containers up:** `make cloud-ps` shows `sunday-nginx`, `sunday-sentinel`, `sunday-deployer`, and `sunday-kernel` running.
- **GitHub Org matches everywhere:**
  ```bash
  grep -E '^(github_org|control_repo_owner):' sentinel/routes.yaml
  docker exec sunday-kernel env | grep '^GITHUB_ORG='
  ```
- **HTTPS + Auth:** Visit `https://<your-domain>/login`, sign in with password + TOTP, open `/chat` and `/metrics`.
- **Secrets UI:** Visit `https://<your-domain>/admin/secrets` and verify your `admin_totp_secret` code works.
- **Test sub-app creation:** Ask **sunday** in `/chat` to propose `create_app_repo` for a test app to confirm `sentinel` creates the `sha256` repo with `auto_init: true` under `<your-github-org>`.
