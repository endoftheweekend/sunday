# Deployer Service & Zero-Reload Nginx Routing
Purpose: Documents the Go deployer boundary replacing raw Docker socket access and the zero-reload Nginx strip-prefix routing rule.

## Why `deployer` Exists
`kernel` never mounts `/var/run/docker.sock` and never sends raw Docker `POST /containers/create` payloads (which can be abused via arbitrary host bind mounts). Instead, `kernel` calls `deployer` over `sunday-deploy-net` using an internal shared token (`/run/secrets/kernel_to_deployer_token`).

## `deployer` HTTP API (Go, Host-Managed)
All endpoints validate `app` against `^[a-z0-9][a-z0-9-]{0,30}$` and operate exclusively on containers named `sunday-app-<app>` carrying label `managed-by=sunday-app`.

- `POST /v1/apps/{app}/deploy` — Input: `{ commit_sha, workspace_rel_path, llm_enabled, llm_token?, approval_id }`.
  1. Builds `sunday-app-<app>:<short-sha>` (`linux/arm64`) from `/srv/sunday/workspace/apps/<app>`.
  2. Starts container with hardcoded flags: non-root UID, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `pids-limit`, CPU/RAM caps, Docker log driver (`max-size=100m`, `max-file=5` = 500 MB cap), network `sunday-apps-net`, bind mount `/srv/sunday/data/apps/<app>:/storage`, env `BASE_PATH=/apps/<app>` (plus `SUNDAY_LLM_BASE_URL` and `SUNDAY_APP_TOKEN` only if `llm_enabled=true`).
  3. Polls `http://sunday-app-<app>:8080/healthz` until healthy or timeout.
  4. On failure, restores the previous container/image and returns compact build/startup logs.
  5. On success, prunes older `sunday-app-<app>:*` images so **at most 2 images** remain.
- `POST /v1/apps/{app}/stop` — Sends `SIGTERM` with graceful timeout (default 15s).
- `POST /v1/apps/{app}/restart` — Graceful restart of labeled sub-app only.
- `GET /v1/apps/{app}/logs?tail=200` — Bounded container logs.
- `GET /v1/stats` — Per-container CPU, working-set memory, PIDs, and state for `/api/metrics`.

## Zero-Reload Nginx Routing (Strip-Prefix)
Nginx requires zero config edits or reloads when new sub-apps deploy:

```nginx
resolver 127.0.0.11 valid=10s ipv6=off;

location = /apps {
    return 301 /;
}

location ~ ^/apps/(?<app>[a-z0-9-]+)$ {
    return 301 /apps/$app/;
}

location ~ ^/apps/(?<app>[a-z0-9-]+)(?<rest>/.*)$ {
    auth_request /internal/auth/verify;
    set $upstream http://sunday-app-$app:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Prefix /apps/$app;
    proxy_pass $upstream$rest$is_args$args;
}
```
