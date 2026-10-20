#!/bin/sh
# Nightly: consistent copies of raw.db and app.db (sqlite3 .backup), pushed to Google Drive with rclone.
# RCLONE_REMOTE (default gdrive:djinni-backup) is configured once with `rclone config`.
set -eu
cd /opt/djinni
dir=/var/backups/djinni/$(date +%F)
# Before the new copy: keep only the newest earlier day locally (Drive has the rest). A day is ~2.5 GB, the disk is 20 GB,
# and the backup needs ~3.6 GB free while it runs.
ls -1d /var/backups/djinni/*/ 2>/dev/null | grep -v "/$(date +%F)/$" | head -n -1 | xargs -r rm -rf
mkdir -p "$dir"
for db in raw app; do
  sqlite3 "$db.db" ".backup '$dir/$db.db'"
  gzip -f "$dir/$db.db"
done
rclone copy "$dir" "${RCLONE_REMOTE:-gdrive:djinni-backup}/$(basename "$dir")"
