# Security, Authentication & Sentinel Broker
Purpose: Specifies public HTTPS auth (Argon2id + TOTP + 1-day JWT), secret isolation, and sentinel's OpenRouter and GitHub egress policies.

## Ingress Authentication (`nginx` + `kernel/core/auth`)
- **Public HTTPS:** TLS terminated at `nginx` (Let's Encrypt) with strict rate limiting on `/login` and `/api/auth/*`.
- **Login flow:** Single-user password verified with Argon2id + TOTP 2FA verification.
- **Session token:** 1-day signed JWT issued in an `HttpOnly; Secure; SameSite=Lax` cookie containing a unique `jti`.
- **Shared verification:** `nginx` runs `auth_request /internal/auth/verify` on `/chat`, `/api/*`, and `/apps/*`. `kernel` validates signature, expiry, and checks `revoked_jtis` in `kernel.sqlite` (rows auto-pruned after 24h) so logout revokes tokens immediately.
- **Lockout recovery:** Reset password or TOTP only via host CLI (`sunday-ctl reset-auth`).

## Sentinel Capability Gateway (Go)
`sentinel` is a small, config-driven Go binary (`routes.yaml` mounted `:ro`) with `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges`, and non-root UID.

| Internal Route | Upstream | Secret Source | Enforced Policy |
| :--- | :--- | :--- | :--- |
| `/v1/openrouter/*` | `https://openrouter.ai/api/v1/*` | `/run/secrets/openrouter_key` | Allow `/chat/completions`, `/models`, `/key` only; SSE `FlushInterval: -1`; RPM rate limit |
| `/v1/github/create-app-repo` | `https://api.github.com/orgs/<org>/repos` | `/run/secrets*/github_pat` | Enforce `^sunday-app-[a-z0-9][a-z0-9-]{0,30}$`; always sends `hash_algorithm: "sha256"` and `auto_init: true` (creates `main` with `README.md`); default `private: false` |
| `/v1/github/api/*` | `https://api.github.com/*` | `/run/secrets*/github_pat` | Scoped to `github_org/sunday-app-*` + control repo; allows `GET` (repo/pulls/branches/commits), `POST` (`pulls`, `issues/*/comments`), `PATCH` (`pulls/*`, no `/merge`); blocks all `DELETE` |
| `/v1/github/git/*` | `https://github.com/*` | `/run/secrets*/github_pat` | Smart-HTTP proxy; blocks `X-Git-Force-Push: true` (`force_push_blocked`), ref deletion (`ref_deletion_blocked`), `refs/heads/main` push on control repo only (`control_main_push_blocked`), and secret payloads (`secret_detected_in_push`) |
| `/v1/secrets/audit` | Local `audit.jsonl` | `X-Sentinel-Token` | Read-only metadata feed (`secret_rotated`, `secret_rotation_failed`, `secret_admin_lockout`) |
| `/admin/secrets*` (`:8083`) | Local `SecretStore` | `/run/secrets*/admin_totp_secret` | `sentinel-admin-net` only; write-only zero-JS UI; see `docs/sentinel-secrets-ui.md` |

## Mandatory Security Invariants
- **Caller auth:** `kernel` authenticates to `sentinel` with a separate internal token (`/run/secrets/kernel_to_sentinel_token`), stripped before proxying upstream.
- **No env secrets:** Never pass API keys or private keys via Docker `environment:`.
- **Response scrubbing:** Non-2xx upstream bodies are scrubbed against loaded secret values before returning to `kernel`.
- **Pre-push public-repo scan:** Because new `sunday-app-*` repos default to public, `sentinel` inspects outgoing Git push payloads/diffs for common token patterns and forbidden file markers before forwarding to GitHub.
- **Audit log:** Every outbound call logs `{ ts, route, method, path, status, latency_ms, approval_id }` to a `sentinel`-owned append-only `audit.jsonl`.
- **Non-lifecycle rule:** `kernel` and `deployer` cannot start, stop, restart, inspect mounts of, or recreate `sentinel`.
