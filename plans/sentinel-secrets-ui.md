# Direct `nginx → sentinel` Write-Only Secrets UI Plan

## Goal
Let the owner view secret metadata and rotate **all `sentinel`-managed secrets (present and future)** directly from a browser URL (`/admin/secrets`) without SSH and without **any** key byte, form HTML, or JavaScript ever passing through `kernel`.

## Trust & Network Architecture
```text
Browser ──HTTPS──▶ nginx (frozen, host-managed; tight rate limit)
                     ├── auth_request /internal/auth/verify ──▶ kernel (headers only; proxy_pass_request_body off)
                     └── /admin/secrets/* ──(sentinel-admin-net)──▶ sentinel:8083 (dedicated admin listener)
                                                                      ├── zero-JS plain HTML form (strict CSP)
                                                                      ├── verifies dedicated rotation TOTP + replay guard
                                                                      ├── validates candidate secret before swap
                                                                      └── atomic 0400 write to /run/secrets-rw + RAM swap
```

### Key Isolation Guarantees
- **Separate Docker network:** Add `sentinel-admin-net` (`internal: true`) attaching **only** `nginx` and `sentinel`.
- **Separate listener port:** Bind `sentinel`'s admin mux strictly on `SENTINEL_ADMIN_ADDR` (`:8083`) — never expose `/v1/openrouter/*` or `/v1/github/*` on `:8083`, and never expose `/admin/secrets/*` on `:8081` (`sunday-egress-net`).
- **`kernel` stays 100% blind:** `kernel` never serves the form, never receives the `POST` body, and cannot reach `:8083`.
- **Phishing hygiene:** Bookmark `https://<host>/admin/secrets` directly rather than trusting links rendered by evolvable `kernel/ui/` pages.

---

## 1. Very Tight Two-Layer Rate Limiting & Lockout

### Layer 1 — `nginx` Edge Limit (`nginx/nginx.conf`)
Dedicated zones separate from `/login` (`auth_limit: 10r/m`):
- **Global `GET` limit (shared across all IPs):** use a constant key via `map` (empty key skips `limit_req` in Nginx):
  ```nginx
  map $request_method $secrets_get_key {
      GET     "global_secrets_get";
      default "";
  }
  limit_req_zone $secrets_get_key zone=secrets_get_limit:1m rate=3r/m;
  ```
  with `limit_req zone=secrets_get_limit burst=2 nodelay;` on `/admin/secrets`.
- **`POST` edge flood guard:** `limit_req_zone $binary_remote_addr zone=secrets_post_limit:10m rate=6r/m;` (`burst=3 nodelay`, returns `429`). Kept loose enough to rotate multiple keys in one sitting (e.g., `openrouter_key` + `github_pat`) because Nginx cannot distinguish valid vs invalid TOTP before proxying; strict unauthorized-attempt throttling lives in `sentinel`.

### Layer 2 — `sentinel` Failed-Attempt Limit & Lockout (`sentinel/cmd/sentinel/admin.go`)
Enforce a **global** unauthorized-attempt tracker inside `sentinel` (single-owner service). **Successful rotations do not count toward the limit and reset the failure counter** so legitimate back-to-back rotations are never throttled:
- **Unauthorized POST window:** max **3 failed/unauthorized attempts per 5 minutes** globally (bad CSRF, bad Origin, invalid or replayed TOTP) → returns `429 Too Many Requests` + `Retry-After`.
- **Validation failures (after valid TOTP):** return `400` without penalizing the unauthorized-attempt counter (TOTP replay guard still prevents reusing the same 30s code).
- **Escalating TOTP failure lockout:**
  - 3 consecutive invalid TOTP checks → **5-minute lockout**
  - 5 consecutive invalid TOTP checks → **30-minute lockout** (requires host restart to clear early)
  - Emits JSONL audit event `{ event: "secret_admin_lockout", failed_attempts, lock_until }` (never logs input values).
- **TOTP replay protection:** persist `last_accepted_totp_step` (Unix `timestamp / 30`) so a valid 6-digit code can never be reused within the same 30-second window.
- **No silent timing oracle:** constant-time compare for TOTP and CSRF token; uniform error message for invalid TOTP.

---

## 2. Declarative, Extensible Secret Registry (Present & Future Keys)

Define a `SecretSpec` registry inside `sentinel` loaded from defaults + optional entries in `secrets.yaml` (mounted `:ro` alongside `routes.yaml`). Adding a future secret requires **only a config entry** (and optionally a named validator), with zero UI changes.

```go
type SecretSpec struct {
    ID          string // e.g. "openrouter_key"
    Filename    string // relative filename inside secrets dir
    Group       string // UI section: "OpenRouter", "GitHub App", "Custom"
    Label       string
    Description string
    InputKind   string // "password" | "textarea" | "text"
    Validator   string // "openrouter_key" | "rsa_pem" | "digits" | "non_empty"
    Required    bool
    Rotatable   bool   // false blocks web rotation for bootstrap/internal secrets
}
```

### Present Secrets
| ID | Group | Input | Validator | Web-Rotatable |
| :--- | :--- | :--- | :--- | :--- |
| `openrouter_key` | OpenRouter | `password` | `openrouter_key` (format + live `GET /key` probe) | **Yes** |
| `github_pat` | GitHub | `password` | `github_pat` (format + live `GET /user` probe) | **Yes** |
| `kernel_to_sentinel_token` | Internal | — | — | **No** (host-only; must coordinate with `kernel`) |
| `admin_totp_secret` | Admin Auth | — | — | **No** (host-only; cannot rotate using itself) |

### Future Secrets
Configure additional entries in `secrets.yaml`:
```yaml
secrets:
  - id: anthropic_key
    filename: anthropic_key
    group: Providers
    label: Anthropic API Key
    input_kind: password
    validator: non_empty
    rotatable: true
```
`sentinel` automatically:
1. Loads the secret on startup (preferring `/run/secrets-rw/<filename>` over `/run/secrets/<filename>`).
2. Exposes it in the `SecretStore` map (`store.Get(id)`) for any future route.
3. Renders a write-only rotation card on `/admin/secrets`.
4. Includes it in the response error scrubber (and keeps the prior 2 rotated values briefly for in-flight requests).
5. Logs rotation metadata (never secret bytes) to `audit.jsonl`.

*(During implementation, `sentinel`'s GitHub auth migrates from `GitHubAppTokenMinter` to a `StaticPATSource` reading `github_pat` from `SecretStore`, keeping the same `GitHubTokenSource` interface.)*

---

## 3. Storage & Zero-Restart Atomic Reload

- **Mounts in `docker-compose.yml`:**
  - Keep `/etc/sunday/secrets/sentinel:/run/secrets:ro` as read-only bootstrap seed.
  - Add `/etc/sunday/secrets/sentinel-rw:/run/secrets-rw` (owned `65532:65532`, dir mode `0700`; container rootfs stays `read_only: true`).
- **Load precedence:** `/run/secrets-rw/<filename>` overrides `/run/secrets/<filename>`; both enforce `mode & 0o077 == 0` when `enforce_secret_perms: true`.
- **Atomic swap sequence:**
  1. Verify rate limit, lockout state, CSRF token, and step-up TOTP (`admin_totp_secret`).
  2. Run format validation + optional live probe (`openrouter_key` → `GET <openrouter_base_url>/key`; `github_pat` → `GET <github_api_base_url>/user` with `Bearer`). On failure, return `400` and leave current secret untouched.
  3. Write to temp file in `/run/secrets-rw/` with mode `0400`, `fsync`, `os.Rename` over target, `fsync` parent dir.
  4. Persist metadata sidecar `/run/secrets-rw/.meta.json` (`0600`) with `{ id, fingerprint_sha256_12, updated_at, last_status }` — zero secret bytes.
  5. Swap active value in `SecretStore` under `sync.RWMutex` and push the old value onto a bounded 2-slot scrubber ring buffer so in-flight error responses remain scrubbed.
  6. Append `{ event_id, ts, event: "secret_rotated", id, fingerprint, status }` to `audit.jsonl` (metadata only — never secret bytes). Also emit `secret_rotation_failed` and `secret_admin_lockout` events on unauthorized attempts.

---

## 3b. Rotation Changelog & `/metrics` Integration

Rather than adding a SQLite driver dependency to `sentinel` (keeping the trust-boundary binary pure Go stdlib, `CGO_ENABLED=0`), `sentinel` remains the append-only source of truth (`audit.jsonl`) and `kernel` mirrors metadata into `kernel.sqlite` (built-in `node:sqlite`):

- **`sentinel` (`:8081`, caller-authenticated with `X-Sentinel-Token`):**
  - Add read-only `GET /v1/secrets/audit?since_id=&from=&to=&limit=200` returning **strictly non-secret metadata** events (`secret_rotated`, `secret_rotation_failed`, `secret_admin_lockout`) from `audit.jsonl`:
    `{ event_id, ts, event, secret_id, fingerprint, status }`.
- **`kernel` (`kernel/core/db/index.ts`, migration `id: 3`):**
  ```sql
  CREATE TABLE IF NOT EXISTS secret_audit_events (
    event_id TEXT PRIMARY KEY,
    ts INTEGER NOT NULL,
    event TEXT NOT NULL,
    secret_id TEXT,
    fingerprint TEXT,
    status TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_secret_audit_events_ts ON secret_audit_events(ts);
  ```
- **Sync:** `MetricsService.recordSample()` (every 30s) pulls new events from `sentinel` (`since_id` cursor) and inserts them with `INSERT OR IGNORE` so events survive restarts and never duplicate.
- **`GET /api/metrics/history` & `/metrics` UI:**
  - Include range-filtered `secret_events` in `GET /api/metrics/history` (using the existing `parseMetricsRange` `range` / `from` / `to` filter) and `secret_rotations_count` in `/api/metrics`.
  - Render a **Secret Rotation Changelog** table on `/metrics` (timestamp, secret ID, event badge, short fingerprint, status) plus a KPI count for rotations / lockouts in the selected range.
  - Because `audit.jsonl` never contains secret values, `kernel` still stays 100% blind to all secrets.

---

## 4. Zero-JS Admin UI & Security Headers (`sentinel/cmd/sentinel/admin_ui.go`)

Served directly by `sentinel` via Go `html/template` (auto-escaped):
- **Headers on every `/admin/secrets*` response:**
  - `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`
  - `Cache-Control: no-store`
  - `Referrer-Policy: no-referrer`
  - `X-Content-Type-Options: nosniff`
- **No external assets, no JavaScript.** Plain semantic HTML forms (`autocomplete="off"` on secret inputs).
- **CSRF protection:** Per-render HMAC-signed CSRF token (`<input type="hidden" name="csrf" ...>`) bound to `X-Auth-User` + time window, plus strict `Origin` check matching `Host` on `POST`.
- **Metadata only:** Each card displays:
  - Group, label, description
  - Status badge (`configured` / `missing` / `placeholder`)
  - Short SHA-256 fingerprint (`sha256:9f2c…a1b8`)
  - Last updated timestamp & source (`seed` | `rotated`)
  - Empty password/textarea input (`placeholder="Enter new value to rotate"`), dedicated **Rotation TOTP** input, and **Validate & Rotate** submit button.

---

## 5. Planned File Changes (Atomic Commits)
1. **`sentinel/cmd/sentinel/secrets_store.go`**: `SecretSpec` registry, YAML loader for `secrets.yaml`, `SecretStore` (rw override over ro seed, `0400` atomic write + `fsync`, scrubber ring buffer, metadata sidecar, `RWMutex` hot reload), and `StaticPATSource` implementing `GitHubTokenSource`.
2. **`sentinel/cmd/sentinel/totp.go`**: RFC 6238 SHA-1 TOTP verifier (constant-time, replay-guarded last-step tracker) + global rate limiter + escalating failure lockout.
3. **`sentinel/cmd/sentinel/admin.go` + `admin_ui.go`**: `:8083` admin server, CSRF + `Origin` checks, strict CSP/cache headers, validators (`openrouter_key` live probe, `github_pat` live probe, `digits`, `non_empty`), zero-JS HTML templates, and JSONL audit events.
4. **`sentinel/cmd/sentinel/admin_test.go`**: Tests covering write-only guarantee (secret never echoed in HTML/JSON/logs), TOTP replay rejection, tight POST rate limit & escalating lockout, invalid candidate leaving old key intact, atomic swap + scrubber retention of old key, `github_pat` live validation + hot swap, and future custom secret rendering from config alone.
5. **`docker-compose.yml` + `nginx/nginx.conf` + `sim/entrypoint.sh` + `sentinel/secrets.yaml.example`**:
   - Add `sentinel-admin-net` (`internal: true`) connecting only `nginx` and `sentinel`.
   - Mount `/etc/sunday/secrets/sentinel-rw:/run/secrets-rw` (`65532:65532`, `0700`) and generate `admin_totp_secret` (`0400`, `65532:65532`) in `sim/entrypoint.sh`.
   - Add global `secrets_get_limit` (`3r/m`, `burst=2`) and `secrets_post_limit` (`6r/m`, `burst=3`) + `/admin/secrets` location proxying directly to `http://sentinel:8083` with `auth_request /internal/auth/verify`.
6. **Changelog & `/metrics` (`sentinel/cmd/sentinel/server.go`, `kernel/core/db/index.ts`, `kernel/features/metrics.ts`, `kernel/ui/metrics.ts`):**
   - Add read-only `GET /v1/secrets/audit` on `:8081`.
   - Add `secret_audit_events` migration (`id: 3`), periodic `since_id` sync in `MetricsService`, `secret_events` in `GET /api/metrics/history`, and the **Secret Rotation Changelog** table on `/metrics`.
7. **Docs:** Update `docs/security-sentinel.md`, `docs/architecture.md`, `docs/metrics-dashboard.md`, and `README.md` bootstrap checklist (adding `admin_totp_secret` and `sentinel-rw/`).

---

## 6. Acceptance Criteria
- `kernel` never receives `/admin/secrets` HTML or `POST` bodies (verified by checking Nginx routing + `kernel` logs + network isolation: `kernel` cannot resolve or connect to `sentinel:8083`).
- `GET /admin/secrets` never returns secret bytes in HTML, headers, or metadata; `Cache-Control: no-store` and strict `default-src 'none'` CSP are present.
- Invalid or rate-limited `POST`s return `400`/`403`/`429` without modifying the active secret:
  - Successful rotations reset the failure counter and do not trip the unauthorized-attempt limit (multiple valid keys can be rotated back-to-back).
  - Reusing the same 30s TOTP code is rejected.
  - 3 consecutive bad TOTP codes trigger a 5-minute lockout; 5 trigger a 30-minute lockout.
  - Global `GET /admin/secrets` flood hits `429` at Nginx (`3r/m`, `burst=2`).
- Rotating `openrouter_key` validates against OpenRouter `/key`, takes effect immediately with **zero container restart**, updates the fingerprint, and keeps the previous key scrubbed from error bodies.
- Adding a brand-new secret entry to `secrets.yaml` automatically renders its rotation card on `/admin/secrets` with no Go code change.
- Rotation, failure, and lockout events sync into `secret_audit_events` in `kernel.sqlite` with zero secret bytes and render in the range-filtered **Secret Rotation Changelog** on `/metrics`.
- All existing and new `sentinel` and `kernel` unit tests pass; `sunday-vm` boots cleanly and rotates a secret end-to-end via `https://localhost:8443/admin/secrets`.
