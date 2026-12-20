# Operations, Upgrades, Backups & Disk Hygiene
Purpose: Covers host-managed sunday-ctl kernel upgrades, scheduled hot SQLite snapshots, log limits, and image/upload pruning on OCI ARM64.

## Host Control Script (`scripts/sunday-ctl`)
Run manually over SSH on the OCI host (never callable by `kernel` or agents):
- `sunday-ctl upgrade-kernel <git-sha>` — Simple **stop-and-recreate** upgrade:
  1. Pulls merged `main` in `/srv/sunday/repo` and builds `sunday-kernel:<short-sha>`.
  2. Checks for active chat turns (drains gracefully on `SIGTERM`, up to 30s).
  3. Stops old `kernel`, starts new `kernel` against existing `kernel.sqlite` and networks, and probes `/healthz`.
  4. On `/healthz` failure, immediately recreates `kernel` from the previous image tag.
  5. Prunes older `sunday-kernel:*` images, keeping **max 2 images**.
- `sunday-ctl rollback-kernel` — Recreates `kernel` from the prior retained image tag.
- `sunday-ctl reset-auth` — Resets Argon2id password hash or TOTP secret on lockout.
- `sunday-ctl backup-now` — Triggers an immediate hot SQLite snapshot and off-box sync.

## Backups (Scheduled Hot Snapshots)
- Host `systemd` timer (daily or every 6 hours) runs hot online SQLite snapshots (using `node:sqlite` `backup()` or `sqlite3 ... "VACUUM INTO ..."`) across `kernel.sqlite` and every `/srv/sunday/data/apps/*/app.sqlite`.
- Syncs timestamped, encrypted/compressed archives off-box (e.g., OCI Object Storage bucket via host-only credentials) and enforces retention on local `/srv/sunday/data/backups/`.

## Disk & Resource Hygiene (OCI ARM64)
- **Container logs:** Docker JSON-file driver configured on every container with `max-size: 100m`, `max-file: 5` (500 MB hard cap per container).
- **Docker images:** `deployer` and `sunday-ctl` keep **at most 2 images** per service/sub-app and prune dangling build cache on a weekly host timer.
- **Chat uploads:** Scheduled cleanup prunes raw files in `/srv/sunday/data/uploads/` past the configured retention window while keeping extracted summaries in `kernel.sqlite`.
- **Self-built telemetry (`sunday-app-metrics`):** Displays host `/proc` + disk usage, `deployer` per-container CPU/RAM/PIDs, OpenRouter balance (`sentinel`), and per-app LLM spend (`kernel.sqlite`).
