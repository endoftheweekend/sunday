# Kernel UI & Sub-App Style Guide
Purpose: Complete UI/UX reference and drop-in design system (Horizon Sun — Terracotta theme, Tailwind v4 CDN, dark/light tokens, components, motion, mobile-first layout, and subpath rules) for both the kernel and `sunday-app-*` sub-apps.

## 1. Zero-Build Stack
- **Styling:** Tailwind CSS v4 Browser CDN (`https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4`) plus a slim `app.css` containing only semantic CSS variables, ambient glows, `.prose-sunday` markdown rules, smooth `<details>` transitions, and keyframe animations. **Do not** introduce Vite/Webpack/PostCSS build steps or bloated hand-rolled utility sheets.
- **Interactivity:** Server-rendered HTML with **HTMX** (`https://unpkg.com/htmx.org@2.0.4`) and **Alpine.js** (`https://unpkg.com/alpinejs@3.14.8/dist/cdn.min.js`) loaded with `defer`.
- **Kernel shell:** Shared `layout()`, `topbar()`, `themeToggle()`, and `brandSpark()` live in `kernel/ui/layout.ts`; tokens and animations live in `kernel/ui/static/app.css`.
- **System font stack:** `ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`; mono stack: `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`.

## 2. Design Tokens (Horizon Sun — Terracotta)
Copy these tokens verbatim into any sub-app's `app.css` so dark and light modes match the kernel pixel-for-pixel:

```css
:root {
  color-scheme: dark;
  --bg: #0e0f12;
  --bg-translucent: rgba(14, 15, 18, 0.82);
  --surface: #161820;
  --surface-2: #1e212c;
  --surface-hover: #252936;
  --border: rgba(255, 255, 255, 0.09);
  --border-strong: rgba(255, 255, 255, 0.16);
  --text: #eef0f6;
  --muted: #98a2b3;
  --accent: #d97757;
  --accent-hover: #e49176;
  --accent-soft: rgba(217, 119, 87, 0.16);
  --amber: #e6b873;
  --violet: #9c82c9;
  --cyan: #c97a8b;
  --ok: #3fb950;
  --ok-soft: rgba(63, 185, 80, 0.14);
  --warn: #f59e0b;
  --warn-soft: rgba(245, 158, 11, 0.14);
  --danger: #f87171;
  --danger-soft: rgba(248, 113, 113, 0.14);
  --user-bubble: #231f24;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

[data-theme="light"] {
  color-scheme: light;
  --bg: #f7f8fc;
  --bg-translucent: rgba(247, 248, 252, 0.84);
  --surface: #ffffff;
  --surface-2: #f1f3f9;
  --surface-hover: #e8ecf5;
  --border: rgba(15, 23, 42, 0.09);
  --border-strong: rgba(15, 23, 42, 0.16);
  --text: #111827;
  --muted: #5b6478;
  --accent: #c25d3d;
  --accent-hover: #a84d31;
  --accent-soft: rgba(194, 93, 61, 0.12);
  --amber: #b88435;
  --violet: #765ca6;
  --cyan: #a85a6b;
  --ok: #15803d;
  --ok-soft: rgba(21, 128, 61, 0.1);
  --warn: #b45309;
  --warn-soft: rgba(180, 83, 9, 0.1);
  --danger: #dc2626;
  --danger-soft: rgba(220, 38, 38, 0.1);
  --user-bubble: #f6ebe6;
}

[x-cloak] { display: none !important; }
```

- **Semantic rule:** Use Tailwind classes referencing CSS vars (`bg-[var(--surface)]`, `border-[var(--border)]`, `text-[var(--muted)]`, `bg-[var(--accent)]`) instead of hardcoded hex colors so every component adapts to dark/light automatically.
- **Ambient glow & gradient text:** Subtle 3-point radial sunrise glow (`.ambient-bg`: amber `18% 8%`, violet `84% 12%`, terracotta `52% 90%` at `6%–9%` opacity) and `.gradient-text` (`linear-gradient(120deg, var(--amber), var(--accent) 52%, var(--violet))`).
- **Scrollbars:** Thin `8px` subtle scrollbars colored with `var(--border-strong)` on transparent track.

## 3. Brand Mark & Favicon (Horizon Sun)
- **Logo SVG (`brandSpark()`):** Half-sun arc filled with the sunrise gradient (`#e6b873` → `#d97757` → `#9c82c9`) above two `currentColor` horizon bars (`fill-opacity: 0.9` and `0.45`) so it stays crisp on both dark and light backgrounds.
- **Favicon:** Same mark encoded as a `data:image/svg+xml` URI on `#0e0f12` rounded square (`rx="9"`). Sub-apps can reuse it directly or pair it with a small accent badge.

## 4. Theme Toggle Contract
To avoid flash-of-wrong-theme (FOWT) and keep tabs/charts synchronized:
1. Run a tiny inline `<script>` in `<head>` **before** loading CSS that resolves `localStorage.getItem("theme")` (`"light"` | `"dark"`), falling back to `window.matchMedia("(prefers-color-scheme: light)")`, and sets `document.documentElement.setAttribute("data-theme", theme)`.
2. Any button with `[data-theme-toggle]` toggles between `dark` and `light`, persists to `localStorage`, updates `aria-pressed` / `aria-label`, and dispatches `new CustomEvent("sunday:theme-changed", { detail: { theme } })`.
3. Canvas/chart libraries (e.g., Chart.js) listen for `sunday:theme-changed` to re-read CSS variables and redraw.
4. Keep the sun/moon icon swap CSS-driven via `[data-theme="light"]` so JS never manipulates SVG nodes.

## 5. Layout, Surfaces & Control Standards
- **Sticky translucent topbar:** `h-14`, `sticky top-0 z-30`, `border-b border-[var(--border)]`, `bg-[var(--bg-translucent)] backdrop-blur-md`, `px-3 sm:px-5`. Brand link left, section breadcrumb (`hidden sm:inline`), compact pills/theme toggle/actions right.
- **Control heights (align sibling controls consistently):**
  - Toolbar / compact pills / icon buttons: **`h-9`** (`36px`)
  - Primary inputs / selects / form buttons: **`h-10`–`h-11`** (`40px–44px`, touch-friendly)
- **Border radii:**
  - Inline badges / `<code>`: `rounded-md`
  - Inputs, buttons, code/diff `<pre>`: `rounded-xl`
  - Cards, panels, modals: `rounded-2xl`
  - Floating composer / shell: `rounded-3xl`
  - Icon toggles, avatars, status pills, filter chips: `rounded-full`
- **Focus & states:** Every interactive element uses `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]` and `transition`. Disable buttons cleanly with `disabled:opacity-50`.
- **Two-state destructive actions:** For delete buttons, prefer inline two-step confirmation ("Delete" → "Confirm?") over blocking browser `confirm()` dialogs.

## 6. Motion, Disclosures & Status Feedback
- **Reduced motion (mandatory):** Wrap/override all animations under `@media (prefers-reduced-motion: reduce)`.
- **Smooth native accordion (`.tool-disclosure`):** Use native `<details>` + `<summary>` (hiding default marker, rotating `.tool-chevron` 90° on `[open]`) enhanced with `@supports (interpolate-size: allow-keywords)` so it animates smoothly without JS height measurement.
- **Pre-response aurora halo (`.composer-shell.aurora-active::before`):** Blurred animated gradient ring (`#e6b873`, `#d97757`, `#c97a8b`, `#9c82c9`) around the active composer while waiting for first token, paired with `.shimmer-bar` skeleton lines and `.spark-thinking` gentle pulse.
- **Live status pill:** Small dot + concise label inside the composer/toolbar (`Idle`, `Sending…`, `Thinking…`, `Running <tool> <target>…`, `Streaming…`, `Awaiting approval`, `Paused (step cap)`, `Stopped`, `Error`). Keep transient notices (e.g., upload toast) in a separate chip so they never overwrite live state.

## 7. Kernel Screen Patterns (`/login`, `/`, `/chat`, `/metrics`)
- **`/login`:** Centered single card on `min-h-[100dvh] ambient-bg`, `px-4`, `h-11` inputs/buttons, `inputmode="numeric"` for TOTP.
- **`/` (Home launcher):** `grid-cols-1 sm:grid-cols-2 lg:grid-cols-3`, `rounded-2xl` app cards with status dot (`--ok` / `--warn` / `--danger`), title, route, commit SHA, new-tab launch link (`target="_blank" rel="noopener noreferrer"`), and Stop/Restart controls.
- **`/chat`:**
  - `h-[100dvh] overflow-hidden` flex shell; slide-over session sidebar is **full-width on mobile (`w-full sm:w-72`)** with backdrop on `< lg`.
  - Real-time client-side title search (`sessionQuery` / `filteredSessions`) with clear button and empty state; auto-titled via `deriveSessionTitle()` + inline rename via `PATCH /api/sessions/:id`.
  - **Two-person flow:** No redundant `"user"` / `"assistant"` labels — user prompts in right-aligned `bg-[var(--user-bubble)]` rounded bubbles; replies left-aligned beside the Horizon Sun avatar.
  - **Per-message tool dropdowns:** `groupMessagesWithTools()` folds `role = 'tool'` rows onto each reply inside `<details class="tool-disclosure">`.
  - **Floating composer:** `rounded-3xl`, `field-sizing: content` auto-growing textarea (`min-height: 2.5rem; max-height: 11rem`), aligned attach icon, live status pill, circular Send/Stop button, and `pb-[max(0.75rem,env(safe-area-inset-bottom))]`.
  - **Unified concurrency lock:** `isBusy` disables Send, Continue, Approve, and Reject while any turn or approval executes.
- **`/metrics`:** `grid-cols-1 sm:grid-cols-2 lg:grid-cols-4` KPI grid, horizontally scrollable range presets and data tables, stacked custom date inputs on mobile, theme-aware Chart.js charts.
- **Note:** `/admin/secrets` is served by `sentinel` (Frozen Core, zero-JS write-only UI).

## 8. Mobile-First Checklist (Every Kernel & Sub-App Screen)
- Use `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">` and `min-h-[100dvh]` (not `100vh`).
- Horizontal padding: `px-4 sm:px-6` (or `px-3 sm:px-5` in topbars).
- Touch targets: `>= 40px` for primary actions and mobile controls.
- Zero horizontal page overflow at **`375px`** width — wrap tables, code blocks, and `<pre>` diffs in `overflow-x-auto`.
- Responsive grids (`grid-cols-1 sm:grid-cols-2 lg:grid-cols-3` or `4`) and wrapping toolbars (`flex-wrap`).
- Respect `env(safe-area-inset-bottom)` on fixed/bottom composers and footers.

## 9. Sub-App (`sunday-app-*`) Implementation Checklist
When building a new sibling sub-app:
1. **Use the zero-build stack:** Tailwind v4 CDN + minimal `app.css` with the exact Section 2 tokens + Horizon Sun favicon.
2. **Dark/light parity:** Copy the inline `<head>` theme script and `[data-theme-toggle]` button from Section 4 so sub-apps match the user's chosen theme (`localStorage("theme")`).
3. **Subpath contract (`BASE_PATH`):** Nginx strips `/apps/<name>` before proxying to `:8080`. Wrap **every** app-relative `href`, `src`, `hx-*`, `fetch()`, and redirect `Location` with `url("/...")` (TS) or `URL(basePath, "/...")` (Go). Keep `BASE_PATH=""` for standalone local dev.
4. **Markdown & XSS safety:** If rendering Markdown (like notes/docs), render client-side with `marked` + `DOMPurify` and style with `.prose-sunday` rules (`overflow-wrap: anywhere`, scrollable `<pre>` and `<table>`). Escape all untrusted text in SSR HTML.
5. **Layout & controls:** Sticky translucent `h-14` topbar with a subtle app title/status chip, `h-9` toolbar controls, `h-10` form controls, `rounded-xl`/`rounded-2xl` cards, `--accent` focus rings, and `[x-cloak]` on Alpine roots.
6. **Verify before PR:** Test both dark and light themes at desktop width and `375px` mobile width, with both `BASE_PATH=""` and `BASE_PATH=/apps/<name>`.
