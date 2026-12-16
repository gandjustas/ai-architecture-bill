#!/usr/bin/env bash
# Clean schema + apply schema.sql + seed (first admin), as the project ships it (no README).
set -e
SVC="D:/Projects/sber-arch-conf-2026/experiment/build-check/qwen-medium-simple"
DB="postgres://postgres@127.0.0.1:54329/qwh_qwen_medium_simple"
PSQL="/c/Program Files/PostgreSQL/18/bin/psql.exe"
"$PSQL" "$DB" -q -v ON_ERROR_STOP=1 -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
"$PSQL" "$DB" -q -v ON_ERROR_STOP=1 -f "$SVC/schema.sql"
cd "$SVC"
DATABASE_URL="$DB" ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=admin123 ADMIN_REGION=msk npm run seed
