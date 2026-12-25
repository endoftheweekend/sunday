# Kernel UI

Purpose: Documents the kernel UI stack — server-rendered HTML + HTMX/Alpine (no build pipeline), the two-state light/dark theme engine, the shared layout module, and the CSS token/utility layer in `kernel/ui/`.

## Stack & Constraints
- Server-rendered HTML from `kernel/ui/` TypeScript string builders; HTMX 2.0.4 + Alpine.js 3.14.8 via pinned CDN; single hand-authored stylesheet at `kernel/ui/static/app.css` served as `/static/app.css`.
- No build pipeline, no new dependencies (agent-writable surface is `kernel/ui/**` and `kernel/features/**` only — see `docs/chat-agent-sessions.md`).

## Theme Engine (shipped via PR #9 + `feat/modern-kernel-ui`)
- `data-theme` on `<html>` is always exactly `"light"` or `"dark"` — never removed. Resolution order: stored `localStorage.theme` → system `prefers-color-scheme` → `dark` default.
- Bootstrap script lives once in `kernel/ui/layout.ts` `layout()` (render-blocking, no flash); the duplicated copies in `pages.ts`/`metrics.ts` and the `prefers-color-scheme` CSS fallback block were removed.
- Per-theme `color-scheme: dark` / `color-scheme: light` so native controls (selects, scrollbars, file inputs) follow the manual toggle.
- Cross-tab sync via the `storage` event; system scheme changes are followed only while no stored preference exists.
- Toggles dispatch `sunday:theme-changed` (CustomEvent, `detail.theme`); the metrics dashboard subscribes so Chart.js colors re-render on manual toggles (system listener kept as fallback).
- Toggle is an icon button (inline SVG sun/moon) with `aria-pressed` and a dynamic `aria-label`; button state syncs across all `[data-theme-toggle]` instances.

## Shared Layout Module (`kernel/ui/layout.ts`)
- Exports `esc()` (HTML escaping), `themeToggle()`, and `layout(title, body, {headExtra})`.
- All four pages (login, home, chat, metrics) render through the single `layout()`; `metrics.ts` no longer builds its own `<head>`/theme script.

## CSS Token Layer (`kernel/ui/static/app.css`)
- Dark palette on `:root`; light palette only under `[data-theme="light"]`. Tokens: `--bg, --panel, --panel-hover, --border, --border-hover, --text, --muted, --accent, --accent-hover, --danger, --danger-hover, --ok, --ok-hover`.
- Shape/elevation/motion: `--radius` (10px), `--radius-sm` (6px), `--shadow`, `--shadow-sm`, `--transition`, `--focus-ring`, `--font-mono`.
- Component classes: `.btn` (+`-primary`/`-danger`/`-sm`, disabled states), `.tile`, `.badge`, `.approval-card` (elevated via `--shadow`), `.error-banner` (tinted via `color-mix` with graceful fallback), `.chat-toolbar`.
- Minimal utility layer replaces all inline `style=` attributes in markup: `.flex`, `.items-center`, `.justify-between`, `.gap-1..4`, `.w-full`, `.m-0`, `.mt-0..3`, `.truncate` (with `min-width: 0`), `.pre-wrap`.
- Accessibility & polish: `a:focus-visible` rings, `:focus-visible` on buttons, `prefers-reduced-motion` guards, `::selection`, global `h1` scale, `code` chip styling with `pre code` reset, sticky topbar, styled `::file-selector-button`, table row hover.

## Page Notes
- **Metrics:** charts read colors from CSS variables at render time; KPI/table styling shares tokens with the rest of the shell.
- **Chat:** toolbar/sidebar/composer use the utility layer; Alpine wiring (`isBusy` locks, SSE replay, approval flow) is unchanged by design — only markup, classes, and styles moved.

## History
- PR #9 (`bc169bd`): initial dark/light toggle.
- `feat/modern-kernel-ui`: `622065e` shared layout extraction · `c60719d` two-state theme engine · `f697a39` system-preference following · `2217b61` metrics on shared layout + chart re-render · `c7f9b43` icon toggle · `548f14a` inline-style removal/utility layer · `5171d69` token polish pass.
