#!/usr/bin/env bash
# usage: commit_step.sh NN  - коммит шага во всех папках runs/* и короткая сводка
NN="$1"; cd "$(dirname "$0")/runs-test" || exit 1
for d in */; do d="${d%/}"
  git -C "$d" add -A >/dev/null 2>&1
  git -C "$d" -c user.name=exp -c user.email=exp@local commit -q --allow-empty -m "step $NN" >/dev/null 2>&1
  git -C "$d" show --numstat --format= HEAD | awk -v r="$d" '{f++; a+=$1; x+=$2} END {printf "%-22s files=%d +%d -%d\n", r, f, a, x}'
done
