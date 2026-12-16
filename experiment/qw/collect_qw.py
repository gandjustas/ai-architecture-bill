"""Собирает токены прогонов Qwen Code по шагам в qw/results-qw.csv.
output_tokens у qwen включает токены размышлений; input_tokens включает кэшированные."""
import csv, glob, io, json, os

ROOT = os.path.dirname(os.path.abspath(__file__))
rows = []
for d in sorted(glob.glob(os.path.join(ROOT, "results", "qwen*"))):
    run = os.path.basename(d)
    for f in sorted(glob.glob(os.path.join(d, "[0-9][0-9].try*.jsonl"))):
        step = os.path.basename(f)[:2]
        tryn = os.path.basename(f).split(".")[1]
        use, tools = {}, 0
        ok = False
        for line in io.open(f, encoding="utf-8", errors="replace"):
            if not line.startswith("{"):
                continue
            try:
                e = json.loads(line)
            except Exception:
                continue
            if e.get("type") == "assistant":
                m = e["message"]
                u = m["usage"]
                if u["output_tokens"] or u["input_tokens"]:
                    use[m["id"]] = u
                tools += sum(1 for c in m.get("content", []) if c.get("type") == "tool_use")
            if e.get("type") == "result":
                ok = not e.get("is_error")
        st = int(open(f.replace(".jsonl", ".start")).read()) if os.path.exists(f.replace(".jsonl", ".start")) else 0
        en = int(open(f.replace(".jsonl", ".end")).read()) if os.path.exists(f.replace(".jsonl", ".end")) else 0
        files = added = deleted = 0
        ns = os.path.join(d, step + ".numstat")
        if ok and os.path.exists(ns):
            for l in open(ns, encoding="utf-8", errors="replace"):
                p = l.rstrip("\n").split("\t")
                if len(p) == 3 and p[0].isdigit() and not p[2].startswith(("node_modules", "dist")) and "package-lock" not in p[2]:
                    files += 1; added += int(p[0]); deleted += int(p[1])
        rows.append(dict(run=run, step=step, attempt=tryn, ok=int(ok), calls=len(use),
                         input_total=sum(u["input_tokens"] for u in use.values()),
                         cache_read=sum(u["cache_read_input_tokens"] for u in use.values()),
                         output=sum(u["output_tokens"] for u in use.values()),
                         tool_calls=tools, seconds=en - st, files=files, added=added, deleted=deleted))
with open(os.path.join(ROOT, "results-qw.csv"), "w", newline="", encoding="utf-8") as fh:
    w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
    w.writeheader(); w.writerows(rows)
tot = {}
for r in rows:
    t = tot.setdefault(r["run"], dict(steps=0, out=0, calls=0, inp=0, fail=0, sec=0))
    t["out"] += r["output"]; t["calls"] += r["calls"]; t["inp"] += r["input_total"]; t["sec"] += r["seconds"]
    t["steps"] += r["ok"]; t["fail"] += 1 - r["ok"]
for k, t in tot.items():
    print(k, t)
