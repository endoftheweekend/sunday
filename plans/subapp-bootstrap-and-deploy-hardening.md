# Plan: Sub-App Bootstrap Tool & Deploy/Approval Hardening

## Goal
Resolve the 8-point audit findings from sub-app creation and deployment so an AI agent can cleanly bootstrap a `sunday-app-<name>` repo, branch `feat/*` from a real `main` commit, open PRs without unrelated-history errors, and deploy with strict validation, accurate registry state, and payload-bound approvals.

> **Already fixed:** Finding **#5** (single-file bind mount on `registry.json` causing `EACCES` on atomic tmp+rename) was fixed in `a5ca58f` (`/srv/sunday/apps:/srv/sunday/apps` owned by `10001:10001`).

## Scope & Files
- `sentinel/cmd/sentinel/server.go` & `sentinel/cmd/sentinel/server_test.go`
- `deployer/cmd/deployer/server.go` & `deployer/cmd/deployer/server_test.go`
- `kernel/features/agent/graph.ts`, `kernel/features/agent/sandbox.ts`, `kernel/features/agent/agent.test.ts`
- `kernel/core/policy/` (if adding canonical payload hash helper)
- `kernel/server.ts`
- `docs/creating-a-subapp.md` & `docs/chat-agent-sessions.md`

## Action Plan

### 1. Single Repo-Bootstrap Tool (`create_app_repo`)
- **Problem:** The sandbox blocks pushing, checking out, or merging into `main` on all scopes, so with `auto_init: false` the agent has no reachable path to create the initial `main` commit.
- **Design:**
  - Add a single approval-gated action (`action_type: "create_app_repo"`, Tier 3) that:
    1. Calls `sentinel` `POST /v1/github/create-app-repo` to create a `sha256` repo under `github_org` with `"auto_init": true` (initializes `main` with `README.md` in one atomic API call).
    2. Instructs the agent to follow the exact order: **create/init repo (`create_app_repo`) → clone into `/workspace/apps/<name>` (`git_clone_repo`) → branch `feat/<slug>` off `main` (`git_checkout_branch`)** so every PR shares history with GitHub's `main`.
  - Keep `staging` and `app` sandbox restrictions intact (no `direct_main_push` exception needed in `sandbox.ts`).
  - Once `main` exists on both GitHub and local workspace, the agent carries on using existing `git_checkout_branch("feat/...")`, `git_commit`, `git_push`, and `propose_action("open_pr")`.

### 2. Validate All Proposal Payloads (`graph.ts`)
- **Problem:** `validateProposalPayload()` returns `null` for every action except `open_pr`.
- **Fix:** Validate required fields per action type before queuing an approval card:
  - `create_app_repo`: require valid `app` slug (`^[a-z0-9][a-z0-9-]{0,30}$`); optional `visibility` (`public` | `private`), `description`.
  - `create_and_deploy_app`: require valid `app` slug, non-zero hex `commit_sha` (`^[a-fA-F0-9]{7,64}$`, not all zeros), optional `title`, `visibility`, `memory_mb`, `cpus`, `llm_*`.
  - `deploy_app`: require valid `app` slug and non-zero hex `commit_sha`.
  - `open_pr`: keep existing checks (`owner`, `repo`, `head`, and `scope` when `push_branch: true`).

### 3. Eliminate `"0000000"` Placeholder & Support `sha256` SHAs (`graph.ts` + `deployer`)
- **Problem:** `graph.ts` defaults missing `commit_sha` to `"0000000"`, and `deployer/cmd/deployer/server.go` accepts `^[a-fA-F0-9]{7,40}$` (which allows `"0000000"` and rejects full 64-char `sha256` SHAs).
- **Fix:**
  - `graph.ts`: remove both `"0000000"` fallbacks in `executeApprovedProposal()`; throw `PolicyError("invalid_commit_sha", 400)` if missing or all-zero.
  - `deployer`: update `commitSHARe` to `^[a-fA-F0-9]{7,64}$` and reject all-zero SHAs (`strings.Trim(req.CommitSHA, "0") == ""`).

### 4. Fix Empty `githubOrg` Fallback (`graph.ts` + `kernel/server.ts` + VM env)
- **Problem:** `deps.githubOrg ?? "org"` lets `""` pass through, writing `https://github.com//sunday-app-<name>`.
- **Fix:**
  - Replace `deps.githubOrg ?? "org"` with `deps.githubOrg?.trim() || "org"` (or fail closed with `github_org_not_configured` if empty when creating a repo).
  - Ensure `GITHUB_ORG` is configured in `sunday-vm`'s runtime environment (`docker-compose.yml` already passes `${GITHUB_ORG:-}` from `e79fa7c`).

### 5. Update `apps/registry.json` on `deploy_app` (`graph.ts`)
- **Problem:** `deploy_app` deploys the container but leaves `commit_sha` stale in `apps/registry.json`.
- **Fix:** After `deployRes.ok`, load `registry.json`, update `reg.apps[app].commit_sha = sha` and `reg.apps[app].status = "running"` (preserving existing entry fields; creating a minimal entry only if missing), and call `saveRegistry()`.

### 6. Bind Canonicalized Payload Into Approval Digest (`graph.ts` + `kernel/core/policy`)
- **Problem:** `approvals.diff_sha256` hashes only `diffText` / staged file content, so `commit_sha`, `app`, `visibility`, and `llm_*` are not cryptographically bound to the approval.
- **Fix:**
  - Canonicalize `payload` (sorted keys JSON) and store its SHA-256 in a separate `payload_sha256` column in `approvals` (keeps existing `diff_sha256` semantics for file/diff verification clear and backward-compatible).
  - Verify `payload_sha256` in `executeApprovedProposal()` before calling `sentinel` or `deployer`; reject with `409 Conflict` on mismatch.

### 7. Doc & Staging Parity Cleanup
- Fast-forward/sync `sunday-vm:/srv/sunday/workspace/sunday-staging` so `docs/creating-a-subapp.md` matches `main` and `triage_docs` never lists a file missing from `staging`.
- Once implemented, update `docs/creating-a-subapp.md` and `docs/chat-agent-sessions.md` to document `create_app_repo`, and delete this plan file.

## Decisions
1. **Repo initialization:** `sentinel` uses `"auto_init": true` and `"hash_algorithm": "sha256"` (single atomic API call). Docs (`docs/creating-a-subapp.md`, `docs/chat-agent-sessions.md`) will specify the exact agent flow: **init/create repo → clone → branch `feat/*` off `main`**.
2. **Approval digest schema (#6):** Use a separate `payload_sha256` column in `approvals` alongside `diff_sha256` so file/diff verification stays backward-compatible and unambiguous.

## Verification
- **Sentinel:** `go vet ./... && go test ./...` covering repo creation (`sha256`, initial `main` with `README.md`) and error handling.
- **Deployer:** `go vet ./... && go test ./...` verifying `"0000000"` is rejected (`400`) and both 7–40 and 64-char hex SHAs are accepted.
- **Kernel:** `npm run build && node --test dist/features/agent/agent.test.js` covering:
  - `validateProposalPayload()` rejecting invalid `create_app_repo`, `create_and_deploy_app`, and `deploy_app` payloads.
  - `executeApprovedProposal()` rejecting missing/all-zero `commit_sha` and tampered payload digests (`409`).
  - `deploy_app` updating `commit_sha` in `registry.json`.
  - `githubOrg: ""` never producing `https://github.com//...`.
  - End-to-end `create_app_repo` → `git_checkout_branch("feat/...")` → `git_commit` → `propose_action("open_pr")` flow.
- **VM parity:** Rebuild `kernel`, `sentinel`, and `deployer` in `sunday-vm`, set `GITHUB_ORG=endoftheweekend`, sync `sunday-staging`, and verify a clean `registry.json` entry.
