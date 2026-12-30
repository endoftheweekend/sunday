#!/usr/bin/env bash
set -euo pipefail

SUNDAY_ROOT="/srv/sunday"
REPO_DIR="$SUNDAY_ROOT/repo"
SECRETS_DIR="/etc/sunday/secrets"
CERT_DIR="/etc/letsencrypt/live/sunday"
DOCKERD_PID=""

cleanup() {
  if [ -f "$REPO_DIR/docker-compose.yml" ] && docker info >/dev/null 2>&1; then
    docker compose -f "$REPO_DIR/docker-compose.yml" down --timeout 15 || true
  fi
  if [ -n "$DOCKERD_PID" ] && kill -0 "$DOCKERD_PID" 2>/dev/null; then
    kill -TERM "$DOCKERD_PID" 2>/dev/null || true
    wait "$DOCKERD_PID" 2>/dev/null || true
  fi
}
trap cleanup SIGTERM SIGINT

sync_repo() {
  if [ ! -f "$REPO_DIR/docker-compose.yml" ]; then
    cp -a "$SUNDAY_ROOT/repo-image/." "$REPO_DIR/"
  fi
  if [ -d "$REPO_DIR/templates" ] && [ -z "$(ls -A "$SUNDAY_ROOT/workspace/templates" 2>/dev/null || true)" ]; then
    cp -a "$REPO_DIR/templates/." "$SUNDAY_ROOT/workspace/templates/"
  fi
  if [ -z "$(ls -A "$SUNDAY_ROOT/workspace/sunday-staging" 2>/dev/null || true)" ]; then
    cp -a "$SUNDAY_ROOT/repo-image/." "$SUNDAY_ROOT/workspace/sunday-staging/"
    if [ ! -d "$SUNDAY_ROOT/workspace/sunday-staging/.git" ]; then
      git -C "$SUNDAY_ROOT/workspace/sunday-staging" init -b main --object-format="${SIM_GIT_OBJECT_FORMAT:-sha256}" >/dev/null 2>&1 || true
      local ctrl_owner="${SIM_CONTROL_OWNER:-}"
      local ctrl_repo="${SIM_CONTROL_REPO:-sunday}"
      if [ -z "$ctrl_owner" ] && [ -f "$REPO_DIR/sentinel/routes.yaml" ]; then
        ctrl_owner="$(awk -F': *' '/^control_repo_owner:/ { print $2; exit }' "$REPO_DIR/sentinel/routes.yaml")"
      fi
      ctrl_owner="${ctrl_owner:-sunday-sim}"
      git -C "$SUNDAY_ROOT/workspace/sunday-staging" remote add origin "http://sentinel:8081/v1/github/git/${ctrl_owner}/${ctrl_repo}.git" >/dev/null 2>&1 || true
      git -C "$SUNDAY_ROOT/workspace/sunday-staging" config user.name "sunday-sim" >/dev/null 2>&1 || true
      git -C "$SUNDAY_ROOT/workspace/sunday-staging" config user.email "sunday@localhost" >/dev/null 2>&1 || true
      git -C "$SUNDAY_ROOT/workspace/sunday-staging" add . >/dev/null 2>&1 || true
      git -C "$SUNDAY_ROOT/workspace/sunday-staging" commit -m "seed staging workspace" >/dev/null 2>&1 || true
    fi
  fi
  if [ ! -f "$SUNDAY_ROOT/apps/registry.json" ]; then
    echo '{"apps":{}}' > "$SUNDAY_ROOT/apps/registry.json"
  fi
  chown -R 10001:10001 "$SUNDAY_ROOT/apps"
  mkdir -p \
    "$SUNDAY_ROOT/data/db" \
    "$SUNDAY_ROOT/data/uploads" \
    "$SUNDAY_ROOT/data/backups" \
    "$SUNDAY_ROOT/data/apps" \
    "$SUNDAY_ROOT/data/sentinel-logs" \
    "$SUNDAY_ROOT/data/ops" \
    "$SUNDAY_ROOT/workspace/apps" \
    "$SUNDAY_ROOT/workspace/sunday-staging"
}

write_secret() {
  local path="$1"
  local value="$2"
  local owner="$3"
  if [ ! -f "$path" ]; then
    mkdir -p "$(dirname "$path")"
    printf '%s' "$value" > "$path"
  fi
  chown "$owner" "$path"
  chmod 0400 "$path"
}

bootstrap_secrets_and_tls() {
  mkdir -p "$SECRETS_DIR/sentinel" "$SECRETS_DIR/sentinel-rw" "$SECRETS_DIR/kernel" "$SECRETS_DIR/deployer" "$CERT_DIR" /var/www/certbot
  chown 65532:65532 "$SECRETS_DIR/sentinel-rw"
  chmod 0700 "$SECRETS_DIR/sentinel-rw"

  local s_tok d_tok jwt_tok
  s_tok="$(openssl rand -hex 24)"
  d_tok="$(openssl rand -hex 24)"
  jwt_tok="$(openssl rand -hex 32)"

  if [ -f "$SECRETS_DIR/sentinel/kernel_to_sentinel_token" ]; then
    s_tok="$(cat "$SECRETS_DIR/sentinel/kernel_to_sentinel_token")"
  fi
  if [ -f "$SECRETS_DIR/deployer/kernel_to_deployer_token" ]; then
    d_tok="$(cat "$SECRETS_DIR/deployer/kernel_to_deployer_token")"
  fi

  write_secret "$SECRETS_DIR/sentinel/openrouter_key" "${SIM_OPENROUTER_KEY:-sk-or-v1-sim-placeholder-000000000000}" "65532:65532"
  write_secret "$SECRETS_DIR/sentinel/github_pat" "${SIM_GITHUB_PAT:-ghp_simplaceholder000000000000000000}" "65532:65532"
  write_secret "$SECRETS_DIR/sentinel/kernel_to_sentinel_token" "$s_tok" "65532:65532"

  if [ ! -f "$SECRETS_DIR/sentinel/admin_totp_secret" ]; then
    local admin_totp
    if [ -n "${SIM_ADMIN_TOTP_SECRET:-}" ]; then
      admin_totp="$SIM_ADMIN_TOTP_SECRET"
    else
      admin_totp="$(head -c 256 /dev/urandom | tr -dc 'A-Z2-7' | head -c 32)"
      echo "Generated sentinel admin_totp_secret (save in authenticator app): $admin_totp"
    fi
    write_secret "$SECRETS_DIR/sentinel/admin_totp_secret" "$admin_totp" "65532:65532"
  else
    chown 65532:65532 "$SECRETS_DIR/sentinel/admin_totp_secret"
    chmod 0400 "$SECRETS_DIR/sentinel/admin_totp_secret"
  fi

  write_secret "$SECRETS_DIR/kernel/kernel_to_sentinel_token" "$s_tok" "10001:10001"
  write_secret "$SECRETS_DIR/kernel/kernel_to_deployer_token" "$d_tok" "10001:10001"
  write_secret "$SECRETS_DIR/kernel/jwt_secret" "$jwt_tok" "10001:10001"
  write_secret "$SECRETS_DIR/deployer/kernel_to_deployer_token" "$d_tok" "0:0"

  if [ ! -f "$REPO_DIR/sentinel/routes.yaml" ]; then
    cat > "$REPO_DIR/sentinel/routes.yaml" <<EOF
openrouter_base_url: https://openrouter.ai/api/v1
openrouter_rpm: 60
github_api_base_url: https://api.github.com
github_git_base_url: https://github.com
github_org: ${SIM_GITHUB_ORG:-sunday-sim-org}
control_repo_owner: ${SIM_CONTROL_OWNER:-sunday-sim}
control_repo_name: ${SIM_CONTROL_REPO:-sunday}
secrets_dir: /run/secrets
secrets_rw_dir: /run/secrets-rw
secrets_config_path: /etc/sentinel/secrets.yaml
enforce_secret_perms: true
EOF
  fi

  if [ ! -f "$REPO_DIR/.env" ] || ! grep -q '^GITHUB_ORG=' "$REPO_DIR/.env"; then
    local gh_org="${SIM_GITHUB_ORG:-sunday-sim-org}"
    if [ -f "$REPO_DIR/sentinel/routes.yaml" ] && [ -z "${SIM_GITHUB_ORG:-}" ]; then
      gh_org="$(awk -F': *' '/^github_org:/ { print $2; exit }' "$REPO_DIR/sentinel/routes.yaml")"
      gh_org="${gh_org:-sunday-sim-org}"
    fi
    printf 'GITHUB_ORG=%s\n' "$gh_org" >> "$REPO_DIR/.env"
  fi

  if [ ! -f "$REPO_DIR/sentinel/secrets.yaml" ]; then
    if [ -f "$REPO_DIR/sentinel/secrets.yaml.example" ]; then
      cp "$REPO_DIR/sentinel/secrets.yaml.example" "$REPO_DIR/sentinel/secrets.yaml"
    else
      echo "secrets:" > "$REPO_DIR/sentinel/secrets.yaml"
    fi
  fi

  if [ ! -f "$CERT_DIR/fullchain.pem" ] || [ ! -f "$CERT_DIR/privkey.pem" ]; then
    openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
      -keyout "$CERT_DIR/privkey.pem" \
      -out "$CERT_DIR/fullchain.pem" \
      -subj "/CN=localhost" \
      -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" >/dev/null 2>&1
    chmod 0644 "$CERT_DIR/fullchain.pem"
    chmod 0600 "$CERT_DIR/privkey.pem"
  fi

  mkdir -p "$SUNDAY_ROOT/data/db"
  if [ -f "$SUNDAY_ROOT/data/kernel.sqlite" ] && [ ! -f "$SUNDAY_ROOT/data/db/kernel.sqlite" ]; then
    mv "$SUNDAY_ROOT/data/kernel.sqlite" "$SUNDAY_ROOT/data/db/kernel.sqlite"
  fi
  chown -R 10001:10001 "$SUNDAY_ROOT/data/db" "$SUNDAY_ROOT/data/uploads" "$SUNDAY_ROOT/apps" "$SUNDAY_ROOT/workspace/apps" "$SUNDAY_ROOT/workspace/sunday-staging"
  chown -R 65532:65532 "$SUNDAY_ROOT/data/sentinel-logs"
}

start_dockerd() {
  local dind_args=(
    --host=unix:///var/run/docker.sock
    --storage-driver="${SIM_STORAGE_DRIVER:-vfs}"
  )
  dockerd-entrypoint.sh "${dind_args[@]}" >/var/log/dockerd.log 2>&1 &
  DOCKERD_PID=$!

  for _ in $(seq 1 60); do
    if docker info >/dev/null 2>&1; then
      return 0
    fi
    if ! kill -0 "$DOCKERD_PID" 2>/dev/null; then
      echo "dockerd exited prematurely:" >&2
      cat /var/log/dockerd.log >&2 || true
      exit 1
    fi
    sleep 1
  done
  echo "timed out waiting for inner dockerd:" >&2
  cat /var/log/dockerd.log >&2 || true
  exit 1
}

sync_repo
bootstrap_secrets_and_tls
start_dockerd

if [ "${SIM_AUTO_UP:-true}" = "true" ]; then
  docker compose -f "$REPO_DIR/docker-compose.yml" up -d --build
  echo "sunday VM simulator up: https://localhost:${SIM_HTTPS_PORT:-8443}"
fi

if [ "$#" -gt 0 ]; then
  exec "$@"
fi

docker compose -f "$REPO_DIR/docker-compose.yml" ps || true
wait "$DOCKERD_PID"
