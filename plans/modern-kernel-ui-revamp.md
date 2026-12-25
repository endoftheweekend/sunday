# Modern Kernel UI Revamp — Plan

Purpose: Working plan for `feat/modern-kernel-ui` — make the light/dark theme engine actually work, deduplicate shared UI helpers, and modernize the kernel UI shell.

## Status

- Theme toggle shipped to `main` via PR #9 (`bc169bd feat(ui): add dark/light theme toggle across home, chat, and metrics pages`).
- This branch: extracted the duplicated `esc()`/`layout()` helpers and inline theme bootstrap script from `kernel/ui/pages.ts` into shared `kernel/ui/layout.ts` — single source of truth, zero behavior change (`622065e`).
- A2 — two-state theme engine with per-theme `color-scheme` and live system-preference fallback (`c60719d`, `f697a39`).
- A3 — metrics page on shared `layout()`; charts re-render on `sunday:theme-changed` (`2217b61`).
- A4 — icon theme toggle (inline SVG sun/moon) with accessible pressed state (`c7f9b43`).
- Phase B (utilities) — minimal utility layer in `app.css` (`flex`, `items-center`, `justify-between`, `gap-1..4`, `w-full`, `m-0`, `mt-0..3`, `truncate`, `pre-wrap`), `.chat-toolbar` input/label sizing rules, `.spin` owns its `inline-block`; all inline style attributes removed from `kernel/ui` markup (one 0.35rem table-action gap normalized to the 0.25rem scale).

## Next steps on this branch

1. Phase B/C — finish design-token and component-primitive polish in `app.css`, then per-page visual redesigns (utility migration done).

On PR approval: delete this file and replace with a `docs/*.md` entry.
