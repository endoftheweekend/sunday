# Plan: Customizable Step Cap Params in `/chat`

## Goal
Let users customize the agent loop step cap parameters directly in `/chat` — including **initial turn step limit**, **Continue (+N steps)** increment, and an **unlimited / no step cap** option (`0`) — instead of using the hardcoded `10` and `5` in `kernel/server.ts:582` and `kernel/ui/pages.ts:788`.

## Scope & Files
- **`kernel/features/agent/graph.ts`** — treat `stepLimit === 0` (or `null`/`undefined`) as no step limit (`for (let step = 1; opts.stepLimit <= 0 || step <= opts.stepLimit; step++)`), keeping `circuit_breaker`, wall-clock abort, and `signal.aborted` active.
- **`kernel/server.ts`** — accept optional `step_limit` on `POST /api/sessions/:id/messages` (non-negative integer where **`0` = no step cap**, default `CHAT_STEP_LIMIT` env or `10`) and `extra_steps` on `POST /api/sessions/:id/continue` (positive integer or `0` = unlimited, default `5`).
- **`kernel/ui/pages.ts`** — add compact aligned controls in the `/chat` toolbar (persisted in `localStorage`):
  - `Steps` input (default `10`, `min="0"`, `placeholder="0 = ∞"`) sent as `step_limit` on `/messages` (shows an `∞` badge or hint when `0`).
  - `Continue` step input (default `5`, `min="0"`, `placeholder="0 = ∞"`) sent as `extra_steps` on `/continue` and reflected in the button label (`Continue (+N steps)` or `Continue (unlimited)` when `0`).
- **`kernel/server.test.ts` & `kernel/features/agent/agent.test.ts`** — verify `step_limit = 0` runs past 10 steps cleanly and still stops on `circuit_breaker` / `AbortSignal`, plus `step_limit` / `extra_steps` parsing.

## Design Details
1. **Unlimited (`0`) safety guardrails:**
   - Setting `Steps` to `0` removes **only** the step-count cap — the **duplicate-error circuit breaker** (2 identical consecutive tool errors), **Stop** button (`AbortController`), approval gates, and OpenRouter balance/rate limits remain **always on**.
   - Consistent with our `Max tokens` convention (`0 = omit / no cap`).
   - Support optional `CHAT_STEP_LIMIT` env override for the server default (`10`; `0` = unlimited).
2. **UI placement & mobile friendliness:**
   - Match the existing `Max` token pill (`h-9 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-xs`) inside the `flex-wrap` toolbar.
   - Persist via `localStorage` keys `sunday.stepLimit` and `sunday.extraSteps`.
   - Can be changed before starting a new chat or between turns; active turn keeps the `step_limit` it started with.
3. **Optional bonus (keep minimal):**
   - Consider grouping `Max`, `Steps`, and `+Steps` into a compact collapsible popover/settings button on narrow mobile screens so the toolbar stays tidy.

## Verification
- Change `Steps` to `3` and send a multi-tool prompt; confirm it pauses with `paused_at_cap` after 3 steps.
- Change `Steps` to `0` and confirm a turn runs past 10 steps without pausing on step count, while still stopping on **Stop** or `circuit_breaker`.
- Change `+Steps` to `2`, confirm button reads `Continue (+2 steps)`, click it, and verify `step_limit = 2` in `turns`.
- Reload `/chat` and confirm both preferences persist from `localStorage`.
- Run `npm run typecheck && npm run build && node --test dist/core/core.test.js dist/features/agent/agent.test.js dist/features/metrics.test.js dist/server.test.js`.
