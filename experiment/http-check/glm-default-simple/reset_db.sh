#!/bin/sh
# Recreate a clean schema for glm-default-simple (drops public schema, applies db.sql from README)
PSQL="/c/Program Files/PostgreSQL/18/bin/psql.exe"
DB="postgres://postgres@127.0.0.1:54329/glm_default_simple"
"$PSQL" "$DB" -q -v ON_ERROR_STOP=1 -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" && \
"$PSQL" "$DB" -q -v ON_ERROR_STOP=1 -f "D:/Projects/sber-arch-conf-2026/experiment/build-check/glm-default-simple/db.sql"
