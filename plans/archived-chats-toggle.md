# Plan: Archived Chats Toggle & Unarchive in `/chat`

## Goal
Let users view, search, open, and unarchive archived chat sessions directly from the `/chat` sidebar via a compact **Archived** toggle pill.

## Scope & Files
- `kernel/server.ts` (`GET /chat`, `POST /api/sessions/:id/unarchive` or `PATCH /api/sessions/:id`)
- `kernel/ui/pages.ts` (sidebar toggle pill, filtered session list, archived badge, unarchive button)
- `kernel/server.test.ts` (verify archive/unarchive & sidebar rendering)

## Design
1. **Backend (`kernel/server.ts`):**
   - In `GET /chat`, either:
     - pass `archivedSessions` alongside `sessions` (zero extra fetch, instant toggle, works seamlessly with existing client-side `sessionQuery`), **or**
     - support `GET /api/sessions?archived=1` for lazy loading if session counts grow large.
     *(Recommended initially: pass both `sessions` (`archived = 0`) and `archivedSessions` (`archived = 1`) in boot state so client-side search works identically with zero extra latency.)*
   - Add `POST /api/sessions/:id/unarchive` (mirrors existing `POST /api/sessions/:id/archive`): sets `archived = 0, updated_at = datetime('now')` and redirects/returns JSON.
2. **UI (`kernel/ui/pages.ts`):**
   - Add a compact toggle pill/checkbox right under **Search chats…** in the sidebar: `Show archived (<count>)`, persisted in `localStorage("sunday.showArchived")`.
   - When enabled, `filteredSessions` searches across `showArchived ? archivedSessions : sessions` (or combined with a subtle `Archived` badge on archived rows).
   - Replace the Archive button with an **Unarchive** button on rows where `s.archived === 1`.
   - Show an appropriate empty state when there are no archived chats (`No archived sessions`).
3. **Mobile friendliness:** Keep controls compact (`h-9`), full-width mobile drawer intact, zero overflow at `375px`.

## Verification
- Archive a chat in `/chat` → disappears from active list.
- Toggle **Show archived** on → archived chat appears, searchable by title in **Search chats…**, opens cleanly when clicked.
- Click **Unarchive** → returns to active list immediately.
- Verify `make test-kernel` passes.
