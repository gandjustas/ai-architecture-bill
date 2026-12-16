"""Сбор токенов по шагам для прогонов opencode из его базы сессий.
usage: python oc/collect_oc.py   -> oc/results-oc.csv
Шаг = всё между соседними сообщениями пользователя. Вызов модели = одна запись assistant.
out_total = output + reasoning (у Claude размышления входят в output, так сопоставимо).
"""
import csv, glob, io, json, os, sqlite3, subprocess, sys

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DB = os.path.expanduser("~/.local/share/opencode/opencode.db").replace("\\", "/")
con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
PROMPTS = {}
for pf in glob.glob(os.path.join(ROOT, "prompts", "*.md")):
    PROMPTS[io.open(pf, encoding="utf-8").read().strip()[:60]] = int(os.path.basename(pf)[:2])
rows = []
for sidf in sorted(glob.glob(os.path.join(HERE, "results", "*", "session-id.txt"))):
    run = os.path.basename(os.path.dirname(sidf))
    scen = run.split("-")[-1]
    sid = io.open(sidf).read().strip()
    step = -1
    acc = {}
    for typ, data in con.execute("select type,data from session_message where session_id=? order by seq", (sid,)):
        d = json.loads(data)
        if typ == "user":
            # шаг определяется по тексту запроса: повторно отправленный запрос остаётся тем же шагом
            txt = (d.get("text") or "").strip().lstrip('"').strip()[:60]
            new = PROMPTS.get(txt, step + 1)
            if new == step:
                acc[step]["resent"] += 1
                continue
            step = new
            acc[step] = dict(resent=0, cost=0.0, calls=0, input=0, cache_read=0, output=0, reasoning=0, tools={}, t0=d["time"]["created"], t1=d["time"]["created"])
        elif typ == "assistant" and step >= 0:
            a = acc[step]
            t = d.get("tokens") or {}
            a["calls"] += 1
            a["cost"] += d.get("cost") or 0
            a["input"] += t.get("input", 0)
            a["cache_read"] += (t.get("cache") or {}).get("read", 0)
            a["output"] += t.get("output", 0)
            a["reasoning"] += t.get("reasoning", 0)
            a["t1"] = max(a["t1"], d["time"].get("completed") or d["time"]["created"])
            for c in d.get("content") or []:
                if isinstance(c, dict) and c.get("type") in ("tool", "tool-call", "tool_use"):
                    name = c.get("tool") or c.get("name") or "?"
                    a["tools"][name] = a["tools"].get(name, 0) + 1
    wd = os.path.join(ROOT, "runs", run)
    log = subprocess.run(["git", "-C", wd, "log", "--reverse", "--format=%H %s"], capture_output=True, text=True).stdout.split("\n")
    commits = {l.split(" ", 2)[2]: l.split(" ")[0] for l in log if l.strip()}
    for st, a in sorted(acc.items()):
        nn = f"{st:02d}"
        files = add = dele = 0
        h = commits.get(nn)
        if h:
            for l in subprocess.run(["git", "-C", wd, "show", "--numstat", "--format=", h], capture_output=True, text=True).stdout.split("\n"):
                p = l.split("\t")
                if len(p) == 3 and p[0].isdigit():
                    files += 1; add += int(p[0]); dele += int(p[1])
        rows.append(dict(run=run, scenario=scen, step=nn, calls=a["calls"], input=a["input"], cache_read=a["cache_read"],
                         output=a["output"], reasoning=a["reasoning"], cost=round(a["cost"], 4), out_total=a["output"] + a["reasoning"],
                         seconds=round((a["t1"] - a["t0"]) / 1000), resent=a["resent"], files=files, added=add, deleted=dele,
                         tools=";".join(f"{k}:{v}" for k, v in sorted(a["tools"].items()))))
out = os.path.join(HERE, "results-oc.csv")
with io.open(out, "w", encoding="utf-8-sig", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0].keys()) if rows else ["run"])
    w.writeheader(); w.writerows(rows)
for r in rows:
    print(f"{r['run']:26} {r['step']} calls={r['calls']:3} out={r['output']:6} reas={r['reasoning']:6} in={r['input']:7} cache={r['cache_read']:8} files={r['files']:3} +{r['added']} -{r['deleted']} {r['seconds']}s resent={r['resent']}")
