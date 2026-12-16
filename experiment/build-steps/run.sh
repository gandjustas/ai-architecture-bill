#!/usr/bin/env bash
# Сборка каждого коммита 'step NN' всех прогонов (кроме серий Strata, у них свои проверки по шагам).
# usage: bash run.sh   -> build-steps/<имя>/NN.txt и NN.build.log; имя для runs-test/<run> = ct-<run>
# node_modules ставятся один раз на каждый вариант package.json (+lock) в _nm/<хеш> и подключаются junction-ом.
set -u
EXP=/d/Projects/sber-arch-conf-2026/experiment
OUT=$EXP/build-steps
powershell -NoProfile -Command "(Get-Process -Id $(cat /proc/$$/winpid)).PriorityClass='BelowNormal'" >/dev/null 2>&1
for wd in $EXP/runs/* $EXP/runs-test/*; do
  run=$(basename $wd); case $run in inkling*) continue;; esac
  name=$run; [[ $wd == */runs-test/* ]] && name=ct-$run
  mkdir -p $OUT/$name
  for i in $(seq 0 10); do
    nn=$(printf '%02d' $i); res=$OUT/$name/$nn.txt
    [ -s $res ] && continue
    sha=$(git -C $wd log --format=%H --grep "^step $nn\$" -1)
    [ -z "$sha" ] && { echo "step=$nn commit=none" > $res; continue; }
    work=$OUT/_work/$name; rm -rf $work 2>/dev/null; [ -d $work ] && cmd //c "rmdir /s /q $(cygpath -w $work)" >/dev/null 2>&1
    mkdir -p $work && git -C $wd archive $sha | tar -x -C $work
    if [ ! -f $work/package.json ]; then echo "step=$nn commit=${sha:0:7} install=- build=- ts_errors=- note=no_package_json" > $res; continue; fi
    h=$(cat $work/package.json $work/package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
    nm=$OUT/_nm/$h
    if [ ! -f $nm/.done ]; then
      mkdir -p $nm; cp $work/package.json $nm/; cp $work/package-lock.json $nm/ 2>/dev/null
      ( cd $nm && { [ -f package-lock.json ] && npm ci --no-audit --no-fund || npm install --no-audit --no-fund; } ) > $nm/install.log 2>&1
      echo $? > $nm/.done
    fi
    irc=$(cat $nm/.done)
    cmd //c "mklink /J $(cygpath -w $work/node_modules) $(cygpath -w $nm/node_modules)" >/dev/null 2>&1
    ( cd $work && npm run build ) > $OUT/$name/$nn.build.log 2>&1; brc=$?
    te=$(grep -c "error TS[0-9]" $OUT/$name/$nn.build.log)
    echo "step=$nn commit=${sha:0:7} install=$irc build=$brc ts_errors=$te" > $res
    cmd //c "rmdir $(cygpath -w $work/node_modules)" >/dev/null 2>&1
  done
  echo "$(date +%H:%M:%S) $name done: $(cat $OUT/$name/*.txt | grep -o 'ts_errors=[0-9-]*' | tr '\n' ' ')"
done
echo ALL DONE
