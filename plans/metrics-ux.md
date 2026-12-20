# Metrics UX Plan

## Goal
Replace the raw JSON `/api/metrics` fallback with an interactive **Metrics** dashboard featuring an auto-refresh toggle, manual refresh button, absolute numbers, time-series graphs, and relative + absolute date-time range filtering.

## Current State & Gaps
- `kernel/features/metrics.ts` returns only a single point-in-time snapshot (`ts`, `host`, `containers`, `openrouter`, `llm_usage_24h`).
- `llm_usage` query is hardcoded to `datetime('now', '-1 day')` with no range parameters.
- No historical host/container samples are stored in `kernel.sqlite`, so graphs and range filtering require time-series persistence.
- The Home launcher tile in `kernel/ui/pages.ts` falls back to `/api/metrics` (raw JSON) when `sunday-app-metrics` is not registered.

## Placement Decision
Build the dashboard at **`GET /metrics`** inside the evolvable kernel surface (`kernel/ui/` + `kernel/features/`), and keep `GET /api/metrics` and `GET /api/metrics/history` as clean JSON contracts.
- Gives an immediate UI without requiring a separate container or GitHub Org setup.
- Keeps the Home tile rule simple: link to `registry.apps["metrics"].route` when deployed, otherwise `/metrics`.
- Can later be extracted into `sunday-app-metrics` consuming the same two endpoints.

---

## 1. Data Model & Sampling (`kernel/core/db/index.ts`, `kernel/features/metrics.ts`)

Add an additive SQLite migration (migration `id: 2`) — no breaking changes to existing tables:

```sql
CREATE TABLE IF NOT EXISTS metrics_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  load_1m REAL NOT NULL,
  load_5m REAL NOT NULL,
  load_15m REAL NOT NULL,
  mem_used_mb REAL NOT NULL,
  mem_total_mb REAL NOT NULL,
  disk_used_gb REAL NOT NULL,
  disk_total_gb REAL NOT NULL,
  openrouter_usage_usd REAL,
  openrouter_limit_remaining_usd REAL
);
CREATE INDEX IF NOT EXISTS idx_metrics_samples_ts ON metrics_samples(ts);

CREATE TABLE IF NOT EXISTS container_metrics_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  app_name TEXT NOT NULL,
  container_name TEXT NOT NULL,
  state TEXT NOT NULL,
  cpu_percent REAL NOT NULL,
  memory_mb REAL NOT NULL,
  memory_limit_mb REAL NOT NULL,
  pids INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_container_samples_ts ON container_metrics_samples(ts);
CREATE INDEX IF NOT EXISTS idx_container_samples_app_ts ON container_metrics_samples(app_name, ts);
```

- **Unit convention:** `ts` is Unix epoch milliseconds (`INTEGER`) for fast range comparisons and unambiguous UTC bucketing.
- **Background sampler:** `MetricsService.startSampler(intervalMs = 30_000)` records one host snapshot + one row per container from `deployer.stats()`, called with `.unref()` and cleared in `app.close()`.
- **Retention:** hourly prune deletes rows older than `METRICS_RETENTION_DAYS` (default `30` days). At 30s intervals that is ~86k host rows (~6 MB/month) — small enough for OCI ARM64 SQLite WAL.
- **Startup backfill note:** Before the first full day of samples accumulates, charts render whatever points exist with a subtle "collecting history since `<ts>`" hint rather than failing.

---

## 2. API Contract (`kernel/features/metrics.ts`, `kernel/server.ts`)

Both endpoints stay protected by the existing session auth check (and `nginx` `auth_request`).

### Shared Time-Range Query Params
- **Relative mode:** `?range=15m|1h|6h|24h|7d|30d` (default `1h`).
- **Absolute mode:** `?from=<ISO-8601-UTC>&to=<ISO-8601-UTC>` (takes precedence over `range`).
- **Validation:** reject invalid timestamps, `from >= to`, or windows exceeding `30d` with `400 Bad Request`.

### `GET /api/metrics`
Existing fields remain backwards-compatible, plus range-filtered `llm_usage`:
- Accepts optional `?range=` or `?from=&to=` (defaults to `24h` so `llm_usage_24h` stays unchanged).
- Returns:
  - `ts`: current ISO timestamp
  - `range`: `{ mode: "relative" | "absolute", key?, from, to }`
  - `host`: `{ loadavg, memory_used_mb, memory_total_mb, memory_percent, disk_used_gb, disk_total_gb, disk_percent, uptime_sec }`
  - `containers`: current per-container stats from `deployer`
  - `openrouter`: cached key/balance payload from `sentinel`
  - `llm_usage`: per-app aggregate (`requests`, `prompt_tokens`, `completion_tokens`, `cost_usd`) for the selected range
  - `llm_usage_24h`: kept for backwards compatibility
  - `deployer_error`, `openrouter_error`

### `GET /api/metrics/history`
Returns bucketed time-series arrays capped at **~240 points per series** so long windows (`7d`, `30d`) stay fast and compact:
- `bucket_sec`: chosen automatically from window length (`30s` for `15m`/`1h`, `2m` for `6h`, `6m` for `24h`, `45m` for `7d`, `3h` for `30d`).
- `host_series`: `[{ ts, load_1m, load_5m, load_15m, mem_used_mb, mem_total_mb, disk_used_gb, disk_total_gb }]`
- `container_series`: `{ [app_name]: [{ ts, cpu_percent, memory_mb, memory_limit_mb, pids }] }`
- `llm_series`: `[{ ts, requests, prompt_tokens, completion_tokens, cost_usd }]` (grouped from `llm_usage` using the same bucket size)
- `openrouter_series`: `[{ ts, usage_usd, limit_remaining_usd }]` (nullable points skipped cleanly)

Note on `llm_usage.created_at`: currently stored as SQLite `datetime('now')` (`YYYY-MM-DD HH:MM:SS` UTC). Normalize bounds to the same format when querying `llm_usage` so filtering is exact without requiring a destructive table rewrite.

---

## 3. UI & UX Design (`kernel/ui/metrics.ts`, `kernel/ui/static/app.css`)

Keep the existing **server-rendered HTML + Alpine.js + CSS variables** stack (no Vite/Webpack build step). Render charts with **Chart.js** (pinned UMD script via CDN, matching how `marked` and `DOMPurify` are loaded in `/chat`).

### Toolbar (sticky top bar under main nav)
- **Date-time range filter:**
  - Segmented relative preset buttons: `15m`, `1h`, `6h`, `24h`, `7d`, `30d`.
  - **Custom** toggle expanding two `datetime-local` inputs (`From`, `To`) + **Apply** button, converting local time to UTC ISO-8601.
  - Inline validation error if `From >= To` or window > `30d`.
  - Synced to URL query string (`?range=6h` or `?from=...&to=...`) via `history.replaceState` so views are bookmarkable and survive reloads.
- **Auto-refresh toggle:**
  - On/off switch + interval selector (`5s`, `15s`, `30s`, `60s`), persisted in `localStorage`.
  - Pauses automatically when the tab is hidden (`visibilitychange`) and resumes on focus.
  - Auto-disables (with tooltip) when viewing a fixed **absolute** range so historical snapshots do not shift unexpectedly.
- **Manual refresh button:**
  - Always enabled; cancels any in-flight fetch via `AbortController`, spins while fetching, updates both KPIs and charts in parallel (`Promise.all`), and updates a subtle `"Updated 4s ago"` label (hover shows exact local + UTC timestamp).

### Absolute Numbers (KPI Row)
Every card shows the **exact absolute value prominently** and percentage/delta as secondary context:
- **Host Memory:** `1.84 / 12.00 GiB` (`15.3%`)
- **Host Disk:** `18.4 / 100.0 GiB` (`18.4%`)
- **Load Average:** `0.42 / 0.38 / 0.31` (`1m / 5m / 15m`) + uptime
- **Running Containers:** `N running / M total` + total container RAM (`MB`)
- **OpenRouter Balance / Spend:** exact USD remaining & total usage (or graceful `unavailable` state when `openrouter_error` is set)
- **LLM Usage (Selected Range):** total `requests`, `prompt + completion tokens`, and exact `cost USD` (`$0.000000` formatting for micro-spend)

### Graphs (Responsive 2-column grid, 1-column on mobile)
1. **Host Memory (MB):** line/area chart of `mem_used_mb` with dashed `mem_total_mb` ceiling line; tooltip shows exact `MB` and `%`.
2. **Host Load Average:** multi-line chart (`1m`, `5m`, `15m`).
3. **Host Disk Usage (GB):** line/area chart of `disk_used_gb` with `disk_total_gb` ceiling.
4. **Container CPU % & Memory MB:** toggleable metric (`CPU %` / `Memory MB`) multi-series chart colored consistently per `app_name`.
5. **LLM Spend & Requests (Selected Range):** bar chart of `cost_usd` or `requests` per bucket (metric toggle) + token breakdown in tooltip.

Chart UX details:
- Read theme colors from CSS custom properties (`--text`, `--muted`, `--border`, `--accent`) and react to `prefers-color-scheme` changes.
- Dynamic X-axis tick formatting (`HH:mm:ss` for `15m`/`1h`, `HH:mm` for `6h`/`24h`, `MMM d HH:mm` for `7d`/`30d`).
- Explicit empty states ("No container samples in this range yet") and inline error banners when `deployer_error` / `openrouter_error` occurs without blanking working panels.

### Container & LLM Tables (below graphs)
- **Containers table:** app name, state badge, CPU %, exact RAM (`used / limit MB`), PIDs, status, plus quick Restart/Stop buttons reusing existing `/api/apps/:app/{restart,stop}` routes.
- **LLM Spend by App table:** app name, requests, prompt tokens, completion tokens, exact cost USD for the selected range.

---

## 4. Implementation Steps (Atomic Commits)
1. **DB & Sampler (`kernel/core/db/index.ts`, `kernel/features/metrics.ts`)**
   - Add migration `id: 2` (`metrics_samples`, `container_metrics_samples`).
   - Add range parser (`parseMetricsRange`), sampler loop, retention pruning, and `collectHistory(range)`.
2. **HTTP Routes (`kernel/server.ts`)**
   - Wire `?range=` / `?from=` / `?to=` onto `GET /api/metrics`.
   - Add `GET /api/metrics/history`.
   - Add `GET /metrics` route; start/stop sampler cleanly on server lifecycle.
3. **Metrics Dashboard UI (`kernel/ui/metrics.ts`, `kernel/ui/pages.ts`, `kernel/ui/static/app.css`)**
   - Add `renderMetricsPage()` with Alpine controller, Chart.js graphs, range picker, auto-refresh toggle, manual refresh, KPI cards, and tables.
   - Update Home tile fallback in `renderHomePage()` from `/api/metrics` to `/metrics`.
4. **Tests (`kernel/features/metrics.test.ts`, `kernel/server.test.ts`)**
   - Range parser unit tests (relative presets, valid/invalid absolute ranges, `from >= to`, >30d rejection).
   - Sampler + history bucketing tests (verifies bucket count cap, `llm_usage` filtering, retention pruning).
   - Auth gate + HTTP tests for `GET /metrics`, `GET /api/metrics?range=1h`, `GET /api/metrics/history?from=...&to=...`.

---

## 5. Acceptance Criteria
- Unauthenticated `GET /metrics` redirects to `/login`; `GET /api/metrics/history` returns `401`.
- Auto-refresh toggle starts/stops polling cleanly, persists across reloads, pauses on hidden tabs, and pauses automatically in absolute range mode.
- Manual refresh immediately updates KPIs and graphs and handles overlapping clicks cleanly without race conditions.
- KPI cards and chart tooltips display exact absolute numbers (MB/GB, requests, tokens, USD, PIDs) alongside percentages.
- Switching relative presets (`15m`–`30d`) or applying an absolute `from`/`to` range updates URL params, KPI totals, LLM table, and all graphs consistently.
- Queries over a `30d` window return ≤240 bucketed points per series.
- `npm run typecheck`, `npm run build`, and all unit/integration tests pass.
- Verified live inside the `sunday-vm` simulator at `https://localhost:8443/metrics`.

## Open Questions
- Should Chart.js be loaded from CDN (like `htmx`/`alpine`/`marked`) or vendored under `kernel/ui/static/` for offline/LAN use?
- Default auto-refresh state on first visit: **off** (gentler on OCI host) or **on at 15s/30s**?
- Should `/metrics` also allow exporting the selected range as CSV/JSON in a follow-up?
