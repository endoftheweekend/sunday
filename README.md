# sunday

A self-hosted, self-extending personal OS running on an OCI Ampere ARM64 VM (`linux/arm64`) with a TypeScript control plane (`kernel`), Go trust-boundary services (`sentinel` and `deployer`), zero-reload Nginx routing, and polyglot sibling sub-apps (`sunday-app-<name>`).

## System Architecture

```text
Internet (HTTPS / rate-limited)
  │
  ▼
nginx (TLS, auth_request, zero-reload regex /apps/<app>/ → sunday-app-<app>:8080)
  ├──▶ / , /chat , /api/metrics , /internal/* ──▶ kernel (TypeScript: Node LTS, LangGraph.js, HTMX/Alpine, SQLite WAL)
  │                                                 ├──(sunday-egress-net)──▶ sentinel (Go) ──▶ OpenRouter / GitHub Org
  │                                                 └──(sunday-deploy-net)──▶ deployer (Go) ──▶ Host Docker Engine
  │
  └──▶ /apps/<name>/ (prefix stripped) ─────────▶ sunday-app-<name> (sibling container on sunday-apps-net)
                                                    └──(opt-in)──▶ kernel (/internal/llm/v1) ──▶ sentinel ──▶ OpenRouter
```

## Core Invariants

- **Strict trust separation:** `kernel` holds zero raw external API keys, never touches `/var/run/docker.sock`, and has zero lifecycle authority over `nginx`, `sentinel`, `deployer`, or itself.
- **Secret isolation:** `sentinel` holds OpenRouter and GitHub App credentials via read-only `/run/secrets/*` mounts, enforces host/repo allowlists, scrubs error responses, and scans outgoing commits before push.
- **Hardcoded container sandboxing:** `deployer` is the sole Docker Engine client and hardcodes `sunday-app-*` naming, `/storage` mounts, non-root UID, `--cap-drop=ALL`, CPU/RAM caps, `BASE_PATH=/apps/<name>`, and max-2 image retention.
- **Resumable execution:** `/chat` turns and deploys run server-side inside `kernel` decoupled from browser SSE connections, backed by SQLite WAL event replay.

## Repository Layout (Polyrepo)

- **Control repo (`sunday`):** `kernel/`, `sentinel/`, `deployer/`, `nginx/`, `docker-compose.yml`, `templates/`, `scripts/sunday-ctl`, `scripts/backup-sqlite.sh`, `scripts/systemd/`, `apps/registry.json`, `README.md`, `AGENT.md`, and `docs/`.
- **Starter templates:** `templates/sunday-app-template-ts` and `templates/sunday-app-template-go` (each with `BASE_PATH` `url()` helper, `/healthz`, PID 1 `SIGTERM` drain, non-root ARM64 `Dockerfile`, and strict `.gitignore`).
- **Sub-app repos (`sunday-app-<name>`):** Independent repositories in a dedicated GitHub Organization (public by default unless marked private), checked out on the host without Git submodules and pinned by `commit_sha` in `apps/registry.json`.
- **Host state (outside agent write scope):** `/srv/sunday/data/` (SQLite WAL DBs, uploads, per-app `/storage`) and `/etc/sunday/secrets/` (`0400` host files).

## Documentation Index (`/docs`)

Agents must inspect only the **first two lines** (`# Title` and `Purpose: ...`) of each file before loading the full document:

- `docs/architecture.md` — Sibling container topology, isolated Docker networks, host mounts, and trust zones.
- `docs/security-sentinel.md` — Authentication (Argon2id + TOTP + 1-day JWT), `sentinel` egress rules, and secret hygiene.
- `docs/sentinel-secrets-ui.md` — Direct `nginx → sentinel` write-only `/admin/secrets` UI, rate limits/lockout, atomic rotation, and changelog sync.
- `docs/deployer-and-routing.md` — Go `deployer` API contract, container hardening, and zero-reload Nginx strip-prefix routing.
- `docs/polyrepo-and-subapps.md` — GitHub Org/PAT PR flow, `apps/registry.json`, `BASE_PATH` contract, and opt-in sub-app LLM proxy.
- `docs/creating-a-subapp.md` — Step-by-step guide to scaffold, test, publish, deploy, and register a `sunday-app-<name>` sub-app.
- `docs/chat-agent-sessions.md` — LangGraph.js bounded loop, HTMX/Alpine SSE streaming, SQLite WAL/FTS5 memory, and diff-hash approvals.
- `docs/metrics-dashboard.md` — Built-in `/metrics` dashboard, SQLite time-series tables, range-filtered JSON APIs, and Chart.js UI controls.
- `docs/ops-and-upgrades.md` — `sunday-ctl` stop-and-recreate kernel upgrades, scheduled hot SQLite snapshots, and disk retention caps.

## Local Development & Verification

Requires **Node.js 24 LTS** (built-in `node:sqlite` and `node:crypto` Argon2id), **Go 1.24+**, and **Docker Compose v2**.

```bash
# Validate Compose topology
docker compose config -q

# Go services & template (test + linux/arm64 static build)
(cd sentinel && go vet ./... && go test ./... && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build ./cmd/sentinel)
(cd deployer && go vet ./... && go test ./... && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build ./cmd/deployer)
(cd templates/sunday-app-template-go && go test ./... && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build .)

# TypeScript kernel & template (Node 24 LTS)
(cd templates/sunday-app-template-ts && npm run typecheck && npm test)
(cd kernel && npm run typecheck && npm run build && node --test dist/core/core.test.js dist/features/agent/agent.test.js dist/features/metrics.test.js dist/server.test.js)

# Ops scripts
bash -n scripts/sunday-ctl scripts/backup-sqlite.sh
```

## Host Bootstrap Checklist

1. Copy `sentinel/routes.yaml.example` to `sentinel/routes.yaml` and `sentinel/secrets.yaml.example` to `sentinel/secrets.yaml`, filling in your GitHub Org and control repo coordinates. Set `GITHUB_ORG=<your-org>` in your host environment (or `.env` alongside `docker-compose.yml`) so `kernel`'s `git_init` matches `sentinel`'s `github_org`.
2. Provision `0400` secret files under `/etc/sunday/secrets/` split by owning UID:
   - `sentinel/` (`65532:65532`): `openrouter_key`, `github_pat`, `kernel_to_sentinel_token`, `admin_totp_secret`
   - `sentinel-rw/` (`65532:65532`, mode `0700`): empty directory for zero-restart rotated secrets
   - `kernel/` (`10001:10001`): `kernel_to_sentinel_token`, `kernel_to_deployer_token`, `jwt_secret`
   - `deployer/` (`0:0`): `kernel_to_deployer_token`
3. Provision TLS certificates at `/etc/letsencrypt/live/sunday/`.
4. Start the stack with `docker compose up -d --build`, then initialize the owner account and TOTP secret with `scripts/sunday-ctl reset-auth` (runs inside `sunday-kernel` — no host Node.js needed).
5. Install `scripts/systemd/*.service` and `*.timer` into `/etc/systemd/system/` and enable both timers.
