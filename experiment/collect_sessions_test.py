"""Снимает расход токенов по шагам из журналов сессий приложения Claude и
объединяет с git numstat по коммитам 'step NN' в runs/<run>.
usage: python collect_sessions.py <папка с журналами *.jsonl>
Пишет results-sessions.csv рядом со скриптом.
"""
import csv, glob, io, json, os, re, subprocess, sys

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.dirname(os.path.abspath(__file__))
LOGS = sys.argv[1]
SKIP = ("package-lock.json", "node_modules/")

# маркер шага = первая строка файла запроса
markers = {}
for f in sorted(glob.glob(os.path.join(ROOT, "prompts", "[0-9][0-9]-*.md"))):
    nn = os.path.basename(f)[:2]
    first = io.open(f, encoding="utf-8").read().strip().splitlines()[0].strip()
    markers.setdefault(nn, first)


def text_of(msg):
    c = msg.get("content")
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        if any(isinstance(x, dict) and x.get("type") == "tool_result" for x in c):
            return None
        return "\n".join(x.get("text", "") for x in c if isinstance(x, dict) and x.get("type") == "text")
    return None


def step_of(text):
    for nn, m in markers.items():
        if m in text:
            return nn
    return None


def numstat(run, nn):
    wd = os.path.join(ROOT, "runs-test", run)
    sha = subprocess.run(["git", "-C", wd, "log", "--format=%H", "--grep", f"^step {nn}$", "-1"],
                         capture_output=True, text=True).stdout.strip()
    if not sha:
        return 0, 0, 0
    out = subprocess.run(["git", "-C", wd, "show", "--numstat", "--format=", sha],
                         capture_output=True, text=True, encoding="utf-8", errors="replace").stdout
    files = added = deleted = 0
    for line in out.splitlines():
        p = line.split("\t")
        if len(p) != 3 or any(s in p[2] for s in SKIP):
            continue
        files += 1
        added += int(p[0]) if p[0].isdigit() else 0
        deleted += int(p[1]) if p[1].isdigit() else 0
    return files, added, deleted


rows = []
for f in sorted(glob.glob(os.path.join(LOGS, "*.jsonl"))):
    run = None
    cur = None
    steps = {}  # nn -> dict(ids={id: usage}, tools={}, t0, t1)
    for line in io.open(f, encoding="utf-8", errors="replace"):
        try:
            o = json.loads(line)
        except Exception:
            continue
        t = o.get("type")
        m = o.get("message") or {}
        if t == "user":
            txt = text_of(m)
            if not txt:
                continue
            if run is None:
                r = re.search(r"experiment.runs-test.([a-z]+-[a-z]+-[a-z]+)", txt)
                if r:
                    run = r.group(1)
            nn = step_of(txt)
            if nn and nn not in steps:
                cur = nn
                steps[nn] = dict(ids={}, tools={}, t0=o.get("timestamp"), t1=o.get("timestamp"))
        elif t == "assistant" and cur:
            s = steps[cur]
            u = m.get("usage") or {}
            mid = m.get("id") or o.get("uuid")
            prev = s["ids"].get(mid)
            if prev is None or (u.get("output_tokens") or 0) >= (prev.get("output_tokens") or 0):
                s["ids"][mid] = u
            for x in m.get("content") or []:
                if isinstance(x, dict) and x.get("type") == "tool_use":
                    s["tools"][x.get("name")] = s["tools"].get(x.get("name"), 0) + 1
            s["t1"] = o.get("timestamp") or s["t1"]
    if not run or len(steps) < 2:
        continue
    model, effort, scen = run.split("-", 2)
    for nn in sorted(steps):
        s = steps[nn]
        us = list(s["ids"].values())
        g = lambda k: sum((u.get(k) or 0) for u in us)
        files, added, deleted = numstat(run, nn)
        other = {k: v for k, v in s["tools"].items() if k not in ("Read", "Write", "Edit", "Glob", "Grep")}
        rows.append(dict(run=run, model=model, effort=effort, scenario=scen, step=nn, calls=len(us),
                         input_total=g("input_tokens") + g("cache_creation_input_tokens") + g("cache_read_input_tokens"),
                         input_uncached=g("input_tokens"), cache_write=g("cache_creation_input_tokens"),
                         cache_read=g("cache_read_input_tokens"), output=g("output_tokens"),
                         tool_calls=sum(s["tools"].values()),
                         other_tools=" ".join(f"{k}:{v}" for k, v in sorted(other.items())),
                         files=files, added=added, deleted=deleted, log=os.path.basename(f)[:8]))

rows.sort(key=lambda r: (r["model"], r["effort"], r["scenario"], r["step"]))
cols = list(rows[0].keys())
with io.open(os.path.join(ROOT, "results-sessions-test.csv"), "w", encoding="utf-8-sig", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=cols)
    w.writeheader()
    w.writerows(rows)
runs = sorted({r["run"] for r in rows})
print(len(runs), "runs")
for run in runs:
    rs = [r for r in rows if r["run"] == run]
    print(run, rs[0]["log"], "steps:", " ".join(r["step"] for r in rs),
          "| out:", sum(r["output"] for r in rs), "in:", sum(r["input_total"] for r in rs),
          "| other tools:", "; ".join(f"{r['step']}={r['other_tools']}" for r in rs if r["other_tools"]))
