"""step_ok.py <file.jsonl>: код 0, если ход pi завершён сам и без ошибки.
Условия: есть agent_end; последнее сообщение ассистента имеет stopReason "stop" (не error/aborted/length);
нет auto_retry_end с success=false."""
import io, json, sys

agent_end = False
last = None
retry_fail = False
for line in io.open(sys.argv[1], encoding="utf-8", errors="replace"):
    if not line.startswith("{"):
        continue
    try:
        e = json.loads(line)
    except Exception:
        continue
    t = e.get("type")
    if t == "agent_end":
        agent_end = True
    elif t == "message_end" and e["message"].get("role") == "assistant":
        last = e["message"]
    elif t == "auto_retry_end" and not e.get("success"):
        retry_fail = True
ok = agent_end and last is not None and last.get("stopReason") == "stop" and not retry_fail
sys.exit(0 if ok else 1)
