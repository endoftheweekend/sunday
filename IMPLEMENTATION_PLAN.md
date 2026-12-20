# IMPLEMENTATION_PLAN.md — `sunday` Personal OS

> **Instructions for Antigravity IDE Agent:** Execute strictly phase-by-phase in order. Do not skip acceptance criteria. Read `AGENT.md` and relevant `/docs/*.md` headers before modifying files. Keep `kernel/core/`, `sentinel/`, `deployer/`, and `nginx/` cleanly decoupled.

## Target Monorepo / Host Workspace Structure (`sunday` control repo)

```text
sunday/
├── README.md
├── AGENT.md
├── IMPLEMENTATION_PLAN.md
├── docs/
│   ├── architecture.md
│   ├── security-sentinel.md
│   ├── deployer-and-routing.md
│   ├── polyrepo-and-subapps.md
│   ├── chat-agent-sessions.md
│   └── ops-and-upgrades.md
├── apps/
│   └── registry.json
├── docker-compose.yml              # Host-managed stack: nginx, sentinel, deployer, kernel
├── nginx/
│   ├── Dockerfile
│   └── nginx.conf                  # TLS, auth_request, rate limits, zero-reload regex /apps/<app>/
├── sentinel/                       # Go static binary (egress & secret broker)
│   ├── go.mod
│   ├── Dockerfile
│   ├── routes.yaml.example
│   └── cmd/sentinel/main.go
├── deployer/                       # Go static binary (hardened Docker lifecycle service)
│   ├── go.mod
│   ├── Dockerfile
│   └── cmd/deployer/main.go
├── kernel/                         # TypeScript (Node.js LTS, node:sqlite, LangGraph.js, HTMX/Alpine)
│   ├── package.json
│   ├── tsconfig.json
│   ├── Dockerfile
│   ├── core/                       # FROZEN CORE (auth, db, policy, sentinel/deployer clients, leases)
│   ├── features/                   # EVOLVABLE (chat loop, models catalog, metrics JSON, internal llm proxy)
│   └── ui/                         # EVOLVABLE (HTMX + Alpine views, static assets)
├── templates/                      # Seed content for standalone template repos
│   ├── sunday-app-template-ts/
│   └── sunday-app-template-go/
└── scripts/
    ├── sunday-ctl                  # Host CLI: upgrade-kernel, rollback-kernel, reset-auth, backup-now
    └── backup-sqlite.sh            # Scheduled hot SQLite snapshot script
```

---

## Phase 0 — Repo Bootstrap & Contracts
**Goal:** Establish repository layout, documentation, starter templates, and Docker network/compose skeleton.

### Tasks
1. Initialize `sunday` repository structure above with `README.md`, `AGENT.md`, all six `docs/*.md` files, and an empty `apps/registry.json` (`{ "apps": {} }`).
2. Create `templates/sunday-app-template-ts/` (Node.js LTS, TypeScript, port `8080`, `GET /healthz`, PID 1 `SIGTERM` drain, `url(path)` helper reading `process.env.BASE_PATH`, `/storage` SQLite helper, non-root ARM64 `Dockerfile`, strict `.gitignore`).
3. Create `templates/sunday-app-template-go/` (Go `net/http`, port `8080`, `GET /healthz`, PID 1 `SIGTERM` graceful shutdown, `URL(path)` helper reading `os.Getenv("BASE_PATH")`, `/storage` mount support, `CGO_ENABLED=0` `linux/arm64` non-root `Dockerfile`, strict `.gitignore`).
4. Author `docker-compose.yml` defining the five isolated networks (`sunday-edge-net`, `sunday-apps-net` internal, `sunday-egress-net` internal, `sunday-deploy-net` internal, `sentinel-outbound-net`), 500 MB JSON-file log rotation (`max-size: 100m`, `max-file: 5`), and secret file mounts.

### Acceptance Criteria
- Both templates build cleanly for `linux/arm64`, start as non-root, return `200` on `/healthz`, exit cleanly with code `0` on `SIGTERM`, and render prefixed URLs when `BASE_PATH=/apps/demo` is set.
- `docker compose config` validates with zero warnings and zero raw API keys in `environment:` blocks.

---

## Phase 1 — `sentinel` (Go Egress & Secret Broker)
**Goal:** Build the zero-trust outbound broker for OpenRouter and GitHub Org/App operations.

### Tasks
1. Implement config loader (`routes.yaml`) + startup secret reader from `/run/secrets/*` (fail-fast if permissions are group/world-readable or missing).
2. Implement caller auth middleware validating `X-Sentinel-Token` (constant-time compare against `/run/secrets/kernel_to_sentinel_token`) and stripping it immediately.
3. Implement `/v1/openrouter/*` reverse proxy (`FlushInterval: -1` for SSE streaming, path allowlist `chat/completions|models|key`, per-route token-bucket RPM limiter, `Authorization: Bearer <key>` injection).
4. Implement GitHub App JWT + installation token minter (cached in memory with refresh before 1-hour expiry).
5. Implement GitHub endpoints:
   - `POST /v1/github/create-app-repo`: validates `^sunday-app-[a-z0-9-]+$`, creates repo in configured GitHub Org (`private: false` default unless explicitly `true`).
   - `/v1/github/api/*`: allowlisted PR creation and metadata routes; hard-block repo deletion/admin routes.
   - `/v1/github/git/*`: Git smart-HTTP proxy enforcing repo allowlist, blocking force-push and direct pushes to `main` on the control repo, and running a pre-push secret/token regex scan.
6. Add non-2xx response secret scrubbing and append-only JSONL audit logging (`/var/log/sentinel/audit.jsonl`).
7. Build multi-stage `CGO_ENABLED=0` `linux/arm64` image (`FROM scratch` or `distroless`, non-root, `read_only: true`).

### Acceptance Criteria
- Unit tests verify: unauthorized caller rejected (`401`); disallowed path rejected (`403`); secret string stripped from mocked `500` upstream error; force-push and `sunday` `main` push blocked (`403`); secret pattern in push payload rejected; SSE stream flushes chunk-by-chunk without buffering.

---

## Phase 2 — `deployer` (Go Container Lifecycle Service) + `nginx`
**Goal:** Isolate Docker Engine access behind a narrow typed API and enable zero-reload strip-prefix routing.

### Tasks
1. Implement `deployer` Go HTTP server listening on `sunday-deploy-net` with `X-Deployer-Token` constant-time auth.
2. Implement Docker SDK client logic for:
   - `POST /v1/apps/{app}/deploy`: validate app slug regex, stream tar build context from `/srv/sunday/workspace/apps/{app}`, build `sunday-app-{app}:{short-sha}`, enforce hardcoded container security profile (`User` non-root, `CapDrop: ["ALL"]`, `SecurityOpt: ["no-new-privileges"]`, `PidsLimit`, memory/CPU limits, `max-size=100m`/`max-file=5` logs, single bind mount `/srv/sunday/data/apps/{app}:/storage`, network `sunday-apps-net`, label `managed-by=sunday-app`, env `BASE_PATH=/apps/{app}` plus optional `SUNDAY_LLM_BASE_URL` and `SUNDAY_APP_TOKEN`).
   - Poll `http://sunday-app-{app}:8080/healthz`; on failure, restore prior image container and return logs; on success, prune `sunday-app-{app}:*` images to **max 2 images**.
   - `POST /v1/apps/{app}/stop`, `POST /v1/apps/{app}/restart`, `GET /v1/apps/{app}/logs`, `GET /v1/stats` (strictly filtering by label `managed-by=sunday-app`).
3. Write `nginx/nginx.conf`:
   - Public HTTPS + HTTP-to-HTTPS redirect + rate-limit zone on `/login` and `/api/auth/*`.
   - `auth_request /internal/auth/verify` protecting `/`, `/chat`, `/api/*`, and `/apps/*`.
   - Zero-reload regex route for `/apps/(?<app>[a-z0-9-]+)(?<rest>/.*)` using `resolver 127.0.0.11 valid=10s ipv6=off;` and strip-prefix `proxy_pass http://sunday-app-$app:8080$rest$is_args$args;`.
   - SSE-friendly proxy settings (`proxy_buffering off`, `proxy_read_timeout 3600s`) for `/api/sessions/*/stream`.

### Acceptance Criteria
- Attempting `stop`/`restart`/`deploy` on `sentinel`, `nginx`, `deployer`, or `kernel` returns `403`.
- Deploying a test template app starts `sunday-app-demo`, makes `https://<host>/apps/demo/` immediately reachable with zero Nginx reload, strips the prefix cleanly, and retains max 2 images after 3 consecutive deploys.

---

## Phase 3 — `kernel/core/` (Auth, SQLite WAL, Policy Gate, Telemetry)
**Goal:** Build the Frozen Core of the TypeScript `kernel`.

### Tasks
1. Initialize TypeScript project (`kernel/`) on Node.js LTS with built-in `node:sqlite` (`PRAGMA journal_mode=WAL;`, `PRAGMA busy_timeout=5000;`, `PRAGMA foreign_keys=ON;`).
2. Create additive SQLite migrations for: `users`, `revoked_jtis`, `sessions`, `messages`, `messages_fts` (FTS5), `attachments`, `session_artifacts`, `turns`, `turn_events`, `approvals`, `app_tokens`, `llm_usage`.
3. Implement `kernel/core/auth/`:
   - Argon2id password verification + TOTP 2FA verification.
   - 1-day JWT signing/verification via `HttpOnly; Secure; SameSite=Lax` cookie.
   - `GET /internal/auth/verify` checking JWT + `revoked_jtis` (with hourly cleanup of expired JTIs).
   - `POST /logout` inserting `jti` into `revoked_jtis` and clearing cookie.
4. Implement `kernel/core/policy/`:
   - Canonical path resolver (`fs.realpath` + prefix assertion) blocking `..`, symlink escapes, and all Frozen Core paths (`kernel/core/`, `sentinel/`, `deployer/`, `nginx/`, `scripts/`).
   - SHA-256 diff-hash generator and verifier (`409 Conflict` on mismatch).
   - Secret redaction middleware for logs, SQLite writes, and SSE events.
5. Implement `kernel/core/clients/`: typed HTTP clients for `sentinel` and `deployer`.
6. Implement `kernel/features/metrics.ts` (`GET /api/metrics`): combines `/host/proc` + `/host/root` disk stats, `deployer` `/v1/stats`, `sentinel` `/v1/openrouter/key` usage (cached), and per-app `llm_usage` from SQLite.
7. Implement `kernel/features/internal-llm.ts` (`POST /internal/llm/v1/chat/completions`): validates `SUNDAY_APP_TOKEN`, checks `apps/registry.json` (`llm.enabled`, `allowed_models`, `max_rpm`, `daily_budget_usd`), proxies to `sentinel`, and records token/cost usage.

### Acceptance Criteria
- Unauthenticated requests to `/chat`, `/api/metrics`, and `/apps/*` return `401`/redirect to `/login`.
- Logging out immediately invalidates the 1-day JWT on subsequent `auth_request` checks.
- Policy Gate unit tests block symlink escapes, `../` traversals, edits inside `kernel/core/`, and tampered SHA-256 approvals.
- Sub-app LLM proxy rejects unauthorized models or over-budget calls with `403`/`429` before contacting `sentinel`.

---

## Phase 4 — `kernel/ui/` & Resumable LangGraph.js `/chat`
**Goal:** Deliver Home launcher, HTMX/Alpine `/chat`, detached background turns, and approval-gated self-modification.

### Tasks
1. Build `kernel/ui/` with server-rendered HTML + HTMX + Alpine.js:
   - `/login` (password + TOTP input).
   - `/` Home launcher (Chat tile first, Metrics tile second, dynamic `apps/registry.json` tiles opening with `target="_blank" rel="noopener noreferrer"`, plus graceful Stop/Restart buttons wired to `deployer`).
   - `/chat` with HTMX SSE streaming (`DOMPurify` + `highlight.js`), session sidebar (create, fork, archive), searchable OpenRouter model combobox (calling `GET /api/models`, handling `"-1"` router prices and `:free` badges), multimodal upload (image/PDF/text), **Stop** button, and **Approve / Reject** diff cards.
2. Implement detached turn runner (`kernel/core/turns/`):
   - Single active writer lease per `session_id`; startup recovery marks orphaned `running` turns `interrupted`.
   - `POST /api/sessions/{id}/messages` starts detached async turn with server-managed `AbortController` (never `req.signal`).
   - `GET /api/sessions/{id}/stream?after_seq=N` replays SQLite `turn_events` then attaches to live `EventEmitter`.
   - `POST /api/sessions/{id}/stop` aborts `AbortController` and releases lease.
3. Implement LangGraph.js `StateGraph` (`kernel/features/agent/`):
   - Tiered context assembly: pinned prefix + rolling summary (`summary_text` / `summary_through_seq`) + verbatim tail + FTS5 `search_history` tool + 2-line `/docs` triage tool.
   - Explicit `recursion_limit` (10), wall-clock timeout, duplicate failing call circuit breaker, and `paused_at_cap` resume support (**Continue +5 steps**).
   - Narrow typed tools (Tier 1 read/triage, Tier 2 staged `feat/*` edits + tests, Tier 3 proposal creation).
   - Separate `approval_interrupt` node (calls `interrupt()` with SHA-256 diff hash) from `execute_gated_action` node (verifies hash -> calls `sentinel` to create repo/push/PR -> calls `deployer` to build & verify `/healthz` -> updates `apps/registry.json`), followed by bounded rollback/repair (max 2–3 retries).

### Acceptance Criteria
- Closing the browser tab mid-generation or mid-Docker build does not cancel execution; reopening `/chat` replays missed events in exact `seq` order and resumes live output.
- Clicking **Stop** cancels the in-flight OpenRouter stream via `sentinel` and releases the session lock immediately.
- Resuming after approval executes `sentinel` + `deployer` exactly once; modifying a staged file before clicking **Approve** fails with `409 Conflict`.

---

## Phase 5 — Host Ops (`sunday-ctl`, Backups) & End-to-End Validation (`sunday-app-metrics`)
**Goal:** Finalize host operations and prove the full self-extending pipeline by building `/metrics` through `/chat`.

### Tasks
1. Implement `scripts/sunday-ctl` (`upgrade-kernel <sha>` stop-and-recreate with `/healthz` check + auto-rollback + max-2 image prune, `rollback-kernel`, `reset-auth`, `backup-now`).
2. Implement `scripts/backup-sqlite.sh` + `systemd` timer for scheduled hot SQLite snapshots (`VACUUM INTO` / `node:sqlite` `backup()`) synced off-box, plus weekly dangling image/upload retention cleanup.
3. End-to-end live test from `/chat`: prompt **sunday** to scaffold, test, open a PR in the dedicated GitHub Org, and deploy `sunday-app-metrics` reading `GET /api/metrics`.
4. Verify `/apps/metrics/` renders live host CPU/RAM/disk, per-container stats, OpenRouter balance, and per-app LLM spend, and verify Stop/Restart from the Home launcher works cleanly without affecting `kernel`, `sentinel`, `deployer`, or `nginx`.

### Acceptance Criteria
- `sunday-app-metrics` builds, passes `/healthz`, registers in `apps/registry.json`, opens in a new tab at `/apps/metrics/`, and survives a `kernel` stop-and-recreate upgrade via `sunday-ctl`.
- Scheduled snapshot produces valid, uncorrupted SQLite copies while `kernel` is actively writing in WAL mode.
- Container log size caps at 500 MB and image count per app never exceeds 2.
