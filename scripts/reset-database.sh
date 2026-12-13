#!/bin/bash
# Drops and recreates the local database from docker-compose.yml. The server
# creates the tables again when it starts, or run `npm run db:migrate`.
set -euo pipefail
cd "$(dirname "$0")/.."

DB_NAME=profile_cloud
DB_USER=profile_cloud

echo "This deletes all data in the local $DB_NAME database."
read -r -p "Type 'yes' to continue: " answer
if [ "$answer" != "yes" ]; then
  echo "Aborted"
  exit 1
fi

docker compose exec -T postgres psql -U "$DB_USER" -d postgres --set ON_ERROR_STOP=1 <<EOF
DROP DATABASE IF EXISTS $DB_NAME WITH (FORCE);
CREATE DATABASE $DB_NAME;
EOF

echo "Database $DB_NAME reset."
