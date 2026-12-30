# Chat UX, LangGraph.js Loop & Long-Running Sessions
Purpose: Describes HTMX/Alpine SSE streaming, detached background turns, LangGraph.js interrupts, SQLite WAL/FTS5 memory, and diff-hash approvals.

## Frontend Stack (`kernel/ui/`)
- **Server-rendered HTML + HTMX + Alpine.js** (no Vite/Webpack build pipeline, simplifying agent self-modification).
- **Streaming Markdown:** HTMX SSE (`hx-ext="sse"`) appends chunks rendered in-browser with Markdown + `DOMPurify` + `highlight.js`.
- **Multimodal uploads:** Image, PDF, and text attachments stored under `/srv/sunday/data/uploads/` outside the web root; vision/PDF turns check model input modalities from `GET /api/models` (cached from `sentinel`'s `/v1/openrouter/models`, normalizing `"-1"` router prices and `:free` badges).

## Detached Background Execution (Survives Browser Close)
- `POST /api/sessions/{id}/messages` (and `POST /api/approvals/{id}/approve`) inserts a job in `kernel.sqlite`, starts an async runner with a **server-owned `AbortController`** (never `req.signal`), and returns immediately.
- `GET /api/sessions/{id}/stream?after_seq=N` replays missed rows from `turn_events` in SQLite WAL and attaches to an in-process Node `EventEmitter` for live deltas.
- Closing a tab closes only the SSE reader; clicking **Stop** calls `POST /api/sessions/{id}/stop` to cancel the server `AbortController` and release the session lease.
- On `kernel` startup, orphaned `running` turns are marked `interrupted` and their session locks cleared.

## LangGraph.js Agent Loop & Approval Gate
- **Bounded graph:** `assemble_context` → `model_turn` → `policy_gate` → (`safe_tool` loop OR `approval_interrupt` → `execute_gated_action` → `verify_health` → `repair_or_rollback`).
- **Parallel tool calls & usage logging:** `callModelStreaming()` keys streamed `delta.tool_calls` by `tc.index`, caps output via `CHAT_MAX_TOKENS` (default `4096`), requests `stream_options: { include_usage: true }`, retries once on transient `502`/`503`/`504`, rejects empty `finish_reason` turns, and records usage into `llm_usage` under `app_name = "kernel-chat"` (`cost_usd = 0` for `:free` models).
- **Hard caps & loop hygiene:** Customizable `Steps` (default `CHAT_STEP_LIMIT` or `10`) and `+Steps` (`Continue`, default `5`) controls in `/chat` persisted in `localStorage`; setting either to `0` disables the step-count cap while keeping **Stop**, approval gates, and the duplicate-error circuit breaker always active. Also includes per-turn read deduplication (cleared on writes), bounded unfinished-intent nudges (max 2), and duplicate-error circuit breaker hashing `path` + `args.target` + error message so distinct `edit_workspace_file` retries do not falsely trip.
- **Tool activity UI:** `/chat` renders `tool_call`, `tool_result`, and `circuit_breaker` pills with the target filename/branch and displays `turn_error` details in an inline error banner.
- **Interrupt & concurrency safety:** `interrupt()` sits in its own approval node, strictly separated from side effects. `POST /api/approvals/:id/approve` returns `409 turn_in_progress` if the session has an `active_turn_id`, atomically claims `pending → executing` in SQLite before execution, rolls back to `pending` on failure, and persists a redacted assistant outcome message (including PR `#number` and `html_url` parsed from LangGraph `assistantText`). The `/chat` UI uses a unified `isBusy` lock (`streaming || sending || Boolean(decidingApprovalId)`) to disable **Send**, **Continue**, **Approve**, and **Reject** while work is in flight.
- **Diff-hash, payload-hash & validation binding:** Before executing any Tier 3 action, `kernel/core` verifies both `approvals.diff_sha256` (staged diff/manifest) and `approvals.payload_sha256` (canonicalized sorted-key JSON payload), rejecting with `409 Conflict` on mismatch. For new sub-apps, follow: `create_app_repo` (`auto_init: true`, `sha256`) → `git_clone_repo` → `git_checkout_branch("feat/*")` → `open_pr`. `deploy_app` updates `commit_sha` and `status` in `apps/registry.json`.

### Proposal Payload Contracts (`propose_action`)
| `action_type` | Required `payload` fields | Optional `payload` fields | Hard Constraints |
| :--- | :--- | :--- | :--- |
| `create_app_repo` | `app` (`^[a-z0-9][a-z0-9-]{0,30}$`) | `visibility` (`public` \| `private`), `description` | Fails with `github_org_not_configured` if `GITHUB_ORG` is empty |
| `create_and_deploy_app` | `app`, `commit_sha` (`^[a-fA-F0-9]{7,64}$`, non-zero) | `title`, `visibility`, `memory_mb`, `cpus`, `llm_enabled`, `allowed_models`, `max_rpm`, `daily_budget_usd` | **Also creates the GitHub repo** — use **only** when the repo has NOT been published yet (fails with `422` if it already exists). Never pass `"0000000"`. |
| `deploy_app` | `app`, `commit_sha` (`^[a-fA-F0-9]{7,64}$`, non-zero) | `title`, `visibility`, `memory_mb`, `cpus`, `llm_enabled`, `allowed_models`, `max_rpm`, `daily_budget_usd` | Use once the GitHub repo already exists (e.g. after `create_app_repo`). Throws on `!deployRes.ok` so failed deploys never silently mark `executed`; updates `commit_sha` & `status: "running"` in `apps/registry.json` on success. |
| `open_pr` | `repo`, `head` (`owner` optional for `app` scope — defaults to `GITHUB_ORG`; `scope` required if `push_branch: true`) | `owner`, `base` (default `main`), `scope`, `app_name`, `push_branch`, `title`, `body` | Rejects missing coords before queuing approval card |

## Sandbox Read, Edit & Git Tools (`kernel/features/agent/sandbox.ts`)
- **Docs-first rule:** Read the relevant `docs/*.md` after `triage_docs` before skimming source code. Use `list_files`, `read_file`, and `search_code` only when editing a specific file or resolving doubts not covered by the docs.
- **Read/write separation:** `list_files`, `read_file`, and `search_code` run scoped to `staging`, `app`, or `templates` via `resolveSafePath()` with secret/ignored path exclusions (`.git/`, `node_modules/`, `dist/`, `.env*`, `*.sqlite*`, `*.pem`, `*.key`, `routes.yaml`, `secrets.yaml`). `write_workspace_file` and `edit_workspace_file` **require `app_name`** when `scope === "app"`. Frozen Core (`kernel/core/`, `sentinel/`, `deployer/`, `nginx/`, `scripts/`) is readable read-only; writes and staging commits remain hard-blocked by `assertMutableControlRepoPath()`.
- **Allowed mutable paths on `staging`:** `kernel/ui/**`, `kernel/features/**`, `docs/*.md`, and `plans/*.md`.
- **Typed `git_*` tools via Sentinel:** `git_init` (`app` scope only, `sha256`, auto-wires `origin` to configured `githubOrg/sunday-app-<name>.git`), `git_clone_repo`, `git_fetch`, `git_checkout_branch` (enforcing `feat/*` on `staging`, blocks `main`/`master` on `app`), `git_merge` (`--no-ff` into non-`main` branches, auto-abort on conflict), `git_cherry_pick` (7–64 hex SHAs, max 20, auto-abort on conflict, rolls back on secret/Frozen Core files), `git_push` (non-`main`, `feat/*` on `staging`, blocks force/delete refspecs), `git_status`, `git_diff`, `git_log`, `git_commit`, and `git_rm` (policy-gated removal) invoke `execFile("git", ..., { shell: false })` with `-c core.hooksPath=/dev/null`. Network ops route strictly through `sentinel`'s `/v1/github/git/` proxy (no PAT in `kernel`).
- **Simulator parity:** `sim/entrypoint.sh` seeds `sunday-staging` using `--object-format="${SIM_GIT_OBJECT_FORMAT:-sha256}"` and configures `origin` from `${SIM_CONTROL_OWNER:-sunday-sim}` and `${SIM_CONTROL_REPO:-sunday}` to match GitHub.

## SQLite WAL Schema & Tiered Memory (`kernel.sqlite`)
- Tables: `sessions`, `messages`, `messages_fts` (FTS5), `attachments`, `session_artifacts`, `turns`, `turn_events`, `approvals`, `revoked_jtis`, `llm_usage`.
- Tiered prompt assembly: cache-friendly pinned prefix + rolling summary (`summary_text` through `summary_through_seq`) + recent verbatim tail + on-demand `search_history` FTS5 tool.
