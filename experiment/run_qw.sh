#!/usr/bin/env bash
# Один прогон в Qwen Code: одна сессия, 1 старт + 10 изменений по одному сообщению.
# usage: run_qw.sh <blind|test> <scenario: simple|free|hex> <port>
# Модель qwen4-max, уровень размышлений medium. Отдельный каталог настроек qw/cfg (без общей памяти и расширений).
set -u
MODE="$1"; SCEN="$2"; PORT_N="${3:-0}"
ROOT="$(cd "$(dirname "$0")" && pwd)"
if [ "$MODE" = test ]; then RUN="qwentest-medium-$SCEN"; PROMPTS="$ROOT/prompts-test"; else RUN="qwen-medium-$SCEN"; PROMPTS="$ROOT/prompts"; fi
WORK="$ROOT/runs/$RUN"
OUT="$ROOT/qw/results/$RUN"
mkdir -p "$WORK" "$OUT"
cd "$WORK" || exit 1
[ -d .git ] || { git init -q .; printf "node_modules/\ndist/\n.env\n" > .git/info/exclude; }
[ -s "$OUT/session-id.txt" ] || python -c "import uuid;print(uuid.uuid4())" > "$OUT/session-id.txt"
SID="$(cat "$OUT/session-id.txt")"
if [ "$MODE" = test ]; then
  export DATABASE_URL="postgres://postgres@127.0.0.1:54329/qwt_$SCEN"
  export PORT="$PORT_N"
  TOOLS=()
else
  TOOLS=(--tools Read Write Edit Glob Grep)
fi

step() { # step <nn> <prompt-file>
  local nn="$1" file="$2" try rc sess
  for try in 1 2 3; do
    if [ -e "$OUT/started" ]; then sess=(-r "$SID"); else sess=(--session-id "$SID"); fi
    echo "[$RUN] step $nn try $try $(date +%H:%M:%S)"
    date +%s > "$OUT/$nn.try$try.start"
    timeout 5400 qwen -p --config-dir "$ROOT/qw/cfg" -m qwen4-max --reasoning-effort medium \
      --permission-mode bypass_permissions -o stream-json "${sess[@]}" "${TOOLS[@]}" \
      < "$file" > "$OUT/$nn.try$try.jsonl" 2> "$OUT/$nn.try$try.err"
    rc=$?
    date +%s > "$OUT/$nn.try$try.end"
    grep -q '"session_id"' "$OUT/$nn.try$try.jsonl" && touch "$OUT/started"
    if python "$ROOT/qw/step_ok.py" "$OUT/$nn.try$try.jsonl"; then
      cp "$OUT/$nn.try$try.jsonl" "$OUT/$nn.jsonl"
      git add -A >/dev/null 2>&1
      git -c user.name=exp -c user.email=exp@local commit -q --allow-empty -m "step $nn" >/dev/null 2>&1
      git show --numstat --format= HEAD > "$OUT/$nn.numstat"
      return 0
    fi
    echo "[$RUN] step $nn try $try failed rc=$rc"
    sleep 120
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
