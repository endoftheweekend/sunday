# Plan — Chat List Search + Mobile Sidebar

## Problem
1. **No session-list search.** The chat sidebar lists all sessions but has no way to filter/search them. Users with many sessions must scroll the whole list.
2. **Sidebar inaccessible on mobile.** At `max-width: 760px`, `.chat-layout` collapses to `1fr` and `.sidebar` is `display: none` (see `app.css:302-305`). There is no toggle/drawer, so mobile users cannot switch sessions, fork, archive, or create a new session from the chat page.

## Goals
- Add client-side search/filter over the chat session list in the sidebar.
- Make the sidebar reachable on mobile via a toggle (hamburger) that opens it as an overlay/drawer.
- Keep Alpine wiring (`isBusy` locks, SSE replay, approval flow) unchanged — only markup, classes, and styles move.
- No new dependencies; hand-authored HTML/CSS only.

## Non-goals
- Server-side search endpoint (client-side filter over already-fetched sessions is sufficient).
- Persisting the search query across reloads (optional future enhancement).
- Search across message contents (separate concern; `messages_fts` FTS5 exists for that).

## Files in scope
| File | Change |
|------|--------|
| `kernel/ui/pages.ts` | Add `sessionQuery` Alpine state; add search input + clear button above session list; filter `sidebarItems` by query; empty-state message; add mobile toggle button in topbar; `sidebarOpen` state + class toggle. |
| `kernel/ui/static/app.css` | Style search input; mobile sidebar overlay/drawer styles; toggle button styles; utility additions if needed. |
| `docs/kernel-ui.md` | Update "Chat" page notes to mention search + mobile sidebar behavior. |

## Detailed design

### 1. Search input (sidebar)
- Placed at the top of the sidebar, above the session list, as part of the sidebar header.
- Alpine binding: `x-model="sessionQuery"` on a text input, `x-show`/`x-class` for a clear (×) button when query is non-empty.
- Derived list: filter `opts.sessions` where `title.toLowerCase().includes(sessionQuery)` (client-side, immediate).
- Empty state: when `sessionQuery` is non-empty and no sessions match, render a muted "No matching sessions" line instead of the list.
- "New session" form and fork/archive per-item actions remain outside the filter (always visible) or are scoped to visible items — keep per-item actions tied to the filtered item row.

### 2. Mobile sidebar toggle
- Add a hamburger toggle button in the chat topbar (left side), visible only on mobile (or always visible but styled as icon-only). Label via `aria-label="Toggle sessions"` / `aria-pressed`.
- Alpine state: `sidebarOpen: false`; toggle sets `sidebarOpen = !sidebarOpen`.
- CSS: on `.sidebar-open` (class on `.chat-layout` or a wrapper), `.sidebar` becomes `display: flex` / `position: absolute` / `z-index: 30` covering the left portion over the chat, with a semi-transparent backdrop or simply overlaying. Close on backdrop tap or when a session is selected (optional but good UX).
- Keep existing `max-width: 760px` grid collapse (`grid-template-columns: 1fr`); only change `.sidebar { display: none; }` to be conditional on the open class.

### 3. CSS additions (app.css)
```css
/* Sidebar search */
.sidebar-search { width: 100%; ... }  /* reuse .input / field styling */
.sidebar-clear { ... }                 /* × button */
.sidebar-empty { color: var(--muted); font-size: 0.85rem; padding: 0.5rem; }

/* Mobile drawer */
@media (max-width: 760px) {
  .sidebar { display: none; position: absolute; ... z-index: 30; }
  .sidebar-open .sidebar { display: flex; }
  /* optional backdrop */
}
```

### 4. Alpine state additions (in `init()` / data)
```js
sessionQuery: "",
sidebarOpen: false,
```
No changes to `isBusy`, SSE, or approval flow.

## Acceptance criteria
- [ ] Typing in the sidebar search filters session titles in real time; clearing restores full list.
- [ ] No-match state shows a muted "No matching sessions" message.
- [ ] On mobile (< 760px), a toggle button appears; tapping it reveals the sidebar as an overlay/drawer over the chat.
- [ ] Tapping a session or the backdrop closes the mobile drawer (select at least one close path).
- [ ] Theme toggle, composer, SSE stream, and approval cards behave identically before/after.
- [ ] No new npm dependencies; all styles hand-authored in `kernel/ui/static/app.css`.
- [ ] `docs/kernel-ui.md` updated.

## Risks / open questions
- Whether the mobile drawer should slide in (transform) vs. simply `display: block`. Slide requires `position: absolute` and a fixed width; simpler display toggle is acceptable for v1.
- Whether search should also filter by model — keep to title only for v1.
- Whether "New session" form should be hidden when searching — keep visible always for discoverability.
