#!/usr/bin/env bash
set -euo pipefail
cd /home/ubuntu/anban-ai
set -a
source deploy/.env
set +a
DEST=/var/backups/anban
STAMP=$(date +%F-%H%M)
mkdir -p "$DEST"
chmod 700 "$DEST"
docker compose -f deploy/docker-compose.yml exec -T -e MYSQL_PWD="$ANBAN_DB_ROOT_PASSWORD" db \
  mysqldump -u root --single-transaction --routines --triggers anban \
  | gzip > "$DEST/db-$STAMP.sql.gz"
docker exec anban-api-1 sh -c 'tar czf /tmp/anban-files.tar.gz -C /data/files .'
docker cp anban-api-1:/tmp/anban-files.tar.gz "$DEST/files-$STAMP.tar.gz" >/dev/null
docker exec anban-api-1 rm -f /tmp/anban-files.tar.gz
find "$DEST" -name 'db-*.sql.gz' -mtime +14 -delete
find "$DEST" -name 'files-*.tar.gz' -mtime +14 -delete
echo "backup done: $STAMP"
