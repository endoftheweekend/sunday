# Plan: `/chat` Tool Loop Bugs, LLM Usage Tracking & Safe Codebase Read Access (TODO #3)

## Evidence from Latest Session (`c22c8030-6e5d-4097-8a23-40229de173e5`)
All findings below were verified directly against `/data/db/kernel.sqlite` and `/srv/sunday/workspace/` in `sunday-vm`.

### Root Causes Found
1. **`/metrics` missing `/chat` OpenRouter usage (`llm_usage` table is empty: `0` rows)**
   - `callModelStreaming()` in `kernel/features/agent/graph.ts` never sends `stream_options: { include_usage: true }` and never inserts rows into `llm_usage`.
   - Only the sub-app proxy (`kernel/features/internal-llm.ts`) was writing to `llm_usage`, so `/chat` turns (including `:free` models with `cost_usd = 0`) never appeared on `/metrics`.
2. **Parallel tool-call concatenation breaks every multi-tool turn**
   - `callModelStreaming()` only reads `delta.tool_calls[0]` and ignores `tc.index`, concatenating names across parallel calls into one string:
     - `triage_docslist_apps`
     - `triage_docslist_appssearch_history`
     - `list_appstriage_docs`
   - Result: `unknown_tool:...` → duplicate-error circuit breaker → `paused_at_cap` on repeat.
3. **`Continue (+5 steps)` loses tool progress & UI hides tool events**
   - Each `runChatTurn()` re-assembles context from `messages` only; previous `tool_call`/`tool_result` steps are never persisted or fed back, so resuming repeats the same failed loop.
   - `/chat` UI (`kernel/ui/pages.ts`) does not render `tool_call`, `tool_result`, or `circuit_breaker` events, making loops look opaque/frozen.
4. **No default `max_tokens` cap**
   - Turn #1 failed with OpenRouter `402` (`You requested up to 65536 tokens, but can only afford 5333`) because requests omitted `max_tokens`.
5. **No codebase read tools & empty `sunday-staging`**
   - `/srv/sunday/workspace/sunday-staging` is empty inside `sunday-vm` (and unseeded on bootstrap).
   - `TOOL_SCHEMAS` only has `triage_docs`, `read_doc`, `search_history`, `list_apps`, `write_workspace_file`, and `propose_action` — there are no `list_files`, `read_file`, or `search_code` tools.
   - Bonus catch from session trace: `write_workspace_file` also rejected `scope: "staging", path: "listings.md"` with `path_not_evolvable:listings.md`, which is working as intended (writes restricted to `kernel/ui/` and `kernel/features/`).

---

## Security Analysis: Should `kernel` Read Its Own Codebase?
**Yes — safely, with strict read/write separation.**

Without read access to `sunday-staging` and `apps/<name>/`, `kernel` cannot inspect its own UI/features, debug issues like `/metrics`, or propose valid diffs. Reading source code does **not** weaken our secret boundary as long as:
- **Zero secrets exist in source:** All secrets live under `/etc/sunday/secrets/` (never in Git, never mounted in `sunday-staging`).
- **Separate read vs write allowlists:**
  - **Read tools (`list_files`, `read_file`, `search_code`)**: allowed inside `sunday-staging`, `apps/`, and `templates/` via `resolveSafePath()` (blocks `..`, absolute paths, and symlink escapes). Hard-exclude `.git/`, `node_modules/`, `dist/`, `.env*`, `*.sqlite*`, `*.pem`, `*.key`, `routes.yaml`, `secrets.yaml`, and bound output size (e.g., max 200 lines / 16 KB per read, max 50 search matches).
  - **Reading Frozen Core (`kernel/core/`, `sentinel/`, `deployer/`, `nginx/`):** Allowed read-only so the agent understands API contracts (e.g., how `MetricsService` and `sentinel` work). **Writes remain hard-blocked** by `assertMutableControlRepoPath()`.
  - **Write tool (`write_workspace_file`):** Remains strictly restricted to `apps/<name>/` and evolvable `sunday-staging` paths (`kernel/ui/`, `kernel/features/`), PR-only via `sentinel`, and gated by SHA-256 diff-hash approval.
- **No PAT in `kernel` — sandbox git via `sentinel`:** `kernel` clones and pushes inside `/workspace/sunday-staging` (control repo) and `/workspace/apps/<name>` (sub-apps) strictly through **`sentinel`'s smart-HTTP Git proxy** (`http://sentinel:8081/v1/github/git/<owner>/<repo>.git`), using narrow typed `git_*` tools (`execFile("git", args, { shell: false })`, `-c core.hooksPath=/dev/null`, strict branch regex `^feat/[a-z0-9._-]+$`, `X-Sentinel-Token` passed only via child env/header and redacted from tool output). `sentinel` enforces repo allowlist, blocks control-repo `main` push / force-push / ref deletion, and runs zlib packfile secret scanning.
- **Untrusted content rule:** Code comments/issues/external repos can still carry prompt injections; all privilege boundaries stay enforced in code (`policy/index.ts`, `sentinel`, `deployer`), never by system prompt alone.

---

## Sandbox Clone & Self-PR Workflow
1. **Install `git` in `kernel/Dockerfile`** (`apk add --no-cache git`).
2. **Narrow typed sandbox tools** (no arbitrary shell exec):
   - `git_clone_repo(scope: "staging" | "app", owner, repo, app_name?)`: clones via `http://sentinel:8081/v1/github/git/<owner>/<repo>.git` into `/workspace/sunday-staging` or `/workspace/apps/<app_name>` (validates slug, blocks overwriting non-empty dirs unless `git fetch` is used).
   - `git_checkout_branch(scope, branch, app_name?)`: enforces `^feat/[a-z0-9][a-z0-9._-]{0,60}$` on `staging` (never `main`).
   - `git_status(scope, app_name?)` & `git_diff(scope, app_name?)`: read-only inspection (redacted output, byte cap).
   - `git_commit(scope, message, app_name?)`: stages only policy-allowed paths (blocks Frozen Core on `staging`, blocks secret filenames `.env`/`*.pem`/`*.sqlite*`) and commits on the `feat/*` branch.
   - `open_pr` approval flow (post-interrupt only!): verifies SHA-256 diff hash → pushes `feat/*` branch through `sentinel` → calls `sentinel.createPullRequest()`.
3. **Offline/simulator bootstrap:** `sim/entrypoint.sh` seeds `/srv/sunday/workspace/sunday-staging` from `/srv/sunday/repo-image` on first boot (so read/search/diff/branch work immediately even without a configured `github_pat`), and `routes.yaml` points to the real GitHub owner/org when live cloning/PRs are enabled.

---

## Implementation Plan (Atomic Commits)

### 1. Fix Streaming Tool Calls, Usage Logging & `max_tokens` (`kernel/features/agent/graph.ts`)
- Parse streamed `delta.tool_calls` **keyed by `tc.index`** into a `Map<number, { id, name, args }>`, returning an array `toolCalls[]` instead of a single concatenated call.
- Execute every valid tool call in a batch in order, returning matching `tool` results (or structured error messages) back into `promptMessages`.
- Send `stream_options: { include_usage: true }` and default `max_tokens` (e.g., `4096`, configurable via `CHAT_MAX_TOKENS`).
- Record every completed `/chat` model call into `llm_usage` with `app_name = "kernel-chat"`, `model`, `prompt_tokens`, `completion_tokens`, and `cost_usd` (`0` for `:free` models or missing cost). Shown in the existing **LLM Spend by App** table on `/metrics` alongside sub-apps.

### 2. Add Safe Codebase Read Tools (`kernel/features/agent/graph.ts`)
- Add typed read-only tools scoped to `staging` | `app` | `templates`:
  - `list_files(scope, dir?, max_depth?)` — skips `.git`, `node_modules`, `dist`, and secret-like filenames.
  - `read_file(scope, path, start_line?, end_line?)` — uses `resolveSafePath()`, blocks secret filenames, caps bytes/lines.
  - `search_code(scope, query, subdir?)` — pure-Node recursive text search (no shell exec!), skips binary/ignored/secret files, caps match count.
- Seed `/srv/sunday/workspace/sunday-staging` in `sim/entrypoint.sh` (from `/srv/sunday/repo-image`, excluding `.git` or fresh local clone) and document the OCI bootstrap step in `README.md`.

### 3. Persist Tool Steps & Surface Activity in `/chat` (`kernel/features/agent/graph.ts`, `kernel/ui/pages.ts`, `kernel/ui/static/app.css`)
- Persist compact `tool_call` / `tool_result` summaries (redacted via `redactSecrets()`) so `Continue (+5 steps)` resumes with full awareness of prior attempts instead of looping blindly.
- Render collapsible tool-activity chips (`triage_docs`, `read_file`, `list_files`, errors, `circuit_breaker`) in `/chat` and keep `paused_at_cap` distinct from `turn_error` with clear status text.
- Guard against duplicate `Send` / empty `Continue` submissions and display a clean inline error banner on `402`/`429` credit/rate limits.

### 4. Tests & Verification
- `kernel/features/agent/agent.test.ts`:
  - Parallel streamed tool-call parser test (`index: 0` + `index: 1` stay separate, never concatenated).
  - `/chat` `llm_usage` insertion test (verifies `:free` model call writes `app_name='kernel-chat'`, tokens, `cost_usd=0`).
  - Read/search/git sandbox tests (`..` traversal, symlink escape, `.env` / `*.pem` / `routes.yaml` / `*.sqlite` blocked, Frozen Core readable while writes & staging commits stay blocked, `git_checkout_branch` rejects `main` on `staging`, `git_*` rejects `-` flag injection).
  - `Continue` context continuity test across `paused_at_cap`.
- Live verification in `sunday-vm`:
  - Ask the exact original prompt (`debug why /metrics is not showing recent openrouter free model usage`) and verify:
    1. Agent calls `list_files` / `read_file` cleanly with zero `unknown_tool` errors.
    2. `/metrics` immediately records and displays `kernel-chat` requests, tokens, and `$0.000000` spend.
    3. Clicking `Continue (+5 steps)` progresses instead of repeating.

## Decided Choices
- **`/metrics` table:** `/chat` usage appears in the existing **LLM Spend by App** table as `kernel-chat`.
- **Frozen Core reads:** `read_file` and `search_code` allow **read-only** access to Frozen Core (`kernel/core/`, `sentinel/`, `deployer/`, `nginx/`); writes and staging commits remain hard-blocked.
- **Sandbox git:** Typed `git_*` tools clone/commit/push inside `/workspace/sunday-staging` and `/workspace/apps/<name>` strictly via `sentinel`'s Git proxy (no raw shell, no PAT in `kernel`, PR-only on `feat/*`).
