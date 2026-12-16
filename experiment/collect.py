"""Собирает results/<run>/NN.json и NN.numstat в results.csv и results.md.
usage: python collect.py  (из папки experiment)
"""
import csv, glob, io, json, os, sys

ROOT = os.path.dirname(os.path.abspath(__file__))
SKIP = ("package-lock.json", "node_modules/")
rows = []
for run_dir in sorted(glob.glob(os.path.join(ROOT, "results", "*-*-*"))):
    run = os.path.basename(run_dir)
    model, effort, scen = run.split("-", 2)
    for jf in sorted(glob.glob(os.path.join(run_dir, "[0-9][0-9].json"))):
        step = os.path.basename(jf)[:2]
        try:
            d = json.load(io.open(jf, encoding="utf-8"))
        except Exception:
            rows.append(dict(run=run, model=model, effort=effort, scenario=scen, step=step, error="bad json"))
            continue
        u = d.get("usage") or {}
        files = added = deleted = 0
        ns = jf.replace(".json", ".numstat")
        if os.path.exists(ns):
            for line in io.open(ns, encoding="utf-8", errors="replace"):
                p = line.rstrip("\n").split("\t")
                if len(p) != 3 or any(s in p[2] for s in SKIP):
                    continue
                files += 1
                added += int(p[0]) if p[0].isdigit() else 0
                deleted += int(p[1]) if p[1].isdigit() else 0
        inp = u.get("input_tokens", 0) + u.get("cache_creation_input_tokens", 0) + u.get("cache_read_input_tokens", 0)
        rows.append(dict(
            run=run, model=model, effort=effort, scenario=scen, step=step,
            error="yes" if d.get("is_error") else "",
            turns=d.get("num_turns"), seconds=round((d.get("duration_ms") or 0) / 1000),
            input_total=inp, input_uncached=u.get("input_tokens", 0),
            cache_write=u.get("cache_creation_input_tokens", 0), cache_read=u.get("cache_read_input_tokens", 0),
            output=u.get("output_tokens", 0), cost_usd=round(d.get("total_cost_usd") or 0, 4),
            files=files, added=added, deleted=deleted,
        ))

cols = ["run", "model", "effort", "scenario", "step", "error", "turns", "seconds", "input_total", "input_uncached",
        "cache_write", "cache_read", "output", "cost_usd", "files", "added", "deleted"]
with io.open(os.path.join(ROOT, "results.csv"), "w", encoding="utf-8-sig", newline="") as f:
    w = csv.DictWriter(f, fieldnames=cols)
    w.writeheader()
    w.writerows(rows)


def agg(rs, key):
    return sum((r.get(key) or 0) for r in rs)


md = ["# Результаты прогонов", "",
      "input = все токены на входе по всем обращениям к модели за шаг (включая чтение из кэша). "
      "Файлы и строки взяты из git по коммиту шага.", ""]
runs = sorted({r["run"] for r in rows})
md += ["## Сводка по прогонам", "",
       "| Прогон | Шагов | Старт: файлов / строк | Старт: input / output / $ | 10 изменений: файлов / +строк / −строк | 10 изменений: input / output / $ | Итого $ |",
       "|---|---:|---:|---:|---:|---:|---:|"]
for run in runs:
    rs = [r for r in rows if r["run"] == run and "turns" in r]
    s0 = [r for r in rs if r["step"] == "00"]
    ch = [r for r in rs if r["step"] != "00"]
    md.append(f"| {run} | {len(rs)} | {agg(s0,'files')} / {agg(s0,'added')} | {agg(s0,'input_total'):,} / {agg(s0,'output'):,} / {agg(s0,'cost_usd'):.2f} | "
              f"{agg(ch,'files')} / {agg(ch,'added')} / {agg(ch,'deleted')} | {agg(ch,'input_total'):,} / {agg(ch,'output'):,} / {agg(ch,'cost_usd'):.2f} | {agg(rs,'cost_usd'):.2f} |")
md += ["", "## По шагам", ""]
for run in runs:
    md += [f"### {run}", "", "| Шаг | Обращений | Сек | input | output | $ | Файлов | +строк | −строк |", "|---|---:|---:|---:|---:|---:|---:|---:|---:|"]
    for r in [r for r in rows if r["run"] == run]:
        if "turns" not in r:
            md.append(f"| {r['step']} | ошибка | | | | | | | |")
            continue
        md.append(f"| {r['step']}{' ⚠' if r['error'] else ''} | {r['turns']} | {r['seconds']} | {r['input_total']:,} | {r['output']:,} | {r['cost_usd']:.2f} | {r['files']} | {r['added']} | {r['deleted']} |")
    md.append("")
io.open(os.path.join(ROOT, "results.md"), "w", encoding="utf-8").write("\n".join(md).replace(",", " ") if False else "\n".join(md))
sys.stdout.reconfigure(encoding="utf-8")
print("\n".join(md[: 8 + len(runs)]))
