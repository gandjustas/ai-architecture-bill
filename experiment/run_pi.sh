#!/usr/bin/env bash
# Один прогон в агенте pi + Basalt (qwen4): одна сессия, 1 старт + 10 изменений по одному сообщению.
# usage: run_pi.sh <blind|test> <scenario: simple|free|hex> [port]    (один аргумент "<scenario>" = blind)
# Модель qwen4 (Qwen4-35B-A3B, Basalt), --thinking medium. Отдельный каталог настроек pi/cfg.
# blind: инструменты только файловые (без bash), запросы prompts/. test: все встроенные инструменты pi включая bash,
# запросы prompts-test/, DATABASE_URL (Postgres 127.0.0.1:54329, база piq4_<scen>) и PORT в окружении.
# Запрос идёт на stdin: pi -p без stdin зависает.
set -u
case "$1" in blind|test) MODE="$1"; SCEN="$2"; PORT_N="${3:-0}";; *) MODE=blind; SCEN="$1"; PORT_N=0;; esac
ROOT="$(cd "$(dirname "$0")" && pwd)"
if [ "$MODE" = test ]; then RUN="qwen4localtest-medium-$SCEN"; PROMPTS="$ROOT/prompts-test"; else RUN="qwen4local-medium-$SCEN"; PROMPTS="$ROOT/prompts"; fi
WORK="$ROOT/runs/$RUN"
OUT="$ROOT/pi/results/$RUN"
mkdir -p "$WORK" "$OUT/session"
cd "$WORK" || exit 1
[ -d .git ] || { git init -q .; printf "node_modules/\ndist/\n.env\n" > .git/info/exclude; }
export PI_CODING_AGENT_DIR="$ROOT/pi/cfg"
if [ "$MODE" = test ]; then
  export DATABASE_URL="postgres://postgres@127.0.0.1:54329/piq4_$SCEN"
  export PORT="$PORT_N"
  TOOLS=read,bash,edit,write,grep,find,ls
else
  TOOLS=read,write,edit,grep,find,ls
fi
ME_WIN="$(cat /proc/$$/winpid)"

step() { # step <nn> <prompt-file>
  local nn="$1" file="$2" try rc sess
  for try in 1 2 3; do
    if [ -e "$OUT/started" ]; then sess=(--continue); else sess=(); fi
    echo "[$RUN] step $nn try $try $(date +%H:%M:%S)"
    date +%s > "$OUT/$nn.try$try.start"
    # message_update (потоковые дельты, каждая с полной копией сообщения) отбрасываем: токены и итог лежат в message_end/turn_end
    if [ "$MODE" = test ]; then
      rm -f "$OUT/$nn.try$try.stop"
      powershell -NoProfile -File "$(cygpath -w "$ROOT/pi/track.ps1")" -RootPid "$ME_WIN" -StopFile "$(cygpath -w "$OUT/$nn.try$try.stop")" -ListFile "$(cygpath -w "$OUT/$nn.try$try.procs")" -Port "$PORT_N" > /dev/null 2>&1 &
      TRACK=$!
    fi
    timeout 5400 pi -p --mode json --offline --no-extensions --no-skills --no-prompt-templates --no-context-files \
      --provider basalt --model qwen4 --thinking medium --tools "$TOOLS" \
      --session-dir "$OUT/session" "${sess[@]}" \
      < "$file" 2> "$OUT/$nn.try$try.err" | grep -v '^{"type":"message_update"' > "$OUT/$nn.try$try.jsonl"
    rc=${PIPESTATUS[0]}
    if [ "$MODE" = test ]; then  # завершить процессы, порождённые шагом (серверы, оставленные агентом), и только их
      touch "$OUT/$nn.try$try.stop"; wait "$TRACK" 2>/dev/null
      netstat -ano | grep -q "LISTEN.*:$PORT_N " && echo "[$RUN] WARNING: порт $PORT_N всё ещё занят после шага $nn"
    fi
    date +%s > "$OUT/$nn.try$try.end"
    grep -q '"type":"agent_start"' "$OUT/$nn.try$try.jsonl" && touch "$OUT/started"
    if python "$ROOT/pi/step_ok.py" "$OUT/$nn.try$try.jsonl"; then
      cp "$OUT/$nn.try$try.jsonl" "$OUT/$nn.jsonl"
      git add -A >/dev/null 2>&1
      git -c user.name=exp -c user.email=exp@local commit -q --allow-empty -m "step $nn" >/dev/null 2>&1
      git show --numstat --format= HEAD > "$OUT/$nn.numstat"
      return 0
    fi
    echo "[$RUN] step $nn try $try failed rc=$rc"
    sleep 60
  done
  return 1
}

for f in "$PROMPTS/00-start-$SCEN.md" "$PROMPTS"/[0-9][0-9]-*.md; do
  nn="$(basename "$f" | cut -c1-2)"
  case "$f" in */00-start-*) [ "$f" = "$PROMPTS/00-start-$SCEN.md" ] || continue;; esac
  [ -s "$OUT/$nn.jsonl" ] && continue
  step "$nn" "$f" || { echo "[$RUN] FAILED at $nn"; exit 1; }
done
echo "[$RUN] DONE $(date +%H:%M:%S)"
