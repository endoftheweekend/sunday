# Kernel UI & Sub-App Style Guide
Purpose: Documents the mobile-first Tailwind v4 kernel UI architecture, Horizon Sun Terracotta theme, per-message tool disclosures, live status/aurora UX, auto-titled sessions, and sub-app styling conventions.

## Architecture (`kernel/ui/`)
- **Zero-build styling:** Loads **Tailwind CSS v4 Browser CDN** (`@tailwindcss/browser@4`) in `kernel/ui/layout.ts` alongside a slim `kernel/ui/static/app.css` containing only semantic theme tokens, ambient glows, `.prose-sunday` markdown styles, smooth `<details>` disclosure transitions, and `aurora-active` / `shimmer-bar` animations.
- **Brand mark & favicon:** Original **Horizon Sun** SVG (`brandSpark()` in `layout.ts`) using `currentColor` horizon bars so it stays crisp on dark and light themes, also embedded as `<link rel="icon" type="image/svg+xml">`.
- **Shared shell:** `layout()` and sticky translucent `topbar()` in `layout.ts` provide consistent navigation, username chip, theme toggle (`data-theme` + `localStorage` + `sunday:theme-changed` event), and logout across `/login`, `/`, `/chat`, and `/metrics`.

## Palette (Horizon Sun — Terracotta)
- **Dark (default):** `--bg: #0e0f12`, `--surface: #161820`, `--surface-2: #1e212c`, `--text: #eef0f6`, `--muted: #98a2b3`, `--accent: #d97757`, `--amber: #e6b873`, `--violet: #9c82c9`, `--user-bubble: #231f24`.
- **Light (`[data-theme="light"]`):** `--bg: #f7f8fc`, `--surface: #ffffff`, `--surface-2: #f1f3f9`, `--text: #111827`, `--muted: #5b6478`, `--accent: #c25d3d`, `--amber: #b88435`, `--violet: #765ca6`, `--user-bubble: #f6ebe6`.
- **Motion:** All animations (`aurora-active`, `shimmer-bar`, `spark-thinking`, `<details>` disclosure) respect `@media (prefers-reduced-motion: reduce)`.

## Chat UX & Minimal Backend Support (`kernel/ui/pages.ts`, `kernel/server.ts`)
- **Two-person flow:** Drops redundant `"user"` / `"assistant"` labels — user prompts render in right-aligned soft pill bubbles; Sunday replies flow left-aligned beside the Horizon Sun avatar.
- **Per-message tool dropdowns:** `groupMessagesWithTools()` folds `role = 'tool'` rows from `messages` onto each reply (zero DB migration); live turns accumulate `toolEvents` and attach them on `assistant_done` inside a smooth native `<details class="tool-disclosure">` accordion (`interpolate-size` with graceful fallback).
- **Pre-response aurora state:** Pulsating sunrise gradient halo around the floating composer pill and shimmering inline spark bars appear from submit / `turn_started` until the first `assistant_delta`.
- **Live bottom status pill:** Reactive dot + label next to the attach icon (`Idle`, `Sending…`, `Thinking…`, `Running <tool> <target>…`, `Streaming…`, `Awaiting approval`, `Paused (step cap)`, `Stopped`, `Error`). Upload feedback uses a separate transient chip so it never hides agent state.
- **Auto-titled sessions, search & rename:** `deriveSessionTitle()` derives concise titles from the first user prompt (zero extra LLM calls) and backfills existing `"New Session"` rows on `GET /chat`. The sidebar provides real-time client-side title search (`sessionQuery` / `filteredSessions`) with clear button and empty state, and `PATCH /api/sessions/:id` powers inline rename.
- **Floating composer:** Rounded-3xl card with `field-sizing: content` auto-growing textarea, aligned attach button, live status pill, and circular Send/Stop button.

## Mobile-First Checklist (Every Screen)
- **`/login`:** `min-h-[100dvh]`, `px-4`, `h-11` inputs/buttons, `inputmode="numeric"` on TOTP.
- **`/` (Home):** `grid-cols-1 sm:grid-cols-2 lg:grid-cols-3`, wrapped topbar, `>= 40px` touch targets.
- **`/chat`:** `h-[100dvh]` flex shell, slide-over session drawer with backdrop on `< lg`, compact wrapping toolbar, `overflow-x-auto` code/diff blocks, `safe-area-inset-bottom` composer padding.
- **`/metrics`:** Responsive KPI grid (`grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`), horizontally scrollable range presets and data tables, stacked custom date inputs, theme-aware Chart.js charts.
- **Note:** `/admin/secrets` is served by `sentinel` (Frozen Core).

## Sub-App Style Guide (`sunday-app-*`)
- **CSS & zero build:** Prefer Tailwind v4 Browser CDN (`@tailwindcss/browser@4`) or minimal semantic tokens; avoid bloated hand-rolled utility sheets.
- **Theme support:** Support dark and light via `[data-theme="light"]` and `prefers-color-scheme` using the Terracotta palette above.
- **Mobile-first:** `min-h-[100dvh]`, `px-4 sm:px-6`, responsive grids, `>= 40px` touch targets, `overflow-x-auto` tables and code blocks, zero horizontal scroll at `375px`.
- **Controls & hierarchy:** Uniform control heights (`h-9` toolbar, `h-10` primary form inputs/buttons), consistent `rounded-xl`/`rounded-2xl` radii, crisp focus rings, and `prefers-reduced-motion` respected.
- **Subpath rule:** Prefix all links, assets, `fetch()`, and redirects with `url()` / `URL()` (`BASE_PATH`).
