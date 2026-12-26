# Creating a `sunday-app-<name>` Sub-App
Purpose: Step-by-step guide for scaffolding, testing, publishing, deploying, and registering a polyglot sibling sub-app on sunday.

## 1. Choose a Slug & Scaffold from a Template
Pick a lowercase slug matching `^[a-z0-9-]+$` (not reserved: `sentinel`, `nginx`, `deployer`, `kernel`). The GitHub repo name must be `sunday-app-<name>`.

Copy either starter template into the workspace (no Git submodules):

```bash
# TypeScript (Node.js 24 LTS, built-in node:sqlite)
cp -a templates/sunday-app-template-ts /srv/sunday/workspace/apps/<name>

# OR Go (1.24+, static CGO_ENABLED=0 linux/arm64 binary)
cp -a templates/sunday-app-template-go /srv/sunday/workspace/apps/<name>
```

## 2. Meet the Required Runtime Contract
Every sub-app must satisfy all of the following before `deployer` will keep it running:
- **Listen port:** `0.0.0.0:8080`
- **Health endpoint:** `GET /healthz` returning `200` JSON (polled by `deployer` after every deploy; failure rolls back automatically)
- **Graceful shutdown:** Handle `SIGTERM` cleanly as PID 1 and exit `0`
- **Subpath prefixing (`BASE_PATH`):** Nginx strips `/apps/<name>` before proxying to `:8080`.
  - In **TypeScript**, wrap all app-relative `href`, `src`, `hx-*`, `fetch()`, and redirect `Location` paths with `url("/...")` from `src/server.ts`.
  - In **Go**, wrap them with `URL(basePath, "/...")` from `main.go`.
  - Keep `BASE_PATH=""` for standalone local dev.
- **Persistent storage:** Write stateful data (e.g., SQLite WAL files) under `/storage`, which `deployer` mounts from `/srv/sunday/data/apps/<name>:/storage`.
- **Container image:** Non-root user, `linux/arm64` multi-stage `Dockerfile` (both templates ship pre-configured).
- **Ignore rules:** Keep `.gitignore` strict (exclude `.env*`, `*.sqlite*`, `node_modules/`, `dist/`, secrets).
- **Optional LLM proxy (`llm` block):** Default is `llm.enabled: false`. Never embed raw OpenRouter keys; when explicitly enabled, `deployer` injects `SUNDAY_LLM_BASE_URL=http://kernel:3000/internal/llm/v1` and a revocable `SUNDAY_APP_TOKEN`.

## 3. Test Locally
Run unit tests and verify standalone behavior with both `BASE_PATH=""` and `BASE_PATH=/apps/<name>`:

```bash
# TypeScript sub-app
(cd /srv/sunday/workspace/apps/<name> && npm install && npm run typecheck && npm test)

# Go sub-app
(cd /srv/sunday/workspace/apps/<name> && go test ./... && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build .)
```

Verify the `Dockerfile` builds cleanly for `linux/arm64`:

```bash
docker build --platform linux/arm64 -t sunday-app-<name>:dev /srv/sunday/workspace/apps/<name>
```

## 4. Initialize Git, Create the GitHub Repo & Push (via `sentinel`)
Repos live in the configured GitHub Organization (`github_org` in `sentinel/routes.yaml`), are created with `hash_algorithm: "sha256"` and `auto_init: false` (empty repo, no stray GitHub commit), and are **public by default** unless marked `private: true`. `sentinel` uses the `github_pat` stored in `/run/secrets/github_pat` (or `/run/secrets-rw/github_pat` after rotation via `/admin/secrets`).

### Required Branch Order (avoid unrelated-history PR errors)
1. **Initialize the local repo first** with `git_init` (`scope: "app"`, `app_name: "<name>"`). This initializes a `sha256` repo and wires `origin` to the configured org.
2. **Create the GitHub repo** via `create_and_deploy_app` (or `POST /v1/github/create-app-repo`).
3. **Commit and push `main` first** (Sentinel allows pushing `refs/heads/main` on `sunday-app-*` sub-app repos; it only blocks `main` pushes on the control repo `sunday`).
4. **Branch off `feat/<slug>` from `main`** for subsequent changes and open PRs against `main` so branches always share common history with `main`.

- **From `/chat` (preferred):** Ask **sunday** to propose `create_and_deploy_app`. Approving the SHA-256 diff-hash card calls `POST /v1/github/create-app-repo` on `sentinel`, deploys, and updates `apps/registry.json`.
- **Direct API (operator/testing):**
  ```text
  POST http://sentinel:8081/v1/github/create-app-repo
  Header: X-Sentinel-Token: <kernel_to_sentinel_token>
  Body:   {"name":"sunday-app-<name>","private":false}
  ```

Keep commits free of secrets (Sentinel runs a pre-push secret scan).

## 5. Deploy via `deployer`
`deployer` builds the image from `/srv/sunday/workspace/apps/<name>`, enforces the hardcoded sandbox (`CapDrop: ALL`, `no-new-privileges`, non-root UID, memory/CPU/PID limits, single `/storage` mount, `sunday-apps-net`, `BASE_PATH=/apps/<name>`), polls `/healthz`, rolls back on failure, and prunes images to max 2:

```text
POST http://deployer:8082/v1/apps/<name>/deploy
Header: X-Deployer-Token: <kernel_to_deployer_token>
Body:   {"commit_sha":"<short-sha>","workspace_rel_path":"<name>","llm_enabled":false}
```

Once `/healthz` passes, Nginx immediately routes `https://<host>/apps/<name>/` with zero reload.

## 6. Register in `apps/registry.json`
Add the entry (pinned to the deployed `commit_sha`) so it appears as a tile on the Home launcher (opening in a new tab with Stop/Restart controls) and is tracked on `/metrics`:

```json
{
  "apps": {
    "<name>": {
      "name": "<name>",
      "title": "<Display Title>",
      "repo_url": "https://github.com/<org>/sunday-app-<name>",
      "visibility": "public",
      "commit_sha": "<short-sha>",
      "route": "/apps/<name>/",
      "status": "running",
      "resources": { "memory_mb": 256, "cpus": 0.5 },
      "llm": {
        "enabled": false,
        "allowed_models": [],
        "max_rpm": 0,
        "daily_budget_usd": 0
      }
    }
  }
}
```

See `docs/polyrepo-and-subapps.md` for the full contract and `docs/deployer-and-routing.md` for Nginx routing details.
