# Plan: Sandboxed Test Runner Tool (`run_tests`) for `/chat` Agent

## Goal
Give the `/chat` agent a typed, safe `run_tests` tool to execute unit tests and typechecks for `sunday-app-<name>` sub-apps (`scope: "app"`) and `sunday-staging` (`scope: "staging"`) inside an isolated, ephemeral sandbox container — without granting `kernel` Docker socket access or arbitrary shell execution.

## Architecture (Zero New Privileges in `kernel`)
Route test execution through **`deployer`** (`POST /v1/tests/run`), which already owns the Docker API boundary with hardcoded sandbox constraints.

- **Agent tool (`kernel/features/agent/graph.ts`):** `run_tests({ scope, app_name?, suite })`
- **Client (`kernel/core/clients/deployer.ts`):** `deployer.runTests({ scope, app_name?, suite })`
- **Sandbox runner (`deployer/cmd/deployer/server.go`):** Creates an ephemeral container, streams/captures bounded stdout+stderr, waits with a hard timeout, removes the container unconditionally (`defer`), and returns `{ ok, exit_code, duration_ms, output, truncated }`.

## Security Invariants (Hardcoded in `deployer`)
- **Network:** `NetworkMode: "none"` (no internet, no `sentinel`, no `kernel`, no `deployer`).
- **Isolation:** `User: "10001:10001"`, `CapDrop: ["ALL"]`, `SecurityOpt: ["no-new-privileges:true"]`, `PidsLimit: 128`, `Memory: 512 MiB`, `NanoCPUs: 1.0`.
- **No secrets or live data:** Zero secret mounts, zero `/storage`, zero `/srv/sunday/apps`, zero `/srv/sunday/data`.
- **Allowlisted commands only (no arbitrary shell):** Only fixed command arrays mapped from `suite` enum:
  - `ts_typecheck` → `["sh", "-c", "npm run typecheck"]`
  - `ts_test` → `["sh", "-c", "npm run build && npm test"]`
  - `go_test` → `["sh", "-c", "go vet ./... && go test ./..."]`
  - `kernel_test` (`staging` only) → `["sh", "-c", "cd kernel && npm run build && node --test dist/features/agent/agent.test.js dist/server.test.js"]`
- **Filesystem:** Mount the target workspace directory read-only (`:ro`) with a writable `tmpfs` (or copy into a short-lived temp dir so `dist/` / `go-build` cache never dirties the user's git tree or leaves root-owned files).
- **Timeout & output cap:** Hard `60s` timeout (kills & removes container on expiry). Output capped at `16_000` bytes and scrubbed with `redactSecrets()` in `kernel`.
- **Path containment:** Validate `app_name` against `^[a-z0-9][a-z0-9-]{0,30}$` and resolve strictly under `WorkspaceRoot`.

## Scope & Files
- `deployer/cmd/deployer/server.go` & `deployer/cmd/deployer/server_test.go` (`POST /v1/tests/run`)
- `kernel/core/clients/deployer.ts` (`runTests()`)
- `kernel/features/agent/graph.ts` (`run_tests` schema & handler; keep **out** of `READ_ONLY_TOOLS` so re-runs after edits execute fresh)
- `kernel/features/agent/agent.test.ts` (mock `deployer.runTests`, verify secret redaction & `staging`/`app` guards)
- `docs/deployer-and-routing.md`, `docs/chat-agent-sessions.md`, `docs/creating-a-subapp.md`

## Open Questions
1. **Approval tier:** Run `run_tests` directly without Tier 3 approval? *(Recommended: **yes** — `--network=none`, ephemeral, non-root, no secrets, no persistent writes.)*
2. **Dependencies (`node_modules` / Go module cache):** Pre-mount a shared read-only cache volume or run `npm ci` against a cached image? *(Note: with `NetworkMode: "none"`, `npm` / `go` must already have dependencies present in the workspace or a read-only cache volume.)*

## Verification
- **Deployer tests (`make test-deployer`):** Verify unknown `suite` returns `400`, path traversal returns `403`, hardcoded Docker spec enforces `NetworkMode: "none"`, `CapDrop: ["ALL"]`, `User: "10001:10001"`, and container cleanup runs on both success and timeout.
- **Kernel tests (`make test-kernel`):** Verify `run_tests` dispatches to `deployer.runTests`, rejects invalid `app_name` / `suite`, redacts secrets, and stays out of `READ_ONLY_TOOLS`.
- **Live check in `sunday-vm`:** Ask **sunday** to run `run_tests` on an app repo (passing + failing test case) and confirm it sees exact failure output and fixes the bug before proposing `open_pr`.
