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
- `limit_req_zone $binary_remote_addr zone=secrets_get_limit:10m rate=6r/m;` (`burst=3 nodelay` on `GET /admin/secrets`)
- `limit_req_zone $binary_remote_addr zone=secrets_post_limit:10m rate=2r/m;` (`burst=1 nodelay` on `POST /admin/secrets/*`, returns `429`)
- Use `map $request_method` or separate method-matched locations so `POST` hits the ultra-tight zone.

### Layer 2 — `sentinel` In-Process Limit & Lockout (`sentinel/cmd/sentinel/admin.go`)
Because Nginx limits are per-IP, enforce a **global** limiter inside `sentinel` (single-owner service):
- **POST sliding window:** max **3 rotation requests per 5 minutes** globally (returns `429 Too Many Requests` + `Retry-After`).
- **TOTP failure lockout:** track consecutive failed TOTP checks across all keys:
  - 3 consecutive failures → **5-minute lockout**
  - 5 consecutive failures → **30-minute lockout** (requires host restart to clear early)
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
| `github_app_id` | GitHub App | `text` | `digits` | **Yes** |
| `github_app_installation_id` | GitHub App | `text` | `digits` | **Yes** |
| `github_app_private_key` | GitHub App | `textarea` | `rsa_pem` (PKCS#1 or PKCS#8 RSA parse) | **Yes** |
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

Note: **GitHub App group rotation** also supports a single bundled submit (`POST /admin/secrets/group/github-app`) so `app_id`, `installation_id`, and `private_key` can be swapped together atomically and verified by minting a fresh installation token before committing!

---

## 3. Storage & Zero-Restart Atomic Reload

- **Mounts in `docker-compose.yml`:**
  - Keep `/etc/sunday/secrets/sentinel:/run/secrets:ro` as read-only bootstrap seed.
  - Add `/etc/sunday/secrets/sentinel-rw:/run/secrets-rw` (owned `65532:65532`, dir mode `0700`; container rootfs stays `read_only: true`).
- **Load precedence:** `/run/secrets-rw/<filename>` overrides `/run/secrets/<filename>`; both enforce `mode & 0o077 == 0` when `enforce_secret_perms: true`.
- **Atomic swap sequence:**
  1. Verify rate limit, lockout state, CSRF token, and step-up TOTP (`admin_totp_secret`).
  2. Run format validation + optional live probe (`openrouter_key` → `GET <openrouter_base_url>/key`; GitHub App → parse RSA PEM + mint token). On failure, return `400` and leave current secret untouched.
  3. Write to temp file in `/run/secrets-rw/` with mode `0400`, `fsync`, `os.Rename` over target, `fsync` parent dir.
  4. Persist metadata sidecar `/run/secrets-rw/.meta.json` (`0600`) with `{ id, fingerprint_sha256_12, updated_at, last_status }` — zero secret bytes.
  5. Swap active value in `SecretStore` under `sync.RWMutex` (rebuilding `GitHubAppTokenMinter` when GitHub App secrets change) and push the old value onto a bounded 2-slot scrubber ring buffer so in-flight error responses remain scrubbed.
  6. Append `{ ts, event: "secret_rotated", id, fingerprint, status }` to `audit.jsonl`.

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
- **Bundled group card:** Optional "Rotate all GitHub App fields together" form so switching GitHub Apps never enters a half-rotated state.

---

## 5. Planned File Changes (Atomic Commits)
1. **`sentinel/cmd/sentinel/secrets_store.go`**: `SecretSpec` registry, YAML loader for `secrets.yaml`, `SecretStore` (rw override over ro seed, `0400` atomic write + `fsync`, scrubber ring buffer, metadata sidecar, `RWMutex` hot reload, `on_update` hook for `GitHubAppTokenMinter`).
2. **`sentinel/cmd/sentinel/totp.go`**: RFC 6238 SHA-1 TOTP verifier (constant-time, replay-guarded last-step tracker) + global rate limiter + escalating failure lockout.
3. **`sentinel/cmd/sentinel/admin.go` + `admin_ui.go`**: `:8083` admin server, CSRF + `Origin` checks, strict CSP/cache headers, validators (`openrouter_key` live probe, `rsa_pem`, `digits`, `non_empty`, GitHub App bundle probe), zero-JS HTML templates, and JSONL audit events.
4. **`sentinel/cmd/sentinel/admin_test.go`**: Tests covering write-only guarantee (secret never echoed in HTML/JSON/logs), TOTP replay rejection, tight POST rate limit & escalating lockout, invalid candidate leaving old key intact, atomic swap + scrubber retention of old key, GitHub App bundled rotation, and future custom secret rendering from config alone.
5. **`docker-compose.yml` + `nginx/nginx.conf` + `sim/entrypoint.sh` + `sentinel/secrets.yaml.example`**:
   - Add `sentinel-admin-net` (`internal: true`) connecting only `nginx` and `sentinel`.
   - Mount `/etc/sunday/secrets/sentinel-rw:/run/secrets-rw` (`65532:65532`, `0700`) and generate `admin_totp_secret` (`0400`, `65532:65532`) in `sim/entrypoint.sh`.
   - Add `secrets_get_limit` (`6r/m`) and `secrets_post_limit` (`2r/m`, `burst=1`) + `/admin/secrets` location proxying directly to `http://sentinel:8083` with `auth_request /internal/auth/verify`.
6. **Docs:** Update `docs/security-sentinel.md`, `docs/architecture.md`, and `README.md` bootstrap checklist (adding `admin_totp_secret` and `sentinel-rw/`).

---

## 6. Acceptance Criteria
- `kernel` never receives `/admin/secrets` HTML or `POST` bodies (verified by checking Nginx routing + `kernel` logs + network isolation: `kernel` cannot resolve or connect to `sentinel:8083`).
- `GET /admin/secrets` never returns secret bytes in HTML, headers, or metadata; `Cache-Control: no-store` and strict `default-src 'none'` CSP are present.
- Invalid or rate-limited `POST`s return `400`/`403`/`429` without modifying the active secret:
  - 3rd rapid `POST` hits `429` at Nginx or `sentinel`.
  - Reusing the same 30s TOTP code is rejected.
  - 3 consecutive bad TOTP codes trigger a 5-minute lockout; 5 trigger a 30-minute lockout.
- Rotating `openrouter_key` validates against OpenRouter `/key`, takes effect immediately with **zero container restart**, updates the fingerprint, and keeps the previous key scrubbed from error bodies.
- Adding a brand-new secret entry to `secrets.yaml` automatically renders its rotation card on `/admin/secrets` with no Go code change.
- All existing and new `sentinel` unit tests pass; `sunday-vm` boots cleanly and rotates a secret end-to-end via `https://localhost:8443/admin/secrets`.
