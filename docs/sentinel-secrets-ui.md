# Direct `nginx → sentinel` Write-Only Secrets UI
Purpose: Documents the /admin/secrets write-only rotation UI, extensible SecretStore, two-layer rate limits/lockout, and rotation changelog sync to /metrics.

## Trust & Network Isolation
`kernel` stays completely out of the secret rotation path—it never serves the form HTML, never receives the `POST` body, and cannot connect to the admin listener:
- **`sentinel-admin-net` (`internal: true`, `172.30.10.0/24`):** Attaches only `nginx` and `sentinel`.
- **Dedicated admin listener (`SENTINEL_ADMIN_ADDR=:8083`):** Bound exclusively to `sentinel`'s IP inside `SENTINEL_ADMIN_ALLOW_CIDR` (`172.30.10.0/24`) with a matching peer-IP CIDR guard. `kernel` receives `ECONNREFUSED` on `:8083`.
- **Auth gating:** `nginx` runs `auth_request /internal/auth/verify` (`proxy_pass_request_body off;`) and forwards `X-Auth-User` plus `Host $http_host` directly to `http://sentinel:8083`.
- **Bookmark hygiene:** Navigate directly to `https://<host>/admin/secrets` rather than relying on links rendered by evolvable `kernel/ui/` pages.

## Rate Limiting, TOTP & Lockout
- **Nginx edge layer (`nginx/nginx.conf`):**
  - Global `GET` limit (`secrets_get_limit`, constant key via `map`): **`3r/m`, `burst=2 nodelay`**.
  - Per-IP `POST` flood guard (`secrets_post_limit`): **`6r/m`, `burst=3 nodelay`**.
- **`sentinel` in-process guard (`totp.go`):**
  - Counts **only unauthorized/failed attempts** (bad Origin, bad CSRF, invalid/replayed TOTP).
  - Global sliding window: max **3 failed attempts per 5 minutes** (`429` + `Retry-After`).
  - Escalating lockout: **3 consecutive failures → 5m**, **5 consecutive failures → 30m** (emits `secret_admin_lockout` to `audit.jsonl`).
  - **Valid rotation resets** the failure counter so back-to-back rotations of multiple keys succeed cleanly.
  - Validation failures *after* valid TOTP return `400` without counting as unauthorized.
  - TOTP replay protection tracks `last_accepted_totp_step` so a 30s code cannot be reused.

## Extensible Secret Registry (`secrets_store.go`, `secrets.yaml`)
Built-in secrets:
- `openrouter_key` (rotatable; format + live `GET /key` probe)
- `github_pat` (rotatable; format + live `GET /user` probe)
- `kernel_to_sentinel_token` (host-managed only)
- `admin_totp_secret` (host-managed only; dedicated Time-based SHA-1 TOTP secret)

Add future secrets in `sentinel/secrets.yaml` (see `sentinel/secrets.yaml.example`). `sentinel` automatically loads them, renders write-only cards on `/admin/secrets`, scrubs them from error bodies, and logs rotation metadata to `audit.jsonl`.

## Storage & Zero-Restart Atomic Reload
- `/etc/sunday/secrets/sentinel` mounts read-only at `/run/secrets` (seed).
- `/etc/sunday/secrets/sentinel-rw` (`65532:65532`, `0700`) mounts writable at `/run/secrets-rw` (takes precedence over seed; container rootfs remains `read_only: true`).
- Rotation writes a temp file (`0400`), `fsync`s it, atomically replaces the target via `os.Rename`, `fsync`s the directory, updates `.meta.json` (`0600`, metadata only—non-fatal if missing), swaps RAM under `sync.RWMutex`, and keeps the previous 2 values in an in-memory scrubber ring buffer for in-flight errors.

## HTTP Security Headers (`admin_ui.go`)
Zero JavaScript, server-rendered `html/template`:
- `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`
- `Cache-Control: no-store`
- `Referrer-Policy: same-origin` *(so browsers include `Origin` on same-origin form `POST`s while hiding cross-origin referrers)*
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- HMAC-signed CSRF token + strict `Origin` == `Host` check.

## Rotation Changelog (`GET /v1/secrets/audit` → `/metrics`)
- `sentinel` owns `/var/log/sentinel/audit.jsonl` (strictly metadata—never secret values, TOTP codes, or CSRF tokens) and exposes `GET /v1/secrets/audit?since_id=&from=&to=&limit=200` on `:8081` (`X-Sentinel-Token`).
- `kernel` mirrors `secret_rotated`, `secret_rotation_failed`, and `secret_admin_lockout` into `secret_audit_events` (`kernel.sqlite`, migration `id: 3`) every 30s and renders them in the range-filtered **Secret Rotation Changelog** on `/metrics`.
