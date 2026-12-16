# Данные для слайдов с кодом: дерево файлов и дифф шага 09 у Opus high вслепую.
# usage: python code_data.py  -> talk/code_slides.json
import json, os, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
RUNS = os.path.join(HERE, "..", "experiment", "runs")
SKIP = ("package-lock.json", "node_modules/")


def git(run, *a):
    return subprocess.run(["git", "-C", os.path.join(RUNS, run), *a], capture_output=True, text=True, encoding="utf-8", check=True).stdout


def tree(run):
    out = []
    for p in git(run, "ls-tree", "-r", "--name-only", "HEAD").splitlines():
        if any(s in p for s in SKIP):
            continue
        out.append({"path": p, "lines": len(git(run, "show", "HEAD:" + p).splitlines())})
    return out


def step(run, n):
    rev = git(run, "log", "--format=%H", "--grep", "^step %02d$" % n).strip()
    files = []
    for l in git(run, "show", "--numstat", "--no-renames", "--format=", rev).splitlines():
        a, d, p = l.split("\t")
        if any(s in p for s in SKIP):
            continue
        files.append({"path": p, "added": int(a), "deleted": int(d)})
    return files


res = {}
for v in ("simple", "hex"):
    run = "opus-high-" + v
    res[v] = {"run": run, "tree": tree(run), "step09": step(run, 9)}
json.dump(res, open(os.path.join(HERE, "code_slides.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
for v in res:
    print(v, len(res[v]["tree"]), "files,", len(res[v]["step09"]), "changed on step 09")
