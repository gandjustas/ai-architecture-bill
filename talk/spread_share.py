"""Сколько кода меняет одно изменение и какая это доля проекта (вслепую, шаги 01-10).
Только чтение git в experiment/runs. Считаются только файлы кода, как на слайде 13:
.ts/.mts/.cts/.js/.mjs/.cjs/.sql, без тестов (TEST_RE из talk_data.py), без package-lock и node_modules.
  files       - файлов кода изменено коммитом 'step NN'
  bf          - файлов кода в проекте до изменения (git ls-tree коммита перед 'step NN')
  lines       - строк изменено: сумма по файлам кода max(добавлено, удалено)
  bl          - строк кода в проекте до изменения
Статистика: по прогону медиана по шагам 01-10, затем медиана по 11 группам; доли - медиана долей.
Шаг 09 - значения шага, затем медиана по группам."""
import json, os, re, subprocess, statistics as st, sys
sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
EXP = os.path.join(ROOT, "experiment")
SKIP = ("package-lock.json", "node_modules/")
TEST_RE = re.compile(r"(^|/)(tests?|__tests__)/|\.(test|spec)\.|(^|/)(vitest|jest)\.config\.|tsconfig\.test\.json$", re.I)
CODE_EXT = (".ts", ".mts", ".cts", ".js", ".mjs", ".cjs", ".sql")
groups = json.load(open(os.path.join(HERE, "data.json"), encoding="utf-8"))["meta"]["groups"]


def git(wd, *a):
    return subprocess.run(["git", "-C", wd, *a], capture_output=True, text=True, encoding="utf-8").stdout


def code(p):
    return p.lower().endswith(CODE_EXT) and not any(s in p for s in SKIP) and not TEST_RE.search(p)


def run_info(name):
    wd = os.path.join(EXP, "runs", name)
    out = git(wd, "log", "--numstat", "--no-renames", "--format=@@%H%x09%s", "--reverse")
    commits, size = [], {}
    for line in out.splitlines():
        if line.startswith("@@"):
            sha, subj = line[2:].split("\t", 1); commits.append(dict(sha=sha, subj=subj.strip(), files=[]))
        elif line.strip() and commits:
            p = line.split("\t")
            if len(p) == 3:
                a = int(p[0]) if p[0].isdigit() else 0; b = int(p[1]) if p[1].isdigit() else 0
                commits[-1]["files"].append((a, b, p[2]))
    steps, prev = {}, None
    for c in commits:
        before_lines = sum(v for p, v in size.items() if code(p))
        before_files = sum(1 for p in git(wd, "ls-tree", "-r", "--name-only", prev).splitlines() if code(p)) if prev else 0
        for a, b, p in c["files"]:
            size[p] = size.get(p, 0) + a - b
        m = re.fullmatch(r"step (\d\d)", c["subj"])
        if m:
            fl = [(a, b) for a, b, p in c["files"] if code(p)]
            steps[m.group(1)] = dict(files=len(fl), lines=sum(max(a, b) for a, b in fl), bf=before_files, bl=before_lines)
        prev = c["sha"]
    head = sum(1 for p in git(wd, "ls-tree", "-r", "--name-only", "HEAD").splitlines() if code(p))
    return steps, head, sum(v for p, v in size.items() if code(p))


res, per = {}, {}
for v in ("simple", "free", "hex"):
    per[v] = {}
    for gk, g in groups.items():
        s, head_files, head_lines = run_info(g["blind_runs"].format(v=v))
        rows = [dict(s[f"{i:02d}"]) for i in range(1, 11)]
        for r in rows:
            r["fsh"] = r["files"] / r["bf"]; r["lsh"] = r["lines"] / r["bl"]
        per[v][gk] = dict({k: st.median(r[k] for r in rows) for k in ("files", "bf", "fsh", "lines", "bl", "lsh")},
                          s9=rows[8], head_files=head_files, head_lines=head_lines)
    M = lambda k, src=None: st.median((p if src is None else p[src])[k] for p in per[v].values())
    res[v] = dict(**{k: M(k) for k in ("files", "bf", "fsh", "lines", "bl", "lsh")},
                  s9={k: M(k, "s9") for k in ("files", "bf", "fsh", "lines", "bl", "lsh")})

cnt = dict(groups=len(groups))
for k, a in (("fsh", "files"), ("lsh", "lines")):
    cnt[k + "_hex_less"] = sum(1 for gk in groups if per["hex"][gk][k] < per["simple"][gk][k])
    cnt[a + "_hex_more"] = sum(1 for gk in groups if per["hex"][gk][a] > per["simple"][gk][a])
    cnt[a + "9_hex_more"] = sum(1 for gk in groups if per["hex"][gk]["s9"][a] > per["simple"][gk]["s9"][a])
    cnt[k + "9_hex_less"] = sum(1 for gk in groups if per["hex"][gk]["s9"][k] < per["simple"][gk]["s9"][k])

for v, r in res.items():
    print(f"{v:6} all: files {r['files']} of {r['bf']} ({r['fsh']*100:.1f}%), lines {r['lines']} of {r['bl']} ({r['lsh']*100:.1f}%)")
    s9 = r["s9"]; print(f"{'':6} 09:  files {s9['files']} of {s9['bf']} ({s9['fsh']*100:.1f}%), lines {s9['lines']} of {s9['bl']} ({s9['lsh']*100:.1f}%)")
print(cnt)
for gk in groups:
    h, s = per["hex"][gk], per["simple"][gk]
    print(f"{gk:14} simple head {s['head_files']} f/{s['head_lines']} l | hex head {h['head_files']} f/{h['head_lines']} l, before09 {h['s9']['bf']} f, step09 {h['s9']['files']} f/{h['s9']['lines']} l")
json.dump(dict(note=__doc__, counts=cnt, **res, per_group={v: {gk: dict(x, s9=x["s9"]) for gk, x in per[v].items()} for v in per}),
          open(os.path.join(HERE, "spread_share.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
