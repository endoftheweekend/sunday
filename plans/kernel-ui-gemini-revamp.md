# Plan: Gemini-Inspired Kernel UI Revamp

## Goals
1. Replace bloated custom layout/utility CSS (`kernel/ui/static/app.css`, 412 lines) with **Tailwind CSS v4 Browser CDN** (`@tailwindcss/browser@4`) plus a slim ~90-line token/typography/animation stylesheet — keeping zero frontend build step.
2. Deliver a cohesive, calm, awe-inspiring **Gemini-inspired** visual design across **Login, Home, Chat, and Metrics** (dark obsidian default + crisp light mode, generous whitespace, floating pill composer, soft subtle accents).
3. Fix every reported UX defect in `/chat`:
   - **No `"assistant"` / `"user"` labels** on messages (it's a 2-person conversation).
   - **Per-message smooth tool-call dropdown** showing every tool call that contributed to that message (both live and historical).
   - **Aligned controls** (consistent button/input/select heights, aligned toolbar & composer).
   - **Live bottom status indicator** reflecting real-time agent state right next to the attachment button.
   - **Auto-titled sessions** replacing `"New Session"` (plus inline rename).
   - **Mobile-friendly responsive UX** (`100dvh`, slide-over session drawer on mobile, `>= 40px` touch targets, responsive grids/toolbars).
   - **Custom `sunday` SVG brand mark** used in the topbar, welcome canvas, and browser tab favicon (`data:image/svg+xml`).
   - **Vivid Gemini-style pulsating aurora effect** while waiting for the first token (animated multi-stop gradient halo around the composer + shimmering inline spark thinking indicator, respecting `prefers-reduced-motion`).

---

## Architecture & Minimal Backend Changes

### 1. CSS Library & Slim Stylesheet (`kernel/ui/layout.ts`, `kernel/ui/static/app.css`)
- Load `@tailwindcss/browser@4` in `layout.ts` (before Alpine/HTMX) with Tailwind `@theme` custom properties mapped to our light/dark CSS variables.
- Trim `app.css` down to:
  - Light/dark color tokens (`--bg`, `--surface`, `--surface-2`, `--border`, `--text`, `--muted`, `--accent`, `--accent-soft`, `--ok`, `--danger`).
  - Subtle ambient radial glow on login/welcome canvas.
  - Markdown `.prose-sunday` styling (headings, lists, code blocks, tables, blockquotes, links).
  - Smooth `<details class="tool-disclosure">` accordion transition (compositor-friendly chevron rotation + height reveal using `interpolate-size` with graceful fallback) and `field-sizing: content` auto-growing composer textarea.
  - Vivid Gemini-inspired `.aurora-active` animated gradient halo (`conic-gradient`/`linear-gradient` blue→violet→cyan→rose) around the composer pill and `.sunday-shimmer` inline thinking bars shown between `turn_started` and first `assistant_delta`.
  - Custom thin scrollbars and `prefers-reduced-motion` guard.

### 2. Per-Message Tool Call Grouping (`kernel/server.ts`, `kernel/ui/pages.ts`)
- **Zero SQLite schema migration:** `messages` already stores `role = 'tool'` rows inline in exact `seq` order with `tool_name` and `content`.
- Update `GET /chat` in `kernel/server.ts` to read all rows from `messages` (`ORDER BY seq ASC`) and fold consecutive `role = 'tool'` rows into a `tools[]` array on the **next `assistant` message** (parsed into `{ name, ok, target, detail }`). Trailing tool rows with no reply yet attach to a pending/status group.
- In `pages.ts`, render each message's `tools[]` inside a smooth native `<details>` dropdown right above the reply text:
  - Compact summary chip: spinning dot while active, count + pass/fail tint (e.g. `4 tool calls · 3 ✓ · 1 ✗`) and rotating chevron.
  - Expanded body: clean aligned rows with status icon, tool name, target filename/branch, and concise error detail (click to inspect output preview if needed).
- During live turns, `liveToolEvents` feed into the streaming dropdown and move cleanly onto the assistant message when `assistant_done` arrives (no flash or loss).

### 3. Auto-Titled Sessions & Rename (`kernel/server.ts`, `kernel/ui/pages.ts`)
- Helper `deriveSessionTitle(text: string): string` — strips leading whitespace/newlines/markdown markers and truncates at a word boundary to ~48 chars.
- On `POST /api/sessions/:id/messages`: if the session's current title is `"New Session"`, update `sessions.title` immediately in SQLite and return `title` in the `202` JSON so the sidebar updates live without reloading.
- Add `PATCH /api/sessions/:id` (`{ title }`) for inline rename (double-click or pencil icon on hover).
- One-time helper on `GET /chat` to auto-title any existing `"New Session"` rows that already have a first `user` message (zero extra LLM calls!).

### 4. Real-Time Bottom Status Indicator (`kernel/ui/pages.ts`)
- Replace the stale plain `statusText` with a reactive pill + colored status dot next to the file-attach icon:
  - `Idle` (muted dot)
  - `Sending…` (pulsing accent dot)
  - `Thinking…` (pulsing accent dot — set right after `turn_started` or `tool_result`)
  - `Running <tool> <target>…` (pulsing accent dot — set on `tool_call`)
  - `Streaming…` (pulsing accent dot — set on `assistant_delta`)
  - `Awaiting approval` (amber dot — set on `approval_required`)
  - `Paused (step cap)` (amber dot — set on `turn_finished` with `paused_at_cap`)
  - `Stopped` (muted dot — set on `turn_stopped`)
  - `Error` (danger dot — set on `turn_error`)
  - Upload state (`Uploading…` / `Attached <name>`) shown briefly as a separate chip so it never overwrites the live agent state.

### 5. Page-by-Page Redesign
- **Shared Topbar & Favicon (`layout.ts`):** Clean translucent sticky header (`h-14`), custom `sunday` SVG logo (geometric sunrise spark in blue→violet→cyan gradient) used in both the topbar and `<link rel="icon" type="image/svg+xml">`, breadcrumb/nav pills, mobile sidebar menu button on `/chat`, theme toggle SVG, username chip, and Logout button — all vertically centered and aligned.
- **Login (`/login`):** Centered elevated card over soft ambient gradient backdrop, crisp stacked inputs (`h-10`), full-width primary submit button.
- **Home (`/`):** Clean welcome header with primary **New Chat** button, spacious card grid with app icon monogram, live status dot badge, pinned SHA chip, and aligned `Open / Restart / Stop` footer buttons.
- **Chat (`/chat`):**
  - Left collapsible sidebar (`w-68` on desktop, slide-over drawer with backdrop on `< lg` mobile screens) with pill **New Chat** CTA, clean session items showing auto-derived titles and hover-only `Fork / Rename / Archive` icon buttons.
  - Full-viewport `h-[100dvh]` flex shell so mobile keyboards / browser chrome never clip the composer; `>= 40px` touch targets on mobile.
  - Compact aligned toolbar (`h-9` uniform height for model filter input, model select, `Max tokens` input, Stop & Continue pills; wraps cleanly on small screens).
  - Generous centered reading column (`max-w-3xl mx-auto`):
    - **Welcome empty state** (when a session has no messages): subtle Gemini-inspired gradient greeting with the `sunday` spark icon + 3–4 clickable starter prompt chips.
    - **User messages:** soft right-aligned rounded pill bubble (`max-w-[85%] sm:max-w-[82%]`), **no `"user"` label**.
    - **Sunday replies:** full-width clean editorial flow with subtle `sunday` spark avatar on the left (no `"assistant"` text header!), smooth tool-call dropdown above content, refined markdown prose.
    - **Pre-response thinking state:** vivid pulsating gradient halo around the composer + shimmering inline spark bars until the first `assistant_delta` arrives.
    - **Approval cards:** elevated border-accented card with clear diff preview, SHA-256 chip, and aligned Approve/Reject buttons.
  - **Floating bottom composer:** rounded-2xl elevated pill card (`max-w-3xl mx-auto`) with auto-growing textarea, aligned bottom control bar: attach-file icon button + live status pill on the left, model/token hint + circular Send/Stop button on the right.
- **Metrics (`/metrics`):** Re-styled using the same Tailwind tokens, responsive KPI grid (`grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`), horizontally scrollable segmented presets on mobile, aligned toolbar (`h-9` Auto toggle, interval select, Refresh button), horizontally scrollable tables (`overflow-x-auto`), and theme-aware Chart.js styling.

## Mobile-First Checklist (Every Screen)
- **`/login`:** Centered card with `mx-4` safe horizontal margin, `min-h-[100dvh]`, `>= 44px` input/button heights, `inputmode="numeric"` on TOTP.
- **`/` (Home):** Single-column stacked app cards on `< sm` (`grid-cols-1 sm:grid-cols-2 lg:grid-cols-3`), wrapped topbar without horizontal overflow, `>= 40px` touch targets.
- **`/chat`:** `h-[100dvh]` flex shell, slide-over session drawer with backdrop on `< lg` screens, compact wrapping toolbar (`min-w-0`), full-width readable prose, `overflow-x-auto` code blocks and approval diffs, floating composer safe on mobile keyboards (`pb-[env(safe-area-inset-bottom)]`), no horizontal scroll at `375px` width.
- **`/metrics`:** Single-column KPI cards & charts on `< sm`, horizontally scrollable range preset bar and data tables, stacked custom date-time picker inputs, full-width responsive chart containers.
- **Note:** `/admin/secrets` is served by `sentinel` (Frozen Core — outside this kernel UI PR).

## Sub-App Style Guide (`sunday-app-*`)
Sub-apps own their UI independently, but should feel cohesive with `sunday` by following these lightweight conventions:
- **CSS & Zero Build:** Prefer Tailwind v4 Browser CDN (`@tailwindcss/browser@4`) or minimal semantic tokens; avoid bloated hand-rolled utility sheets.
- **Theme Support:** Support both dark (`#0e0f12` bg, `#161820` surface, `#262936` border, `#eef0f6` text, `#9aa3b5` muted) and light (`#f7f8fc` bg, `#ffffff` surface, `#e2e6f0` border, `#111827` text, `#5b6478` muted) via `[data-theme="light"]` and `prefers-color-scheme`.
- **Brand & Accent:** Primary accent `#f97316` (dark) / `#ea580c` (light); sunrise amber→orange→violet gradient (`#fbbf24 → #f97316 → #a855f7`) reserved for the Horizon Sun brand mark, hero accents, or active thinking states.
- **Mobile-First:** `min-h-[100dvh]`, `px-4 sm:px-6`, responsive grids (`grid-cols-1 sm:grid-cols-2 lg:grid-cols-3`), `>= 40px` touch targets, `overflow-x-auto` tables and code blocks, zero horizontal scroll at `375px`.
- **Controls & Hierarchy:** Uniform control heights (`h-9` toolbar, `h-10` primary form inputs/buttons), consistent `rounded-lg`/`rounded-xl` radii, crisp focus rings, and `prefers-reduced-motion: reduce` respected on all animations.
- **Subpath Rule:** Always prefix links, assets, `fetch()`, and redirects with `url()` / `URL()` (`BASE_PATH`).

---

## Atomic Implementation Steps
1. Add Tailwind v4 Browser CDN in `kernel/ui/layout.ts` and replace bloated `kernel/ui/static/app.css` with slim tokens, prose rules, and smooth `<details>` disclosure CSS.
2. Backend support in `kernel/server.ts`: per-message tool grouping in `GET /chat`, `deriveSessionTitle()` on first message + existing `"New Session"` backfill, and `PATCH /api/sessions/:id` rename route.
3. Redesign `renderLoginPage`, `renderHomePage`, and `renderChatPage` in `kernel/ui/pages.ts` (no role labels, smooth per-message tool dropdowns, aligned toolbar & floating pill composer, real-time bottom status indicator, empty welcome state, session rename).
4. Re-style `kernel/ui/metrics.ts` to match the shared tokens and alignment.
5. Verify locally on dev PC (`npm run typecheck`, `npm run build`, all 12+ kernel tests including new unit tests for `deriveSessionTitle`, tool grouping, and `PATCH /api/sessions/:id`), deploy to `sunday-vm`, and inspect all 4 pages (`/login`, `/`, `/chat`, `/metrics`) in dark and light modes.
6. Replace `plans/kernel-ui-gemini-revamp.md` with updated `docs/kernel-ui.md` once approved.
