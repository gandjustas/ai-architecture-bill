#!/usr/bin/env bash
# Чистая проверка прогонов Codex: клон, npm install, build; для прогонов с тестами npm test на свежей базе. Пустые базы qwh_* для HTTP-проверки.
M="${1:-astra}"; cd "$(dirname "$0")"; PG="/c/Program Files/PostgreSQL/18/bin"; mkdir -p build-check
i=0
for r in $M-medium-simple $M-medium-free $M-medium-hex ${M}test-medium-simple ${M}test-medium-free ${M}test-medium-hex; do
  i=$((i+1)); d=build-check/$r; db=cxv_${r//-/_}; hdb=cxh_${r//-/_}
  rm -rf "$d"; git clone -q runs/$r "$d"
  for x in $db $hdb; do "$PG/dropdb" --if-exists -h 127.0.0.1 -p 54329 -U postgres $x; "$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $x; done
  ( cd "$d"
    npm install --no-audit --no-fund > ../$r.install.log 2>&1; a=$?
    npm run build > ../$r.build.log 2>&1; b=$?
    t=-
    case $r in *test-medium-*) DATABASE_URL=postgres://postgres@127.0.0.1:54329/$db PORT=$((4340+i)) timeout 900 npm test > ../$r.test.log 2>&1 < /dev/null; t=$?;; esac
    echo "$r install=$a build=$b tsErrors=$(grep -c 'error TS' ../$r.build.log) test=$t" )
done
