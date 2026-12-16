#!/usr/bin/env bash
# Проверка сборки на копии: bash check-build.sh <прогон>
# Копирует <прогон>/work в check/<прогон> (сам work не трогается), ставит зависимости, компилирует TypeScript.
# Итог в check/<прогон>.build.txt: код npm install, число ошибок tsc, есть ли сборка.
set -u
ROOT=/d/Projects/sber-arch-conf-2026/experiment/strata-harness
RUN=$1
SRC=$ROOT/$RUN/work
DST=$ROOT/check/$RUN
rm -rf "$DST"; mkdir -p "$ROOT/check"; cp -r "$SRC" "$DST"
cd "$DST"
npm install --no-audit --no-fund > "$ROOT/check/$RUN.install.log" 2>&1; inst=$?
npx --no-install tsc --noEmit -p . > "$ROOT/check/$RUN.tsc.log" 2>&1; tscrc=$?
errs=$(grep -c "error TS" "$ROOT/check/$RUN.tsc.log")
npm run build > "$ROOT/check/$RUN.build.log" 2>&1; build=$?
printf 'run=%s npm_install=%s tsc_exit=%s tsc_errors=%s npm_run_build=%s\n' "$RUN" "$inst" "$tscrc" "$errs" "$build" | tee "$ROOT/check/$RUN.build.txt"
