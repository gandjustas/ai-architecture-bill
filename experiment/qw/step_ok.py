"""step_ok.py <file.jsonl>: код 0, если последний result в выводе qwen без ошибки."""
import io, json, sys

last = None
for line in io.open(sys.argv[1], encoding="utf-8", errors="replace"):
    line = line.strip()
    if line.startswith("{"):
        try:
            e = json.loads(line)
        except Exception:
            continue
        if e.get("type") == "result":
            last = e
ok = bool(last) and not last.get("is_error") and last.get("subtype") == "success"
sys.exit(0 if ok else 1)
