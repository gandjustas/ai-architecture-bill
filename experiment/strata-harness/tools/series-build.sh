#!/usr/bin/env bash
# Проверка сборки на каждом коммите серии: bash series-build.sh <имя серии> [первый] [последний]
# Клонирует experiment/runs/<серия> в series/<серия>/build-check/NN на коммит "step NN" (рабочая папка не трогается),
# npm install, tsc --noEmit (число ошибок), npm run build. Итог: build-check/NN.build.txt.
set -u
EXP=/d/Projects/sber-arch-conf-2026/experiment
NAME=$1; FIRST=${2:-0}; LAST=${3:-10}
REPO=$EXP/runs/$NAME
OUT=$EXP/strata-harness/series/$NAME/build-check
mkdir -p "$OUT"
for i in $(seq $FIRST $LAST); do
  nn=$(printf '%02d' $i)
  sha=$(git -C "$REPO" log --format=%H --grep="^step $nn\$" -n 1)
  [ -z "$sha" ] && { echo "step=$nn no commit"; continue; }
  d=$OUT/$nn; rm -rf "$d"; git clone -q "$REPO" "$d"; git -C "$d" checkout -q "$sha"
  ( cd "$d"
    npm install --no-audit --no-fund > "$OUT/$nn.install.log" 2>&1; inst=$?
    npx --no-install tsc --noEmit -p . > "$OUT/$nn.tsc.log" 2>&1; tscrc=$?
    errs=$(grep -c "error TS" "$OUT/$nn.tsc.log")
    npm run build > "$OUT/$nn.build.log" 2>&1; b=$?
    printf 'step=%s commit=%s npm_install=%s tsc_exit=%s tsc_errors=%s npm_run_build=%s\n' "$nn" "${sha:0:7}" "$inst" "$tscrc" "$errs" "$b" | tee "$OUT/$nn.build.txt" )
done
