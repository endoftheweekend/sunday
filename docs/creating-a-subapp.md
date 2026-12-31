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

## 3. Test Locally (or via `run_tests`)
From `/chat`, use the sandboxed **`run_tests`** tool (`scope: "app"`, `app_name: "<name>"`, `suite: "ts_typecheck" | "ts_test" | "go_test"`) before proposing `open_pr`. For direct local testing on the host/dev PC, verify standalone behavior with both `BASE_PATH=""` and `BASE_PATH=/apps/<name>`:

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

## 4. Create the GitHub Repo, Clone & Branch (via `sentinel`)
Repos live in the configured GitHub Organization (`github_org` in `sentinel/routes.yaml`), are created with `hash_algorithm: "sha256"` and `auto_init: true` (initializes `main` with `README.md` atomically), and are **public by default** unless marked `private: true`. `sentinel` uses the `github_pat` stored in `/run/secrets/github_pat` (or `/run/secrets-rw/github_pat` after rotation via `/admin/secrets`).

### Required Branch Order (avoid unrelated-history PR errors)
1. **Create/init the GitHub repo first** by proposing `create_app_repo` (Tier 3 approval). Sentinel creates the `sha256` repo with an initial `README.md` commit on `main`.
2. **Clone into the workspace** with `git_clone_repo` (`scope: "app"`, `app_name: "<name>"`, `owner: "<org>"`, `repo: "sunday-app-<name>"`).
3. **Branch off `feat/<slug>` from `main`** using `git_checkout_branch`, scaffold/edit the app, commit with `git_commit`, and propose `open_pr` (with `push_branch: true`). Because `feat/<slug>` branches from GitHub's `main`, PRs always share history cleanly.

- **From `/chat` (preferred):** Follow the `create_app_repo` → `git_clone_repo` → `git_checkout_branch("feat/<slug>")` → `open_pr` → merge → `git_sync_main` → **`deploy_app`** flow with the real non-zero commit SHA (`7–64` hex chars). *(Only use `create_and_deploy_app` when the GitHub repo has **not** been created yet — it also calls `create-app-repo` internally and will fail with `422` if the repo already exists. Use `list_apps` to verify deployed apps — `staging/apps/registry.json` is only a static git template.)*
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
