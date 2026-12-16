#!/usr/bin/env bash
# Чистая проверка прогонов runs-test: клон, npm ci/install, build, npm test на свежей базе.
cd "$(dirname "$0")"; PG="/c/Program Files/PostgreSQL/18/bin"; mkdir -p build-check
i=0
for r in $(ls runs-test); do
  i=$((i+1)); d=build-check/ct-$r; db=ctv_${r//-/_}
  rm -rf "$d"; git clone -q runs-test/$r "$d"
  "$PG/dropdb" --if-exists -h 127.0.0.1 -p 54329 -U postgres $db; "$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $db
  "$PG/dropdb" --if-exists -h 127.0.0.1 -p 54329 -U postgres cth_${r//-/_}; "$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres cth_${r//-/_}
  ( cd "$d"
    npm install --no-audit --no-fund > ../ct-$r.install.log 2>&1; a=$?
    npm run build > ../ct-$r.build.log 2>&1; b=$?
    DATABASE_URL=postgres://postgres@127.0.0.1:54329/$db PORT=$((4300+i)) timeout 900 npm test > ../ct-$r.test.log 2>&1 < /dev/null; t=$?
    echo "$r install=$a build=$b tsErrors=$(grep -c 'error TS' ../ct-$r.build.log) test=$t" )
done
