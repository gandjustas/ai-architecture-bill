"""Сводит архитектурные оценки (arch/<group>.json) с токенами по шагам и рисует траектории.
Индекс структурности варианта = средняя оценка по 8 осям / 4 (0..1).
Расстояние между двумя вариантами = среднее |разности оценок| по осям / 4 (0..1).
Выход: arch/trajectory.csv, arch/fig-index-<mode>.png, arch/fig-distance-<mode>.png."""
import csv, io, json, os
from collections import defaultdict
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

HERE = os.path.dirname(os.path.abspath(__file__))
EXP = os.path.dirname(HERE)
SC = ["simple", "free", "hex"]
RU = {"simple": "простой", "free": "на выбор агента", "hex": "гексагон"}
COL = {"simple": "#1F8A7A", "free": "#C98A00", "hex": "#E4572E"}
PAIRS = [("hex", "simple"), ("free", "simple"), ("hex", "free")]
PCOL = {("hex", "simple"): "#E4572E", ("free", "simple"): "#C98A00", ("hex", "free"): "#5B6475"}
PRU = {("hex", "simple"): "гексагон и простой", ("free", "simple"): "на выбор и простой", ("hex", "free"): "гексагон и на выбор"}
GROUPS = [  # id, заголовок, csv, префикс прогона, колонка токенов
    ("opus-medium", "Opus, средний", "opus-medium-"),
    ("opus-high", "Opus, высокий", "opus-high-"),
    ("sonnet-medium", "Sonnet, средний", "sonnet-medium-"),
    ("sonnet-high", "Sonnet, высокий", "sonnet-high-"),
    ("glm", "GLM 5.3 Flash", None),
    ("qwen", "Qwen4-Max, средний", None),
    ("astra", "GPT 6.2 Astra, средний", None),
    ("sol", "GPT 6.2 Sol, средний", None),
]
SRC = {
    "blind": {"claude": "results-sessions.csv", "glm": ("oc/results-oc.csv", "glm-default-"), "qwen": ("qw/results-qw.csv", "qwen-medium-"),
              "astra": ("cx/results-cx.csv", "astra-medium-"), "sol": ("cx/results-cx.csv", "sol-medium-")},
    "test": {"claude": "results-sessions-test.csv", "glm": ("oc/results-oc.csv", "glmtest-default-"), "qwen": ("qw/results-qw.csv", "qwentest-medium-"),
             "astra": ("cx/results-cx.csv", "astratest-medium-"), "sol": ("cx/results-cx.csv", "soltest-medium-")},
}


def tokens(path, prefix, col):
    out = defaultdict(lambda: defaultdict(int))
    p = os.path.join(EXP, path)
    if not os.path.exists(p):
        return out
    for r in csv.DictReader(io.open(p, encoding="utf-8-sig")):
        if r["run"].startswith(prefix) and r["run"][len(prefix):] in SC:
            out[r["run"][len(prefix):]][r["step"]] += int(float(r[col]))
    return out


rows = []
data = {}
for mode in ("blind", "test"):
    for gid, title, pref in GROUPS:
        jp = os.path.join(HERE, f"{gid}-{mode}.json")
        if not os.path.exists(jp):
            continue
        j = json.load(io.open(jp, encoding="utf-8"))
        if pref:
            tok = tokens(SRC[mode]["claude"], pref, "output")
        elif gid == "glm":
            tok = tokens(SRC[mode]["glm"][0], SRC[mode]["glm"][1], "out_total")
        else:
            tok = tokens(SRC[mode][gid][0], SRC[mode][gid][1], "output")
        steps = [f"{i:02d}" for i in range(11)]
        cum = {s: 0 for s in SC}
        g = []
        for st in steps:
            sc = {s: j["runs"][s][st]["scores"] for s in SC}
            for s in SC:
                assert len(sc[s]) == 8, (gid, mode, s, st)
                cum[s] += tok[s].get(st, 0)
            idx = {s: sum(sc[s]) / 32 for s in SC}
            dist = {p: sum(abs(a - b) for a, b in zip(sc[p[0]], sc[p[1]])) / 32 for p in PAIRS}
            rec = dict(mode=mode, group=gid, step=st,
                       tok_simple=cum["simple"], tok_free=cum["free"], tok_hex=cum["hex"],
                       idx_simple=round(idx["simple"], 3), idx_free=round(idx["free"], 3), idx_hex=round(idx["hex"], 3),
                       d_hex_simple=round(dist[PAIRS[0]], 3), d_free_simple=round(dist[PAIRS[1]], 3), d_hex_free=round(dist[PAIRS[2]], 3),
                       loc_simple=j["runs"]["simple"][st].get("loc"), loc_free=j["runs"]["free"][st].get("loc"), loc_hex=j["runs"]["hex"][st].get("loc"))
            rows.append(rec); g.append(rec)
        data[(mode, gid)] = (title, g)

with open(os.path.join(HERE, "trajectory.csv"), "w", newline="", encoding="utf-8-sig") as fh:
    w = csv.DictWriter(fh, fieldnames=list(rows[0].keys())); w.writeheader(); w.writerows(rows)

plt.rcParams.update({"font.family": "Arial", "font.size": 10, "axes.spines.top": False, "axes.spines.right": False,
                     "axes.edgecolor": "#9AA3B5", "axes.labelcolor": "#5B6475", "xtick.color": "#5B6475", "ytick.color": "#5B6475",
                     "grid.color": "#E3E6EC", "grid.linewidth": 0.8})
MODE_RU = {"blind": "вслепую, без запуска кода", "test": "с запуском и тестами"}


def panels(mode):
    gs = [(gid, data[(mode, gid)]) for gid, _, _ in GROUPS if (mode, gid) in data]
    fig, axes = plt.subplots(2, 4, figsize=(19, 8.4), sharey=True)
    axes = axes.ravel()
    for ax in axes[len(gs):]:
        ax.set_visible(False)
    return fig, axes, gs


for mode in ("blind", "test"):
    if not any(m == mode for m, _ in data):
        continue
    # 1. Индекс структурности каждого варианта против его накопленных токенов
    fig, axes, gs = panels(mode)
    for ax, (gid, (title, g)) in zip(axes, gs):
        for s in SC:
            x = [r[f"tok_{s}"] / 1000 for r in g]; y = [r[f"idx_{s}"] for r in g]
            ax.plot(x, y, "-", color=COL[s], lw=2, label=RU[s])
            ax.plot(x, y, "o", color=COL[s], ms=4.5, mec="white", mew=0.8)
            ax.plot(x[0], y[0], "o", color="white", ms=8, mec=COL[s], mew=2)
            ax.annotate("10", (x[-1], y[-1]), xytext=(5, 0), textcoords="offset points", fontsize=8, color="#5B6475", va="center")
        ax.set_title(title, loc="left", fontsize=12, color="#171A24", fontweight="bold")
        ax.set_ylim(-0.03, 1.03); ax.grid(True, axis="y"); ax.set_xlim(left=0)
        ax.set_xlabel("накопленные output-токены варианта, тыс.")
    for ax in axes[::4]:
        ax.set_ylabel("индекс структурности, 0–1")
    h, l = axes[0].get_legend_handles_labels(); fig.legend(h, l, frameon=False, loc="upper right", ncol=3, fontsize=10, bbox_to_anchor=(0.995, 0.955))
    fig.suptitle(f"Траектории трёх вариантов: {MODE_RU[mode]}"
                 "\nИндекс: 0 – всё в обработчиках, 1 – строгие слои. Пустой кружок – старт, точки – шаги 01–10",
                 x=0.01, ha="left", fontsize=13, color="#171A24")
    fig.tight_layout(rect=(0, 0, 1, 0.92))
    fig.savefig(os.path.join(HERE, f"fig-index-{mode}.png"), dpi=150); plt.close(fig)

    # 2. Расстояние между вариантами против дополнительных токенов
    fig, axes, gs = panels(mode)
    for ax, (gid, (title, g)) in zip(axes, gs):
        x = [(r["tok_simple"] + r["tok_free"] + r["tok_hex"]) / 1000 for r in g]
        for p in PAIRS:
            y = [r[f"d_{p[0]}_{p[1]}"] for r in g]
            ax.plot(x, y, "-", color=PCOL[p], lw=2, label=PRU[p])
            ax.plot(x, y, "o", color=PCOL[p], ms=4.5, mec="white", mew=0.8)
            ax.plot(x[0], y[0], "o", color="white", ms=8, mec=PCOL[p], mew=2)
        ax.set_title(title, loc="left", fontsize=12, color="#171A24", fontweight="bold")
        ax.set_ylim(-0.03, 1.03); ax.grid(True, axis="y"); ax.set_xlim(left=0)
        ax.set_xlabel("накопленные output-токены трёх вариантов, тыс.")
    for ax in axes[::4]:
        ax.set_ylabel("расстояние между вариантами, 0–1")
    h, l = axes[0].get_legend_handles_labels(); fig.legend(h, l, frameon=False, loc="upper right", ncol=3, fontsize=10, bbox_to_anchor=(0.995, 0.955))
    fig.suptitle(f"Насколько решения отличаются друг от друга: {MODE_RU[mode]}"
                 "\nРасстояние: 0 – устроены одинаково, 1 – противоположно. Пустой кружок – старт, точки – шаги 01–10",
                 x=0.01, ha="left", fontsize=13, color="#171A24")
    fig.tight_layout(rect=(0, 0, 1, 0.92))
    fig.savefig(os.path.join(HERE, f"fig-distance-{mode}.png"), dpi=150); plt.close(fig)

for (mode, gid), (title, g) in sorted(data.items()):
    a, b = g[0], g[-1]
    print(f"{mode:5} {gid:14} idx s/f/h 00: {a['idx_simple']:.2f} {a['idx_free']:.2f} {a['idx_hex']:.2f} | 10: {b['idx_simple']:.2f} {b['idx_free']:.2f} {b['idx_hex']:.2f}"
          f" | d(h,s) {a['d_hex_simple']:.2f}->{b['d_hex_simple']:.2f} d(f,s) {a['d_free_simple']:.2f}->{b['d_free_simple']:.2f} d(h,f) {a['d_hex_free']:.2f}->{b['d_hex_free']:.2f}")
