#!/bin/sh
# Nightly: consistent copies of raw.db and app.db (sqlite3 .backup), pushed to Google Drive with rclone.
# RCLONE_REMOTE (default gdrive:djinni-backup) is configured once with `rclone config`.
set -eu
cd /opt/djinni
dir=/var/backups/djinni/$(date +%F)
mkdir -p "$dir"
for db in raw app; do
  sqlite3 "$db.db" ".backup '$dir/$db.db'"
  gzip -f "$dir/$db.db"
done
rclone copy "$dir" "${RCLONE_REMOTE:-gdrive:djinni-backup}/$(basename "$dir")"
# keep 3 days locally
find /var/backups/djinni -mindepth 1 -maxdepth 1 -type d -mtime +3 -exec rm -rf {} +
