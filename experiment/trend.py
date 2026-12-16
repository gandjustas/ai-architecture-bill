"""Динамика цены изменения по шагам и экстраполяция точки пересечения.
usage: python trend.py   (читает results-sessions.csv, пишет trend.json)
Цена шага = output-токены. Сравнение внутри пары модель+уровень.
"""
import csv, io, json, math, os, random, sys

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.dirname(os.path.abspath(__file__))
rows = list(csv.DictReader(io.open(os.path.join(ROOT, "results-sessions.csv"), encoding="utf-8-sig")))
CELLS = ["opus-medium", "opus-high", "sonnet-medium", "sonnet-high"]
STEPS = [f"{i:02d}" for i in range(1, 11)]
out = {c: {} for c in CELLS}
for r in rows:
    out[r["model"] + "-" + r["effort"]].setdefault(r["scenario"], {})[r["step"]] = int(r["output"])


def linfit(xs, ys):
    n = len(xs)
    mx, my = sum(xs) / n, sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    b = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    a = my - b * mx
    ss_res = sum((y - a - b * x) ** 2 for x, y in zip(xs, ys))
    ss_tot = sum((y - my) ** 2 for y in ys)
    return a, b, (1 - ss_res / ss_tot if ss_tot else 0.0)


def cross_ratio(xs, lr):
    """шаг, где log(ratio)=0 по линейному тренду; None если тренд не убывает"""
    a, b, r2 = linfit(xs, lr)
    if b >= 0:
        return None, a, b, r2
    return -a / b, a, b, r2


def boot(xs, lr, n=5000, seed=1):
    rnd = random.Random(seed)
    res = []
    never = 0
    for _ in range(n):
        idx = [rnd.randrange(len(xs)) for _ in xs]
        if len({xs[i] for i in idx}) < 3:
            continue
        a, b, _ = linfit([xs[i] for i in idx], [lr[i] for i in idx])
        if b >= 0:
            never += 1
        else:
            res.append(-a / b)
    res.sort()
    tot = len(res) + never
    q = lambda p: res[min(len(res) - 1, int(p * len(res)))] if res else None
    return dict(never_share=round(never / tot, 3), p10=q(0.10), p50=q(0.50), p90=q(0.90))


def cumulative_breakeven(c, other, a_s, b_s, a_h, b_h, horizon=2000):
    """шаг, на котором накопленная цена гексагона (со стартом) сравняется с накопленной ценой other.
    После шага 10 цена шага идёт по своему лог-линейному тренду."""
    cs = out[c][other]["00"] + sum(out[c][other][s] for s in STEPS)
    ch = out[c]["hex"]["00"] + sum(out[c]["hex"][s] for s in STEPS)
    for k in range(11, horizon + 1):
        cs += math.exp(a_s + b_s * k)
        ch += math.exp(a_h + b_h * k)
        if ch <= cs:
            return k
    return None


xs = list(range(1, 11))
report = {}
for c in CELLS:
    rep = {"steps": {}}
    for sc in ("simple", "free", "hex"):
        ys = [out[c][sc][s] for s in STEPS]
        a, b, r2 = linfit(xs, [math.log(y) for y in ys])
        rep[sc] = dict(per_step=ys, growth_per_step_pct=round((math.exp(b) - 1) * 100, 1), r2=round(r2, 2), a=a, b=b,
                       first3=round(sum(ys[:3]) / 3), last3=round(sum(ys[-3:]) / 3))
    for other in ("simple", "free"):
        lr = [math.log(out[c]["hex"][s] / out[c][other][s]) for s in STEPS]
        x0, a, b, r2 = cross_ratio(xs, lr)
        rep[f"hex_vs_{other}"] = dict(
            ratio=[round(math.exp(v), 2) for v in lr],
            ratio_trend_per_step_pct=round((math.exp(b) - 1) * 100, 1), r2=round(r2, 2),
            crossover_step=None if x0 is None else round(x0, 1),
            bootstrap=boot(xs, lr),
            cumulative_breakeven_step=cumulative_breakeven(c, other, rep[other]["a"], rep[other]["b"], rep["hex"]["a"], rep["hex"]["b"]),
        )
    report[c] = rep

# общий тренд по четырём парам: log(ratio) = a_cell + b * step (общий наклон)
for other in ("simple", "free"):
    X, Y = [], []
    for c in CELLS:
        lr = [math.log(out[c]["hex"][s] / out[c][other][s]) for s in STEPS]
        m = sum(lr) / len(lr)
        X += [x - 5.5 for x in xs]
        Y += [v - m for v in lr]
    b = sum(x * y for x, y in zip(X, Y)) / sum(x * x for x in X)
    resid = [y - b * x for x, y in zip(X, Y)]
    se = math.sqrt(sum(e * e for e in resid) / (len(X) - 5) / sum(x * x for x in X))
    report[f"pooled_hex_vs_{other}"] = dict(slope_pct_per_step=round((math.exp(b) - 1) * 100, 1),
                                           slope_ci95_pct=[round((math.exp(b - 2 * se) - 1) * 100, 1), round((math.exp(b + 2 * se) - 1) * 100, 1)],
                                           t=round(b / se, 2))

json.dump(report, io.open(os.path.join(ROOT, "trend.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
for c in CELLS:
    r = report[c]
    print(f"== {c}")
    for sc in ("simple", "free", "hex"):
        print(f"  {sc:6} рост {r[sc]['growth_per_step_pct']:+5.1f}%/шаг R2={r[sc]['r2']:.2f}  первые 3: {r[sc]['first3']:>6}  последние 3: {r[sc]['last3']:>6}")
    for other in ("simple", "free"):
        h = r[f"hex_vs_{other}"]
        bt = h["bootstrap"]
        f = lambda v: "-" if v is None else f"{v:.0f}"
        print(f"  hex/{other}: {h['ratio']}")
        print(f"     тренд {h['ratio_trend_per_step_pct']:+.1f}%/шаг R2={h['r2']:.2f} пересечение на шаге {h['crossover_step']}; бутстрап p10/p50/p90 = {f(bt['p10'])}/{f(bt['p50'])}/{f(bt['p90'])}, без пересечения {bt['never_share']*100:.0f}%; накопленная окупаемость: шаг {h['cumulative_breakeven_step']}")
print("pooled simple:", report["pooled_hex_vs_simple"])
print("pooled free:", report["pooled_hex_vs_free"])
