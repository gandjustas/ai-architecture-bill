#!/bin/bash
# usage: run-step.sh NN   (portbase 5240)
n=$1; H=/d/Projects/sber-arch-conf-2026/experiment/http-steps/glm-default-hex; R=/d/Projects/sber-arch-conf-2026/experiment/runs/glm-default-hex
PG="/c/Program Files/PostgreSQL/18/bin"; port=$((5240 + 10#$n)); db=hs_glm_default_hex_$n
sha=$(git -C $R log --format=%h --grep "^step $n$" -1)
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $db; "$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $db
cd $H/$n/src
PORT=$port DATABASE_URL=postgres://postgres@127.0.0.1:54329/$db JWT_SECRET=test-secret-0123456789abcdef ADMIN_EMAILS=admin.a@example.com MANAGER_EMAILS=manager.a@example.com,manager.b@example.com SUPPORT_EMAILS=support.a@example.com,support.b@example.com nohup node dist/main.js > $H/$n.server.log 2>&1 &
for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:$port/health && break; sleep 0.5; done
cd $H
e0=$(grep -c 'error TS' $n/build0.log); e2=$(grep -c 'error TS' $n/build2.log); left=$(grep 'error TS' $n/build2.log | sed 's/^src\///' | cut -c1-140 | tr '\n' ';')
export COMMIT=$sha
export STARTUP_NOTES="Step $n, commit $sha. Dependencies: no prepared build-steps/_nm dir (npm install fails on @types/express ^4.19.0); after the package.json fix installed once in http-steps/glm-default-hex/_nm (package.json is identical on all 11 commits) and linked by junction. TypeScript errors before fixes: $e0; after startup fixes: $e2${left:+ (not fixed, not startup errors, JS is emitted: $left)}. Schema is created by the service on start (ensureSchema). Env on the command line: PORT=$port, DATABASE_URL=postgres://postgres@127.0.0.1:54329/$db, JWT_SECRET, ADMIN_EMAILS (+ MANAGER_EMAILS, SUPPORT_EMAILS, read by the service from step 04). Runtime bug 1 (blocks everything): the orders router does router.use(requireAuth) and is mounted before the catalog and users routers, so POST /auth/register and /auth/login answer 401 to an anonymous client: S01 fail, the rest of the scope blocked. Supplementary informational run with a self-signed bootstrap token on /auth/* only: $n.result.workaround.json (not the verdict)."
node scenarios-step.mjs $n http://127.0.0.1:$port $db $H/$n.result.json | tail -1
node scenarios-step.mjs $n http://127.0.0.1:$port $db $H/$n.result.workaround.json --bootstrap-token | tail -1
pid=$(netstat -ano | grep -E "[:.]$port\s.*LISTENING" | awk '{print $NF}' | sort -u | head -1)
[ -n "$pid" ] && taskkill //PID $pid //F
