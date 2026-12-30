# Polyrepo Workflow, Subpath Contract & Sub-App LLM Proxy
Purpose: Defines the GitHub Org PR workflow, apps/registry.json schema, BASE_PATH strip-prefix contract, and opt-in OpenRouter brokering for sub-apps.

## GitHub Organization & PR Workflow
- **GitHub identity:** Dedicated GitHub Organization (e.g., `<owner>-sunday-apps`) managed via a **GitHub PAT** (`github_pat`) held exclusively in `sentinel`.
- **Step-by-step guide:** See `docs/creating-a-subapp.md` for scaffolding, testing, publishing, deploying, and registering a new sub-app.
- **Visibility:** New `sunday-app-<name>` repos are created **public by default** unless the user explicitly marks an app private in `/chat`.
- **PR-first policy:** All sub-app and `kernel` changes happen on `feat/<slug>` branches. After SHA-256 diff-hash approval in `/chat`, `sentinel` pushes the branch and opens a Pull Request (and for newly scaffolded sub-apps, creates the repo first).
- **No Git submodules:** Each sub-app is a plain Git checkout under `/srv/sunday/workspace/apps/<name>`, tracked by pinned `commit_sha` in the **live runtime** `/srv/sunday/apps/registry.json` (read via `list_apps`). The `apps/registry.json` file inside the git repo / `sunday-staging` is only a static empty template.

## `apps/registry.json` Schema
```json
{
  "apps": {
    "metrics": {
      "name": "metrics",
      "title": "System Metrics",
      "repo_url": "https://github.com/<org>/sunday-app-metrics",
      "visibility": "public",
      "commit_sha": "a1b2c3d4",
      "route": "/apps/metrics/",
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

## Subpath Contract (`strip-prefix` + `BASE_PATH`)
Because Nginx strips `/apps/<name>` before proxying to port `8080`:
- `deployer` injects `BASE_PATH=/apps/<name>` in production (`""` during local standalone dev).
- Both `sunday-app-template-ts` and `sunday-app-template-go` provide a `url(path)` helper that prepends `BASE_PATH` to all HTML `href`/`src`, HTMX `hx-*`, `fetch()`, and HTTP `Location` redirects.
- Sub-apps open from the Home launcher in a new tab (`target="_blank" rel="noopener noreferrer"`) and own their UI independently.

## Opt-In Sub-App LLM Proxy (`kernel`)
Sub-apps never receive raw OpenRouter keys and cannot reach `sentinel`.
1. Default policy is `llm.enabled: false`. Enabling it requires explicit approval on the `/chat` approval card.
2. When enabled, `deployer` injects `SUNDAY_LLM_BASE_URL=http://kernel:3000/internal/llm/v1` and a revocable per-app `SUNDAY_APP_TOKEN` (stored hashed in `kernel.sqlite`).
3. `kernel` validates the token, model allowlist, RPM limit, and daily USD budget, forwards to `sentinel` (`/v1/openrouter/chat/completions`) with per-app attribution headers, and logs usage per app for `sunday-app-metrics`.
