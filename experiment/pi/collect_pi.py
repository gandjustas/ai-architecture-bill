"""Собирает токены прогонов pi (Basalt, qwen4) по шагам в pi/results-pi.csv.
usage.input у pi НЕ включает кэш (cacheRead отдельно); input_total = input + cacheRead.
output включает токены размышлений. calls = число ответов модели (message_end ассистента)."""
import csv, glob, io, json, os

ROOT = os.path.dirname(os.path.abspath(__file__))
rows = []
for d in sorted(glob.glob(os.path.join(ROOT, "results", "qwen4local*"))):
    run = os.path.basename(d)
    for f in sorted(glob.glob(os.path.join(d, "[0-9][0-9].try*.jsonl"))):
        step = os.path.basename(f)[:2]
        tryn = os.path.basename(f).split(".")[1]
        calls = inp = cache = out = tools = comp = retries = bashc = maxctx = 0
        ok = False
        last = None
        agent_end = False
        for line in io.open(f, encoding="utf-8", errors="replace"):
            if not line.startswith("{"):
                continue
            try:
                e = json.loads(line)
            except Exception:
                continue
            t = e.get("type")
            if t == "message_end" and e["message"].get("role") == "assistant":
                m = e["message"]; u = m.get("usage", {}); last = m
                calls += 1
                inp += u.get("input", 0); cache += u.get("cacheRead", 0); out += u.get("output", 0)
                tools += sum(1 for c in m.get("content", []) if c.get("type") == "toolCall")
                bashc += sum(1 for c in m.get("content", []) if c.get("type") == "toolCall" and c.get("name") == "bash")
                maxctx = max(maxctx, u.get("input", 0) + u.get("cacheRead", 0))
            elif t == "compaction_start":
                comp += 1
            elif t == "auto_retry_start":
                retries += 1
            elif t == "agent_end":
                agent_end = True
        ok = agent_end and last is not None and last.get("stopReason") == "stop"
        base = f[:-len(".jsonl")]
        st = int(open(base + ".start").read()) if os.path.exists(base + ".start") else 0
        en = int(open(base + ".end").read()) if os.path.exists(base + ".end") else 0
        files = added = deleted = 0
        ns = os.path.join(d, step + ".numstat")
        if ok and os.path.exists(ns):
            for l in open(ns, encoding="utf-8", errors="replace"):
                p = l.rstrip("\n").split("\t")
                if len(p) == 3 and p[0].isdigit() and not p[2].startswith(("node_modules", "dist")) and "package-lock" not in p[2]:
                    files += 1; added += int(p[0]); deleted += int(p[1])
        rows.append(dict(run=run, step=step, attempt=tryn, ok=int(ok), calls=calls,
                         input_total=inp + cache, input_fresh=inp, cache_read=cache, output=out,
                         tool_calls=tools, bash_calls=bashc, max_ctx=maxctx, compactions=comp, auto_retries=retries,
                         seconds=en - st, files=files, added=added, deleted=deleted))
with open(os.path.join(ROOT, "results-pi.csv"), "w", newline="", encoding="utf-8") as fh:
    w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
    w.writeheader(); w.writerows(rows)
tot = {}
for r in rows:
    t = tot.setdefault(r["run"], dict(steps_ok=0, failed_tries=0, calls=0, input_total=0, output=0, seconds=0,
                                       compactions=0, added=0, deleted=0))
    t["output"] += r["output"]; t["calls"] += r["calls"]; t["input_total"] += r["input_total"]; t["seconds"] += r["seconds"]
    t["steps_ok"] += r["ok"]; t["failed_tries"] += 1 - r["ok"]; t["compactions"] += r["compactions"]
    t["added"] += r["added"]; t["deleted"] += r["deleted"]
for k, t in tot.items():
    print(k, t)


# --- сводка по сценариям: токены/время/строки + правки, без которых сервис не собирался и не запускался ---
# Правки делались вручную в копиях build-check/<прогон> (патчи build-check/<прогон>.fixes.patch), runs/ не менялся.
# ts_errors - ошибки tsc до правок; defects - отдельные дефекты, найденные при сборке и запуске.
FIX = {
    "qwen4local-medium-simple": dict(ts_errors=2,  defects=1, files=1, ins=1,  dele=1),
    "qwen4local-medium-free":   dict(ts_errors=5,  defects=4, files=4, ins=17, dele=14),
    "qwen4local-medium-hex":    dict(ts_errors=18, defects=4, files=8, ins=47, dele=16),
}
with open(os.path.join(ROOT, "results-pi-summary.csv"), "w", newline="", encoding="utf-8") as fh:
    cols = ["run", "steps_ok", "failed_tries", "calls", "input_total", "output", "seconds", "added", "deleted",
            "ts_errors_before_fix", "defects_found", "fix_files", "fix_added", "fix_deleted"]
    w = csv.writer(fh); w.writerow(cols)
    for k, t in tot.items():
        f = FIX.get(k, {})
        w.writerow([k, t["steps_ok"], t["failed_tries"], t["calls"], t["input_total"], t["output"], t["seconds"],
                    t["added"], t["deleted"], f.get("ts_errors"), f.get("defects"), f.get("files"), f.get("ins"), f.get("dele")])
