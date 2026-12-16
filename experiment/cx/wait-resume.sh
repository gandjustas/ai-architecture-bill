#!/usr/bin/env bash
cd "$(dirname "$0")/.."
t=$(date -d "today 16:45" +%s); n=$(date +%s)
[ $t -gt $n ] && sleep $((t-n))
bash cx/resume-astra63.sh
echo RESUMEDONE
