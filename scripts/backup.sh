#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Nightly Postgres backup → gzip → Cloudflare R2 (S3-compatible).
#
# Wire this into cron on the Iran VPS:
#   0 3 * * * /opt/modify/scripts/backup.sh >> /var/log/modify-backup.log 2>&1
#
# Env expected (source these from .env.production before running):
#   POSTGRES_PASSWORD
#   R2_ACCESS_KEY_ID
#   R2_SECRET_ACCESS_KEY
#   R2_ENDPOINT          e.g. https://<accountid>.r2.cloudflarestorage.com
#   R2_BUCKET            e.g. modify-backups
#
# Retention:
#   Local: last 3 dumps in /var/backups/modify (survives R2 outage).
#   R2:    last 14 dumps (older removed by this script on each run).
# ---------------------------------------------------------------------------
set -euo pipefail

STAMP=$(date -u +%Y-%m-%dT%H%M%SZ)
LOCAL_DIR="/var/backups/modify"
LOCAL_FILE="${LOCAL_DIR}/modify-${STAMP}.sql.gz"
REMOTE_KEY="pg/modify-${STAMP}.sql.gz"

mkdir -p "$LOCAL_DIR"

# Source env if a .env.production is next to the compose file.
if [[ -f /opt/modify/.env.production ]]; then
  # shellcheck disable=SC1091
  set -a && source /opt/modify/.env.production && set +a
fi

: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD not set}"
: "${R2_ACCESS_KEY_ID:?R2_ACCESS_KEY_ID not set}"
: "${R2_SECRET_ACCESS_KEY:?R2_SECRET_ACCESS_KEY not set}"
: "${R2_ENDPOINT:?R2_ENDPOINT not set}"
: "${R2_BUCKET:?R2_BUCKET not set}"

echo "[$(date -Iseconds)] Starting backup → ${LOCAL_FILE}"

# pg_dump runs against the container via loopback (postgres is bound to
# 127.0.0.1:5432 in docker-compose.prod.yml).
PGPASSWORD="$POSTGRES_PASSWORD" pg_dump \
  --host=127.0.0.1 --port=5432 \
  --username=modify --dbname=modify \
  --no-owner --no-privileges \
  --format=plain \
  | gzip -9 > "$LOCAL_FILE"

SIZE=$(du -h "$LOCAL_FILE" | cut -f1)
echo "[$(date -Iseconds)] Dump complete (${SIZE})"

# Upload to R2 via aws CLI (works with any S3-compatible endpoint).
AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
aws s3 cp "$LOCAL_FILE" "s3://${R2_BUCKET}/${REMOTE_KEY}" \
  --endpoint-url "$R2_ENDPOINT" \
  --no-progress

echo "[$(date -Iseconds)] Uploaded → s3://${R2_BUCKET}/${REMOTE_KEY}"

# Local retention: keep newest 3.
cd "$LOCAL_DIR"
ls -1t modify-*.sql.gz 2>/dev/null | tail -n +4 | xargs -r rm --

# R2 retention: keep newest 14 in the pg/ prefix.
AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
aws s3api list-objects-v2 \
  --bucket "$R2_BUCKET" \
  --prefix "pg/" \
  --endpoint-url "$R2_ENDPOINT" \
  --query 'reverse(sort_by(Contents, &LastModified))[14:].Key' \
  --output text \
| tr '\t' '\n' \
| while read -r KEY; do
    [[ -z "$KEY" || "$KEY" == "None" ]] && continue
    AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
    AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
    aws s3 rm "s3://${R2_BUCKET}/${KEY}" --endpoint-url "$R2_ENDPOINT"
    echo "[$(date -Iseconds)] Pruned old backup → ${KEY}"
  done

echo "[$(date -Iseconds)] Backup done."
