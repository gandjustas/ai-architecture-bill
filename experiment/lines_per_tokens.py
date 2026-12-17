"""Соотношение строк решения (по шагам code churn, за прогон размер решения) (с файлами тестов и без них) к входным и выходным токенам.
usage: python lines_per_tokens.py   (из папки experiment)
Токены берутся из готовых сводок (results-sessions*.csv, cx/qw/oc results, журналы Strata),
строки - из коммитов 'step NN' в runs/ и runs-test/.
Стоимость - по ценам API на 2026-12-13 (словарь PRICES), время - активное время шага без пауз.
Пишет lines-per-tokens.csv (шаги и итоги) и lines-per-tokens.md (итоги и шаги по прогонам).
"""
import csv, datetime, glob, io, json, os, re, subprocess, sys

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.dirname(os.path.abspath(__file__))
SKIP = ("package-lock.json", "node_modules/")
TEST_RE = re.compile(r"(^|/)(tests?|__tests__)/|\.(test|spec)\.|(^|/)(vitest|jest)\.config\.|tsconfig\.test\.json$", re.I)


def git(wd, *a):
    return subprocess.run(["git", "-C", wd, *a], capture_output=True, text=True,
                          encoding="utf-8", errors="replace").stdout


HUNK = re.compile(r"^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@")


def numstat(wd, nn):
    """Code churn шага в строках и байтах: по блокам изменений max(удалено, добавлено),
    то есть изменённая строка считается один раз. Возвращает (строк, строк без тестов, байт, байт без тестов)."""
    sha = git(wd, "log", "--format=%H", "--grep", f"^step {nn}$", "-1").strip()
    if not sha:
        return None
    res = [0, 0, 0, 0]
    path, hunk = None, None  # hunk = [строк -, строк +, байт -, байт +]

    def flush():
        if hunk and path and not any(s in path for s in SKIP):
            l, b = max(hunk[0], hunk[1]), max(hunk[2], hunk[3])
            res[0] += l; res[2] += b
            if not TEST_RE.search(path):
                res[1] += l; res[3] += b

    for line in git(wd, "show", "-U0", "--no-renames", "--format=", sha).split("\n"):
        if line.startswith("diff --git "):
            flush(); hunk = None
            path = line.split(" b/", 1)[-1]
        elif HUNK.match(line):
            flush(); hunk = [0, 0, 0, 0]
        elif hunk is not None and line[:1] in "+-" and line[:1]:
            i = 0 if line[0] == "-" else 1
            hunk[i] += 1
            hunk[i + 2] += len(line[1:].encode("utf-8")) + 1
    flush()
    return tuple(res)


def final_size(wd):
    """Размер решения в HEAD: (строк, строк без тестов, байт, байт без тестов)."""
    lines = {}
    for line in git(wd, "diff", "--numstat", "4b825dc642cb6eb9a060e54bf8d69288fbee4904", "HEAD").splitlines():
        p = line.split("\t")
        if len(p) == 3 and p[0].isdigit():
            lines[p[2]] = int(p[0])
    res = [0, 0, 0, 0]
    for line in git(wd, "ls-tree", "-r", "-l", "HEAD").splitlines():
        meta, path = line.split("\t", 1)
        if path not in lines or any(s in path for s in SKIP):
            continue
        size = int(meta.split()[3])
        res[0] += lines[path]; res[2] += size
        if not TEST_RE.search(path):
            res[1] += lines[path]; res[3] += size
    return tuple(res)


def read(path):
    return list(csv.DictReader(io.open(os.path.join(ROOT, path), encoding="utf-8-sig")))


# Цены API на 2026-12-13, USD за 1 млн токенов.
# Anthropic: platform.claude.com/docs/en/about-claude/pricing; OpenAI: developers.openai.com/api/docs/pricing;
# Qwen: Alibaba Cloud Model Studio, международный тариф; OpenRouter: openrouter.ai/z-ai/glm-5.3-flash (первая строка маршрутизации).
PRICES = {
    "claude-opus-5-5": dict(inp=4.0, out=20.0, w5m=5.0, w1h=8.0, read=0.20),
    "claude-sonnet-5-5": dict(inp=2.0, out=10.0, w5m=2.5, w1h=4.0, read=0.10),
    "gpt-6.2-astra": dict(inp=8.0, out=40.0, read=0.40),
    "gpt-6.3-astra": dict(inp=8.0, out=40.0, read=0.40),
    "gpt-6.2-sol": dict(inp=2.0, out=10.0, read=0.10),
    "qwen4-max": dict(inp=1.5, out=4.5, read=0.075),
    "z-ai/glm-5.3-flash": dict(inp=0.0356, out=0.093, read=0.027),
}
LOGDIR = os.path.expanduser("~/.claude/projects/D--Projects-sber-arch-conf-2026")


def cost(model, unc, read, out, w5m=0, w1h=0):
    p = PRICES[model]
    return (unc * p["inp"] + read * p["read"] + out * p["out"]
            + w5m * p.get("w5m", p["inp"]) + w1h * p.get("w1h", p["inp"])) / 1e6


def ts(o):
    t = o.get("timestamp")
    if not t:
        return None
    return datetime.datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp()


def user_text(o):
    c = (o.get("message") or {}).get("content")
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        if any(isinstance(x, dict) and x.get("type") == "tool_result" for x in c):
            return None
        return "\n".join(x.get("text", "") for x in c if isinstance(x, dict) and x.get("type") == "text")
    return None


def claude_steps(prefix, prompts):
    """По журналу сессии: разбивка токенов кэша и активное время шага.
    Активное время - сумма промежутков между записями журнала внутри шага, кроме промежутков
    перед новым сообщением пользователя (это ожидание). Сжатие контекста входит."""
    markers = {}
    for f in sorted(glob.glob(os.path.join(ROOT, prompts, "[0-9][0-9]-*.md"))):
        markers.setdefault(os.path.basename(f)[:2], io.open(f, encoding="utf-8").read().strip().splitlines()[0].strip())
    f = glob.glob(os.path.join(LOGDIR, prefix + "*.jsonl"))[0]
    steps, cur, prev, model = {}, None, None, None
    for line in io.open(f, encoding="utf-8", errors="replace"):
        try:
            o = json.loads(line)
        except Exception:
            continue
        t = o.get("type")
        if t not in ("user", "assistant", "system"):
            continue
        now = ts(o)
        pause = False
        if t == "user":
            txt = user_text(o)
            if txt and not o.get("isCompactSummary"):
                pause = True
                nn = next((k for k, m in markers.items() if m in txt), None)
                if nn and nn not in steps:
                    cur = nn
                    steps[nn] = dict(ids={}, sec=0.0)
        if cur and now is not None:
            if prev is not None and not pause:
                steps[cur]["sec"] += max(0.0, now - prev)
            prev = now
        if t == "assistant" and cur:
            m = o.get("message") or {}
            model = m.get("model") or model
            u = m.get("usage") or {}
            mid = m.get("id") or o.get("uuid")
            old = steps[cur]["ids"].get(mid)
            if old is None or (u.get("output_tokens") or 0) >= (old.get("output_tokens") or 0):
                steps[cur]["ids"][mid] = u
    res = {}
    for nn, s in steps.items():
        us = list(s["ids"].values())
        g = lambda k: sum((u.get(k) or 0) for u in us)
        w1h = sum(((u.get("cache_creation") or {}).get("ephemeral_1h_input_tokens") or 0) for u in us)
        w = g("cache_creation_input_tokens")
        res[nn] = dict(unc=g("input_tokens"), w1h=w1h, w5m=w - w1h, read=g("cache_read_input_tokens"),
                       out=g("output_tokens"), sec=round(s["sec"]), model=model)
    return res


def qwen_shell(run, nn):
    n = 0
    f = os.path.join(ROOT, "qw", "results", run, f"{nn}.jsonl")
    if not os.path.exists(f):
        return ""
    for line in io.open(f, encoding="utf-8", errors="replace"):
        try:
            e = json.loads(line)
        except Exception:
            continue
        if e.get("type") == "assistant":
            n += sum(1 for c in e["message"].get("content", []) if c.get("type") == "tool_use" and c.get("name") == "Bash")
    return n


def strata_shell(f):
    n = 0
    if not os.path.exists(f):
        return ""
    for line in io.open(f, encoding="utf-8", errors="replace"):
        try:
            e = json.loads(line)
        except Exception:
            continue
        if e.get("type") == "tool_call" and str(e.get("name") or e.get("tool") or "").lower() in ("pwsh", "bash", "shell", "powershell"):
            n += 1
    return n


def quality(folder, run):
    """Проверки итогового состояния (после шага 10): ошибки сборки tsc, правки для запуска, HTTP-сценарии S01-S34.
    Возвращает [ошибок сборки, правок для запуска, прошло, не прошло, заблокировано] или пустые значения."""
    name = ("ct-" + run) if folder == "runs-test" else run
    if run.startswith("inkling"):
        d = os.path.join(ROOT, "strata-harness", "series", run)
        bt = os.path.join(d, "build-check", "10.build.txt")
        hf = next((x for x in (os.path.join(d, "http-check-v2", "10.result.json"), os.path.join(d, "http-check", "10.result.json"))
                   if os.path.exists(x)), None)
        ts_err = ""
        if os.path.exists(bt):
            kv = dict(x.split("=", 1) for x in io.open(bt, encoding="utf-8").read().split() if "=" in x)
            ts_err = int(kv.get("tsc_errors", 0) or 0)
    else:
        bl = os.path.join(ROOT, "build-check", name + ".build.log")
        hf = os.path.join(ROOT, "http-check", name, "result.json")
        ts_err = len(re.findall(r"error TS\d+", io.open(bl, encoding="utf-8", errors="replace").read())) if os.path.exists(bl) else ""
    if not hf or not os.path.exists(hf):
        return [ts_err, "", "", "", ""]
    j = json.load(io.open(hf, encoding="utf-8-sig"))
    st = [x.get("status") for x in j.get("scenarios") or []]
    return [ts_err, len(j.get("startup_fixes") or []), st.count("pass"), st.count("fail"), st.count("blocked")]


def step_ts_errors(folder, run, nn):
    """Ошибок tsc при сборке коммита шага (build-steps/, у Strata - build-check серии); '' если проверки нет."""
    if run.startswith("inkling"):
        f = os.path.join(ROOT, "strata-harness", "series", run, "build-check", f"{nn}.build.txt")
        key = "tsc_errors"
    else:
        f = os.path.join(ROOT, "build-steps", ("ct-" + run) if folder == "runs-test" else run, f"{nn}.txt")
        key = "ts_errors"
    if not os.path.exists(f):
        return ""
    kv = dict(x.split("=", 1) for x in io.open(f, encoding="utf-8").read().split() if "=" in x)
    v = kv.get(key, "")
    return int(v) if v.isdigit() else ""


SCOPE = [7, 8, 10, 12, 14, 15, 18, 22, 25, 29, 34]  # сколько сценариев S01.. в области шага


def step_http(folder, run, nn):
    """HTTP-сценарии на коммите шага: (не прошло в области шага = fail + blocked, правок запуска) или None, если проверки нет.
    Источники: http-steps/<run>/NN.result.json; у Strata - http-check серии; для шага 10 - итоговая проверка http-check/."""
    name = ("ct-" + run) if folder == "runs-test" else run
    cands = []
    if run.startswith("inkling"):
        d = os.path.join(ROOT, "strata-harness", "series", run)
        cands.append(os.path.join(d, "http-check", f"{nn}.result.json"))
        if nn == "10":
            cands.append(os.path.join(d, "http-check-v2", "10.result.json"))
    else:
        cands.append(os.path.join(ROOT, "http-steps", name, f"{nn}.result.json"))
        if nn == "10":
            cands.append(os.path.join(ROOT, "http-check", name, "result.json"))
    hf = next((x for x in cands if os.path.exists(x)), None)
    if not hf:
        return None
    j = json.load(io.open(hf, encoding="utf-8-sig"))
    scope = SCOPE[int(nn)]
    ids = {f"S{i:02d}" for i in range(1, scope + 1)}
    if nn == "07":  # S22 (отказ в переплате) на шаге 07 невыполним: сумма платежа появляется в API только на шаге 08
        ids.discard("S22"); scope -= 1
    st = {x.get("id"): x.get("status") for x in j.get("scenarios") or []}
    ok = sum(1 for i in ids if st.get(i) == "pass")
    return scope - ok, len(j.get("startup_fixes") or [])


src = []  # dict(g, mode, folder, run, step, inp, out, usd, sec, model)
warn = []
for csvname, folder, mode, prompts in (("results-sessions.csv", "runs", "без тестов", "prompts"),
                                      ("results-sessions-test.csv", "runs-test", "с тестами", "prompts-test")):
    cache = {}
    for r in read(csvname):
        if r["log"] not in cache:
            cache[r["log"]] = claude_steps(r["log"], prompts)
        s = cache[r["log"]].get(r["step"])
        inp, out = int(r["input_total"]), int(r["output"])
        if not s or s["unc"] + s["w1h"] + s["w5m"] + s["read"] != inp or s["out"] != out:
            warn.append(f"{folder}/{r['run']} {r['step']}: журнал не сошёлся со сводкой")
            continue
        src.append(dict(g="claude", mode=mode, folder=folder, run=r["run"], step=r["step"], inp=inp, out=out,
                        usd=cost(s["model"], s["unc"], s["read"], out, s["w5m"], s["w1h"]), sec=s["sec"], model=s["model"],
                        shell=sum(int(x) for x in re.findall(r"\bBash:(\d+)", r["other_tools"]))))
for r in read("cx/results-cx.csv"):
    mode = "с тестами" if "test-" in r["run"] else "без тестов"
    model = "gpt-6.3-astra" if r["run"].startswith("astra63") else "gpt-6.2-astra" if r["run"].startswith("astra") else "gpt-6.2-sol"
    inp, rd, out = int(r["input_total"]), int(r["cache_read"]), int(r["output"])
    src.append(dict(g="codex", mode=mode, folder="runs", run=r["run"], step=r["step"], inp=inp, out=out,
                    usd=cost(model, inp - rd, rd, out), sec=int(r["seconds"] or 0), model=model, shell=int(r["run_commands"] or 0)))
for r in read("qw/results-qw.csv"):
    mode = "с тестами" if "test-" in r["run"] else "без тестов"
    inp, rd, out = int(r["input_total"]), int(r["cache_read"]), int(r["output"])
    src.append(dict(g="qwen", mode=mode, folder="runs", run=r["run"], step=r["step"], inp=inp, out=out,
                    usd=cost("qwen4-max", inp - rd, rd, out), sec=int(r["seconds"] or 0), model="qwen4-max",
                    shell=qwen_shell(r["run"], r["step"])))
for r in read("oc/results-oc.csv"):
    mode = "с тестами" if "test-" in r["run"] else "без тестов"
    unc, rd, out = int(r["input"]), int(r["cache_read"]), int(r["out_total"])
    src.append(dict(g="opencode", mode=mode, folder="runs", run=r["run"], step=r["step"], inp=unc + rd, out=out,
                    usd=cost("z-ai/glm-5.3-flash", unc, rd, out), sec=int(r["seconds"] or 0), model="z-ai/glm-5.3-flash",
                    shell=sum(int(x) for x in re.findall(r"\b(?:shell|bash):(\d+)", r["tools"]))))
for d in sorted(glob.glob(os.path.join(ROOT, "strata-harness", "series", "inkling*"))):
    run = os.path.basename(d)
    mode = "с тестами" if "-test-" in run else "без тестов"
    for nn in [f"{i:02d}" for i in range(11)]:
        mf = os.path.join(d, f"{nn}.metrics.jsonl")
        if not (os.path.exists(mf) and os.path.exists(os.path.join(d, f"{nn}.ok"))):
            continue
        inp = out = 0
        for line in io.open(mf, encoding="utf-8", errors="replace"):
            try:
                o = json.loads(line)
            except Exception:
                continue
            inp += o.get("prompt_tokens") or 0
            out += o.get("output_tokens") or 0
        wall = json.load(io.open(os.path.join(d, f"{nn}.run.json"), encoding="utf-8-sig")).get("wall_s") or 0
        src.append(dict(g="strata", mode=mode, folder="runs", run=run, step=nn, inp=inp, out=out,
                        usd=None, sec=round(wall), model="inkling-2-mini-sq-20 (локально)", shell=strata_shell(os.path.join(d, f"{nn}.events.jsonl"))))

# pi + локальный Qwen4-35B-A3B (Basalt): pi/results-pi.csv, строка на попытку шага. Токены и время шага - сумма по всем попыткам,
# включая неудачные (их работа остаётся в сессии и в рабочем каталоге, зачтённая попытка её продолжает).
_pi = {}
for r in read("pi/results-pi.csv"):
    a_ = _pi.setdefault((r["run"], r["step"]), dict(inp=0, out=0, sec=0, shell=0, ok=0))
    a_["inp"] += int(r["input_total"]); a_["out"] += int(r["output"]); a_["sec"] += int(float(r["seconds"] or 0))
    a_["shell"] += int(r["bash_calls"] or 0); a_["ok"] += int(r["ok"])
for (run, nn), a_ in sorted(_pi.items()):
    if not a_["ok"]:
        continue
    src.append(dict(g="pi", mode="с тестами" if "test-" in run else "без тестов", folder="runs", run=run, step=nn, inp=a_["inp"], out=a_["out"],
                    usd=None, sec=a_["sec"], model="qwen4-35b-a3b (локально)", shell=a_["shell"]))


runs, order, missing = {}, [], []
for e in src:
    ns = numstat(os.path.join(ROOT, e["folder"], e["run"]), e["step"])
    if ns is None:
        missing.append(f"{e['folder']}/{e['run']} step {e['step']}")
        continue
    key = (e["folder"], e["run"])
    if key not in runs:
        runs[key] = []
        order.append(key)
    e["name"] = e["run"] + (" (runs-test)" if e["folder"] == "runs-test" else "")
    runs[key].append((e, ns))

import xlsxwriter
from xlsxwriter.utility import xl_rowcol_to_cell as rc

NOTES = [
    "Байты по шагам - code churn коммита шага в байтах: по каждому блоку изменений берётся максимум из байт удалённых и добавленных строк (UTF-8, с переводом строки).",
    "Строки по шагам - тот же churn в строках: единица за каждую добавленную, удалённую или изменённую строку.",
    "За прогон (лист «Итоги») байты и строки - размер решения после шага 10; суммы churn по шагам даны отдельными столбцами.",
    "«Без тестов» - без файлов в test/, tests/, __tests__/, *.test.*, *.spec.*, конфигов vitest/jest и tsconfig.test.json. Везде без package-lock.json и node_modules.",
    "Токены: входные вместе с прочитанными из кэша, выходные вместе с размышлениями.",
    "Стоимость - по ценам API на 2026-12-13 (таблица ниже). У Claude запись в кэш считается по тарифу записи на 1 час (Opus 8, Sonnet 4 USD за 1 млн). У остальных запись в кэш в журналах не выделена и идёт по цене ввода. Локальные модели (Strata, pi) без стоимости.",
    "Время - активное время шага без пауз между шагами и ожидания, со сжатием контекста. Claude: сумма промежутков между записями журнала сессии внутри шага, кроме ожидания нового сообщения. Codex, Qwen, opencode, Strata: длительность зачтённой попытки шага. pi (локальный Qwen4): токены и время всех попыток шага, включая неудачные.",
    "В astra-medium-hex шаг 06 длился 2836 с из-за потери связи с API (Codex около 45 минут ждал соединения); вычесть паузу по журналу нельзя, время этого шага и прогона завышено.",
    "Качество - проверки итогового состояния после шага 10: число ошибок tsc при сборке, число правок, без которых сервис не запускался, и результат 34 HTTP-сценариев (http-check/SCENARIOS.md): прошло, не прошло, заблокировано (сценарий нельзя выполнить из-за более раннего сбоя). Сценарии у Strata прогонялись на копиях с правками запуска.",
    "Серии Strata с shell (inklingdshsh-test-*) отличаются от серий без shell сразу политикой инструментов, промптами (prompts-test/) и настройками сервера; время шагов серии hex частично завышено чужой нагрузкой на процессор.",
    "В astra63-medium-simple нет скрипта build, поэтому npm run build там не выполняется; ошибки tsc посчитаны отдельным tsc --noEmit (0 на всех коммитах). Прогоны astra63* прерывались лимитом подписки около 12:01 и продолжены в 16:45; простой во время не входит.",
    "Цена GLM - первая строка маршрутизации на странице модели OpenRouter; у других провайдеров цены выше. Цена gpt-6.2-astra - по обзорам цен, в основной таблице OpenAI уже gpt-6.3-astra с теми же ставками.",
]
SOURCES = {
    "claude-opus-5-5": "https://platform.claude.com/docs/en/about-claude/pricing",
    "claude-sonnet-5-5": "https://platform.claude.com/docs/en/about-claude/pricing",
    "gpt-6.2-astra": "https://www.morphllm.com/openai-api-pricing",
    "gpt-6.3-astra": "https://developers.openai.com/api/docs/pricing",
    "gpt-6.2-sol": "https://developers.openai.com/api/docs/pricing",
    "qwen4-max": "https://www.alibabacloud.com/help/en/model-studio/qwen4-max",
    "z-ai/glm-5.3-flash": "https://openrouter.ai/z-ai/glm-5.3-flash",
}

# Базовые столбцы (значения) и расчётные (формулы). Индексы столбцов листа.
BASE = ["Источник", "Модель", "Режим", "Прогон", "Шаг", "Входные токены", "Выходные токены",
        "Байт с тестами", "Байт без тестов", "Строк с тестами", "Строк без тестов", "Стоимость, $", "Время, с", "Запусков команд"]
CALC = [  # (заголовок, числитель, знаменатель, множитель, формат)
    ("Входных токенов на байт с тестами", 5, 7, 1, "0.0"), ("Входных токенов на байт без тестов", 5, 8, 1, "0.0"),
    ("Выходных токенов на байт с тестами", 6, 7, 1, "0.00"), ("Выходных токенов на байт без тестов", 6, 8, 1, "0.00"),
    ("$ за строку с тестами", 11, 9, 1, "0.0000"), ("$ за строку без тестов", 11, 10, 1, "0.0000"),
    ("Секунд на строку с тестами", 12, 9, 1, "0.00"), ("Секунд на строку без тестов", 12, 10, 1, "0.00"),
    ("Строк с тестами в час", 9, 12, 3600, "0"), ("Строк без тестов в час", 10, 12, 3600, "0"),
    ("Строк с тестами на $", 9, 11, 1, "0"), ("Строк без тестов на $", 10, 11, 1, "0"),
]
NB = len(BASE)


def calc(vals):
    out = []
    for _, n, d, k, _f in CALC:
        a, b = vals[n], vals[d]
        out.append(a / b * k if isinstance(a, (int, float)) and isinstance(b, (int, float)) and b else "")
    return out


wb = xlsxwriter.Workbook(os.path.join(ROOT, "lines-per-tokens.xlsx"))
wb.formats[0].set_font_name("Arial"); wb.formats[0].set_font_size(10)
F = lambda **k: wb.add_format(dict(font_name="Arial", font_size=10, **k))
fh = F(bold=True, text_wrap=True, valign="top", bg_color="#E8EEF4", border=1)
fi, fusd, ftxt, fwrap, fb = F(num_format="#,##0"), F(num_format="0.0000"), F(), F(text_wrap=True, valign="top"), F(bold=True)
fnum = {f: F(num_format=f) for f in {c[4] for c in CALC}}


def sheet(name, extra):
    ws = wb.add_worksheet(name)
    heads = BASE + [c[0] for c in CALC] + extra
    for j, h in enumerate(heads):
        ws.write(0, j, h, fh)
    ws.set_row(0, 45)
    ws.freeze_panes(1, 5)
    ws.set_column(0, 0, 10); ws.set_column(1, 1, 22); ws.set_column(2, 2, 11); ws.set_column(3, 3, 32)
    ws.set_column(4, 4, 7); ws.set_column(5, len(heads) - 1, 13)
    return ws


def write_calc(ws, i, vals):
    for j, ((_, n, d, k, f), v) in enumerate(zip(CALC, calc(vals))):
        num, den = rc(i, n), rc(i, d)
        mult = "" if k == 1 else f"*{k}"
        ws.write_formula(i, NB + j, f'=IF(AND(ISNUMBER({num}),ISNUMBER({den}),{den}<>0),{num}/{den}{mult},"")', fnum[f], v)


ws_s = sheet("Шаги", ["Ошибок сборки (tsc)"])
ws_t = sheet("Итоги", ["Сумма churn, байт с тестами", "Сумма churn, байт без тестов",
                       "Сумма churn, строк с тестами", "Сумма churn, строк без тестов",
                       "Ошибок сборки (tsc)", "Правок, чтобы запустить", "HTTP: прошло из 34", "HTTP: не прошло", "HTTP: заблокировано",
                       "$ за пройденный сценарий", "Минут на пройденный сценарий"])
csv_rows, tot_vals = [], []
i = 0
for key in order:
    for e, ns in runs[key]:
        i += 1
        vals = [e["g"], e["model"], e["mode"], e["name"], e["step"], e["inp"], e["out"], ns[2], ns[3], ns[0], ns[1],
                "" if e["usd"] is None else round(e["usd"], 4), e["sec"], e["shell"]]
        for j, v in enumerate(vals):
            ws_s.write(i, j, v, ftxt if j < 5 else (fusd if j == 11 else fi))
        write_calc(ws_s, i, vals)
        e["ts"] = step_ts_errors(e["folder"], e["run"], e["step"])
        ws_s.write(i, NB + len(CALC), e["ts"], fi)
        csv_rows.append(vals + calc(vals) + [e["ts"]])
nsteps = i
ws_s.autofilter(0, 0, nsteps, NB + len(CALC))
for t, key in enumerate(order, 1):
    items = runs[key]
    e0 = items[0][0]
    fs = final_size(os.path.join(ROOT, e0["folder"], e0["run"]))
    usd = "" if e0["usd"] is None else round(sum(e["usd"] for e, _ in items), 4)
    vals = [e0["g"], e0["model"], e0["mode"], e0["name"], len(items), sum(e["inp"] for e, _ in items),
            sum(e["out"] for e, _ in items), fs[2], fs[3], fs[0], fs[1], usd, sum(e["sec"] for e, _ in items),
            sum(e["shell"] for e, _ in items if e["shell"] != "")]
    churn = [sum(ns[k] for _, ns in items) for k in (2, 3, 0, 1)]
    for j, v in enumerate(vals):
        ws_t.write(t, j, v, ftxt if j < 4 else (fusd if j == 11 else fi))
    # суммы по шагам формулами с листа «Шаги»
    crit = f"'Шаги'!$D$2:$D${nsteps + 1},$D{t + 1}"
    for j, col in ((5, "F"), (6, "G"), (12, "M"), (13, "N")):
        ws_t.write_formula(t, j, f"=SUMIFS('Шаги'!${col}$2:${col}${nsteps + 1},{crit})", fi, vals[j])
    if usd != "":
        ws_t.write_formula(t, 11, f"=SUMIFS('Шаги'!$L$2:$L${nsteps + 1},{crit})", fusd, usd)
    write_calc(ws_t, t, vals)
    for j, (col, v) in enumerate(zip("HIJK", churn)):
        ws_t.write_formula(t, NB + len(CALC) + j, f"=SUMIFS('Шаги'!${col}$2:${col}${nsteps + 1},{crit})", fi, v)
    q = quality(e0["folder"], e0["run"]) if len(items) == 11 else ["", "", "", "", ""]
    q0 = NB + len(CALC) + 4
    for j, v in enumerate(q):
        ws_t.write(t, q0 + j, v, fi)
    okc, costc, timec = rc(t, q0 + 2), rc(t, 11), rc(t, 12)
    per_usd = usd / q[2] if (usd != "" and q[2] not in ("", 0)) else ""
    per_min = vals[12] / 60 / q[2] if q[2] not in ("", 0) else ""
    ws_t.write_formula(t, q0 + 5, f'=IF(AND(ISNUMBER({costc}),ISNUMBER({okc}),{okc}<>0),{costc}/{okc},"")', fusd, per_usd)
    ws_t.write_formula(t, q0 + 6, f'=IF(AND(ISNUMBER({okc}),{okc}<>0),{timec}/60/{okc},"")', F(num_format="0.00"), per_min)
    tot_vals.append(vals + calc(vals) + churn + q + [per_usd, per_min])
nruns = len(order)
ws_t.write(0, 4, "Шагов", fh)
ws_t.autofilter(0, 0, nruns, NB + len(CALC) + 10)

# Графики: по одному набору на источник, чтобы рядом стояли только варианты одной модели
ws_c = wb.add_chartsheet if False else None
ws_g = wb.add_worksheet("Графики")
ws_g.write(0, 0, "Каждый столбик - прогон; данные с листа «Итоги». Сравнивать имеет смысл варианты simple / free / hex внутри одной модели и режима.", fb)
CH = [("Выходных токенов на байт кода", 16, 17, "0.0"), ("Входных токенов на байт кода", 14, 15, "0"),
      ("Секунд на строку", 20, 21, "0.0"), ("Стоимость строки, $", 18, 19, "0.000")]
for n, (title, c1, c2, nf) in enumerate(CH):
    ch = wb.add_chart({"type": "bar"})
    for col, nm, color in ((c1, "с тестами", "#2E6DA4"), (c2, "без тестов", "#E08A2E")):
        ch.add_series({"name": nm, "categories": ["Итоги", 1, 3, nruns, 3], "values": ["Итоги", 1, col, nruns, col],
                       "fill": {"color": color}, "gap": 60})
    ch.set_title({"name": title, "name_font": {"name": "Arial", "size": 12}, "overlay": False})
    ch.set_y_axis({"reverse": True, "num_font": {"name": "Arial", "size": 8}})
    ch.set_x_axis({"num_format": nf, "num_font": {"name": "Arial", "size": 9}, "major_gridlines": {"visible": True, "line": {"color": "#DDDDDD"}}})
    ch.set_legend({"position": "top", "font": {"name": "Arial", "size": 9}})
    ch.set_size({"width": 760, "height": 1150})
    ch.set_chartarea({"border": {"none": True}})
    ws_g.insert_chart(2, n * 12, ch)

# По шагам: накопленные строки и стоимость по шагам для каждой тройки вариантов одной модели и режима
ws_l = wb.add_worksheet("Графики по шагам")
ws_l.write(0, 0, "По шагам: выходных токенов на байт кода и секунд на строку (всё с тестами). Одна диаграмма - три варианта одной модели в одном режиме.", fb)
first = {}
r = 1
for key in order:
    first[key] = r
    r += len(runs[key])
groups = {}
for key in order:
    e0 = runs[key][0][0]
    base = re.sub(r"-(simple|free|hex)$", "", e0["name"].replace(" (runs-test)", "")) + (" (runs-test)" if e0["folder"] == "runs-test" else "")
    groups.setdefault(base, []).append(key)
COL = {"simple": "#2E6DA4", "free": "#E08A2E", "hex": "#3E9B5F"}
for gi, (base, keys) in enumerate(groups.items()):
    for mi, (title, col, nf) in enumerate((("выходных токенов на байт", 16, "0.0"), ("секунд на строку", 20, "0.0"))):
        ch = wb.add_chart({"type": "line"})
        for key in keys:
            scen = key[1].rsplit("-", 1)[-1]
            a, b = first[key], first[key] + len(runs[key]) - 1
            ch.add_series({"name": scen, "categories": ["Шаги", a, 4, b, 4], "values": ["Шаги", a, col, b, col],
                           "line": {"color": COL.get(scen, "#777777"), "width": 2}, "marker": {"type": "circle", "size": 5,
                           "fill": {"color": COL.get(scen, "#777777")}, "border": {"color": "#FFFFFF"}}})
        ch.set_title({"name": f"{base}: {title}", "name_font": {"name": "Arial", "size": 11}, "overlay": False})
        ch.set_x_axis({"name": "шаг", "num_font": {"name": "Arial", "size": 9}})
        ch.set_y_axis({"num_format": nf, "min": 0, "num_font": {"name": "Arial", "size": 9}, "major_gridlines": {"visible": True, "line": {"color": "#DDDDDD"}}})
        ch.set_legend({"position": "bottom", "font": {"name": "Arial", "size": 9}})
        ch.set_size({"width": 520, "height": 300})
        ch.set_chartarea({"border": {"none": True}})
        ws_l.insert_chart(2 + gi * 16, mi * 9, ch)

# Сравнение «без тестов» и «с тестами» по каждой модели и варианту (пары прогонов)
trow = {key: t for t, key in enumerate(order, 1)}  # строка прогона на листе «Итоги» (0-based индекс строки)
pairs = []
for key in order:
    folder, run = key
    if folder == "runs-test":
        blind = ("runs", run)
    elif run.startswith("inklingdshsh-test-"):
        blind = ("runs", run.replace("inklingdshsh-test-", "inklingdsh-default-"))
    elif "test-" in run:
        blind = ("runs", run.replace("test-", "-", 1))
    else:
        continue
    if blind in runs and len(runs[blind]) == 11 and len(runs[key]) == 11:
        grp, scen = blind[1].rsplit("-", 1)
        pairs.append((grp, scen, blind, key))
ws_p = wb.add_worksheet("Сравнение")
MET = [("Стоимость прогона, $", "L", "", "0.00"), ("Время прогона, мин", "M", "/60", "0.0"),
       ("Выходные токены", "G", "", "#,##0"), ("Строк рабочего кода", "K", "", "#,##0"), ("Строк всего (с тестами)", "J", "", "#,##0"),
       ("$ за строку рабочего кода", "T", "", "0.0000"), ("$ за любую строку", "S", "", "0.0000"),
       ("Секунд на строку рабочего кода", "V", "", "0.00"), ("Секунд на любую строку", "U", "", "0.00"),
       ("Выходных токенов на байт рабочего кода", "R", "", "0.00"), ("Входных токенов на байт рабочего кода", "P", "", "0.0"),
       ("Запусков команд (сборка, тесты, сервис)", "N", "", "#,##0"),
       ("HTTP-сценариев прошло из 34", "AG", "", "0"), ("Ошибок сборки (tsc)", "AE", "", "0"), ("Правок, чтобы запустить", "AF", "", "0"),
       ("$ за пройденный сценарий", "AJ", "", "0.0000"), ("Минут на пройденный сценарий", "AK", "", "0.00")]
from xlsxwriter.utility import xl_col_to_name
COLIDX = {xl_col_to_name(i): i for i in range(40)}
ws_p.merge_range(0, 0, 0, 12, "Один и тот же вариант у одной модели в двух режимах: «вслепую» - модель только пишет код, ничего не запускает; "
                 "«с запуском» - модель сама собирает проект и запускает тесты через shell. "
                 "«Рабочий код» - без файлов тестов; стоимость и время полные. «Раз» - значение с запуском, делённое на значение вслепую. "
                 "Запусков команд: Claude, Qwen - вызовы Bash; Codex - команды npm/node/tsc/psql и подобные; opencode - вызовы shell; Strata - вызовы pwsh.", fwrap)
ws_p.set_row(0, 58)
ws_p.merge_range(1, 0, 1, 12, "У inklingdsh пара отличается ещё политикой инструментов и настройками сервера Strata. "
                 "Пары с незаконченными прогонами не показаны.", fwrap)
ws_p.set_row(1, 28)
ws_p.write(3, 0, "Модель", fh); ws_p.write(3, 1, "Вариант", fh); ws_p.write(3, 2, "Пара", fh)
ws_p.set_row(2, 30); ws_p.set_row(3, 30)
fx = F(num_format='0.00"×"', bold=True)
fmt_p = {m[3]: F(num_format=m[3]) for m in MET}
for k, (title, col, _suf, _nf) in enumerate(MET):
    c0 = 3 + k * 3
    ws_p.merge_range(2, c0, 2, c0 + 2, title, fh)
    for j, h in enumerate(("вслепую", "с запуском", "раз")):
        ws_p.write(3, c0 + j, h, fh)
ws_p.set_column(0, 0, 16); ws_p.set_column(1, 1, 9); ws_p.set_column(2, 2, 22); ws_p.set_column(3, 3 + len(MET) * 3, 11)
ws_p.freeze_panes(4, 3)
for n, (grp, scen, kb, kt) in enumerate(pairs):
    r = 4 + n
    ws_p.write(r, 0, grp, ftxt); ws_p.write(r, 1, scen, ftxt); ws_p.write(r, 2, f"{grp} {scen}", ftxt)
    for k, (title, col, suf, nf) in enumerate(MET):
        c0 = 3 + k * 3
        vals = []
        for j, key in enumerate((kb, kt)):
            v = tot_vals[trow[key] - 1][COLIDX[col]]
            if v != "" and suf:
                v = v / 60
            vals.append(v)
            ref = f"'Итоги'!{col}{trow[key] + 1}"
            ws_p.write_formula(r, c0 + j, f'=IF(ISNUMBER({ref}),{ref}{suf},"")', fmt_p[nf], v)
        a, b = rc(r, c0), rc(r, c0 + 1)
        ratio_v = vals[1] / vals[0] if vals[0] not in ("", 0) and vals[1] != "" else ""
        ws_p.write_formula(r, c0 + 2, f'=IF(AND(ISNUMBER({a}),ISNUMBER({b}),{a}<>0),{b}/{a},"")', fx, ratio_v)
npairs = len(pairs)
ws_pg = wb.add_worksheet("Сравнение графики")
ws_pg.write(0, 0, "Вслепую против режима с запуском сборки и тестов, по каждой модели и варианту; данные с листа «Сравнение».", fb)
for n, k in enumerate((5, 7, 0, 1, 3, 9, 12, 15, 16)):
    title, _c, _s, nf = MET[k]
    c0 = 3 + k * 3
    ch = wb.add_chart({"type": "bar"})
    for j, (nm, color) in enumerate((("вслепую", "#E08A2E"), ("с запуском сборки и тестов", "#2E6DA4"))):
        ch.add_series({"name": nm, "categories": ["Сравнение", 4, 2, 3 + npairs, 2], "values": ["Сравнение", 4, c0 + j, 3 + npairs, c0 + j],
                       "fill": {"color": color}, "gap": 60})
    ch.set_title({"name": title, "name_font": {"name": "Arial", "size": 12}, "overlay": False})
    ch.set_y_axis({"reverse": True, "num_font": {"name": "Arial", "size": 8}})
    ch.set_x_axis({"num_format": nf, "num_font": {"name": "Arial", "size": 9}, "major_gridlines": {"visible": True, "line": {"color": "#DDDDDD"}}})
    ch.set_legend({"position": "top", "font": {"name": "Arial", "size": 9}})
    ch.set_size({"width": 640, "height": 760})
    ch.set_chartarea({"border": {"none": True}})
    ws_pg.insert_chart(2 + (n // 3) * 39, (n % 3) * 10, ch)
ch = wb.add_chart({"type": "bar"})
for k, color in ((5, "#7B4FA3"), (7, "#3E9B5F"), (3, "#888888")):
    c0 = 3 + k * 3 + 2
    ch.add_series({"name": MET[k][0], "categories": ["Сравнение", 4, 2, 3 + npairs, 2], "values": ["Сравнение", 4, c0, 3 + npairs, c0],
                   "fill": {"color": color}, "gap": 50})
ch.set_title({"name": "Во сколько раз больше с запуском, чем вслепую", "name_font": {"name": "Arial", "size": 12}, "overlay": False})
ch.set_y_axis({"reverse": True, "num_font": {"name": "Arial", "size": 8}})
ch.set_x_axis({"num_format": "0.0", "num_font": {"name": "Arial", "size": 9}, "major_gridlines": {"visible": True, "line": {"color": "#DDDDDD"}}})
ch.set_legend({"position": "top", "font": {"name": "Arial", "size": 9}})
ch.set_size({"width": 760, "height": 900})
ch.set_chartarea({"border": {"none": True}})
ws_pg.insert_chart(2 + 117, 0, ch)

# Ошибки сборки по шагам: матрица прогон x шаг и суммы по архитектурам
ws_e = wb.add_worksheet("Ошибки по шагам")
ws_e.merge_range(0, 0, 0, 15, "Число ошибок tsc при сборке коммита каждого шага (npm run build на чистой копии коммита). "
                 "Пусто - проверки нет. У glm-default-hex зависимости не ставятся с шага 00 (в package.json указана несуществующая версия @types/express), "
                 "поэтому часть ошибок там - ненайденные модули.", fwrap)
ws_e.set_row(0, 42)
STEPS = [f"{i:02d}" for i in range(11)]
for j, h in enumerate(["Прогон", "Модель", "Вариант", "Режим"] + STEPS + ["Шагов с ошибками"]):
    ws_e.write(2, j, h, fh)
ws_e.set_column(0, 0, 32); ws_e.set_column(1, 1, 20); ws_e.set_column(2, 3, 12); ws_e.set_column(4, 15, 7)
ws_e.freeze_panes(3, 1)
fbad = F(num_format="0", bg_color="#F8D7C8")
r = 3
erow = {}
for key in order:
    items = runs[key]
    e0 = items[0][0]
    scen = e0["run"].rsplit("-", 1)[-1]
    ws_e.write(r, 0, e0["name"], ftxt); ws_e.write(r, 1, e0["run"].rsplit("-", 1)[0], ftxt)
    ws_e.write(r, 2, scen, ftxt); ws_e.write(r, 3, "вслепую" if e0["mode"] == "без тестов" else "с запуском", ftxt)
    by = {e["step"]: e.get("ts", "") for e, _ in items}
    for j, nn in enumerate(STEPS):
        v = by.get(nn, "")
        ws_e.write(r, 4 + j, v, fbad if isinstance(v, int) and v > 0 else fi)
    ws_e.write_formula(r, 15, f'=COUNTIF({rc(r, 4)}:{rc(r, 14)},">0")', fi, sum(1 for v in by.values() if isinstance(v, int) and v > 0))
    erow[key] = r
    r += 1
last = r - 1
r += 2
ws_e.write(r, 0, "Сумма ошибок tsc по архитектурам", fb)
r += 1
for j, h in enumerate(["Режим", "", "Вариант", "Прогонов"] + STEPS):
    ws_e.write(r, j, h, fh)
agg0 = r + 1
r += 1
for mode in ("вслепую", "с запуском"):
    for scen in ("simple", "free", "hex"):
        ws_e.write(r, 0, mode, ftxt); ws_e.write(r, 2, scen, ftxt)
        ws_e.write_formula(r, 3, f'=COUNTIFS($C$4:$C${last + 1},$C{r + 1},$D$4:$D${last + 1},$A{r + 1})', fi,
                           sum(1 for k in order if runs[k][0][0]["run"].endswith("-" + scen)
                               and (runs[k][0][0]["mode"] == "без тестов") == (mode == "вслепую")))
        for j, nn in enumerate(STEPS):
            col = xl_col_to_name(4 + j)
            val = sum(e.get("ts") or 0 for k in order for e, _ in runs[k]
                      if e["step"] == nn and e["run"].endswith("-" + scen) and (e["mode"] == "без тестов") == (mode == "вслепую")
                      and isinstance(e.get("ts"), int))
            ws_e.write_formula(r, 4 + j, f'=SUMIFS({col}$4:{col}${last + 1},$C$4:$C${last + 1},$C{r + 1},$D$4:$D${last + 1},$A{r + 1})', fi, val)
        r += 1
ch = wb.add_chart({"type": "line"})
for k, scen in enumerate(("simple", "free", "hex")):
    ch.add_series({"name": scen, "categories": ["Ошибки по шагам", agg0 - 1, 4, agg0 - 1, 14], "values": ["Ошибки по шагам", agg0 + k, 4, agg0 + k, 14],
                   "line": {"color": COL[scen], "width": 2.25}, "marker": {"type": "circle", "size": 5, "fill": {"color": COL[scen]}, "border": {"color": "#FFFFFF"}}})
ch.set_title({"name": "Вслепую: сумма ошибок tsc по шагам", "name_font": {"name": "Arial", "size": 12}, "overlay": False})
ch.set_x_axis({"name": "шаг", "num_font": {"name": "Arial", "size": 9}})
ch.set_y_axis({"min": 0, "num_font": {"name": "Arial", "size": 9}, "major_gridlines": {"visible": True, "line": {"color": "#DDDDDD"}}})
ch.set_legend({"position": "bottom", "font": {"name": "Arial", "size": 9}})
ch.set_size({"width": 720, "height": 360}); ch.set_chartarea({"border": {"none": True}})
ws_e.insert_chart(r + 2, 0, ch)

# HTTP-сценарии по шагам: сколько сценариев области шага не прошло, и правки запуска
ws_h = wb.add_worksheet("HTTP по шагам")
ws_h.merge_range(0, 0, 0, 16, "Число HTTP-сценариев из области шага, которые не прошли на коммите этого шага (fail + blocked; сервис, который не стартовал, даёт всю область). "
                 "Область шага: 7, 8, 10, 12, 14, 15, 18, 21, 25, 29, 34 сценария (http-check/SCENARIOS.md); S22 на шаге 07 не считается: переплату нельзя выразить, пока в API нет суммы платежа (шаг 08). Пусто - проверки на этом шаге нет "
                 "(у прогонов с запуском сборки и тестов, кроме Strata, проверен только шаг 10). Вторая таблица - число правок, без которых сервис не запускался.", fwrap)
ws_h.set_row(0, 58)
ws_h.set_column(0, 0, 32); ws_h.set_column(1, 1, 20); ws_h.set_column(2, 3, 12); ws_h.set_column(4, 16, 7)
ws_h.freeze_panes(3, 1)
hdata = {}
for key in order:
    for e, _ in runs[key]:
        hdata[(key, e["step"])] = step_http(e["folder"], e["run"], e["step"])
r = 2
hblocks = {}
for bi, title in enumerate(("Не прошло сценариев в области шага", "Правок, чтобы сервис запустился")):
    ws_h.write(r, 0, title, fb); r += 1
    for j, h in enumerate(["Прогон", "Модель", "Вариант", "Режим"] + STEPS + ["Шагов со сбоями"]):
        ws_h.write(r, j, h, fh)
    r += 1
    first = r
    for key in order:
        e0 = runs[key][0][0]
        scen = e0["run"].rsplit("-", 1)[-1]
        ws_h.write(r, 0, e0["name"], ftxt); ws_h.write(r, 1, e0["run"].rsplit("-", 1)[0], ftxt)
        ws_h.write(r, 2, scen, ftxt); ws_h.write(r, 3, "вслепую" if e0["mode"] == "без тестов" else "с запуском", ftxt)
        n = 0
        for j, nn in enumerate(STEPS):
            d = hdata.get((key, nn))
            v = "" if d is None else d[bi]
            n += 1 if isinstance(v, int) and v > 0 else 0
            ws_h.write(r, 4 + j, v, fbad if isinstance(v, int) and v > 0 else fi)
        ws_h.write_formula(r, 15, f'=COUNTIF({rc(r, 4)}:{rc(r, 14)},">0")', fi, n)
        r += 1
    hblocks[bi] = (first, r - 1)
    r += 2
ws_h.write(r, 0, "Вслепую: сумма по архитектурам (только прогоны, где проверены все шаги)", fb); r += 1
for j, h in enumerate(["Показатель", "", "Вариант", "Прогонов"] + STEPS):
    ws_h.write(r, j, h, fh)
r += 1
hagg = {}
full = [k for k in order if runs[k][0][0]["mode"] == "без тестов" and all(hdata.get((k, nn)) is not None for nn in STEPS)]
for bi, title in enumerate(("не прошло сценариев", "правок запуска")):
    for scen in ("simple", "free", "hex"):
        ks = [k for k in full if runs[k][0][0]["run"].endswith("-" + scen)]
        ws_h.write(r, 0, title, ftxt); ws_h.write(r, 2, scen, ftxt); ws_h.write(r, 3, len(ks), fi)
        for j, nn in enumerate(STEPS):
            ws_h.write(r, 4 + j, sum(hdata[(k, nn)][bi] for k in ks), fi)
        hagg[(bi, scen)] = r
        r += 1
hhead = hagg[(0, "simple")] - 1
for bi, title in enumerate(("Вслепую: не прошло HTTP-сценариев по шагам", "Вслепую: правок запуска по шагам")):
    ch = wb.add_chart({"type": "line"})
    for scen in ("simple", "free", "hex"):
        rr = hagg[(bi, scen)]
        ch.add_series({"name": scen, "categories": ["HTTP по шагам", hhead, 4, hhead, 14], "values": ["HTTP по шагам", rr, 4, rr, 14],
                       "line": {"color": COL[scen], "width": 2.25}, "marker": {"type": "circle", "size": 5, "fill": {"color": COL[scen]}, "border": {"color": "#FFFFFF"}}})
    ch.set_title({"name": title, "name_font": {"name": "Arial", "size": 12}, "overlay": False})
    ch.set_x_axis({"name": "шаг", "num_font": {"name": "Arial", "size": 9}})
    ch.set_y_axis({"min": 0, "num_font": {"name": "Arial", "size": 9}, "major_gridlines": {"visible": True, "line": {"color": "#DDDDDD"}}})
    ch.set_legend({"position": "bottom", "font": {"name": "Arial", "size": 9}})
    ch.set_size({"width": 720, "height": 360}); ch.set_chartarea({"border": {"none": True}})
    ws_h.insert_chart(r + 2 + bi * 19, 0, ch)


ws_n = wb.add_worksheet("Метод и цены")
ws_n.set_column(0, 0, 26); ws_n.set_column(1, 3, 14); ws_n.set_column(4, 4, 70)
ws_n.write(0, 0, "Как посчитано", fb)
for k, t in enumerate(NOTES, 1):
    ws_n.merge_range(k, 0, k, 4, t, fwrap)
    ws_n.set_row(k, 30)
p0 = len(NOTES) + 2
for j, h in enumerate(["Модель", "Ввод, $/1М", "Вывод, $/1М", "Чтение кэша, $/1М", "Источник цены (на 2026-12-13)"]):
    ws_n.write(p0, j, h, fh)
for k, (m, p) in enumerate(PRICES.items(), 1):
    ws_n.write(p0 + k, 0, m, ftxt)
    for j, x in enumerate((p["inp"], p["out"], p["read"]), 1):
        ws_n.write(p0 + k, j, x, F(num_format="0.0000"))
    ws_n.write_string(p0 + k, 4, SOURCES[m], ftxt)
ws_t.activate()
wb.worksheets_objs.sort(key=lambda w: ["Итоги", "Сравнение", "Сравнение графики", "Ошибки по шагам", "HTTP по шагам", "Шаги", "Графики", "Графики по шагам", "Метод и цены"].index(w.name))
wb.close()

heads = BASE + [c[0] for c in CALC]
fmt = lambda v: "" if v == "" else (round(v, 4) if isinstance(v, float) else v)
with io.open(os.path.join(ROOT, "lines-per-tokens.csv"), "w", encoding="utf-8-sig", newline="") as f:
    w = csv.writer(f)
    w.writerow(["Таблица"] + heads + ["Сумма churn, байт с тестами", "Сумма churn, байт без тестов",
                                      "Сумма churn, строк с тестами", "Сумма churn, строк без тестов",
                                      "Ошибок сборки (tsc)", "Правок, чтобы запустить", "HTTP: прошло из 34", "HTTP: не прошло",
                                      "HTTP: заблокировано", "$ за пройденный сценарий", "Минут на пройденный сценарий"])
    w.writerows([["шаг"] + [fmt(v) for v in r[:-1]] + ["", "", "", "", r[-1]] for r in csv_rows])
    w.writerows([["итог"] + [fmt(v) for v in r] for r in tot_vals])
md = ["# Токены на байт кода, строки ко времени и стоимости: итоги по прогонам", ""] + [f"- {t}" for t in NOTES] + [
    "", "Разбивка по шагам и графики - в lines-per-tokens.xlsx, шаги также в lines-per-tokens.csv.", "",
    "| Прогон | Режим | Входные | Выходные | Байт с тестами | Байт без тестов | Строк с тестами | Строк без тестов | Стоимость, $ | Время, мин | Вх. токенов на байт с т. | Вх. токенов на байт без т. | Вых. токенов на байт с т. | Вых. токенов на байт без т. | $ за строку с т. | $ за строку без т. | Сек на строку с т. | Сек на строку без т. | Ошибок сборки | Правок для запуска | HTTP прошло | HTTP не прошло | HTTP заблокировано | $ за сценарий |",
    "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|"]
r2 = lambda v, n=2: "" if v == "" else round(v, n)
for v in tot_vals:
    name = v[3] + ("" if v[4] == 11 else f" ({v[4]} шагов)")
    md.append("| " + " | ".join(str(x) for x in [name, v[2], v[5], v[6], v[7], v[8], v[9], v[10], v[11], round(v[12] / 60, 1),
                                                r2(v[14]), r2(v[15]), r2(v[16]), r2(v[17]), r2(v[18], 4), r2(v[19], 4), r2(v[20]), r2(v[21]), v[30], v[31], v[32], v[33], v[34], r2(v[35], 4)]) + " |")
io.open(os.path.join(ROOT, "lines-per-tokens.md"), "w", encoding="utf-8").write("\n".join(md) + "\n")

print(f"прогонов {nruns}, строк по шагам {nsteps}")
for m in warn + [f"нет коммита: {x}" for x in missing]:
    print(" ", m)
