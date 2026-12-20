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
- **Hard caps:** Explicit `recursion_limit` (e.g., 10–12 steps), per-turn wall-clock timeout, and duplicate failing tool-call circuit breaker; hitting the cap parks as `paused_at_cap` with a **Continue (+5 steps)** option.
- **Interrupt safety:** `interrupt()` sits in its own approval node, strictly separated from the side-effect node (`sentinel` push/PR + `deployer` deploy), so resuming after approval never fires side effects twice.
- **Diff-hash binding:** Before executing any Tier 3 action, `kernel/core` recomputes `SHA-256` of the staged diff/manifest and rejects with `409 Conflict` if it differs from `approvals.diff_sha256`.

## SQLite WAL Schema & Tiered Memory (`kernel.sqlite`)
- Tables: `sessions`, `messages`, `messages_fts` (FTS5), `attachments`, `session_artifacts`, `turns`, `turn_events`, `approvals`, `revoked_jtis`, `llm_usage`.
- Tiered prompt assembly: cache-friendly pinned prefix + rolling summary (`summary_text` through `summary_through_seq`) + recent verbatim tail + on-demand `search_history` FTS5 tool.
