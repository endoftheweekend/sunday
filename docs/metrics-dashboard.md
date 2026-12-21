# Metrics Dashboard & Time-Series Telemetry
Purpose: Documents the built-in /metrics dashboard, SQLite time-series sampling tables, range-filtered JSON APIs, and Chart.js UI controls.

## Overview
`GET /metrics` provides an interactive dashboard inside the evolvable `kernel/ui/` surface. The Home launcher links to `registry.apps["metrics"].route` if a standalone `sunday-app-metrics` container is deployed, and falls back to `/metrics` otherwise. Both share the same `GET /api/metrics` and `GET /api/metrics/history` endpoints.

## Time-Series Storage (`kernel.sqlite`, migration `id: 2`)
- **`metrics_samples`**: Unix-epoch-ms `ts`, host `load_1m`/`load_5m`/`load_15m`, `mem_used_mb`/`mem_total_mb`, `disk_used_gb`/`disk_total_gb`, and nullable `openrouter_usage_usd`/`openrouter_limit_remaining_usd`.
- **`container_metrics_samples`**: Unix-epoch-ms `ts`, `app_name`, `container_name`, `state`, `cpu_percent`, `memory_mb`, `memory_limit_mb`, and `pids`.
- **Sampling & retention**: `MetricsService.startSampler(30_000)` records one host snapshot plus per-container stats from `deployer` every 30s (cleared on `SIGTERM` shutdown). An hourly prune timer removes rows older than `METRICS_RETENTION_DAYS` (default `30` days).

## HTTP API Contract
Both endpoints require an authenticated session cookie (and pass through `nginx` `auth_request`).

### Range Query Parameters
- **Relative**: `?range=15m|1h|6h|24h|7d|30d` (default `24h` for `/api/metrics`, `1h` for `/api/metrics/history`).
- **Absolute**: `?from=<ISO-8601>&to=<ISO-8601>` (takes precedence over `range`).
- **Validation**: Returns `400 Bad Request` for invalid keys/timestamps, missing pair, `from >= to`, or windows > `30d`.

### `GET /api/metrics`
Returns current `host` stats, live `containers` from `deployer`, cached `openrouter` balance/usage from `sentinel`, range-filtered `llm_usage`, backwards-compatible `llm_usage_24h`, and active `range` metadata.

### `GET /api/metrics/history`
Returns server-bucketed arrays capped at **≤240 points per series** (`chooseBucketSec()` selects `30s`–`21600s` buckets from the window span):
- `bucket_sec`, `collecting_since`, `range`
- `host_series`, `container_series` (keyed by `app_name`), `llm_series`, `openrouter_series`

## Dashboard UX (`kernel/ui/metrics.ts`)
- **Date-time range filter**: Relative preset buttons (`15m`–`30d`) plus collapsible `Custom` `datetime-local` inputs, synced to URL query params via `history.replaceState`.
- **Auto-refresh toggle**: Persisted in `localStorage` (`sunday_metrics_auto`, `sunday_metrics_interval`: `5s`/`15s`/`30s`/`60s`), pauses when the tab is hidden (`visibilitychange`), and auto-disables on fixed absolute ranges.
- **Manual refresh button**: Cancels overlapping requests with `AbortController`, spins while loading, and displays `"Updated Xs ago"` with an exact local + UTC tooltip.
- **KPI cards**: Display absolute values prominently (GiB/GB, load averages, uptime, running/total containers, MB RAM, USD spend/balance, requests, and tokens) alongside percentages.
- **Graphs (Chart.js)**: Host Memory (MB + total ceiling), Host Load Average (`1m`/`5m`/`15m`), Host Disk (GB + total ceiling), Containers (`CPU %` / `RAM MB` toggle), and LLM Usage (`Spend USD` / `Requests` toggle). Theme colors track CSS variables and `prefers-color-scheme`.
- **Tables**: Live container stats with Restart/Stop actions (`/api/apps/:app/{restart,stop}`), per-app LLM spend, and the **Secret Rotation Changelog** synced from `sentinel`'s `GET /v1/secrets/audit` into `secret_audit_events` (migration `id: 3`).
