#!/usr/bin/env bash
# Sao lưu Postgres của bot mỗi ngày, mã hoá bằng khoá ENCRYPTION_KEY trong .env, giữ 30 ngày.
# Cron trên VPS: 30 3 * * * /home/<user>/bot-cs/deploy/backup.sh >> /home/<user>/bot-cs/data/backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/.."
OUT_DIR="data/backups"
mkdir -p "$OUT_DIR"
STAMP="$(date +%Y%m%d-%H%M)"
PASS="$(grep '^ENCRYPTION_KEY=' .env | cut -d= -f2-)"
[ -n "$PASS" ] || { echo "Thiếu ENCRYPTION_KEY trong .env"; exit 1; }

docker exec bot-cs-db pg_dump -U botcs botcs \
  | gzip \
  | openssl enc -aes-256-cbc -pbkdf2 -salt -pass "pass:$PASS" \
  > "$OUT_DIR/botcs-$STAMP.sql.gz.enc"

find "$OUT_DIR" -name 'botcs-*.sql.gz.enc' -mtime +30 -delete
echo "$(date '+%F %T') sao lưu xong: $OUT_DIR/botcs-$STAMP.sql.gz.enc"

# Khôi phục:
#   openssl enc -d -aes-256-cbc -pbkdf2 -pass "pass:<ENCRYPTION_KEY>" -in <file> | gunzip | docker exec -i bot-cs-db psql -U botcs botcs
