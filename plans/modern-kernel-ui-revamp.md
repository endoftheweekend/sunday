# Modern Kernel UI Revamp — Plan

Purpose: Working plan for `feat/modern-kernel-ui` — make the light/dark theme engine actually work, deduplicate shared UI helpers, and modernize the kernel UI shell.

## Status

- Theme toggle shipped to `main` via PR #9 (`bc169bd feat(ui): add dark/light theme toggle across home, chat, and metrics pages`).
- This branch: extracted the duplicated `esc()`/`layout()` helpers and inline theme bootstrap script from `kernel/ui/pages.ts` into shared `kernel/ui/layout.ts` — single source of truth, zero behavior change (`622065e`).

## Next steps on this branch

1. A2 — two-state theme engine: always set `data-theme` to exactly `"light"` or `"dark"` (stored → system → dark default); per-theme `color-scheme`; toggle dispatches `sunday:theme-changed`.
2. A3 — migrate `kernel/ui/metrics.ts` to the shared `layout()` (it still carries its own inline copy); charts re-render on `sunday:theme-changed`.
3. A4 — icon theme toggle (inline SVG sun/moon) with accessible pressed state.
4. Phase B/C — design-token layer in `app.css`, component primitives, per-page redesigns replacing inline `style=` attributes.

On PR approval: delete this file and replace with a `docs/*.md` entry.
