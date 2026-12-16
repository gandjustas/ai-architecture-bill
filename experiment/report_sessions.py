"""Строит results-sessions.md из results-sessions.csv: сравнение трёх сценариев внутри каждой ячейки модель+уровень."""
import csv, io, os, subprocess, sys

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.dirname(os.path.abspath(__file__))
rows = list(csv.DictReader(io.open(os.path.join(ROOT, "results-sessions.csv"), encoding="utf-8-sig")))
NUM = ("calls", "input_total", "output", "files", "added", "deleted", "tool_calls")
for r in rows:
    for k in NUM:
        r[k] = int(r[k])
SC = ["simple", "free", "hex"]
NAMES = {"simple": "простой", "free": "на выбор", "hex": "гексагон"}
STEPS = {"01": "PayPal", "02": "отмена с возвратом", "03": "валюты", "04": "роли", "05": "мин. сумма",
         "06": "отмена до сборки", "07": "скидка", "08": "оплата частями", "09": "регионы", "10": "частичный возврат"}


def final_size(run):
    wd = os.path.join(ROOT, "runs", run)
    files = subprocess.run(["git", "-C", wd, "ls-files"], capture_output=True, text=True, encoding="utf-8").stdout.split("\n")
    n = lines = 0
    for f in files:
        if not f or "package-lock" in f:
            continue
        try:
            lines += sum(1 for _ in io.open(os.path.join(wd, f), encoding="utf-8", errors="replace"))
            n += 1
        except OSError:
            pass
    return n, lines


def sel(cell, sc, steps):
    return [r for r in rows if r["model"] + "-" + r["effort"] == cell and r["scenario"] == sc and r["step"] in steps]


def s(rs, k):
    return sum(r[k] for r in rs)


def fmt(n):
    return f"{n:,}".replace(",", " ")


ADD = ["01", "02", "03", "04", "05"]
MOD = ["06", "07", "08", "09", "10"]
md = ["# Три сценария, десять изменений: результаты по сессиям приложения", "",
      "Сравниваются три сценария внутри одной пары «модель + уровень размышлений». Между моделями сравнения нет.", "",
      "- **output** - токены, которые модель сгенерировала за шаг (вместе с размышлениями). Основная мера цены.",
      "- **обращений** - число запросов к модели за шаг (каждое чтение или правка файла даёт новое обращение).",
      "- **input** - сумма входных токенов по всем обращениям, почти всё читается из кэша. В каждом обращении около 100 тыс. токенов занимает служебный контекст приложения (инструменты, плагины), одинаковый для всех сценариев, поэтому input растёт в основном вместе с числом обращений.",
      "- **файлов, +строк, −строк** - из git по коммиту шага.", ""]
for cell in ["opus-medium", "opus-high", "sonnet-medium", "sonnet-high"]:
    md += [f"## {cell}", "", "| | " + " | ".join(NAMES[x] for x in SC) + " | на выбор / простой | гексагон / простой |", "|---|---:|---:|---:|---:|---:|"]

    def line(title, vals, ratio=True):
        a, b, c = vals
        rr = [f"{b / a:.1f}×" if a else "", f"{c / a:.1f}×" if a else ""] if ratio else ["", ""]
        md.append(f"| {title} | {fmt(a)} | {fmt(b)} | {fmt(c)} | {rr[0]} | {rr[1]} |")

    for title, steps in (("Старт", ["00"]), ("5 добавлений (01-05)", ADD), ("5 переделок (06-10)", MOD), ("Всего", ["00"] + ADD + MOD)):
        line(f"**{title}**: output", [s(sel(cell, x, steps), "output") for x in SC])
        line("обращений к модели", [s(sel(cell, x, steps), "calls") for x in SC])
        line("input", [s(sel(cell, x, steps), "input_total") for x in SC])
        if steps == ["00"]:
            line("файлов создано", [s(sel(cell, x, steps), "files") for x in SC])
            line("строк создано", [s(sel(cell, x, steps), "added") for x in SC])
        elif len(steps) == 5:
            line("файлов затронуто (сумма по шагам)", [s(sel(cell, x, steps), "files") for x in SC])
            line("строк добавлено", [s(sel(cell, x, steps), "added") for x in SC])
            line("строк удалено", [s(sel(cell, x, steps), "deleted") for x in SC])
    fs = [final_size(f"{cell}-{x}") for x in SC]
    line("**Итоговый код**: файлов", [f[0] for f in fs])
    line("строк", [f[1] for f in fs])
    md += ["", "По шагам: output / обращений / файлов / +строк", "", "| Шаг | " + " | ".join(NAMES[x] for x in SC) + " |", "|---|---:|---:|---:|"]
    for nn in ["00"] + ADD + MOD:
        cells = []
        for x in SC:
            r = sel(cell, x, [nn])[0]
            cells.append(f"{fmt(r['output'])} / {r['calls']} / {r['files']} / {r['added']}")
        md.append(f"| {nn} {STEPS.get(nn, 'старт')} | " + " | ".join(cells) + " |")
    md.append("")
io.open(os.path.join(ROOT, "results-sessions.md"), "w", encoding="utf-8", newline="\n").write("\n".join(md))
print("\n".join(md))
