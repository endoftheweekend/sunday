# Plan: Per-Session Context Usage Meter (Absolute + %) in `/chat`

## Goal
Show how much of the active model's context window the current chat session is using — in **both absolute tokens and percentage** (e.g., `12.4k / 128k · 9.7%`) — updating live after each step and surviving page reloads.

## Existing Data We Already Have (Zero Schema Migration)
- **Model limit:** `GET /api/models` already returns `context_length` for every OpenRouter model (`kernel/features/models.ts:47`).
- **Actual used tokens:** `callModelStreaming()` already parses `usage.prompt_tokens` and `usage.completion_tokens` from OpenRouter (`kernel/features/agent/graph.ts:768-771`).

## Scope & Files
- **`kernel/features/agent/graph.ts`** — after `recordChatUsage(deps.db, opts.model, out.usage)`, emit a `context_usage` event:
  ```ts
  opts.emit("context_usage", {
    prompt_tokens: out.usage.promptTokens,
    completion_tokens: out.usage.completionTokens,
    total_tokens: out.usage.promptTokens + out.usage.completionTokens,
    model: opts.model,
  });
  ```
- **`kernel/server.ts`** — in `GET /chat`, read the latest `turn_events` row with `event_type = 'context_usage'` for the active session and pass `lastContextUsage` into `renderChatPage(...)` bootstrap JSON.
- **`kernel/ui/pages.ts`** —
  - Track `contextUsage` (`{ prompt_tokens, completion_tokens, total_tokens }`) in `sundayChat()` initialized from bootstrap JSON and updated on SSE `context_usage` events.
  - Compute `activeContextLength` from `this.models.find((m) => m.id === this.model)?.context_length || 0`.
  - Compute `contextPercent` (`Math.min(100, (total / limit) * 100)`) — recalculates instantly if the user switches models mid-session!
  - Render a compact subtle meter pill in the composer bottom bar (or toolbar on narrow screens):
    - Displays formatted absolute + `%` (e.g., `12.4k / 128k · 9.7%`), or just `12.4k tok` if `context_length` is unavailable.
    - Tiny progress bar shifting color: muted/accent (`< 70%`) → amber (`70–89%`) → danger (`>= 90%`).
    - Tooltip showing exact `prompt_tokens`, `completion_tokens`, and `context_length`.
- **`kernel/features/agent/agent.test.ts`** — verify `runChatTurn()` emits `context_usage` with exact token counts.

## Edge Cases
- **Before first response of a brand-new session:** Hide the meter (or show `0%` only once `total_tokens > 0`).
- **Provider omits `usage`:** Do not overwrite the last known non-zero reading with `0`.
- **Mobile (`375px`):** Keep compact (`12.4k · 9.7%` on `< sm`, full `12.4k / 128k · 9.7%` on `sm+`) with no composer overflow.

## Verification
- Send a chat prompt and confirm the meter updates with absolute tokens and `%` matching `llm_usage`.
- Switch to a model with a different `context_length` and verify the `%` updates immediately.
- Reload `/chat` and confirm the last known context usage is still displayed.
- Run `npm run typecheck && npm run build && node --test dist/core/core.test.js dist/features/agent/agent.test.js dist/features/metrics.test.js dist/server.test.js`.
