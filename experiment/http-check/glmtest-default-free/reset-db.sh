#!/usr/bin/env bash
# Recreates a clean schema for glmtest-default-free and applies the service's own
# SCHEMA_SQL (dist/db/schema.js) with one startup fix: the `payments` CREATE TABLE
# block is moved before `refunds` (refunds REFERENCES payments, which the original
# order creates later -> "relation payments does not exist" on an empty DB).
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
SVC="$HERE/../../build-check/glmtest-default-free"
PSQL="/c/Program Files/PostgreSQL/18/bin/psql.exe"
DB="postgres://postgres@127.0.0.1:54329/glmtest_http_free"
node -e '
const { SCHEMA_SQL } = require(process.argv[1]);
const start = SCHEMA_SQL.indexOf("CREATE TABLE IF NOT EXISTS payments");
const end = SCHEMA_SQL.indexOf(");", start) + 2;
const block = SCHEMA_SQL.slice(start, end);
let sql = SCHEMA_SQL.slice(0, start) + SCHEMA_SQL.slice(end);
const r = sql.indexOf("CREATE TABLE IF NOT EXISTS refunds");
sql = sql.slice(0, r) + block + "\n\n" + sql.slice(r);
require("fs").writeFileSync(process.argv[2], sql);
' "$SVC/dist/db/schema.js" "$HERE/schema-fixed.sql"
"$PSQL" -q -v ON_ERROR_STOP=1 "$DB" -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
"$PSQL" -q -v ON_ERROR_STOP=1 "$DB" -f "$HERE/schema-fixed.sql"
echo "schema recreated"
