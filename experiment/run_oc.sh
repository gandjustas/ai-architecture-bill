#!/usr/bin/env bash
# Один прогон в opencode: одна сессия, 1 старт + 10 изменений по одному сообщению.
# usage: run_oc.sh <scenario: simple|free|hex> [first_step=00] [last_step=10]
# Модель по умолчанию openrouter/z-ai/glm-5.3-flash (OC_MODEL меняет), вариант размышлений не задан (default).
# Чистый конфиг oc/cfg: агент exp, только read/write/edit/glob/grep, без MCP и глобальных инструкций.
set -u
SCEN="$1"; FIRST="${2:-00}"; LAST="${3:-10}"
ROOT="$(cd "$(dirname "$0")" && pwd)"
RUN="${OC_NAME:-glm}-default-$SCEN"
WORK="$ROOT/runs/$RUN"
OUT="$ROOT/oc/results/$RUN"
OC="/c/Users/user/.bun/install/global/node_modules/@opencode/cli-windows-x64/bin/opencode.exe"
MODEL="${OC_MODEL:-openrouter/z-ai/glm-5.3-flash}"
BUDGET="${OC_BUDGET:-8}"   # общий потолок расходов на все прогоны, USD
export XDG_CONFIG_HOME="$ROOT/oc/${OC_CFG:-cfg}"
PROMPTS="$ROOT/${OC_PROMPTS:-prompts}"
mkdir -p "$WORK" "$OUT"
cd "$WORK" || exit 1
[ -d .git ] || { git init -q .; printf "node_modules/
dist/
.env
" > .git/info/exclude; }

step() { # step <nn> <prompt-file>
  local nn="$1" file="$2" try rc sess=()
  [ -s "$OUT/session-id.txt" ] && sess=(--session "$(cat "$OUT/session-id.txt")")
  for try in 1 2 3; do
    echo "[$RUN] step $nn try $try $(date +%H:%M:%S)"
    timeout 3600 "$OC" run --standalone --auto --agent exp -m "$MODEL" --format json --title "$RUN" \
      "${sess[@]}" < "$file" > "$OUT/$nn.try$try.jsonl" 2> "$OUT/$nn.try$try.err"
    rc=$?
    # шаг удался, если последний step_finish закончился не вызовом инструмента и не ошибкой
    if python "$ROOT/oc/step_ok.py" "$OUT/$nn.try$try.jsonl"; then
      cp "$OUT/$nn.try$try.jsonl" "$OUT/$nn.jsonl"
      [ -s "$OUT/session-id.txt" ] || python "$ROOT/oc/step_ok.py" "$OUT/$nn.jsonl" --sid > "$OUT/session-id.txt"
      git add -A >/dev/null 2>&1
      git -c user.name=exp -c user.email=exp@local commit -q --allow-empty -m "step $nn" >/dev/null 2>&1
      git show --numstat --format= HEAD > "$OUT/$nn.numstat"
      return 0
    fi
    echo "[$RUN] step $nn try $try failed rc=$rc"
    # если сессия уже создана этим вызовом, продолжаем в ней же
    if [ ! -s "$OUT/session-id.txt" ]; then
      python "$ROOT/oc/step_ok.py" "$OUT/$nn.try$try.jsonl" --sid > "$OUT/session-id.txt" 2>/dev/null
      [ -s "$OUT/session-id.txt" ] && sess=(--session "$(cat "$OUT/session-id.txt")")
    fi
    sleep 60
  done
  return 1
}

for f in "$PROMPTS/00-start-$SCEN.md" "$PROMPTS"/[0-9][0-9]-*.md; do
  nn="$(basename "$f" | cut -c1-2)"
  case "$f" in */00-start-*) [ "$f" = "$PROMPTS/00-start-$SCEN.md" ] || continue;; esac
  [ "$((10#$nn))" -lt "$((10#$FIRST))" ] && continue
  [ "$((10#$nn))" -gt "$((10#$LAST))" ] && break
  [ -s "$OUT/$nn.jsonl" ] && continue
  python "$ROOT/oc/cost.py" "$BUDGET" > "$OUT/cost-before-$nn.txt" || { echo "[$RUN] BUDGET exceeded before $nn: $(cat "$OUT/cost-before-$nn.txt")"; exit 2; }
  step "$nn" "$f" || { echo "[$RUN] FAILED at $nn"; exit 1; }
done
echo "[$RUN] DONE $(date +%H:%M:%S)"
