#!/usr/bin/env bash
set -euo pipefail

SUNDAY_ROOT="${SUNDAY_ROOT:-/srv/sunday}"
DATA_DIR="${DATA_DIR:-$SUNDAY_ROOT/data}"
BACKUP_ROOT="${BACKUP_ROOT:-$DATA_DIR/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
OFFBOX_SYNC_CMD="${OFFBOX_SYNC_CMD:-}"

ts=$(date -u +"%Y%m%dT%H%M%SZ")
stage_dir="$BACKUP_ROOT/$ts"
mkdir -p "$stage_dir"

snapshot_db() {
  local src="$1"
  local name="$2"
  local dest="$stage_dir/${name}.sqlite"
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "$src" "VACUUM INTO '${dest}';"
  else
    SRC="$src" DEST="$dest" node --input-type=module -e '
      import { DatabaseSync } from "node:sqlite";
      const db = new DatabaseSync(process.env.SRC, { readOnly: true });
      db.exec(`VACUUM INTO ${JSON.stringify(process.env.DEST)}`);
      db.close();
    '
  fi
}

if [ -f "$DATA_DIR/db/kernel.sqlite" ]; then
  snapshot_db "$DATA_DIR/db/kernel.sqlite" "kernel"
elif [ -f "$DATA_DIR/kernel.sqlite" ]; then
  snapshot_db "$DATA_DIR/kernel.sqlite" "kernel"
fi

if [ -d "$DATA_DIR/apps" ]; then
  for app_db in "$DATA_DIR"/apps/*/app.sqlite; do
    [ -f "$app_db" ] || continue
    app_name=$(basename "$(dirname "$app_db")")
    snapshot_db "$app_db" "app-${app_name}"
  done
fi

archive="$BACKUP_ROOT/sunday-backup-${ts}.tar.gz"
tar -C "$stage_dir" -czf "$archive" .
rm -rf "$stage_dir"

if [ -n "$OFFBOX_SYNC_CMD" ]; then
  eval "$OFFBOX_SYNC_CMD \"$archive\""
fi

find "$BACKUP_ROOT" -maxdepth 1 -name 'sunday-backup-*.tar.gz' -mtime "+$RETENTION_DAYS" -delete
echo "backup complete: $archive"
