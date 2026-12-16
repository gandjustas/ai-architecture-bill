#!/usr/bin/env bash
# Продолжение прогонов после восстановления лимита. usage: resume.sh <HH:MM>
# Сессии идут строго по одной: прогон доводится до конца, потом следующий. Сначала Astra, потом Sol.
# При исчерпании лимита всё останавливается; оборванным остаётся один шаг одного прогона.
cd "$(dirname "$0")/.."
target=$(date -d "today $1" +%s); now=$(date +%s); [ "$target" -le "$now" ] && [ "${2:-}" = tomorrow ] && target=$((target+86400)); [ "$target" -gt "$now" ] && sleep $((target-now))
echo "resume $(date +%H:%M)"
for m in astra sol; do
  p=4320; [ $m = astra ] && p=4323
  for s in simple free hex; do
    p=$((p+1))
    for mode in blind test; do
      port=0; [ $mode = test ] && port=$p
      log=cx/run-$m-$mode-$s.log
      bash run_cx.sh $m $mode $s $port >> $log 2>&1
      rc=$?
      tail -n 1 $log
      [ $rc = 2 ] && { echo "STOPPED BY LIMIT $(date +%H:%M)"; exit 2; }
    done
  done
done
echo ALLDONE
