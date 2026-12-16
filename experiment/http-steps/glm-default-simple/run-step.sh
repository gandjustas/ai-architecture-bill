#!/bin/sh
# usage: sh run-step.sh NN   (run from http-steps/glm-default-simple)
n=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
HERE=$ROOT/http-steps/glm-default-simple
PG="/c/Program Files/PostgreSQL/18/bin"
port=$((5200 + ${n#0}))
db=hs_glm_default_simple_$n
src=$HERE/$n/src
sha=$(cat $HERE/$n/sha); h=$(cat $HERE/$n/h)
cd $src || exit 1
if [ ! -e node_modules ]; then
  cmd //c "mklink /J $(cygpath -w $src)\\node_modules $(cygpath -w $ROOT/build-steps/_nm/$h/node_modules)" >/dev/null || exit 1
fi
rm -rf dist
npm run build > $HERE/$n/build.log 2>&1; brc=$?
nerr=$(grep -c "error TS" $HERE/$n/build.log)
errs=$(grep "error TS" $HERE/$n/build.log | sed 's/"/\\"/g' | tr '\n' ';' | cut -c1-600)
[ -f dist/index.js ] || { echo "NO DIST"; cat $HERE/$n/build.log; exit 2; }
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $db
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $db || exit 3
"$PG/psql" "postgres://postgres@127.0.0.1:54329/$db" -q -v ON_ERROR_STOP=1 -f db.sql > $HERE/$n/schema.log 2>&1 || { echo "SCHEMA FAIL"; cat $HERE/$n/schema.log; exit 4; }
if netstat -ano | grep -q "[:.]$port .*LISTENING"; then echo "PORT BUSY"; exit 5; fi
DATABASE_URL="postgres://postgres@127.0.0.1:54329/$db" JWT_SECRET=step-test-secret PORT=$port node dist/index.js > $HERE/$n.server.log 2>&1 &
ok=0
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  if curl -s -o /dev/null http://127.0.0.1:$port/products; then ok=1; break; fi
  sleep 0.5
done
echo "step $n port $port build_rc=$brc ts_errors=$nerr server_up=$ok"
if [ $ok = 1 ]; then
  notes="Step $n, commit $(echo $sha | cut -c1-7). node_modules: junction to build-steps/_nm/$h. npm run build: exit $brc, $nerr TypeScript error(s)"
  [ "$nerr" != 0 ] && notes="$notes (tsc still emits dist; not blocking startup, not fixed): $errs"
  notes="$notes. Started with node dist/index.js, env DATABASE_URL (db $db), JWT_SECRET, PORT=$port. Schema: db.sql applied by psql to a fresh database (seeds sample products, not used). Staff roles are set by SQL UPDATE as README prescribes (no API for roles), tokens re-issued by /login."
  export STEP_META="{\"commit\":\"$(echo $sha | cut -c1-7)\",\"startup_fixes\":[],\"startup_notes\":\"$notes\"}"
  cd $HERE && node scenarios-step.mjs $n http://127.0.0.1:$port $db $HERE/$n.result.json > $HERE/$n/scenarios.out 2>&1
  tail -1 $HERE/$n/scenarios.out
fi
pid=$(netstat -ano | grep "[:.]$port .*LISTENING" | awk '{print $NF}' | sort -u | head -1)
[ -n "$pid" ] && taskkill //PID $pid //F >/dev/null
cmd //c rmdir "$(cygpath -w $src)\\node_modules"
