#!/usr/bin/env bash
# Продолжение прогонов astra63 после восстановления лимита (скрипт run_cx.sh сам пропускает готовые шаги).
# Требуется PostgreSQL на 54329. Запуск: bash cx/resume-astra63.sh
cd "$(dirname "$0")/.."
for s in simple free hex; do bash run_cx.sh astra63 blind $s 0 >> cx/run-astra63-blind-$s.log 2>&1 & done
p=4630; for s in simple free hex; do p=$((p+1)); bash run_cx.sh astra63 test $s $p >> cx/run-astra63-test-$s.log 2>&1 & done
wait
