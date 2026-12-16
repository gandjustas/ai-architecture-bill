#!/bin/sh
# Recreate a clean schema and apply the startup fix (schema_fix.sql). Used before each scenarios run.
PSQL="/c/Program Files/PostgreSQL/18/bin/psql.exe"
DB="-h 127.0.0.1 -p 54329 -U postgres -d cth_sonnet_medium_free"
DIR="$(cd "$(dirname "$0")" && pwd)"
"$PSQL" $DB -v ON_ERROR_STOP=1 -q -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" && \
"$PSQL" $DB -v ON_ERROR_STOP=1 -q -f "$DIR/schema_fix.sql"
