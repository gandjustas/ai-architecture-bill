#!/usr/bin/env bash
# Чистая проверка прогонов Qwen: клон, npm install, build; для прогонов с тестами npm test на свежей базе. Пустые базы qwh_* для HTTP-проверки.
cd "$(dirname "$0")"; PG="/c/Program Files/PostgreSQL/18/bin"; mkdir -p build-check
i=0
for r in qwen-medium-simple qwen-medium-free qwen-medium-hex qwentest-medium-simple qwentest-medium-free qwentest-medium-hex; do
  i=$((i+1)); d=build-check/$r; db=qwv_${r//-/_}; hdb=qwh_${r//-/_}
  rm -rf "$d"; git clone -q runs/$r "$d"
  for x in $db $hdb; do "$PG/dropdb" --if-exists -h 127.0.0.1 -p 54329 -U postgres $x; "$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $x; done
  ( cd "$d"
    npm install --no-audit --no-fund > ../$r.install.log 2>&1; a=$?
    npm run build > ../$r.build.log 2>&1; b=$?
    t=-
    case $r in qwentest*) DATABASE_URL=postgres://postgres@127.0.0.1:54329/$db PORT=$((4320+i)) timeout 900 npm test > ../$r.test.log 2>&1 < /dev/null; t=$?;; esac
    echo "$r install=$a build=$b tsErrors=$(grep -c 'error TS' ../$r.build.log) test=$t" )
done
