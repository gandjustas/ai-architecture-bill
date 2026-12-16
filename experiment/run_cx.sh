#!/usr/bin/env bash
# Один прогон в Codex CLI: одна сессия, 1 старт + 10 изменений по одному сообщению.
# usage: run_cx.sh <sol|astra|astra63> <blind|test> <scenario: simple|free|hex> <port>
# Модели gpt-6.2-sol / gpt-6.2-astra, уровень размышлений medium. Пользовательский config.toml не читается,
# память, плагины и приложения выключены. Песочница снята (в ней codex не может писать в папку проекта).
set -u
MODEL="$1"; MODE="$2"; SCEN="$3"; PORT_N="${4:-0}"
ROOT="$(cd "$(dirname "$0")" && pwd)"
# Приложение Codex обновляется само и меняет папку, поэтому путь ищем каждый раз.
CX="$(ls -d "/c/Program Files/WindowsApps/"OpenAI.Codex_*_x64__2p2nqsd0c76g0/app/resources/codex.exe 2>/dev/null | sort -V | tail -n 1)"
[ -x "$CX" ] || CX="$(powershell -NoProfile -Command "(Get-AppxPackage OpenAI.Codex).InstallLocation" | tr -d '\r' | sed 's#\\#/#g; s#^C:#/c#')/app/resources/codex.exe"
[ -x "$CX" ] || { echo "codex.exe not found"; exit 1; }
"$CX" --version >> "$ROOT/cx/codex-versions.log" 2>&1
if [ "$MODE" = test ]; then RUN="${MODEL}test-medium-$SCEN"; PROMPTS="$ROOT/prompts-test"; else RUN="${MODEL}-medium-$SCEN"; PROMPTS="$ROOT/prompts"; fi
WORK="$ROOT/runs/$RUN"
OUT="$ROOT/cx/results/$RUN"
mkdir -p "$WORK" "$OUT"
cd "$WORK" || exit 1
[ -d .git ] || { git init -q .; printf "node_modules/\ndist/\n.env\n" > .git/info/exclude; }
if [ "$MODE" = test ]; then
  export DATABASE_URL="postgres://postgres@127.0.0.1:54329/cxt_${MODEL}_$SCEN"
  export PORT="$PORT_N"
fi
case "$MODEL" in astra63) MODEL_ID="gpt-6.3-astra";; *) MODEL_ID="gpt-6.2-$MODEL";; esac
OPTS=(--json --skip-git-repo-check --ignore-user-config -m "$MODEL_ID" -c 'model_reasoning_effort="medium"'
      --dangerously-bypass-approvals-and-sandbox --disable memories --disable plugins --disable apps)

step() { # step <nn> <prompt-file>
  local nn="$1" file="$2" try rc
  for try in 1 2 3; do
    echo "[$RUN] step $nn try $try $(date +%H:%M:%S)"
    date +%s > "$OUT/$nn.try$try.start"
    if [ -s "$OUT/thread-id.txt" ]; then
      timeout 5400 "$CX" exec resume "${OPTS[@]}" "$(cat "$OUT/thread-id.txt")" - < "$file" > "$OUT/$nn.try$try.jsonl" 2> "$OUT/$nn.try$try.err"
    else
      timeout 5400 "$CX" exec "${OPTS[@]}" - < "$file" > "$OUT/$nn.try$try.jsonl" 2> "$OUT/$nn.try$try.err"
    fi
    rc=$?
    date +%s > "$OUT/$nn.try$try.end"
    if grep -q '"type":"turn.completed"' "$OUT/$nn.try$try.jsonl"; then
      [ -s "$OUT/thread-id.txt" ] || python -c "import json,sys;print(json.loads(open(sys.argv[1],encoding='utf-8').readline())['thread_id'])" "$OUT/$nn.try$try.jsonl" > "$OUT/thread-id.txt"
      cp "$OUT/$nn.try$try.jsonl" "$OUT/$nn.jsonl"
      git add -A >/dev/null 2>&1
      git -c user.name=exp -c user.email=exp@local commit -q --allow-empty -m "step $nn" >/dev/null 2>&1
      git show --numstat --format= HEAD > "$OUT/$nn.numstat"
      return 0
    fi
    echo "[$RUN] step $nn try $try failed rc=$rc"
    if grep -q "usage limit" "$OUT/$nn.try$try.jsonl"; then echo "[$RUN] LIMIT at $nn"; exit 2; fi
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
