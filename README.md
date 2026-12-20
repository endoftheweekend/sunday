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

- **Control repo (`sunday`):** `kernel/`, `sentinel/`, `deployer/`, `nginx/`, `scripts/sunday-ctl`, `apps/registry.json`, `README.md`, `AGENT.md`, and `docs/`.
- **Starter templates:** `sunday-app-template-ts` and `sunday-app-template-go` (each with `BASE_PATH` `url()` helper, `/healthz`, PID 1 `SIGTERM` drain, non-root ARM64 `Dockerfile`, and strict `.gitignore`).
- **Sub-app repos (`sunday-app-<name>`):** Independent repositories in a dedicated GitHub Organization (public by default unless marked private), checked out on the host without Git submodules and pinned by `commit_sha` in `apps/registry.json`.
- **Host state (outside agent write scope):** `/srv/sunday/data/` (SQLite WAL DBs, uploads, per-app `/storage`) and `/etc/sunday/secrets/` (`0400` host files).

## Documentation Index (`/docs`)

Agents must inspect only the **first two lines** (`# Title` and `Purpose: ...`) of each file before loading the full document:

- `docs/architecture.md` — Sibling container topology, isolated Docker networks, host mounts, and trust zones.
- `docs/security-sentinel.md` — Authentication (Argon2id + TOTP + 1-day JWT), `sentinel` egress rules, and secret hygiene.
- `docs/deployer-and-routing.md` — Go `deployer` API contract, container hardening, and zero-reload Nginx strip-prefix routing.
- `docs/polyrepo-and-subapps.md` — GitHub Org/App PR flow, `apps/registry.json`, `BASE_PATH` contract, and opt-in sub-app LLM proxy.
- `docs/chat-agent-sessions.md` — LangGraph.js bounded loop, HTMX/Alpine SSE streaming, SQLite WAL/FTS5 memory, and diff-hash approvals.
- `docs/ops-and-upgrades.md` — `sunday-ctl` stop-and-recreate kernel upgrades, scheduled hot SQLite snapshots, and disk retention caps.
