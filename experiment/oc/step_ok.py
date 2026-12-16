"""step_ok.py <file.jsonl> [--sid]
Без флага: код 0, если шаг завершился нормально (последний step_finish с reason не tool-calls, ошибок нет).
--sid: печатает sessionID.
"""
import io, json, sys

path = sys.argv[1]
events = []
for line in io.open(path, encoding="utf-8", errors="replace"):
    line = line.strip()
    if line.startswith("{"):
        try:
            events.append(json.loads(line))
        except Exception:
            pass
if "--sid" in sys.argv:
    for e in events:
        if e.get("sessionID"):
            print(e["sessionID"])
            break
    sys.exit(0)
# opencode run --format json не печатает step_finish для последнего шага:
# нормальное завершение выглядит как text-событие в самом конце.
errs = [e for e in events if e.get("type") == "error"]
last = events[-1] if events else {}
ok = bool(events) and not errs and (
    last.get("type") == "text"
    or (last.get("type") == "step_finish" and last["part"].get("reason") == "stop"))  # ответ без текста тоже завершение
sys.exit(0 if ok else 1)
