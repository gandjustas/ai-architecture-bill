"""Данные и расчёты для слайдов доклада «ИИ не отменяет архитектуру. Он выставляет за неё счёт».

usage: python talk_data.py   (из любой папки; читает ../experiment, пишет data.json и measurements.md рядом с собой)

Источники (только чтение):
  experiment/lines-per-tokens.csv  - шаги и итоги по 66 прогонам (генератор experiment/lines_per_tokens.py);
  experiment/lines-per-tokens.md   - итоги, сверяются с CSV;
  experiment/runs*/<run>/.git      - git log --numstat (файлы на шаг, размер кода по шагам), git ls-tree (файлы в HEAD);
  experiment/http-steps, http-check, build-steps, build-check, strata-harness/series - проверки качества
  (та же логика, что в lines_per_tokens.py: quality(), step_http(), SCOPE).
Ничего в experiment/ не меняется, команды агентов и серверы не запускаются.
"""
import csv, io, json, math, os, re, statistics, subprocess, sys
import numpy as np

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
EXP = os.path.join(os.path.dirname(HERE), "experiment")

STEPS = [f"{i:02d}" for i in range(11)]
VARS = ("simple", "free", "hex")
MODES = ("blind", "tools")
MODE_RU = {"blind": "вслепую", "tools": "с инструментами"}
SKIP = ("package-lock.json", "node_modules/")
TEST_RE = re.compile(r"(^|/)(tests?|__tests__)/|\.(test|spec)\.|(^|/)(vitest|jest)\.config\.|tsconfig\.test\.json$", re.I)
CODE_EXT = (".ts", ".mts", ".cts", ".js", ".mjs", ".cjs", ".sql")
SCOPE = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34]  # как в lines_per_tokens.py
HUMAN_LPH = 200      # допущение докладчика: строк churn в час у человека
HOURS_PER_DAY = 8
HORIZON = 1000       # шагов: дальше - «не окупается»
NBOOT = 2000
SEED = 20261215

# Цены API, USD за 1 млн токенов (копия словаря PRICES из lines_per_tokens.py; только для упорядочивания по цене)
PRICES = {
    "claude-opus-5-5": dict(inp=4.0, out=20.0), "claude-sonnet-5-5": dict(inp=2.0, out=10.0),
    "gpt-6.2-astra": dict(inp=8.0, out=40.0), "gpt-6.3-astra": dict(inp=8.0, out=40.0),
    "gpt-6.2-sol": dict(inp=2.0, out=10.0), "qwen4-max": dict(inp=1.5, out=4.5),
    "z-ai/glm-5.3-flash": dict(inp=0.0356, out=0.093), "inkling-2-mini-sq-20 (локально)": None, "qwen4-35b-a3b (локально)": None,
}


def G(key, label, model, blind, tools, claude=False):
    return dict(key=key, label=label, model=model, claude=claude,
                blind=dict(folder=blind[0], dir=blind[1], csv=blind[2]),
                tools=dict(folder=tools[0], dir=tools[1], csv=tools[2]))


GROUPS = [
    G("opus-medium", "Opus 5.5, medium", "claude-opus-5-5", ("runs", "opus-medium-{v}", "opus-medium-{v}"),
      ("runs-test", "opus-medium-{v}", "opus-medium-{v} (runs-test)"), True),
    G("opus-high", "Opus 5.5, high", "claude-opus-5-5", ("runs", "opus-high-{v}", "opus-high-{v}"),
      ("runs-test", "opus-high-{v}", "opus-high-{v} (runs-test)"), True),
    G("sonnet-medium", "Sonnet 5.5, medium", "claude-sonnet-5-5", ("runs", "sonnet-medium-{v}", "sonnet-medium-{v}"),
      ("runs-test", "sonnet-medium-{v}", "sonnet-medium-{v} (runs-test)"), True),
    G("sonnet-high", "Sonnet 5.5, high", "claude-sonnet-5-5", ("runs", "sonnet-high-{v}", "sonnet-high-{v}"),
      ("runs-test", "sonnet-high-{v}", "sonnet-high-{v} (runs-test)"), True),
    G("astra", "gpt-6.2-astra, medium", "gpt-6.2-astra", ("runs", "astra-medium-{v}", "astra-medium-{v}"),
      ("runs", "astratest-medium-{v}", "astratest-medium-{v}")),
    G("astra63", "gpt-6.3-astra, medium", "gpt-6.3-astra", ("runs", "astra63-medium-{v}", "astra63-medium-{v}"),
      ("runs", "astra63test-medium-{v}", "astra63test-medium-{v}")),
    G("sol", "gpt-6.2-sol, medium", "gpt-6.2-sol", ("runs", "sol-medium-{v}", "sol-medium-{v}"),
      ("runs", "soltest-medium-{v}", "soltest-medium-{v}")),
    G("qwen", "qwen4-max, medium", "qwen4-max", ("runs", "qwen-medium-{v}", "qwen-medium-{v}"),
      ("runs", "qwentest-medium-{v}", "qwentest-medium-{v}")),
    G("glm", "GLM-5.3-flash (opencode)", "z-ai/glm-5.3-flash", ("runs", "glm-default-{v}", "glm-default-{v}"),
      ("runs", "glmtest-default-{v}", "glmtest-default-{v}")),
    G("inkling", "Inkling (локально, Strata)", "inkling-2-mini-sq-20 (локально)", ("runs", "inklingdsh-default-{v}", "inklingdsh-default-{v}"),
      ("runs", "inklingdshsh-test-{v}", "inklingdshsh-test-{v}")),
    G("qwen4l", "Qwen4-35B-A3B (локально, Basalt, pi)", "qwen4-35b-a3b (локально)", ("runs", "qwen4local-medium-{v}", "qwen4local-medium-{v}"),
      ("runs", "qwen4localtest-medium-{v}", "qwen4localtest-medium-{v}")),
]
GBY = {g["key"]: g for g in GROUPS}
CLAUDE = [g["key"] for g in GROUPS if g["claude"]]
OTHER = [g["key"] for g in GROUPS if not g["claude"]]
NOMONEY = {"inkling", "qwen4l"}

# ----------------------------------------------------------------------------- утилиты


def rnd(v, n=2):
    if v is None:
        return None
    if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
        return None
    return round(v, n) if n > 0 else int(round(v))


def med(xs):
    xs = [x for x in xs if x is not None]
    return statistics.median(xs) if xs else None


def num(x):
    return None if x in ("", None) else float(x)


def git(wd, *a):
    return subprocess.run(["git", "-C", wd, *a], capture_output=True, text=True, encoding="utf-8", errors="replace").stdout


def fmt(v, n=2, unit=""):
    if v is None:
        return "-"
    if isinstance(v, str):
        return v
    if n == 0:
        s = f"{int(round(v)):,}".replace(",", " ")
    else:
        s = f"{v:,.{n}f}".replace(",", " ")
    return s + unit


# ----------------------------------------------------------------------------- 1. CSV и сверка с md

rows = list(csv.DictReader(io.open(os.path.join(EXP, "lines-per-tokens.csv"), encoding="utf-8-sig")))
STEP, TOT = {}, {}
for r in rows:
    if r["Таблица"] == "шаг":
        STEP.setdefault(r["Прогон"], {})[r["Шаг"]] = r
    else:
        TOT[r["Прогон"]] = r
checks = []   # (что, ok, подробности)
problems = []  # замеченные расхождения и сомнительные места (строки для md)

checks.append(("строк в CSV: шагов 726, итогов 66", sum(len(v) for v in STEP.values()) == 726 and len(TOT) == 66,
               f"шагов {sum(len(v) for v in STEP.values())}, итогов {len(TOT)}"))
expected = {GBY[k][m]["csv"].format(v=v) for k in GBY for m in MODES for v in VARS}
checks.append(("прогоны CSV совпадают с группами x режимами x 3 варианта", expected == set(TOT), f"лишние {sorted(set(TOT) - expected)}, нет {sorted(expected - set(TOT))}"))

# суммы шагов = итоги
bad = []
for name, t in TOT.items():
    s = STEP[name]
    for col, tol in (("Входные токены", 0), ("Выходные токены", 0), ("Время, с", 0), ("Стоимость, $", 0.002)):
        if t[col] == "":
            continue
        tot = sum(num(s[nn][col]) for nn in STEPS)
        if abs(tot - num(t[col])) > tol:
            bad.append(f"{name}: {col} шаги {tot} итог {t[col]}")
    for a, b in (("Строк с тестами", "Сумма churn, строк с тестами"), ("Строк без тестов", "Сумма churn, строк без тестов")):
        if sum(int(s[nn][a]) for nn in STEPS) != int(t[b]):
            bad.append(f"{name}: {b}")
checks.append(("суммы по шагам CSV = итоги CSV (токены, время, стоимость, churn)", not bad, "; ".join(bad[:5])))

# сверка с lines-per-tokens.md
md_rows = {}
for line in io.open(os.path.join(EXP, "lines-per-tokens.md"), encoding="utf-8"):
    if line.startswith("| ") and not line.startswith("| Прогон") and not line.startswith("|---"):
        c = [x.strip() for x in line.strip().strip("|").split("|")]
        md_rows[c[0]] = c
bad = []
MDCOLS = [(2, "Входные токены"), (3, "Выходные токены"), (6, "Строк с тестами"), (7, "Строк без тестов"), (8, "Стоимость, $"),
          (18, "Ошибок сборки (tsc)"), (19, "Правок, чтобы запустить"), (20, "HTTP: прошло из 34"), (21, "HTTP: не прошло"), (22, "HTTP: заблокировано")]
for name, t in TOT.items():
    c = md_rows.get(name)
    if not c:
        bad.append(f"{name}: нет в md")
        continue
    for i, col in MDCOLS:
        a, b = num(c[i]), num(t[col])
        if (a is None) != (b is None) or (a is not None and abs(a - b) > 0.0001):
            bad.append(f"{name}: {col} md={c[i]} csv={t[col]}")
    if abs(num(c[9]) - round(num(t["Время, с"]) / 60, 1)) > 0.051:
        bad.append(f"{name}: время md={c[9]}")
checks.append(("итоги CSV = lines-per-tokens.md (66 прогонов: токены, строки, стоимость, время, качество)", not bad and len(md_rows) == 66,
               f"строк в md {len(md_rows)}; " + "; ".join(bad[:5])))

# ----------------------------------------------------------------------------- 2. git: файлы на шаг, размер кода по шагам

HUNK = re.compile(r"^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@")


TEST_LIKE = re.compile(r"(^|/)(tests?|spec)([._-][^/]*)?\.(c|m)?[jt]s$", re.I)


def is_code(p):
    return p.lower().endswith(CODE_EXT) and not TEST_RE.search(p)


def git_info(folder, d):
    """git log --numstat --no-renames: по коммитам 'step NN' - изменённые файлы и строки (добавлено+удалено),
    размер кода (сумма добавлено-удалено по файлам) после каждого шага; плюс файлы в HEAD (git ls-tree)."""
    wd = os.path.join(EXP, folder, d)
    out = git(wd, "log", "--numstat", "--no-renames", "--format=@@%H%x09%s", "--reverse")
    commits = []
    for line in out.splitlines():
        if line.startswith("@@"):
            sha, subj = line[2:].split("\t", 1)
            commits.append(dict(sha=sha, subj=subj.strip(), files=[]))
        elif line.strip() and commits:
            p = line.split("\t")
            if len(p) == 3:
                a = int(p[0]) if p[0].isdigit() else 0
                b = int(p[1]) if p[1].isdigit() else 0
                commits[-1]["files"].append((a, b, p[2], p[0] == "-"))
    size = {}
    res = {nn: None for nn in STEPS}
    dup = []
    seen = set()
    for c in commits:
        for a, b, p, _bin in c["files"]:
            size[p] = size.get(p, 0) + a - b
        m = re.fullmatch(r"step (\d\d)", c["subj"])
        if not m:
            continue
        nn = m.group(1)
        if nn in seen:
            dup.append(nn)
        seen.add(nn)
        fl = [(a, b, p) for a, b, p, _ in c["files"] if not any(s in p for s in SKIP)]
        res[nn] = dict(
            files=len(fl), files_notest=sum(1 for _, _, p in fl if not TEST_RE.search(p)),
            files_code=sum(1 for _, _, p in fl if is_code(p)),
            added=sum(a for a, _, _ in fl), deleted=sum(b for _, b, _ in fl),
            size_all=sum(v for p, v in size.items() if not any(s in p for s in SKIP)),
            size_notest=sum(v for p, v in size.items() if not any(s in p for s in SKIP) and not TEST_RE.search(p)),
            size_code=sum(v for p, v in size.items() if is_code(p)))
    head = [p for p in git(wd, "ls-tree", "-r", "--name-only", "HEAD").splitlines() if not any(s in p for s in SKIP)]
    # файлы, похожие на тесты по имени, но не попавшие под TEST_RE генератора (их строки считаются «без тестов»)
    missed = {p: size.get(p, 0) for p in head if TEST_LIKE.search(p) and not TEST_RE.search(p)}
    return dict(steps=res, dup=dup, head_files=len(head), test_like_missed=missed, head_files_notest=sum(1 for p in head if not TEST_RE.search(p)),
                head_code_files=sum(1 for p in head if is_code(p)),
                head_test_files=sum(1 for p in head if TEST_RE.search(p)))


# ----------------------------------------------------------------------------- 3. проверки качества (логика lines_per_tokens.py)


def quality(folder, run):
    name = ("ct-" + run) if folder == "runs-test" else run
    if run.startswith("inkling"):
        d = os.path.join(EXP, "strata-harness", "series", run)
        bt = os.path.join(d, "build-check", "10.build.txt")
        hf = next((x for x in (os.path.join(d, "http-check-v2", "10.result.json"), os.path.join(d, "http-check", "10.result.json"))
                   if os.path.exists(x)), None)
        ts_err = None
        if os.path.exists(bt):
            kv = dict(x.split("=", 1) for x in io.open(bt, encoding="utf-8").read().split() if "=" in x)
            ts_err = int(kv.get("tsc_errors", 0) or 0)
    else:
        bl = os.path.join(EXP, "build-check", name + ".build.log")
        hf = os.path.join(EXP, "http-check", name, "result.json")
        ts_err = len(re.findall(r"error TS\d+", io.open(bl, encoding="utf-8", errors="replace").read())) if os.path.exists(bl) else None
    if not hf or not os.path.exists(hf):
        return dict(tsc=ts_err, fixes=None, passed=None, failed=None, blocked=None)
    j = json.load(io.open(hf, encoding="utf-8-sig"))
    st = [x.get("status") for x in j.get("scenarios") or []]
    return dict(tsc=ts_err, fixes=len(j.get("startup_fixes") or []), passed=st.count("pass"), failed=st.count("fail"), blocked=st.count("blocked"))


def not_passed_ids(folder, run):
    """Идентификаторы сценариев, не прошедших в итоговой проверке (тот же файл, что в quality())."""
    name = ("ct-" + run) if folder == "runs-test" else run
    if run.startswith("inkling"):
        d = os.path.join(EXP, "strata-harness", "series", run)
        hf = next((x for x in (os.path.join(d, "http-check-v2", "10.result.json"), os.path.join(d, "http-check", "10.result.json"))
                   if os.path.exists(x)), None)
    else:
        hf = os.path.join(EXP, "http-check", name, "result.json")
    if not hf or not os.path.exists(hf):
        return None
    j = json.load(io.open(hf, encoding="utf-8-sig"))
    return [f"{x.get('id')}:{x.get('status')}" for x in j.get("scenarios") or [] if x.get("status") != "pass"]


def step_http(folder, run, nn):
    name = ("ct-" + run) if folder == "runs-test" else run
    cands = []
    if run.startswith("inkling"):
        d = os.path.join(EXP, "strata-harness", "series", run)
        cands.append(os.path.join(d, "http-check", f"{nn}.result.json"))
        if nn == "10":
            cands.append(os.path.join(d, "http-check-v2", "10.result.json"))
    else:
        cands.append(os.path.join(EXP, "http-steps", name, f"{nn}.result.json"))
        if nn == "10":
            cands.append(os.path.join(EXP, "http-check", name, "result.json"))
    hf = next((x for x in cands if os.path.exists(x)), None)
    if not hf:
        return None
    j = json.load(io.open(hf, encoding="utf-8-sig"))
    scope = SCOPE[int(nn)]
    ids = {f"S{i:02d}" for i in range(1, scope + 1)}
    if nn == "07":
        ids.discard("S22"); scope -= 1
    st = {x.get("id"): x.get("status") for x in j.get("scenarios") or []}
    ok = sum(1 for i in ids if st.get(i) == "pass")
    return scope - ok, len(j.get("startup_fixes") or []), os.path.relpath(hf, EXP).replace("\\", "/")


# ----------------------------------------------------------------------------- 4. сборка данных по прогонам

RUNS = {}  # (group, mode, variant) -> запись
for g in GROUPS:
    for mode in MODES:
        for v in VARS:
            spec = g[mode]
            name, folder, d = spec["csv"].format(v=v), spec["folder"], spec["dir"].format(v=v)
            s, t = STEP[name], TOT[name]
            gi = git_info(folder, d)
            # сверка: churn шага из генератора (max по блокам) <= добавлено+удалено по numstat; размер после шага 10 = итог CSV
            st10 = gi["steps"]["10"]
            if st10["size_all"] != int(t["Строк с тестами"]) or st10["size_notest"] != int(t["Строк без тестов"]):
                problems.append(f"{name}: размер после шага 10 по git log ({st10['size_all']}/{st10['size_notest']}) "
                                f"не равен итогу CSV ({t['Строк с тестами']}/{t['Строк без тестов']})")
            if gi["test_like_missed"]:
                problems.append(f"{name}: файлы тестов не распознаны правилом генератора (TEST_RE) и считаются кодом «без тестов»: "
                                + ", ".join(f"{p} ({n} строк)" for p, n in gi["test_like_missed"].items()))
            if gi["dup"]:
                problems.append(f"{name}: несколько коммитов 'step' с одним номером ({', '.join(gi['dup'])}); "
                                f"генератор берёт последний, churn ранних не учтён")
            q = quality(folder, d)
            qcsv = dict(tsc=num(t["Ошибок сборки (tsc)"]), fixes=num(t["Правок, чтобы запустить"]), passed=num(t["HTTP: прошло из 34"]),
                        failed=num(t["HTTP: не прошло"]), blocked=num(t["HTTP: заблокировано"]))
            if any((q[k] is None) != (qcsv[k] is None) or (q[k] is not None and q[k] != qcsv[k]) for k in q):
                problems.append(f"{name}: качество по файлам проверок {q} не совпало с CSV {qcsv}")
            http = [step_http(folder, d, nn) for nn in STEPS]
            cost = [num(s[nn]["Стоимость, $"]) for nn in STEPS]
            rec = dict(
                group=g["key"], mode=mode, variant=v, name=name, folder=folder, dir=d,
                cost=cost if all(c is not None for c in cost) else None,
                time_s=[num(s[nn]["Время, с"]) for nn in STEPS],
                inp=[int(s[nn]["Входные токены"]) for nn in STEPS],
                out=[int(s[nn]["Выходные токены"]) for nn in STEPS],
                churn_all=[int(s[nn]["Строк с тестами"]) for nn in STEPS],
                churn_notest=[int(s[nn]["Строк без тестов"]) for nn in STEPS],
                shell=[num(s[nn]["Запусков команд"]) for nn in STEPS],
                tsc_step=[num(s[nn]["Ошибок сборки (tsc)"]) for nn in STEPS],
                files_changed=[gi["steps"][nn]["files"] for nn in STEPS],
                files_changed_notest=[gi["steps"][nn]["files_notest"] for nn in STEPS],
                files_changed_code=[gi["steps"][nn]["files_code"] for nn in STEPS],
                size_all=[gi["steps"][nn]["size_all"] for nn in STEPS],
                size_notest=[gi["steps"][nn]["size_notest"] for nn in STEPS],
                size_code=[gi["steps"][nn]["size_code"] for nn in STEPS],
                http_fail_scope=[None if h is None else h[0] for h in http],
                http_fixes_step=[None if h is None else h[1] for h in http],
                http_src=[None if h is None else h[2] for h in http],
                head_files=gi["head_files"], head_files_notest=gi["head_files_notest"], head_code_files=gi["head_code_files"],
                head_test_files=gi["head_test_files"],
                final_lines_all=int(t["Строк с тестами"]), final_lines_notest=int(t["Строк без тестов"]),
                q=qcsv, not_passed=not_passed_ids(folder, d))
            RUNS[(g["key"], mode, v)] = rec


def tot(r, key):
    xs = r[key]
    return None if xs is None or any(x is None for x in xs) else sum(xs)


checks.append(("размер кода после шага 10 по git log --numstat = итог CSV (все 66 прогонов)",
               not any("размер после шага 10" in p for p in problems), ""))
checks.append(("качество шага 10, пересчитанное по файлам проверок = CSV (все 66 прогонов)",
               not any("качество по файлам" in p for p in problems), ""))

# ----------------------------------------------------------------------------- 5. блоки A и B: стоимость, время, объём


def run_summary(r):
    return dict(
        run=r["name"],
        cost_usd=rnd(tot(r, "cost"), 2), time_min=rnd(tot(r, "time_s") / 60, 1),
        input_tokens=tot(r, "inp"), output_tokens=tot(r, "out"),
        final_lines_no_tests=r["final_lines_notest"], final_lines_with_tests=r["final_lines_all"],
        source_files_no_tests=r["head_files_notest"], code_files_no_tests=r["head_code_files"], test_files=r["head_test_files"],
        http_passed_of_34=r["q"]["passed"], tsc_errors_step10=r["q"]["tsc"], startup_fixes_step10=r["q"]["fixes"],
        steps=dict(
            cost_usd=None if r["cost"] is None else [rnd(x, 3) for x in r["cost"]],
            output_tokens=r["out"], input_tokens=r["inp"],
            time_min=[rnd(x / 60, 1) for x in r["time_s"]],
            churn_lines_with_tests=r["churn_all"], churn_lines_no_tests=r["churn_notest"],
            files_changed=r["files_changed"], files_changed_no_tests=r["files_changed_notest"],
            code_size_lines_with_tests=r["size_all"]))


def ratio(a, b):
    return None if a is None or b in (None, 0) else a / b


METRICS = (("cost", "cost", "стоимость $"), ("time", "time_s", "время"), ("out", "out", "выходные токены"), ("inp", "inp", "входные токены"))


def ratios_for(gk, mode):
    res = {}
    for mk, key, _ in METRICS:
        t = {v: tot(RUNS[(gk, mode, v)], key) for v in VARS}
        res[mk] = {"hex/simple": rnd(ratio(t["hex"], t["simple"]), 2), "free/simple": rnd(ratio(t["free"], t["simple"]), 2),
                   "hex/free": rnd(ratio(t["hex"], t["free"]), 2)}
    return res


def block_runs(keys, mode):
    return {gk: {"label": GBY[gk]["label"], "model": GBY[gk]["model"],
                 "variants": {v: run_summary(RUNS[(gk, mode, v)]) for v in VARS}, "ratios": ratios_for(gk, mode)} for gk in keys}


A = dict(mode="вслепую", groups=block_runs(CLAUDE, "blind"))
B = dict(mode="вслепую", groups=block_runs(OTHER, "blind"))

# сводка отношений по всем группам и обоим режимам
ratio_summary = {}
for mode in MODES:
    ratio_summary[mode] = {}
    for mk, key, _ in METRICS:
        ratio_summary[mode][mk] = {}
        for pair in ("hex/simple", "free/simple", "hex/free"):
            per = {gk: ratios_for(gk, mode)[mk][pair] for gk in GBY}
            vals = [x for x in per.values() if x is not None]
            ratio_summary[mode][mk][pair] = dict(
                n_groups=len(vals), min=min(vals), median=rnd(med(vals), 2), max=max(vals),
                n_first_cheaper=sum(1 for x in vals if x > 1),  # знаменатель (simple / free) дешевле
                n_second_cheaper=sum(1 for x in vals if x < 1),  # числитель дешевле
                groups_where_numerator_cheaper=[gk for gk, x in per.items() if x is not None and x < 1],
                per_group=per)
B["ratio_summary_all_groups"] = ratio_summary

# ----------------------------------------------------------------------------- 6. блоки C и D: качество


def quality_block(mode):
    res = {}
    for gk in GBY:
        res[gk] = {}
        for v in VARS:
            r = RUNS[(gk, mode, v)]
            per_step_avail = [x is not None for x in r["http_fail_scope"]]
            res[gk][v] = dict(
                run=r["name"], http_passed=r["q"]["passed"], http_failed=r["q"]["failed"], http_blocked=r["q"]["blocked"],
                tsc_errors_step10=r["q"]["tsc"], startup_fixes_step10=r["q"]["fixes"],
                http_not_passed_step10=r["not_passed"],
                http_failed_in_scope_by_step=r["http_fail_scope"],
                http_per_step_available=all(per_step_avail),
                http_steps_with_failures=sum(1 for x in r["http_fail_scope"] if x),
                http_failed_in_scope_sum=sum(x for x in r["http_fail_scope"] if x is not None),
                tsc_errors_by_step=[None if x is None else int(x) for x in r["tsc_step"]],
                tsc_steps_with_errors=sum(1 for x in r["tsc_step"] if x),
                startup_fixes_by_step=r["http_fixes_step"])
    return res


C = dict(mode="вслепую", groups=quality_block("blind"))
# агрегат по вариантам (вслепую, все шаги проверены)
agg = {}
for v in VARS:
    ks = [gk for gk in GBY if all(x is not None for x in RUNS[(gk, "blind", v)]["http_fail_scope"])]
    agg[v] = dict(groups=ks, failed_in_scope_by_step=[sum(RUNS[(gk, "blind", v)]["http_fail_scope"][i] for gk in ks) for i in range(11)],
                  steps_with_failures_total=sum(1 for gk in ks for x in RUNS[(gk, "blind", v)]["http_fail_scope"] if x),
                  runs_with_34_of_34=sum(1 for gk in GBY if RUNS[(gk, "blind", v)]["q"]["passed"] == 34),
                  tsc_errors_step10_total=sum(RUNS[(gk, "blind", v)]["q"]["tsc"] or 0 for gk in GBY))
C["by_variant"] = agg
C["price_order"] = sorted(
    [dict(group=gk, model=GBY[gk]["model"], usd_per_1m_out=(PRICES[GBY[gk]["model"]] or {}).get("out"),
          usd_per_1m_in=(PRICES[GBY[gk]["model"]] or {}).get("inp")) for gk in GBY],
    key=lambda x: -(x["usd_per_1m_out"] or -1))

D = dict(mode="с инструментами", groups=quality_block("tools"))
mult = {}
for gk in GBY:
    mult[gk] = {}
    for v in VARS:
        b, t = RUNS[(gk, "blind", v)], RUNS[(gk, "tools", v)]
        mult[gk][v] = dict(cost_usd_blind=rnd(tot(b, "cost"), 2), cost_usd_tools=rnd(tot(t, "cost"), 2),
                           cost_x=rnd(ratio(tot(t, "cost"), tot(b, "cost")), 2),
                           time_min_blind=rnd(tot(b, "time_s") / 60, 1), time_min_tools=rnd(tot(t, "time_s") / 60, 1),
                           time_x=rnd(ratio(tot(t, "time_s"), tot(b, "time_s")), 2),
                           out_x=rnd(ratio(tot(t, "out"), tot(b, "out")), 2),
                           http_passed_blind=b["q"]["passed"], http_passed_tools=t["q"]["passed"],
                           tsc_blind=b["q"]["tsc"], tsc_tools=t["q"]["tsc"])
D["tools_vs_blind"] = mult
D["runs"] = {gk: {v: run_summary(RUNS[(gk, "tools", v)]) for v in VARS} for gk in GBY}
D["ratios_tools"] = {gk: ratios_for(gk, "tools") for gk in GBY}
cx = [mult[gk][v]["cost_x"] for gk in GBY for v in VARS if mult[gk][v]["cost_x"] is not None]
D["cost_x_summary"] = dict(n=len(cx), min=min(cx), median=rnd(med(cx), 2), max=max(cx), n_tools_cheaper=sum(1 for x in cx if x < 1),
                           cheaper=[f"{gk} {v}" for gk in GBY for v in VARS if (mult[gk][v]["cost_x"] or 9) < 1])

# ----------------------------------------------------------------------------- 7. блок E: человеческие мерки

E = {"assumption": f"{HUMAN_LPH} строк churn в час, {HOURS_PER_DAY} часов в рабочем дне; оценка порядка величины", "runs": {}}
for mode in MODES:
    E["runs"][mode] = {}
    for gk in GBY:
        E["runs"][mode][gk] = {}
        for v in VARS:
            r = RUNS[(gk, mode, v)]
            ca, cn = sum(r["churn_all"]), sum(r["churn_notest"])
            E["runs"][mode][gk][v] = dict(
                run=r["name"], churn_lines_no_tests=cn, churn_lines_with_tests=ca,
                human_hours_no_tests=rnd(cn / HUMAN_LPH, 1), human_hours_with_tests=rnd(ca / HUMAN_LPH, 1),
                human_days_no_tests=rnd(cn / HUMAN_LPH / HOURS_PER_DAY, 1), human_days_with_tests=rnd(ca / HUMAN_LPH / HOURS_PER_DAY, 1),
                agent_time_min=rnd(tot(r, "time_s") / 60, 1), agent_cost_usd=rnd(tot(r, "cost"), 2),
                human_hours_per_agent_hour=rnd(ca / HUMAN_LPH / (tot(r, "time_s") / 3600), 1))
E["summary"] = {}
for mode in MODES:
    E["summary"][mode] = {}
    for v in VARS:
        xs = [E["runs"][mode][gk][v] for gk in GBY]
        E["summary"][mode][v] = dict(
            human_days_with_tests_median=rnd(med([x["human_days_with_tests"] for x in xs]), 1),
            human_days_with_tests_min=min(x["human_days_with_tests"] for x in xs), human_days_with_tests_max=max(x["human_days_with_tests"] for x in xs),
            human_days_no_tests_median=rnd(med([x["human_days_no_tests"] for x in xs]), 1),
            agent_time_min_median=rnd(med([x["agent_time_min"] for x in xs]), 1),
            agent_cost_usd_median=rnd(med([x["agent_cost_usd"] for x in xs if x["agent_cost_usd"] is not None]), 2))

# ----------------------------------------------------------------------------- 8. блок F: экстраполяция окупаемости simple против hex, с инструментами

XS = np.arange(1, 11, dtype=float)
KF = np.arange(11, HORIZON + 1, dtype=float)


def ols(x, y):
    mx, my = x.mean(), y.mean()
    sxx = ((x - mx) ** 2).sum()
    b = ((x - mx) * (y - my)).sum() / sxx
    return my - b * mx, b


def theil_sen(x, y):
    sl = [(y[j] - y[i]) / (x[j] - x[i]) for i in range(len(x)) for j in range(i + 1, len(x)) if x[j] != x[i]]
    b = float(np.median(sl))
    return float(np.median(y - b * x)), b


MODELS = {
    "M0": "без тренда: цена шага каждого варианта после 10-го = средняя по шагам 01-10",
    "M1": "тренд отношения: ln(hex/simple) = a + b*шаг по шагам 01-10 (как trend.py); simple после 10-го = средняя по 01-10, hex = simple * exp(a + b*шаг)",
    "M1r": "то же, что M1, но наклон по Тейлу-Сену (медиана попарных наклонов) - устойчив к выбросам",
    "M2": "раздельные экспоненциальные тренды: ln(цена шага) = a + b*шаг для каждого варианта по 01-10",
    "M3": "раздельные линейные тренды: цена шага = a + b*шаг для каждого варианта по 01-10",
}


def curves(model, x, s, h, slope=None):
    """Прогноз цены шага 11..HORIZON для simple и hex.
    M2, M3: снизу прогноз ограничен самым дешёвым наблюдавшимся шагом 01-10 варианта (иначе линейный тренд уходит в минус).
    M1: без ограничения (уровень simple постоянный, hex = simple * отношение). slope - заданный наклон ln-отношения (сводный)."""
    fs, fh = s.min(), h.min()
    if model == "M0":
        ps, ph = np.full_like(KF, s.mean()), np.full_like(KF, h.mean())
    elif model in ("M1", "M1r", "M1p"):
        if model == "M1p":
            lr = np.log(h / s)
            b = slope
            a = float(lr.mean() - b * x.mean())
        else:
            a, b = (ols if model == "M1" else theil_sen)(x, np.log(h / s))
        ps = np.full_like(KF, s.mean())
        ph = ps * np.exp(np.clip(a + b * KF, -50, 50))
        return ps, ph
    elif model == "M2":
        a1, b1 = ols(x, np.log(s)); a2, b2 = ols(x, np.log(h))
        ps, ph = np.exp(np.clip(a1 + b1 * KF, -50, 50)), np.exp(np.clip(a2 + b2 * KF, -50, 50))
    elif model == "M3":
        a1, b1 = ols(x, s); a2, b2 = ols(x, h)
        ps, ph = a1 + b1 * KF, a2 + b2 * KF
    return np.maximum(ps, fs), np.maximum(ph, fh)


def answer(model, x, s, h, cum_s10, cum_h10, slope=None):
    """(шаг, с которого шаг hex дешевле шага simple; шаг, на котором накопленно hex <= simple) или None = не в горизонте."""
    ps, ph = curves(model, x, s, h, slope)
    w = np.nonzero(ph < ps)[0]
    q1 = int(KF[w[0]]) if len(w) else None
    cs, ch = cum_s10 + np.cumsum(ps), cum_h10 + np.cumsum(ph)
    w2 = np.nonzero(ch <= cs)[0]
    q2 = int(KF[w2[0]]) if len(w2) else None
    return q1, q2, ps, ph


def slope_ratio(x, s, h):
    a, b = ols(x, np.log(h / s))
    return a, b


rng = np.random.default_rng(SEED)
BOOT_IDX = []
while len(BOOT_IDX) < NBOOT:
    idx = rng.integers(0, 10, 10)
    if len(set(idx.tolist())) >= 3:
        BOOT_IDX.append(idx)


def pct(vals, p):
    return float(np.percentile(vals, p)) if vals else None


def pct_inf(vals, p):
    """Перцентиль по всем повторам бутстрепа; «никогда» (None) считается бесконечностью; результат None = «никогда»."""
    xs = sorted(math.inf if v is None else v for v in vals)
    v = xs[min(len(xs) - 1, int(round(p / 100 * (len(xs) - 1))))]
    return None if v == math.inf else v


def q3_at(N, mk, rs, rh, S, H, ps, ph):
    """Накопленное к шагу N: метрика по модели, время агента и churn после шага 10 - средние по шагам 01-10 варианта."""
    n = N - 10
    res = dict(step=N)
    for vv, R, P, X in (("simple", rs, ps, S), ("hex", rh, ph, H)):
        T = np.array(R["time_s"], float)
        churn_a = sum(R["churn_all"]) + n * float(np.mean(R["churn_all"][1:]))
        churn_n = sum(R["churn_notest"]) + n * float(np.mean(R["churn_notest"][1:]))
        metric = float(X.sum() + P[:n].sum())
        if mk == "cost":
            usd = metric
        elif R["cost"] is not None:
            usd = float(sum(R["cost"]) + n * np.mean(R["cost"][1:]))
        else:
            usd = None
        hours = metric / 3600 if mk == "time" else float(T.sum() + n * T[1:].mean()) / 3600
        res[vv] = dict(cumulative_metric=rnd(metric, 2), cost_usd=rnd(usd, 2), agent_hours=rnd(hours, 1),
                       churn_lines_with_tests=rnd(churn_a, 0), churn_lines_no_tests=rnd(churn_n, 0),
                       human_days_with_tests=rnd(churn_a / HUMAN_LPH / HOURS_PER_DAY, 0),
                       human_days_no_tests=rnd(churn_n / HUMAN_LPH / HOURS_PER_DAY, 0))
    return res


FMET = (("cost", "cost", "$"), ("time", "time_s", "время"), ("out", "out", "выходные токены"))
F = dict(mode="с инструментами", pair="hex против simple", horizon_steps=HORIZON, n_bootstrap=NBOOT,
         models=dict(MODELS, M1p="тренд отношения с общим для всех групп наклоном (сводная оценка ниже) и своим уровнем отношения у группы"),
         human_assumption=E["assumption"], pooled={}, groups={})

# сводно: общий наклон ln(hex/simple) по группам (свой сдвиг у каждой группы), как pooled в trend.py
for mk, key, _ in FMET:
    X, Y, per = [], [], {}
    for gk in GBY:
        rs, rh = RUNS[(gk, "tools", "simple")], RUNS[(gk, "tools", "hex")]
        if rs[key] is None or rh[key] is None:
            continue
        lr = np.log(np.array(rh[key][1:], float) / np.array(rs[key][1:], float))
        per[gk] = lr
        X += list(XS - XS.mean()); Y += list(lr - lr.mean())
    X, Y = np.array(X), np.array(Y)
    b = float((X * Y).sum() / (X * X).sum())
    resid = Y - b * X
    se = math.sqrt(float((resid ** 2).sum()) / (len(X) - len(per) - 1) / float((X * X).sum()))
    keys = list(per)
    rb = np.random.default_rng(SEED + 1)
    bs = []
    for _ in range(NBOOT):  # бутстреп по группам
        pick = rb.integers(0, len(keys), len(keys))
        Xb = np.concatenate([XS - XS.mean() for _ in pick]); Yb = np.concatenate([per[keys[i]] - per[keys[i]].mean() for i in pick])
        bs.append(float((Xb * Yb).sum() / (Xb * Xb).sum()))
    F["pooled"][mk] = dict(n_groups=len(per), b=b, b_lo=b - 1.96 * se, b_hi=b + 1.96 * se,
                           slope_pct_per_step=rnd((math.exp(b) - 1) * 100, 2),
                           slope_ci95_pct=[rnd((math.exp(b - 1.96 * se) - 1) * 100, 2), rnd((math.exp(b + 1.96 * se) - 1) * 100, 2)],
                           slope_group_bootstrap_p5_p95_pct=[rnd((math.exp(pct(bs, 5)) - 1) * 100, 2), rnd((math.exp(pct(bs, 95)) - 1) * 100, 2)],
                           share_group_bootstrap_slope_nonnegative=rnd(sum(1 for x in bs if x >= 0) / len(bs), 3),
                           t=rnd(b / se, 2), mean_ratio_steps_01_10=rnd(float(np.exp(np.mean([lr.mean() for lr in per.values()]))), 2),
                           per_group={})

ALLM = list(MODELS) + ["M1p"]
for gk in GBY:
    rs, rh = RUNS[(gk, "tools", "simple")], RUNS[(gk, "tools", "hex")]
    F["groups"][gk] = {}
    for mk, key, _unit in FMET:
        if rs[key] is None or rh[key] is None:
            continue
        S, H = np.array(rs[key], dtype=float), np.array(rh[key], dtype=float)
        s, h = S[1:], H[1:]
        cs10, ch10 = S.sum(), H.sum()
        a, b = ols(XS, np.log(h / s))
        P = F["pooled"][mk]
        ent = dict(
            observed=dict(simple=[rnd(x, 3) for x in S], hex=[rnd(x, 3) for x in H],
                          ratio_hex_simple=[rnd(x, 2) for x in H / S],
                          cumulative_simple_step10=rnd(cs10, 3), cumulative_hex_step10=rnd(ch10, 3),
                          overpay_hex_step10=rnd(ch10 - cs10, 3), overpay_x=rnd(ch10 / cs10, 2),
                          step00_ratio=rnd(H[0] / S[0], 2), steps_01_10_ratio=rnd(h.sum() / s.sum(), 2),
                          steps_01_10_where_hex_cheaper=int((h < s).sum()),
                          ratio_geomean_01_05=rnd(float(np.exp(np.log(h[:5] / s[:5]).mean())), 2),
                          ratio_geomean_06_10=rnd(float(np.exp(np.log(h[5:] / s[5:]).mean())), 2),
                          ratio_step09=rnd(H[9] / S[9], 2),
                          simple_growth_pct_per_step_exp=rnd((math.exp(ols(XS, np.log(s))[1]) - 1) * 100, 1),
                          hex_growth_pct_per_step_exp=rnd((math.exp(ols(XS, np.log(h))[1]) - 1) * 100, 1),
                          simple_slope_per_step_lin=rnd(ols(XS, s)[1], 4), hex_slope_per_step_lin=rnd(ols(XS, h)[1], 4),
                          code_size_ratio_after_step00=rnd(rh["size_all"][0] / rs["size_all"][0], 2),
                          code_size_ratio_after_step10=rnd(rh["size_all"][10] / rs["size_all"][10], 2)),
            ratio_trend=dict(a=rnd(a, 4), b=rnd(b, 4), pct_per_step=rnd((math.exp(b) - 1) * 100, 1),
                             crossover_step_continuous=None if b >= 0 else rnd(-a / b, 1)),
            models={})
        for m in ALLM:
            sl = P["b"] if m == "M1p" else None
            q1, q2, ps, ph = answer(m, XS, s, h, cs10, ch10, sl)
            if m == "M1p":
                # неопределённость общего наклона: концы 95% интервала вместо бутстрепа по шагам
                lo = answer(m, XS, s, h, cs10, ch10, P["b_lo"])[:2]
                hi = answer(m, XS, s, h, cs10, ch10, P["b_hi"])[:2]
                ent["models"][m] = dict(q1_step_hex_step_cheaper=q1, q2_breakeven_step=q2,
                                        at_slope_ci_favourable_to_hex=dict(q1=lo[0], q2=lo[1]),
                                        at_slope_ci_unfavourable_to_hex=dict(q1=hi[0], q2=hi[1]),
                                        q3_at_breakeven=None if q2 is None else q3_at(q2, mk, rs, rh, S, H, ps, ph),
                                        q3_at_breakeven_favourable=None if lo[1] is None else
                                        q3_at(lo[1], mk, rs, rh, S, H, *answer(m, XS, s, h, cs10, ch10, P["b_lo"])[2:]))
                P["per_group"][gk] = dict(q1=q1, q2=q2, q2_favourable=lo[1], q2_unfavourable=hi[1])
                continue
            b1s, b2s = [], []
            for idx in BOOT_IDX:
                b1, b2, _, _ = answer(m, XS[idx], s[idx], h[idx], cs10, ch10)
                b1s.append(b1); b2s.append(b2)
            jack = {}
            for j in range(10):
                keep = [i for i in range(10) if i != j]
                jack[STEPS[j + 1]] = answer(m, XS[keep], s[keep], h[keep], cs10, ch10)[:2]
            tb = len(BOOT_IDX)
            fin_j = [v[1] for v in jack.values() if v[1] is not None]
            ent["models"][m] = dict(
                q1_step_hex_step_cheaper=q1, q2_breakeven_step=q2,
                bootstrap=dict(q1_never_share=rnd(sum(1 for x in b1s if x is None) / tb, 3),
                               q1_p10=pct_inf(b1s, 10), q1_p50=pct_inf(b1s, 50), q1_p90=pct_inf(b1s, 90),
                               q2_never_share=rnd(sum(1 for x in b2s if x is None) / tb, 3),
                               q2_p10=pct_inf(b2s, 10), q2_p50=pct_inf(b2s, 50), q2_p90=pct_inf(b2s, 90)),
                jackknife_drop_step={k: dict(q1=v[0], q2=v[1]) for k, v in jack.items()},
                without_step_09=dict(q1=jack["09"][0], q2=jack["09"][1]),
                jackknife_q2_never_count=sum(1 for v in jack.values() if v[1] is None),
                jackknife_q2_finite_range=[min(fin_j), max(fin_j)] if fin_j else None,
                q3_at_breakeven=None if q2 is None else q3_at(q2, mk, rs, rh, S, H, ps, ph))
        F["groups"][gk][mk] = ent

for mk in F["pooled"]:
    for k in ("b", "b_lo", "b_hi"):
        F["pooled"][mk][k] = rnd(F["pooled"][mk][k], 5)

# сводно по группам: сколько «никогда» и диапазон конечных ответов
F["summary"] = {}
for mk, _, _ in FMET:
    F["summary"][mk] = {}
    for m in ALLM:
        ents = {gk: F["groups"][gk][mk]["models"][m] for gk in GBY if mk in F["groups"][gk]}
        q1 = [e["q1_step_hex_step_cheaper"] for e in ents.values()]
        q2 = [e["q2_breakeven_step"] for e in ents.values()]
        fin2 = [x for x in q2 if x is not None]
        fin1 = [x for x in q1 if x is not None]
        row = dict(
            n_groups=len(ents), q1_never=sum(1 for x in q1 if x is None), q2_never=sum(1 for x in q2 if x is None),
            q1_finite_min=min(fin1) if fin1 else None, q1_finite_median=med(fin1), q1_finite_max=max(fin1) if fin1 else None,
            q2_finite_min=min(fin2) if fin2 else None, q2_finite_median=med(fin2), q2_finite_max=max(fin2) if fin2 else None,
            q2_finite_groups=[gk for gk, e in ents.items() if e["q2_breakeven_step"] is not None])
        if m != "M1p":
            nev = [e["bootstrap"]["q2_never_share"] for e in ents.values()]
            row.update(bootstrap_q2_never_share_median=rnd(med(nev), 3), bootstrap_q2_never_share_min=min(nev),
                       bootstrap_q2_never_share_max=max(nev),
                       without_09_q2_never=sum(1 for e in ents.values() if e["without_step_09"]["q2"] is None))
        F["summary"][mk][m] = row

# ----------------------------------------------------------------------------- 9. блок G: распространение изменений


def spread(mode):
    res = {}
    for v in VARS:
        per = {}
        for gk in GBY:
            r = RUNS[(gk, mode, v)]
            per[gk] = dict(files_median=med(r["files_changed"][1:]), files_no_tests_median=med(r["files_changed_notest"][1:]),
                           code_files_median=med(r["files_changed_code"][1:]),
                           churn_no_tests_median=med(r["churn_notest"][1:]), churn_with_tests_median=med(r["churn_all"][1:]),
                           files_step09=r["files_changed"][9], files_no_tests_step09=r["files_changed_notest"][9],
                           churn_no_tests_step09=r["churn_notest"][9],
                           files_step00=r["files_changed"][0], code_files_head=r["head_code_files"])
        col = lambda k: [p[k] for p in per.values()]
        res[v] = dict(per_group=per, **{f"{k}__median_over_groups": rnd(med(col(k)), 1) for k in per["opus-medium"]},
                      **{f"{k}__range_over_groups": [min(col(k)), max(col(k))] for k in per["opus-medium"]})
    return res


Gb = dict(source="git log --numstat --no-renames по коммитам 'step NN' в runs/ и runs-test/ (без package-lock.json и node_modules); "
                 "строки churn - из lines-per-tokens.csv (max(удалено, добавлено) по блоку изменений)",
          per_run_stat="медиана по шагам 01-10 внутри прогона, затем медиана и размах по 11 группам",
          blind=spread("blind"), tools=spread("tools"))
# по шагам: медиана по группам числа изменённых файлов без тестов
for mode in MODES:
    Gb[mode]["files_no_tests_by_step_median_over_groups"] = {
        v: [rnd(med([RUNS[(gk, mode, v)]["files_changed_notest"][i] for gk in GBY]), 1) for i in range(11)] for v in VARS}
    Gb[mode]["churn_no_tests_by_step_median_over_groups"] = {
        v: [rnd(med([RUNS[(gk, mode, v)]["churn_notest"][i] for gk in GBY]), 0) for i in range(11)] for v in VARS}

# ----------------------------------------------------------------------------- 10. прочие наблюдения о данных
OUTLIERS = []
for gk in GBY:
    for mode in MODES:
        for v in VARS:
            r = RUNS[(gk, mode, v)]
            m = statistics.median(r["time_s"][1:])
            for i, t in enumerate(r["time_s"]):
                if i > 0 and t > 4 * m and t > 1200:
                    OUTLIERS.append(f"{r['name']}: шаг {STEPS[i]} - {t / 60:.0f} мин при медиане шага {m / 60:.0f} мин")
# astra-medium-hex, шаг 06: обрыв связи (~45 мин ожидания). Оценка без него: шаг 06 заменён медианой шагов 01-10 этого прогона.
_ah, _as = RUNS[("astra", "blind", "hex")]["time_s"], RUNS[("astra", "blind", "simple")]["time_s"]
_ah_fix = _ah[:6] + [statistics.median(_ah[1:6] + _ah[7:])] + _ah[7:]
ASTRA_FIX = dict(run="astra-medium-hex", step06_min=rnd(_ah[6] / 60, 1), step06_replaced_min=rnd(_ah_fix[6] / 60, 1),
                 time_min_raw=rnd(sum(_ah) / 60, 1), time_min_fixed=rnd(sum(_ah_fix) / 60, 1),
                 hex_simple_time_raw=rnd(sum(_ah) / sum(_as), 2), hex_simple_time_fixed=rnd(sum(_ah_fix) / sum(_as), 2))
# повторные попытки Strata: в данных учтена только последняя попытка шага
STRATA_RETRY = []
for gk in ("inkling",):
    for mode in MODES:
        for v in VARS:
            d = os.path.join(EXP, "strata-harness", "series", RUNS[(gk, mode, v)]["dir"])
            for nn in STEPS:
                tries = sorted(f for f in os.listdir(d) if re.fullmatch(nn + r"\.try\d+\.run\.json", f))
                if len(tries) > 1:
                    final = json.load(io.open(os.path.join(d, f"{nn}.run.json"), encoding="utf-8-sig"))
                    lost = sum(json.load(io.open(os.path.join(d, f), encoding="utf-8-sig")).get("wall_s") or 0
                               for f in tries if json.load(io.open(os.path.join(d, f), encoding="utf-8-sig")).get("tag") != final.get("tag"))
                    STRATA_RETRY.append(dict(run=RUNS[(gk, mode, v)]["name"], step=nn, tries=len(tries), uncounted_min=rnd(lost / 60, 0)))
# прогоны вслепую, в которых агент сам написал тесты
BLIND_TESTS = [dict(run=RUNS[(gk, "blind", v)]["name"], test_lines=RUNS[(gk, "blind", v)]["final_lines_all"] - RUNS[(gk, "blind", v)]["final_lines_notest"],
                    test_files=RUNS[(gk, "blind", v)]["head_test_files"])
               for gk in GBY for v in VARS if RUNS[(gk, "blind", v)]["final_lines_all"] != RUNS[(gk, "blind", v)]["final_lines_notest"]]
ink_blind_steps = all(all(x is not None for x in RUNS[("inkling", "blind", v)]["http_fail_scope"]) for v in VARS)
ink10 = {v: (RUNS[("inkling", "blind", v)]["http_src"][10], RUNS[("inkling", "blind", v)]["http_fail_scope"][10]) for v in VARS}
tools_steps = {gk: sum(1 for v in VARS for x in RUNS[(gk, "tools", v)]["http_fail_scope"][:10] if x is not None) for gk in GBY}

data = dict(
    meta=dict(
        title="ИИ не отменяет архитектуру. Он выставляет за неё счёт - данные для слайдов",
        source_dir="experiment/", generated_by="talk/talk_data.py",
        modes={"blind": "вслепую: агент не запускает команды (в данных «без тестов»)",
               "tools": "с инструментами: агенту доступны сборка, запуск, тесты (в данных «с тестами», runs-test и *test-*)"},
        groups={g["key"]: dict(label=g["label"], model=g["model"], blind_runs=g["blind"]["csv"], tools_runs=g["tools"]["csv"]) for g in GROUPS},
        steps=STEPS, variants=list(VARS),
        units=dict(cost_usd="USD по ценам API на 2026-12-13 (как в lines_per_tokens.py)", time_min="активное время агента, минуты",
                   churn="строки: по блоку изменений max(удалено, добавлено); «без тестов» - без файлов тестов (TEST_RE генератора)"),
        human_assumption=E["assumption"]),
    verification=[dict(check=c, ok=bool(ok), details=d) for c, ok, d in checks],
    A_claude_blind=A, B_other_blind=B, C_quality_blind=C, D_tools=D, E_human_effort=E, F_payback=F, G_change_spread=Gb,
    data_issues=dict(problems=problems, time_outliers=OUTLIERS, astra_hex_step06_fix=ASTRA_FIX,
                     strata_retries=STRATA_RETRY, blind_runs_with_tests=BLIND_TESTS,
                     inkling_blind_per_step_http_available=ink_blind_steps, inkling_blind_step10_source=ink10,
                     tools_http_checked_steps_00_09=tools_steps))


def clean(o):
    if isinstance(o, dict):
        return {k: clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if isinstance(o, (np.floating,)):
        return clean(float(o))
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, float):
        if math.isnan(o) or math.isinf(o):
            return None
        if o.is_integer():
            return int(o)
        return round(o, 4) if abs(o) < 100 else round(o, 2)
    return o


DJ = clean(data)
json.dump(DJ, io.open(os.path.join(HERE, "data.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)


# ============================================================================= 11. measurements.md
NEVER = f"никогда (>{HORIZON})"


def f_(v, n=2):
    """Число для md: десятичная запятая, пробел между тысячами; None -> «–»."""
    if v is None:
        return "–"
    if isinstance(v, str):
        return v
    if n == 0:
        s = f"{int(round(v)):,}"
    else:
        s = f"{v:,.{n}f}"
    return s.replace(",", " ").replace(".", ",").replace("-", "−")


def fn(v):
    """Медиана количества: целое без дробной части, иначе один знак."""
    return f_(v, 0 if v is not None and float(v).is_integer() else 1)


def stp(v):
    return NEVER if v is None else str(int(v))


def x_(v, n=2):
    return "–" if v is None else "×" + f_(v, n)


def tbl(head, rows, align=None):
    align = align or (["l"] + ["r"] * (len(head) - 1))
    out = ["| " + " | ".join(head) + " |", "|" + "|".join("---:" if a == "r" else "---" for a in align) + "|"]
    out += ["| " + " | ".join(str(c) for c in r) + " |" for r in rows]
    return out + [""]


def rng_(xs, n=2, mult=False):
    """Диапазон «a–b» (или одно число, если a = b); mult=True - «в a–b раза»."""
    xs = [x for x in xs if x is not None]
    if not xs:
        return "–"
    a, b = f_(min(xs), n), f_(max(xs), n)
    s = a if a == b else f"{a}–{b}"
    return f"в {s} раза" if mult else s


A_, B_, C_, D_, E_, F_, G_ = (DJ[k] for k in ("A_claude_blind", "B_other_blind", "C_quality_blind", "D_tools", "E_human_effort",
                                              "F_payback", "G_change_spread"))
RS = B_["ratio_summary_all_groups"]
LBL = {g["key"]: g["label"] for g in GROUPS}


def allblind(gk):
    return (A_ if gk in CLAUDE else B_)["groups"][gk]


# ---- числа для слайдов (каждое считается здесь же)
cl_cost = [allblind(gk)["ratios"]["cost"]["hex/simple"] for gk in CLAUDE]
op_cost = [allblind(gk)["ratios"]["cost"]["hex/simple"] for gk in CLAUDE if gk.startswith("opus")]
cl_s_lines = [allblind(gk)["variants"]["simple"]["final_lines_no_tests"] for gk in CLAUDE]
cl_h_lines = [allblind(gk)["variants"]["hex"]["final_lines_no_tests"] for gk in CLAUDE]
cl_s_code = [allblind(gk)["variants"]["simple"]["code_files_no_tests"] for gk in CLAUDE]
cl_h_code = [allblind(gk)["variants"]["hex"]["code_files_no_tests"] for gk in CLAUDE]
rb, rt = RS["blind"]["cost"]["hex/simple"], RS["tools"]["cost"]["hex/simple"]
rtt = RS["tools"]["time"]["hex/simple"]
gb, gt = G_["blind"], G_["tools"]
cl_q = [C_["groups"][gk][v] for gk in CLAUDE for v in VARS]
cl_q_ok = sum(1 for q in cl_q if q["http_passed"] == 34 and q["tsc_errors_step10"] == 0)
tq = [D_["groups"][gk][v] for gk in GBY for v in VARS]
tq_ok = sum(1 for q in tq if q["http_passed"] == 34)
tq_tsc0 = sum(1 for q in tq if q["tsc_errors_step10"] == 0)
cxs = D_["cost_x_summary"]
es = E_["summary"]["tools"]
fo = [F_["groups"][gk]["cost"]["observed"] for gk in GBY if "cost" in F_["groups"][gk]]
f_over = [o["overpay_x"] for o in fo]
f_cheaper_steps = sum(o["steps_01_10_where_hex_cheaper"] for o in fo)
f_step00 = [o["step00_ratio"] for o in fo]
pc, po, pt = F_["pooled"]["cost"], F_["pooled"]["out"], F_["pooled"]["time"]
sm = F_["summary"]["cost"]
cost_q2_all = {m: [F_["groups"][gk]["cost"]["models"][m]["q2_breakeven_step"] for gk in GBY if "cost" in F_["groups"][gk]] for m in ALLM}
fin_any = sorted({x for m in ("M1", "M1r", "M2", "M3", "M1p") for x in cost_q2_all[m] if x is not None})
fav = [F_["groups"][gk]["cost"]["models"]["M1p"]["at_slope_ci_favourable_to_hex"]["q2"] for gk in GBY if "cost" in F_["groups"][gk]]
ink = C_["groups"]["inkling"]
glm = C_["groups"]["glm"]
po_q1 = [F_["groups"][gk]["out"]["models"]["M1p"]["q1_step_hex_step_cheaper"] for gk in GBY]
po_q2 = [F_["groups"][gk]["out"]["models"]["M1p"]["q2_breakeven_step"] for gk in GBY]
boot_never = sm["M1"]["bootstrap_q2_never_share_median"]
af = DJ["data_issues"]["astra_hex_step06_fix"]

ink_s_fail_first = next((STEPS[i] for i, x in enumerate(ink["simple"]["http_failed_in_scope_by_step"]) if x), None)
ceiling = [q["http_passed"] for gk in ("opus-medium", "opus-high", "sonnet-medium", "sonnet-high", "astra", "astra63", "sol", "qwen")
           for blk in (C_, D_) for q in blk["groups"][gk].values()]
ink_hex_tsc = [x for x in ink["hex"]["tsc_errors_by_step"] if x is not None]
inp_t = RS["tools"]["inp"]["hex/simple"]
SCOPE_EFF = [s - (1 if i == 7 else 0) for i, s in enumerate(SCOPE)]

SLIDES = [
    f"Вслепую гексагональная версия у Claude обходится {rng_(cl_cost, 1, True)} дороже простой (старт и 10 изменений, $ по ценам API); у Opus — {rng_(op_cost, 1, True)}.",
    f"По всем {rb['n_groups']} группам с денежной ценой вслепую hex дороже simple {rng_([rb['min'], rb['max']], 1, True)}, медиана {x_(rb['median'], 1)}; simple дешевле в {rb['n_first_cheaper']} из {rb['n_groups']}.",
    f"С инструментами (сборка, тесты) разрыв меньше: hex дороже simple {rng_([rt['min'], rt['max']], 1, True)}, медиана {x_(rt['median'], 1)}; simple дешевле в {rt['n_first_cheaper']} из {rt['n_groups']} групп и быстрее в {rtt['n_first_cheaper']} из {rtt['n_groups']} (по времени медиана {x_(rtt['median'], 1)}).",
    f"Один и тот же функционал у Claude вслепую: simple — {rng_(cl_s_lines, 0)} строк в {rng_(cl_s_code, 0)} файлах кода, hex — {rng_(cl_h_lines, 0)} строк в {rng_(cl_h_code, 0)} файлах (после шага 10, без тестов).",
    f"Одно изменение в hex затрагивает в медиане {fn(gb['hex']['files_no_tests_median__median_over_groups'])} файлов против {fn(gb['simple']['files_no_tests_median__median_over_groups'])} в simple; сквозное изменение (шаг 09, региональные права) — {fn(gb['hex']['files_no_tests_step09__median_over_groups'])} против {fn(gb['simple']['files_no_tests_step09__median_over_groups'])} (вслепую, медианы по 10 группам, без файлов тестов).",
    f"По нашим проверкам качество у Claude от архитектуры не зависит: {cl_q_ok} из {len(cl_q)} прогонов вслепую — 34 из 34 HTTP-сценариев и 0 ошибок tsc, simple включительно.",
    f"С инструментами {tq_ok} из {len(tq)} прогонов проходят все 34 HTTP-сценария, ошибок tsc нет в {tq_tsc0} из {len(tq)}.",
    f"Режим с инструментами стоит в медиане {x_(cxs['median'], 2)} от цены вслепую (от {x_(cxs['min'], 2)} до {x_(cxs['max'], 2)} по {cxs['n']} парам); дешевле, чем вслепую, — {cxs['n_tools_cheaper']} пары: {', '.join(cxs['cheaper'])}.",
    f"Работа в человеческих мерках ({HUMAN_LPH} строк churn в час): старт и 10 изменений с инструментами — медиана {f_(es['hex']['human_days_with_tests_median'], 1)} человеко-дня в hex и {f_(es['simple']['human_days_with_tests_median'], 1)} в simple (с тестами); агент тратит {f_(es['hex']['agent_time_min_median'], 0)} и {f_(es['simple']['agent_time_min_median'], 0)} мин, ${f_(es['hex']['agent_cost_usd_median'])} и ${f_(es['simple']['agent_cost_usd_median'])} (медианы по группам).",
    f"К шагу 10 (с инструментами) hex накопленно дороже simple {rng_(f_over, 1, True)} (медиана {x_(med(f_over), 1)}); на отдельных шагах hex был дешевле simple только {f_cheaper_steps} раз из {10 * len(fo)}.",
    f"Отношение цены шага hex/simple за 10 изменений не сокращается: общий наклон {f_(pc['slope_pct_per_step'], 1)} % за шаг, 95 % интервал от {f_(pc['slope_ci95_pct'][0], 1)} до {f_(pc['slope_ci95_pct'][1], 1)} % ({pc['n_groups']} групп, с инструментами).",
    f"По выходным токенам премия hex сокращается: {f_(po['slope_pct_per_step'], 1)} % за шаг (95 % интервал {f_(po['slope_ci95_pct'][0], 1)}…{f_(po['slope_ci95_pct'][1], 1)} %); если тренд продолжится, шаг hex станет дешевле шага simple по токенам на {rng_(po_q1, 0)}-м шаге, накопленно — на {rng_(po_q2, 0)}-м. Деньги при этом не сходятся.",
    f"Окупаемость hex по деньгам из 10 точек не определяется: модели тренда дают от {fin_any[0] if fin_any else '–'} до {fin_any[-1] if fin_any else '–'} шагов или «никогда»; по основной модели (тренд отношения) «никогда» у {sm['M1']['q2_never']} из {sm['M1']['n_groups']} групп, в бутстрепе медиана доли «никогда» — {f_(boot_never * 100, 0)} %.",
    f"Противовес тезису: у локальной модели Inkling вслепую hex — {f_(ink['hex']['http_passed'], 0)} из 34 сценариев, simple — {f_(ink['simple']['http_passed'], 0)} из 34 (simple начал ломаться на шаге {ink_s_fail_first}).",
    f"И обратный случай: у GLM вслепую hex — {f_(glm['hex']['http_passed'], 0)} из 34 ({f_(glm['hex']['tsc_errors_step10'], 0)} ошибок tsc; зависимости не ставятся с шага 00), simple — {f_(glm['simple']['http_passed'], 0)} из 34.",
]

L = []
add = L.extend
L += ["# Данные и расчёты для доклада «ИИ не отменяет архитектуру. Он выставляет за неё счёт»", "",
      "Файл создан скриптом `talk/talk_data.py` (перезапуск: `python talk/talk_data.py`); те же числа — в `talk/data.json`. "
      "Источник — папка `experiment/` (только чтение): `lines-per-tokens.csv` (шаги и итоги 66 прогонов), git-репозитории прогонов "
      "(`git log --numstat`, `git ls-tree`), файлы проверок HTTP и tsc. Определения столбцов — как в `experiment/lines_per_tokens.py`.", "",
      "Термины. **Вслепую** — агент только пишет файлы, ничего не запускает (в данных «без тестов»). "
      "**С инструментами** — агенту доступны shell, сборка, запуск, PostgreSQL; промпт этого режима (`prompts-test/`) ещё и требует писать автотесты и "
      "сдавать шаг только после зелёных `npm run build` и `npm test` (в данных «с тестами»). "
      "**Стоимость** — $ по ценам API на 2026-12-13 (кэш учтён). **Время** — активное время агента. **Churn** — изменённые строки: "
      "по каждому блоку изменений max(удалено, добавлено). **Без тестов** — без файлов тестов и конфигов тестов. "
      "**Шаг 00** — написание сервиса с нуля, шаги 01–10 — изменения (01–05 добавляют новое, 06–10 меняют существующее; 09 — сквозное изменение прав доступа). "
      "Один прогон на ячейку «модель × вариант × режим»: разброс между повторами не измерен. Отношения вида «×2,4» — итог одного варианта, делённый на итог другого.", ""]
L += ["## Сверка данных", ""]
add(tbl(["Проверка", "Итог"], [[c["check"], "совпадает" if c["ok"] else "РАСХОЖДЕНИЕ: " + c["details"]] for c in DJ["verification"]], ["l", "l"]))

L += ["## Числа для слайдов", ""] + [f"{i}. {s}" for i, s in enumerate(SLIDES, 1)] + [""]


def runs_table(groups_block):
    rows = []
    for gk, g in groups_block.items():
        for v in VARS:
            r = g["variants"][v]
            rows.append([LBL[gk], v, f_(r["cost_usd"]), f_(r["time_min"], 1), f_(r["input_tokens"], 0), f_(r["output_tokens"], 0),
                         f_(r["final_lines_no_tests"], 0), f"{f_(r['source_files_no_tests'], 0)} / {f_(r['code_files_no_tests'], 0)}",
                         f_(r["http_passed_of_34"], 0), f_(r["tsc_errors_step10"], 0)])
    return tbl(["Группа", "Вариант", "Стоимость, $", "Время, мин", "Входные токены", "Выходные токены", "Строк кода без тестов",
                "Файлов без тестов / из них кода", "HTTP из 34", "Ошибок tsc"], rows, ["l", "l"] + ["r"] * 8)


def ratio_rows(rget, keys):
    return [[LBL[gk]] + [x_(rget(gk)[mk][p]) for mk in ("cost", "time", "out") for p in ("hex/simple", "free/simple", "hex/free")] for gk in keys]


RHEAD = ["Группа"] + [f"{m}: {p}" for m in ("$", "время", "вых. токены") for p in ("hex/simple", "free/simple", "hex/free")]


def steps_table(gk, mode):
    rows = []
    for v in VARS:
        r = RUNS[(gk, mode, v)]
        if r["cost"] is not None:
            rows.append([f"{v}: $"] + [f_(x, 3) for x in r["cost"]])
        rows.append([f"{v}: вых. токены"] + [f_(x, 0) for x in r["out"]])
        rows.append([f"{v}: время, мин"] + [f_(x / 60, 1) for x in r["time_s"]])
        rows.append([f"{v}: churn строк"] + [f_(x, 0) for x in r["churn_all"]])
        rows.append([f"{v}: изменено файлов"] + [f_(x, 0) for x in r["files_changed"]])
    return tbl(["Ряд"] + STEPS, rows)


# ---- A
L += ["## A. Claude вслепую: цена, время, объём", "",
      "Откуда: итоги и шаги — `lines-per-tokens.csv`; файлы — `git ls-tree HEAD` (без package-lock, node_modules и тестов; «кода» — .ts/.mts/.js/.mjs/.cjs/.sql); "
      "изменено файлов на шаге — `git log --numstat --no-renames` коммита `step NN` (все файлы, кроме package-lock и node_modules); "
      "HTTP и tsc — итоговая проверка после шага 10. Стоимость Claude — по журналу сессии с разбивкой кэша (запись в кэш по тарифу 1 часа).", ""]
add(runs_table(A_["groups"]))
L += ["Отношения итогов (старт + 10 изменений):", ""]
add(tbl(RHEAD, ratio_rows(lambda gk: A_["groups"][gk]["ratios"], CLAUDE)))
L += ["Оговорки: в opus-medium-hex и opus-high-hex агент вслепую сам написал тесты (см. «Расхождения»), они входят в стоимость и churn; "
      "время Claude — сумма промежутков журнала внутри шага, у других групп — длительность попытки, поэтому время между группами сравнимо грубо.", ""]
for gk in CLAUDE:
    L += [f"### {LBL[gk]}: по шагам (вслепую)", ""]
    add(steps_table(gk, "blind"))

# ---- B
L += ["## B. Остальные группы вслепую", "",
      "Откуда и как — как в A. Стоимость: Codex (astra, astra63, sol), Qwen, opencode (GLM) — запись в кэш в журналах не выделена и идёт по цене ввода; "
      "у Inkling (локально) денег нет, сравнение по токенам и времени.", ""]
add(runs_table(B_["groups"]))
add(tbl(RHEAD, ratio_rows(lambda gk: B_["groups"][gk]["ratios"], OTHER)))
L += [f"Время astra hex/simple {x_(af['hex_simple_time_raw'])} завышено обрывом связи на шаге 06 ({f_(af['step06_min'], 1)} мин); "
      f"если заменить этот шаг медианой остальных шагов прогона ({f_(af['step06_replaced_min'], 1)} мин), отношение — {x_(af['hex_simple_time_fixed'])}.", ""]
for gk in OTHER:
    L += [f"### {LBL[gk]}: по шагам (вслепую)", ""]
    add(steps_table(gk, "blind"))

L += ["### Сводка отношений по всем группам и обоим режимам", "",
      "Для каждой группы — отношение итогов (старт + 10 изменений); по деньгам 9 групп (без локальных Inkling и Qwen4-35B), по времени и токенам 11. "
      "«Знаменатель дешевле» — в скольких группах отношение больше 1 (для hex/simple — simple дешевле).", ""]
rows = []
for mode in MODES:
    for mk, _, ru in METRICS:
        for p in ("hex/simple", "free/simple", "hex/free"):
            s = RS[mode][mk][p]
            rows.append([MODE_RU[mode], ru, p, x_(s["min"]), x_(s["median"]), x_(s["max"]), f"{s['n_first_cheaper']} из {s['n_groups']}",
                         ", ".join(s["groups_where_numerator_cheaper"]) or "–"])
add(tbl(["Режим", "Метрика", "Отношение", "Мин", "Медиана", "Макс", "Знаменатель дешевле", "Где числитель дешевле"], rows,
        ["l", "l", "l", "r", "r", "r", "r", "l"]))

# ---- C
L += ["## C. Качество вслепую", "",
      "Откуда: итог после шага 10 — `http-check/<run>/result.json` (у Inkling — `strata-harness/series/<run>/http-check[-v2]/10.result.json`), "
      "ошибки tsc — `build-check/`; по шагам — `http-steps/<run>/NN.result.json` (у Inkling — `http-check/NN.result.json` серии) и `build-steps/`. "
      "«Не прошло в области шага» — число сценариев S01..Sk, которые к этому шагу уже должны работать (k = " + ", ".join(str(x) for x in SCOPE_EFF) + "), "
      "но не прошли (fail + blocked) — логика `step_http` и `SCOPE` из генератора. Правки запуска — сколько исправлений понадобилось проверяющему, чтобы сервис стартовал.", ""]
rows = []
for gk in GBY:
    for v in VARS:
        q = C_["groups"][gk][v]
        rows.append([LBL[gk], v, f_(q["http_passed"], 0), f_(q["http_failed"], 0), f_(q["http_blocked"], 0), f_(q["tsc_errors_step10"], 0),
                     f_(q["startup_fixes_step10"], 0), f_(q["http_steps_with_failures"], 0), f_(q["tsc_steps_with_errors"], 0),
                     ", ".join(q["http_not_passed_step10"] or []) or "–"])
add(tbl(["Группа", "Вариант", "Прошло", "Не прошло", "Заблок.", "Ошибок tsc", "Правок запуска", "Шагов со сбоями HTTP", "Шагов с ошибками tsc",
         "Не прошли на шаге 10"], rows, ["l", "l"] + ["r"] * 7 + ["l"]))
L += ["Не прошедшие сценарии в области шага, по шагам 00–10 (вслепую; во всех 30 прогонах проверка по шагам есть):", ""]
add(tbl(["Группа", "Вариант"] + STEPS, [[LBL[gk], v] + [f_(x, 0) for x in C_["groups"][gk][v]["http_failed_in_scope_by_step"]] for gk in GBY for v in VARS],
        ["l", "l"] + ["r"] * 11))
L += ["Сумма по 11 группам (вслепую):", ""]
add(tbl(["Вариант"] + STEPS + ["Прогонов 34/34"],
        [[v] + [f_(x, 0) for x in C_["by_variant"][v]["failed_in_scope_by_step"]] + [f_(C_["by_variant"][v]["runs_with_34_of_34"], 0)] for v in VARS],
        ["l"] + ["r"] * 12))
L += ["Ошибки tsc по шагам (только прогоны, где они были):", ""]
add(tbl(["Группа", "Вариант"] + STEPS, [[LBL[gk], v] + [f_(x, 0) for x in C_["groups"][gk][v]["tsc_errors_by_step"]] for gk in GBY for v in VARS
                                         if any(C_["groups"][gk][v]["tsc_errors_by_step"])], ["l", "l"] + ["r"] * 11))
L += ["Упорядочивание моделей по «силе». Объективного измерения силы в данных нет: у 4 групп Claude, astra, astra63, sol и qwen качество "
      f"упирается в потолок ({rng_(ceiling, 0)} из 34 во всех вариантах и обоих режимах), различаются только GLM и Inkling. "
      "Цена за токен — позиционирование поставщика, "
      "а не измеренная сила, поэтому модели не упорядочены. Для справки цены API ($ за 1 млн токенов):", ""]
add(tbl(["Группа", "Модель", "Вывод", "Ввод"], [[LBL[x["group"]], x["model"], f_(x["usd_per_1m_out"], 3), f_(x["usd_per_1m_in"], 4)] for x in C_["price_order"]],
        ["l", "l", "r", "r"]))
L += ["Оговорки: GLM hex не собирается с шага 00 (в package.json несуществующая версия @types/express), поэтому его 0/34 — следствие одной ошибки зависимостей, "
      "а не постепенной деградации; у astra (все варианты) и astra63 simple один и тот же сценарий не проходит на всех шагах (столбец «Не прошли на шаге 10»); "
      "у Inkling сценарии прогонялись на копиях с правками запуска.", ""]

# ---- D
L += ["## D. С инструментами: качество и цена", "",
      "Откуда: как в A–C, прогоны `runs-test/` (Claude) и `*test-*` (остальные). HTTP по шагам в этом режиме есть только у Inkling; у остальных — только шаг 10.", ""]
rows = []
for gk in GBY:
    for v in VARS:
        q, r = D_["groups"][gk][v], D_["runs"][gk][v]
        rows.append([LBL[gk], v, f_(r["cost_usd"]), f_(r["time_min"], 1), f_(r["output_tokens"], 0), f_(r["final_lines_no_tests"], 0),
                     f_(r["final_lines_with_tests"], 0), f_(q["http_passed"], 0), f_(q["http_failed"], 0), f_(q["http_blocked"], 0),
                     f_(q["tsc_errors_step10"], 0), f_(q["startup_fixes_step10"], 0)])
add(tbl(["Группа", "Вариант", "$", "Время, мин", "Вых. токены", "Строк без тестов", "Строк с тестами", "HTTP прошло", "Не прошло", "Заблок.",
         "Ошибок tsc", "Правок запуска"], rows, ["l", "l"] + ["r"] * 10))
L += ["Отношения итогов с инструментами:", ""]
add(tbl(RHEAD, ratio_rows(lambda gk: D_["ratios_tools"][gk], list(GBY))))
L += ["Во сколько раз режим с инструментами дороже режима вслепую (с инструментами / вслепую; меньше 1 — с инструментами дешевле):", ""]
rows = []
for gk in GBY:
    for v in VARS:
        m = D_["tools_vs_blind"][gk][v]
        rows.append([LBL[gk], v, f_(m["cost_usd_blind"]), f_(m["cost_usd_tools"]), x_(m["cost_x"]), f_(m["time_min_blind"], 1), f_(m["time_min_tools"], 1),
                     x_(m["time_x"]), x_(m["out_x"]), f"{f_(m['http_passed_blind'], 0)} → {f_(m['http_passed_tools'], 0)}",
                     f"{f_(m['tsc_blind'], 0)} → {f_(m['tsc_tools'], 0)}"])
add(tbl(["Группа", "Вариант", "$ вслепую", "$ с инстр.", "$, раз", "Мин вслепую", "Мин с инстр.", "Время, раз", "Вых. токены, раз", "HTTP", "tsc"], rows,
        ["l", "l"] + ["r"] * 9))
L += [f"Сводно по деньгам: медиана {x_(cxs['median'])}, от {x_(cxs['min'])} до {x_(cxs['max'])} ({cxs['n']} пар); с инструментами дешевле — {', '.join(cxs['cheaper'])}.", "",
      "Оговорки: режим с инструментами отличается не только инструментами, но и требованием писать тесты — часть разницы в цене приходится на тесты; "
      "у Inkling пара отличается ещё политикой инструментов и настройками сервера Strata, а время серии hex частично завышено чужой нагрузкой на процессор.", ""]
L += ["Inkling с инструментами, не прошло сценариев в области шага по шагам:", ""]
add(tbl(["Вариант"] + STEPS, [[v] + [f_(x, 0) for x in D_["groups"]["inkling"][v]["http_failed_in_scope_by_step"]] for v in VARS], ["l"] + ["r"] * 11))

# ---- E
L += ["## E. Объём работы в человеческих мерках (оценка порядка величины)", "",
      f"Допущение докладчика: человек делает около {HUMAN_LPH} строк churn в час, рабочий день {HOURS_PER_DAY} часов. "
      "Churn — сумма по шагам 00–10 (как в генераторе: max(удалено, добавлено) по блоку изменений; package-lock и node_modules не считаются). "
      "Часы человека = churn / 200, дни = часы / 8. Это не оценка трудоёмкости разработки (человек тратит время и на чтение, отладку, согласование), "
      "а перевод объёма правок в привычные единицы.", ""]
for mode in ("tools", "blind"):
    L += [f"### {MODE_RU[mode].capitalize()}", ""]
    rows = []
    for gk in GBY:
        for v in VARS:
            e = E_["runs"][mode][gk][v]
            rows.append([LBL[gk], v, f_(e["churn_lines_no_tests"], 0), f_(e["churn_lines_with_tests"], 0), f_(e["human_hours_no_tests"], 1),
                         f_(e["human_hours_with_tests"], 1), f_(e["human_days_no_tests"], 1), f_(e["human_days_with_tests"], 1),
                         f_(e["agent_time_min"], 1), f_(e["agent_cost_usd"])])
    add(tbl(["Группа", "Вариант", "Churn без тестов", "Churn с тестами", "Чел.-часов без тестов", "Чел.-часов с тестами", "Чел.-дней без тестов",
             "Чел.-дней с тестами", "Агент, мин", "Агент, $"], rows, ["l", "l"] + ["r"] * 8))
    s = E_["summary"][mode]
    add(tbl(["Вариант", "Чел.-дней с тестами: медиана (мин–макс)", "Чел.-дней без тестов: медиана", "Агент, мин: медиана", "Агент, $: медиана"],
            [[v, f"{f_(s[v]['human_days_with_tests_median'], 1)} ({f_(s[v]['human_days_with_tests_min'], 1)}–{f_(s[v]['human_days_with_tests_max'], 1)})",
              f_(s[v]["human_days_no_tests_median"], 1), f_(s[v]["agent_time_min_median"], 1), f_(s[v]["agent_cost_usd_median"])] for v in VARS],
            ["l", "r", "r", "r", "r"]))

# ---- F
L += ["## F. Экстраполяция окупаемости: hex против simple, режим с инструментами", "",
      "Вопросы. (1) С какого шага изменение в hex станет дешевле изменения в simple. (2) На каком шаге hex выйдет в плюс с учётом накопленной "
      "переплаты, включая шаг 00 (накопленная цена hex ≤ накопленной цены simple). (3) Сколько к этому моменту потрачено денег, времени агента и "
      "«человеко-дней» (по допущению из E). Метрики: стоимость $, время, выходные токены; у Inkling денег нет.", "",
      "Как считается. Шаги 00–10 — наблюдения; шаги 11 и дальше — прогноз модели тренда, построенной по шагам 01–10. Шаг 00 и вся "
      f"наблюдённая переплата к шагу 10 входят в накопленную сумму как есть. Горизонт поиска — {HORIZON} шагов; не нашлось — «никогда». Модели:", ""]
L += [f"- **{k}** — {v}." for k, v in F_["models"].items()]
L += ["", "Почему отношение. Сложность шагов одинакова для обоих вариантов (один и тот же запрос), поэтому в отношении hex/simple трудность "
      "конкретного шага в первом приближении сокращается, а остаётся то, что зависит от архитектуры и размера кода. Раздельные тренды (M2, M3) "
      "шумнее: в них остаётся разная трудность шагов. Наклон отношения в M2 совпадает с M1 (разность двух МНК-прямых — МНК-прямая разности), "
      "поэтому шаг, с которого hex дешевле, у M1 и M2 почти одинаковый; различается уровень, а значит накопленная окупаемость.", "",
      f"Неопределённость. Бутстреп по шагам: {NBOOT} раз выбираются 10 шагов из 01–10 с возвращением (пары simple/hex одного шага вместе), "
      "модель строится заново, ответ считается заново; накопленная переплата к шагу 10 берётся наблюдённая. Даны доля повторов «никогда» и "
      "10/50/90-й перцентили (повторы «никогда» считаются бесконечностью, поэтому перцентиль может быть «никогда»). Чувствительность к отдельным "
      "шагам — модель без каждого из шагов 01–10 по очереди (jackknife), отдельно — без шага 09 (сквозное изменение). Для M1p неопределённость — "
      "концы 95 % интервала общего наклона.", ""]
L += ["### Наблюдения: шаги 00–10 с инструментами", ""]
rows = []
for gk in GBY:
    for mk, _, unit in FMET:
        if mk not in F_["groups"][gk]:
            continue
        o, t = F_["groups"][gk][mk]["observed"], F_["groups"][gk][mk]["ratio_trend"]
        k, n = (60, 1) if mk == "time" else (1, 2 if mk == "cost" else 0)
        rows.append([LBL[gk], unit, f_(o["cumulative_simple_step10"] / k, n), f_(o["cumulative_hex_step10"] / k, n), x_(o["overpay_x"]), x_(o["step00_ratio"]),
                     x_(o["steps_01_10_ratio"]), x_(o["ratio_geomean_01_05"]), x_(o["ratio_geomean_06_10"]), x_(o["ratio_step09"]),
                     f"{f_(t['pct_per_step'], 1)} %", f"{o['steps_01_10_where_hex_cheaper']} из 10",
                     f"{f_(o['simple_growth_pct_per_step_exp'], 1)} / {f_(o['hex_growth_pct_per_step_exp'], 1)} %",
                     f"{x_(o['code_size_ratio_after_step00'])} → {x_(o['code_size_ratio_after_step10'])}"])
add(tbl(["Группа", "Метрика", "Simple к шагу 10", "Hex к шагу 10", "Hex/simple накопл.", "Шаг 00", "Шаги 01–10", "Ср. геом. 01–05", "Ср. геом. 06–10",
         "Шаг 09", "Тренд отношения за шаг", "Шагов, где hex дешевле", "Рост цены шага simple / hex (эксп.)", "Размер кода hex/simple: после 00 → после 10"],
        rows, ["l", "l"] + ["r"] * 12))
L += ["Время в столбцах «к шагу 10» — в минутах. Размер кода — строки с тестами по `git log --numstat`. Ряды по шагам — в `data.json` (`F_payback.groups.*.*.observed`).", ""]

for mk, _, unit in FMET:
    L += [f"### Ответы по группам: {unit}", "",
          "В ячейках «шаг / окуп.»: первый шаг, на котором шаг hex дешевле шага simple (вопрос 1) / шаг накопленной окупаемости (вопрос 2).", ""]
    rows = []
    for gk in GBY:
        if mk not in F_["groups"][gk]:
            continue
        M = F_["groups"][gk][mk]["models"]

        def bt(m):
            b = M[m]["bootstrap"]
            return f"{f_(b['q2_never_share'] * 100, 0)} %; {stp(b['q2_p10'])} / {stp(b['q2_p50'])} / {stp(b['q2_p90'])}"
        p = M["M1p"]
        jr = M["M1"]["jackknife_q2_finite_range"]
        rows.append([LBL[gk], stp(M["M0"]["q2_breakeven_step"]),
                     f"{stp(M['M1']['q1_step_hex_step_cheaper'])} / {stp(M['M1']['q2_breakeven_step'])}", bt("M1"),
                     f"{stp(M['M1r']['q1_step_hex_step_cheaper'])} / {stp(M['M1r']['q2_breakeven_step'])}",
                     f"{stp(M['M2']['q1_step_hex_step_cheaper'])} / {stp(M['M2']['q2_breakeven_step'])}", bt("M2"),
                     f"{stp(M['M3']['q1_step_hex_step_cheaper'])} / {stp(M['M3']['q2_breakeven_step'])}",
                     f"{stp(p['q1_step_hex_step_cheaper'])} / {stp(p['q2_breakeven_step'])}",
                     f"{stp(p['at_slope_ci_favourable_to_hex']['q2'])} … {stp(p['at_slope_ci_unfavourable_to_hex']['q2'])}",
                     f"{stp(M['M1']['without_step_09']['q1'])} / {stp(M['M1']['without_step_09']['q2'])}",
                     f"{M['M1']['jackknife_q2_never_count']} из 10; " + ("–" if not jr else f"{stp(jr[0])}–{stp(jr[1])}")])
    add(tbl(["Группа", "M0: окуп.", "M1: шаг / окуп.", "M1 бутстреп: доля «никогда»; p10 / p50 / p90 окуп.", "M1r: шаг / окуп.",
             "M2: шаг / окуп.", "M2 бутстреп", "M3: шаг / окуп.", "M1p: шаг / окуп.", "M1p окуп. на концах 95 % ДИ наклона", "M1 без шага 09: шаг / окуп.",
             "M1 jackknife: «никогда» без одного шага; диапазон конечных"], rows, ["l"] + ["r"] * 11))
    s = F_["summary"][mk]
    rows = [[m, f"{s[m]['q2_never']} из {s[m]['n_groups']}",
             "–" if s[m]["q1_finite_min"] is None else f"{stp(s[m]['q1_finite_min'])}–{stp(s[m]['q1_finite_max'])} (медиана {f_(s[m]['q1_finite_median'], 0)})",
             "–" if s[m]["q2_finite_min"] is None else f"{stp(s[m]['q2_finite_min'])}–{stp(s[m]['q2_finite_max'])} (медиана {f_(s[m]['q2_finite_median'], 0)})",
             ", ".join(s[m]["q2_finite_groups"]) or "–",
             "–" if m == "M1p" else f"{f_(s[m]['bootstrap_q2_never_share_median'] * 100, 0)} % ({f_(s[m]['bootstrap_q2_never_share_min'] * 100, 0)}–{f_(s[m]['bootstrap_q2_never_share_max'] * 100, 0)} %)"]
            for m in ALLM]
    L += ["Сводно по группам:", ""]
    add(tbl(["Модель", "Окупаемости нет (групп)", "Шаг hex дешевле: диапазон", "Окупаемость: диапазон", "Группы с окупаемостью",
             "Бутстреп: доля «никогда», медиана по группам (мин–макс)"], rows, ["l", "r", "r", "r", "l", "r"]))

L += ["### Общий наклон отношения hex/simple по всем группам", "",
      "ln(hex/simple) по шагам 01–10, у каждой группы свой уровень, наклон общий (как pooled в `trend.py`). Интервал — ±1,96 стандартной ошибки; "
      "второй интервал — бутстреп по группам (5–95 %).", ""]
add(tbl(["Метрика", "Групп", "Наклон за шаг", "95 % ДИ", "Бутстреп по группам", "t", "Среднее отношение шагов 01–10"],
        [[unit, F_["pooled"][mk]["n_groups"], f"{f_(F_['pooled'][mk]['slope_pct_per_step'])} %",
          f"{f_(F_['pooled'][mk]['slope_ci95_pct'][0])} … {f_(F_['pooled'][mk]['slope_ci95_pct'][1])} %",
          f"{f_(F_['pooled'][mk]['slope_group_bootstrap_p5_p95_pct'][0])} … {f_(F_['pooled'][mk]['slope_group_bootstrap_p5_p95_pct'][1])} %",
          f_(F_["pooled"][mk]["t"]), x_(F_["pooled"][mk]["mean_ratio_steps_01_10"])] for mk, _, unit in FMET]))

L += ["### Накоплено к моменту окупаемости (вопрос 3), деньги", "",
      "Только случаи, где модель даёт окупаемость в горизонте. Деньги — по модели; время агента и churn после шага 10 — средние шага 01–10 варианта "
      "(тренды времени и объёма сюда не переносятся). «Человеко-дни» — churn / 200 строк в час / 8 часов.", ""]
rows = []
for gk in GBY:
    if "cost" not in F_["groups"][gk]:
        continue
    M = F_["groups"][gk]["cost"]["models"]
    cases = [(m, M[m]["q3_at_breakeven"]) for m in ("M1", "M1r", "M2", "M3", "M1p")] + [("M1p, благоприятный конец ДИ", M["M1p"]["q3_at_breakeven_favourable"])]
    for m, q in cases:
        if not q:
            continue
        rows.append([LBL[gk], m, q["step"], f_(q["simple"]["cost_usd"]), f_(q["hex"]["cost_usd"]), f_(q["simple"]["agent_hours"], 1), f_(q["hex"]["agent_hours"], 1),
                     f"{f_(q['simple']['human_days_with_tests'], 0)} / {f_(q['simple']['human_days_no_tests'], 0)}",
                     f"{f_(q['hex']['human_days_with_tests'], 0)} / {f_(q['hex']['human_days_no_tests'], 0)}"])
add(tbl(["Группа", "Модель", "Шаг окупаемости", "Simple, $", "Hex, $", "Simple, ч агента", "Hex, ч агента", "Simple, чел.-дней с тестами / без",
         "Hex, чел.-дней с тестами / без"], rows, ["l", "l"] + ["r"] * 7))
L += ["Модель M2 приходит к окупаемости через экспоненциальный рост цены шага simple (столбец «Рост цены шага» выше): при продолжении такого роста "
      "цена шага simple через несколько десятков шагов на порядки больше наблюдённой, поэтому накопленные суммы M2 к шагу окупаемости "
      "нереалистичны и показаны только для полноты.", ""]

L += ["### Итог блока F", ""]
L += [f"- Наблюдение: к шагу 10 hex с инструментами дороже simple по деньгам в каждой из {len(fo)} групп, накопленно {rng_(f_over, 2, True)}; "
      f"на отдельных шагах hex был дешевле лишь {f_cheaper_steps} раз из {10 * len(fo)}. Старт (шаг 00) у hex дороже {rng_(f_step00, 2, True)}.",
      f"- Тренда к сближению по деньгам нет: общий наклон отношения {f_(pc['slope_pct_per_step'])} % за шаг, 95 % интервал {f_(pc['slope_ci95_pct'][0])}…{f_(pc['slope_ci95_pct'][1])} %. "
      "Это совместимо и с медленным сближением, и с медленным расхождением.",
      f"- Вопрос (2) по деньгам: M0 — «никогда» во всех группах; M1 — окупаемость у {sm['M1']['n_groups'] - sm['M1']['q2_never']} групп из {sm['M1']['n_groups']} "
      f"(шаги {stp(sm['M1']['q2_finite_min'])}–{stp(sm['M1']['q2_finite_max'])}), у остальных «никогда»; M2 — у {sm['M2']['n_groups'] - sm['M2']['q2_never']} групп "
      f"(шаги {stp(sm['M2']['q2_finite_min'])}–{stp(sm['M2']['q2_finite_max'])}, но через экспоненциальный рост цены simple); M3 — у {sm['M3']['n_groups'] - sm['M3']['q2_never']} групп; "
      f"M1p (общий наклон) — у {sm['M1p']['n_groups'] - sm['M1p']['q2_never']} групп (шаги {stp(sm['M1p']['q2_finite_min'])}–{stp(sm['M1p']['q2_finite_max'])}), "
      f"на благоприятном для hex конце интервала наклона — шаги {rng_(fav, 0)}, на неблагоприятном — «никогда» у всех.",
      f"- Вопрос (1) по деньгам: где модель вообще даёт пересечение, шаг hex дешевле шага simple начинается с {stp(sm['M1']['q1_finite_min'])}–{stp(sm['M1']['q1_finite_max'])}-го шага (M1), "
      f"по общему наклону — с {stp(sm['M1p']['q1_finite_min'])}–{stp(sm['M1p']['q1_finite_max'])}-го.",
      f"- Бутстреп: даже где точечная оценка конечна, доля повторов «никогда» велика (M1: медиана по группам {f_(sm['M1']['bootstrap_q2_never_share_median'] * 100, 0)} %, "
      f"от {f_(sm['M1']['bootstrap_q2_never_share_min'] * 100, 0)} до {f_(sm['M1']['bootstrap_q2_never_share_max'] * 100, 0)} %), а 90-й перцентиль почти везде «никогда».",
      f"- Чувствительность к отдельным шагам высокая: без одного шага ответ меняется в разы или переходит из конечного в «никогда» и обратно (столбец jackknife); "
      f"без шага 09 по M1 «никогда» у {sm['M1']['without_09_q2_never']} групп из {sm['M1']['n_groups']} вместо {sm['M1']['q2_never']}.",
      f"- По выходным токенам сближение есть ({f_(po['slope_pct_per_step'])} % за шаг, интервал {f_(po['slope_ci95_pct'][0])}…{f_(po['slope_ci95_pct'][1])} %): "
      f"с общим наклоном шаг hex дешевле на {rng_(po_q1, 0)}-м шаге, накопленная окупаемость — на {rng_(po_q2, 0)}-м. По времени "
      f"{f_(pt['slope_pct_per_step'])} % за шаг, интервал {f_(pt['slope_ci95_pct'][0])}…{f_(pt['slope_ci95_pct'][1])} % — тренда нет. Деньги не сходятся, потому что "
      f"основная часть цены — входные токены (чтение кода и кэша), а их у hex с инструментами {rng_([inp_t['min'], inp_t['max']], 1, True)} больше.",
      f"- Порядок величины: если hex по деньгам и окупается на задачах такого размера, то не раньше нескольких десятков изменений, скорее через сотни "
      f"(конечные ответы всех моделей: {fin_any[0] if fin_any else '–'}–{fin_any[-1] if fin_any else '–'} шагов), и примерно в половине вариантов расчёта — никогда. "
      "Уверенного числа из 10 шагов получить нельзя.", ""]
tools_lines = [RUNS[(gk, "tools", v)]["final_lines_all"] for gk in GBY for v in ("simple", "hex")]
PHRASE = (f"«За десять изменений гексагональная архитектура не окупилась ни у одной модели, и разрыв в цене изменения в целом не сокращается: "
          f"каждое изменение в ней стоило в среднем в {f_(pc['mean_ratio_steps_01_10'], 1)} раза дороже. Если она и окупается деньгами, то через сотни изменений, а не через десятки.»")
CAVEAT = (f"Один прогон на ячейку, 10 изменений, сервис от {f_(min(tools_lines), 0)} до {f_(max(tools_lines), 0)} строк; «в среднем» — геометрическое среднее по {pc['n_groups']} группам; горизонт окупаемости — экстраполяция тренда за пределы данных, "
          "и по этим данным нельзя отличить «через сотни изменений» от «никогда». Окупаемость качеством, понятностью для людей и ценой ошибок здесь не измерялась.")
L += ["**Фраза со сцены.** " + PHRASE, "", "**Оговорка.** " + CAVEAT, ""]

# ---- G
L += ["## G. Распространение изменений", "",
      "Откуда: `git log --numstat --no-renames` по коммитам `step NN` в `runs/` и `runs-test/` (только чтение; без package-lock и node_modules). "
      "Внутри прогона — медиана по шагам 01–10, затем медиана и размах (мин–макс) по 11 группам. Churn строк — из `lines-per-tokens.csv`.", ""]
for mode in MODES:
    L += [f"### {MODE_RU[mode].capitalize()}", ""]
    gm = G_[mode]

    def row(k, n=1, gm=gm):
        return [f"{f_(gm[v][k + '__median_over_groups'], n)} ({f_(gm[v][k + '__range_over_groups'][0], n)}–{f_(gm[v][k + '__range_over_groups'][1], n)})" for v in VARS]
    add(tbl(["Показатель (медиана по группам, размах)", "simple", "free", "hex"], [
        ["Файлов на шаг, все"] + row("files_median"),
        ["Файлов на шаг, без тестов"] + row("files_no_tests_median"),
        ["Файлов кода на шаг (.ts/.js/.sql, без тестов)"] + row("code_files_median"),
        ["Churn строк на шаг, без тестов"] + row("churn_no_tests_median", 0),
        ["Churn строк на шаг, с тестами"] + row("churn_with_tests_median", 0),
        ["Шаг 09 (сквозной): файлов без тестов"] + row("files_no_tests_step09", 0),
        ["Шаг 09: churn строк без тестов"] + row("churn_no_tests_step09", 0),
        ["Шаг 00: файлов"] + row("files_step00", 0),
        ["Файлов кода в HEAD"] + row("code_files_head", 0)], ["l", "r", "r", "r"]))
    L += ["Медиана по группам числа изменённых файлов без тестов, по шагам:", ""]
    add(tbl(["Вариант"] + STEPS, [[v] + [f_(x, 1) for x in gm["files_no_tests_by_step_median_over_groups"][v]] for v in VARS], ["l"] + ["r"] * 11))

# ---- противоречия тезису
CONTRA = []
for mode in MODES:
    for mk, _, ru in METRICS:
        s = RS[mode][mk]["hex/free"]
        if s["groups_where_numerator_cheaper"]:
            CONTRA.append(f"{MODE_RU[mode].capitalize()}, {ru}: hex дешевле free у {', '.join(s['groups_where_numerator_cheaper'])} (hex/free от {x_(s['min'])}).")
for gk in GBY:
    for v in VARS:
        m = D_["tools_vs_blind"][gk][v]
        if m["cost_x"] is not None and m["cost_x"] < 1:
            CONTRA.append(f"{LBL[gk]} {v}: с инструментами дешевле, чем вслепую ({x_(m['cost_x'])}).")
for gk in GBY:
    for mode in MODES:
        qs = (C_ if mode == "blind" else D_)["groups"][gk]
        if (qs["hex"]["http_passed"] or 0) > (qs["simple"]["http_passed"] or 0):
            CONTRA.append(f"{LBL[gk]}, {MODE_RU[mode]}: hex качественнее simple ({f_(qs['hex']['http_passed'], 0)} против {f_(qs['simple']['http_passed'], 0)} из 34 HTTP-сценариев).")
_hx = [sum(C_["groups"][gk]["hex"]["http_failed_in_scope_by_step"][i] for gk in GBY if gk != "glm") for i in range(11)]
_sx = [sum(C_["groups"][gk]["simple"]["http_failed_in_scope_by_step"][i] for gk in GBY if gk != "glm") for i in range(11)]
CONTRA.append(f"Вслепую, по шагам, без GLM (у него hex сломан с шага 00): сумма не прошедших сценариев в области шага по 9 группам — "
              f"hex: {', '.join(f_(x, 0) for x in _hx)}; simple: {', '.join(f_(x, 0) for x in _sx)} (шаги 00–10). "
              "У hex это один и тот же постоянный сбой astra, у simple сбои растут к концу (Inkling).")
for gk in GBY:
    for mk in ("cost", "time", "out"):
        if mk in F_["groups"][gk] and F_["groups"][gk][mk]["observed"]["steps_01_10_where_hex_cheaper"] >= 3:
            CONTRA.append(f"{LBL[gk]}, с инструментами, {dict(cost='деньги', time='время', out='вых. токены')[mk]}: hex дешевле simple на "
                          f"{F_['groups'][gk][mk]['observed']['steps_01_10_where_hex_cheaper']} шагах из 10.")
CONTRA.append(f"Премия hex по выходным токенам с инструментами сокращается ({f_(po['slope_pct_per_step'])} % за шаг, интервал не включает 0) — "
              "аргумент за окупаемость в долгую, деньгами пока не подтверждённый.")
L += ["## Где данные противоречат тезису или усложняют его", ""] + [f"{i}. {s}" for i, s in enumerate(CONTRA, 1)] + [""]

# ---- расхождения
DI = DJ["data_issues"]
issues = ["Сверка: CSV, md генератора, суммы по шагам, размер кода по git и итоговое качество по файлам проверок совпали во всех 66 прогонах "
          "(таблица «Сверка данных»)." if all(c["ok"] for c in DJ["verification"]) else "Сверка нашла расхождения — см. таблицу «Сверка данных»."]
issues += DI["problems"]
issues.append("Проверка HTTP по шагам у Inkling вслепую есть (`strata-harness/series/inklingdsh-default-*/http-check/NN.result.json`, все 11 шагов: "
              f"{'да' if DI['inkling_blind_per_step_http_available'] else 'нет'}), вопреки постановке задачи; она использована в блоке C. "
              "У Inkling simple итог шага 10 генератор берёт из `http-check-v2`, а по шагам — из `http-check`; на шаге 10 они совпадают "
              f"(не прошло в области шага: {f_(C_['groups']['inkling']['simple']['http_failed_in_scope_by_step'][10], 0)}).")
issues.append("В режиме с инструментами HTTP по шагам 00–09 проверены только у Inkling; у остальных групп — только шаг 10, "
              "поэтому деградацию по шагам с инструментами вне Inkling увидеть нельзя.")
issues.append("Режим «с инструментами» — это ещё и требование писать тесты и сдавать шаг только после зелёных build и test (`prompts-test/`). "
              "Сравнение режимов смешивает эффект инструментов и эффект обязательных тестов.")
for b in DI["blind_runs_with_tests"]:
    issues.append(f"{b['run']}: вслепую агент сам написал тесты ({b['test_lines']} строк, файлов тестов в HEAD: {b['test_files']}), хотя их не просили; "
                  "они входят в цену и в churn «с тестами».")
for o in DI["time_outliers"]:
    issues.append(f"Выброс по времени: {o}.")
issues.append(f"astra-medium-hex, шаг 06: {f_(af['step06_min'], 1)} мин из-за потери связи с API (отмечено в генераторе); время прогона "
              f"{f_(af['time_min_raw'], 1)} мин, без выброса около {f_(af['time_min_fixed'], 1)}; отношение времени hex/simple вслепую {x_(af['hex_simple_time_raw'])} → {x_(af['hex_simple_time_fixed'])}.")
for s in DI["strata_retries"]:
    issues.append(f"{s['run']}, шаг {s['step']}: {s['tries']} попытки, в данных учтена только последняя; неудачная первая попытка "
                  f"(~{f_(s['uncounted_min'], 0)} мин и её токены) не учтена.")
issues.append("Время у Claude — сумма промежутков журнала внутри шага, у Codex/Qwen/opencode/Strata — длительность попытки; Inkling работает на локальном железе, "
              "время серии inklingdshsh-test-hex частично завышено чужой нагрузкой на процессор (примечание генератора). Время между группами сравнимо только грубо.")
issues.append("Стоимость не-Claude групп не различает запись в кэш (идёт по цене ввода); цена GLM — самая дешёвая строка маршрутизации OpenRouter, "
              "цена gpt-6.2-astra взята из обзоров цен. Абсолютные $ между поставщиками сравнимы условно; отношения внутри группы от этого почти не зависят.")
issues.append(f"GLM вслепую: hex не собирается с шага 00 (несуществующая версия @types/express в package.json) — {f_(glm['hex']['tsc_errors_step10'], 0)} ошибок tsc "
              f"и {f_(glm['hex']['startup_fixes_step10'], 0)} правок запуска на шаге 10; это одна ошибка зависимостей, а не следствие архитектуры по ходу изменений.")
issues.append("astra (все три варианта) и astra63 simple вслепую: один и тот же сценарий не проходит на всех шагах начиная с 00 — похоже на систематическое "
              "расхождение трактовки требования, а не на деградацию.")
issues.append(f"Inkling вслепую: hex собирается с ошибками tsc на всех шагах ({rng_(ink_hex_tsc, 0)}), но после правок запуска проходит {f_(ink['hex']['http_passed'], 0)} из 34; "
              f"у free {f_(ink['free']['tsc_errors_step10'], 0)} ошибок tsc и {f_(ink['free']['startup_fixes_step10'], 0)} правка запуска на шаге 10. «HTTP прошло» у Inkling — на копиях с правками запуска.")
issues.append("Один прогон на ячейку: разброс между повторами неизвестен. Сравнения «у модели X hex дешевле free» по одному прогону "
              "могут не воспроизвестись. Шаги идут одной цепочкой, поэтому ранние решения агента влияют на цену поздних.")
issues.append("Churn — правки, а не объём работы: перенос кода увеличивает churn, чтение кода в нём не видно; в hex на шаг приходится "
              "больше файлов, поэтому одинаковый churn в hex и simple — разная работа.")
issues.append("Старый `trend.py` считал тренд по выходным токенам и только для Claude вслепую; здесь тот же подход применён к режиму с инструментами и к деньгам. "
              "По выходным токенам сближение видно, по деньгам — нет: выводы о «точке пересечения» по токенам на деньги не переносятся.")
L += ["## Расхождения и сомнительные места в данных", ""] + [f"{i}. {s}" for i, s in enumerate(issues, 1)] + [""]

DJ["slides"] = SLIDES
DJ["stage_phrase"] = dict(phrase=PHRASE, caveat=CAVEAT)
DJ["contradictions"] = CONTRA
DJ["issues"] = issues
json.dump(DJ, io.open(os.path.join(HERE, "data.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
io.open(os.path.join(HERE, "measurements.md"), "w", encoding="utf-8").write("\n".join(L) + "\n")

for c, ok, d in checks:
    print("OK " if ok else "BAD", c, d)
print(f"data.json, measurements.md: {len(L)} строк md, чисел для слайдов {len(SLIDES)}, противоречий {len(CONTRA)}, замечаний {len(issues)}")
