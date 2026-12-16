#!/usr/bin/env bash
# Один прогон: отдельная сессия Claude Code, 1 старт + 10 изменений по одному сообщению.
# usage: run_one.sh <model: opus|sonnet> <effort: medium|high> <scenario: simple|free|hex> [last_step=10]
set -u
MODEL="$1"; EFFORT="$2"; SCEN="$3"; LAST="${4:-10}"
ROOT="$(cd "$(dirname "$0")" && pwd)"
RUN="$MODEL-$EFFORT-$SCEN"
WORK="$ROOT/runs/$RUN"        # здесь агент пишет код
OUT="$ROOT/results/$RUN"      # здесь лежат json с расходом токенов
mkdir -p "$WORK" "$OUT"
cd "$WORK" || exit 1
[ -d .git ] || git init -q .
SID="$(python -c 'import uuid; print(uuid.uuid4())')"
echo "$SID" > "$OUT/session-id.txt"

# Только файловые инструменты, без пользовательских настроек, плагинов и MCP: чистый контекст.
COMMON=(--model "$MODEL" --effort "$EFFORT" --output-format json
        --permission-mode acceptEdits --tools "Read,Write,Edit,Glob,Grep"
        --setting-sources "" --strict-mcp-config --disable-slash-commands)

step() { # step <nn> <prompt-file> <session flags...>
  local nn="$1" file="$2"; shift 2
  echo "[$RUN] step $nn $(date +%H:%M:%S)"
  claude -p "${COMMON[@]}" "$@" < "$file" > "$OUT/$nn.json" 2> "$OUT/$nn.err"
  local rc=$?
  git add -A >/dev/null 2>&1
  git -c user.name=exp -c user.email=exp@local commit -q --allow-empty -m "step $nn" >/dev/null 2>&1
  git show --numstat --format= HEAD > "$OUT/$nn.numstat"
  return $rc
}

step 00 "$ROOT/prompts/00-start-$SCEN.md" --session-id "$SID" || { echo "[$RUN] FAILED at 00"; exit 1; }
for f in "$ROOT"/prompts/[0-9][0-9]-*.md; do
  nn="$(basename "$f" | cut -c1-2)"
  [ "$nn" = "00" ] && continue
  [ "$((10#$nn))" -gt "$LAST" ] && break
  step "$nn" "$f" --resume "$SID" || { echo "[$RUN] FAILED at $nn"; exit 1; }
done
echo "[$RUN] DONE $(date +%H:%M:%S)"
