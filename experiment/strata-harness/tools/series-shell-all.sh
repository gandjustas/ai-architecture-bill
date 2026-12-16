#!/bin/bash
# Три серии с shell по очереди: simple, free, hex. Своя база на 54329 и свой PORT на серию.
# Неудача серии (две нечистые попытки шага) останавливает только её, следующая идёт дальше.
T=D:/Projects/sber-arch-conf-2026/experiment/strata-harness/tools
PG="/c/Program Files/PostgreSQL/18/bin"
port=4801
for s in simple free hex; do
  "$PG/psql.exe" -h 127.0.0.1 -p 54329 -U postgres -tAc "select 1 from pg_database where datname='ishsh_$s'" | grep -q 1 \
    || "$PG/createdb.exe" -h 127.0.0.1 -p 54329 -U postgres "ishsh_$s"
  pwsh -NoProfile -File "$T/run-series-shell.ps1" -Scenario $s -AppPort $port
  echo "[series-shell-all] $s exit $?"
  port=$((port+1))
done
echo "[series-shell-all] ALL DONE $(date +%H:%M:%S)"
