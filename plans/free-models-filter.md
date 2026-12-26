# Plan: "Free only" Model Filter Checkbox in `/chat`

## Goal
Add a compact **Free only** checkbox toggle in the `/chat` toolbar so users can instantly filter the OpenRouter model dropdown to `:free` models without typing `:free` in the filter input.

## Scope & Files
- **`kernel/ui/pages.ts`** (no backend changes needed — `GET /api/models` already returns `is_free` on every model).

## Design
1. **Toolbar control:** Add a compact aligned pill `<label>` (`h-9`, Terracotta accent checkbox) right next to the model filter input:
   ```html
   <label class="inline-flex h-9 shrink-0 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-[var(--muted)]">
     <input type="checkbox" class="accent-[var(--accent)]" x-model="freeOnly" @change="saveFreeOnly()">
     <span>Free only</span>
   </label>
   ```
2. **Alpine state & persistence:**
   - Initialize `freeOnly` from `localStorage.getItem("sunday.freeOnly") === "true"`.
   - Persist changes via `saveFreeOnly()`.
3. **Filtering logic (`filteredModels`):**
   - If `this.freeOnly` is true, filter `this.models` to `m.is_free === true` *before* applying `this.modelQuery` and `.slice(0, 60)`.
   - Keep the currently selected `this.model` visible as the top `<option>` so switching the toggle never blanks out the select box mid-session.
4. **Mobile friendliness:** Wraps cleanly inside the existing `flex-wrap` toolbar at `375px` with no horizontal overflow.

## Verification
- Toggle **Free only** on/off with and without text in `Filter models…`; confirm only `[:free]` models appear when checked.
- Reload `/chat` and confirm preference persists from `localStorage`.
- Verify `npm run typecheck && npm run build && node --test dist/server.test.js`.
- Check toolbar alignment on desktop and `375px` mobile width.
