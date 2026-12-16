"""Рисунки для колоды на 50 минут:
slide-trajectories-test.png - траектории индекса структурности в режиме с запуском и тестами;
slide-extrap-price.png      - отношение цены изменения гексагон/простой: замер (шаги 1-10) и экстраполяция до 45-го;
slide-extrap-size.png       - размер простого варианта в строках: замер и линейная экстраполяция до 50-го изменения."""
import csv, io, math, os
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

HERE = os.path.dirname(os.path.abspath(__file__))
rows = list(csv.DictReader(io.open(os.path.join(HERE, "trajectory.csv"), encoding="utf-8-sig")))
T = {"opus-medium": "Opus, средний", "opus-high": "Opus, высокий", "sonnet-medium": "Sonnet, средний",
     "sonnet-high": "Sonnet, высокий", "glm": "GLM Flash", "qwen": "Qwen4-Max", "astra": "GPT Astra", "sol": "GPT Sol"}
COL = {"simple": "#1F8A7A", "free": "#9AA3B5", "hex": "#E4572E"}
PAIR = {"opus-medium": "#171A24", "opus-high": "#E4572E", "sonnet-medium": "#1F8A7A", "sonnet-high": "#9AA3B5", "astra": "#3B6FD4", "sol": "#8E5BC7"}
plt.rcParams.update({"font.family": "Arial", "font.size": 12, "axes.spines.top": False, "axes.spines.right": False,
                     "axes.edgecolor": "#9AA3B5", "axes.labelcolor": "#5B6475", "xtick.color": "#5B6475", "ytick.color": "#5B6475",
                     "grid.color": "#E3E6EC", "grid.linewidth": 0.8})

def fit(xs, ys):
    n = len(xs); mx = sum(xs) / n; my = sum(ys) / n
    b = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sum((x - mx) ** 2 for x in xs)
    return my - b * mx, b

# --- 1. траектории с тестами
fig, axes = plt.subplots(2, 4, figsize=(9.2, 5.2), sharey=True)
for ax, gid in zip(axes.ravel(), T):
    g = [r for r in rows if r["mode"] == "test" and r["group"] == gid]
    for s in ("simple", "free", "hex"):
        x = [float(r[f"tok_{s}"]) / 1000 for r in g]; y = [float(r[f"idx_{s}"]) for r in g]
        ax.plot(x, y, "-", color=COL[s], lw=2.4)
        ax.plot(x, y, "o", color=COL[s], ms=4, mec="white", mew=0.6)
        ax.plot(x[0], y[0], "o", color="white", ms=8, mec=COL[s], mew=2.2)
    ax.set_title(T[gid], loc="left", fontsize=11, color="#171A24", fontweight="bold")
    ax.set_ylim(-0.04, 1.04); ax.set_xlim(left=0); ax.grid(True, axis="y"); ax.set_yticks([0, 0.5, 1])
for ax in axes[1]: ax.set_xlabel("токены, тыс.")
for ax in axes[:, 0]: ax.set_ylabel("структурность")
fig.tight_layout(); fig.savefig(os.path.join(HERE, "slide-trajectories-test.png"), dpi=200); plt.close(fig)

# --- 2. экстраполяция цены изменения (четыре пары Claude и две GPT, вслепую)
def step_tokens(gid, s):
    g = sorted((r for r in rows if r["mode"] == "blind" and r["group"] == gid), key=lambda r: r["step"])
    cum = [float(r[f"tok_{s}"]) for r in g]
    return [cum[i] - cum[i - 1] for i in range(1, len(cum))]

fig, ax = plt.subplots(figsize=(9.2, 4.6))
ax.axvspan(10.5, 46, color="#FFF6DF", zorder=0)
ax.axhline(1, color="#171A24", lw=1.2)
print("pair cross")
for gid in PAIR:
    ratio = [h / s for h, s in zip(step_tokens(gid, "hex"), step_tokens(gid, "simple"))]
    xs = list(range(1, 11)); a, b = fit(xs, [math.log(v) for v in ratio])
    cross = -a / b
    print(gid, round(cross, 1), [round(v, 1) for v in ratio])
    ax.plot(xs, ratio, "o", color=PAIR[gid], ms=5, mec="white", mew=0.6)
    ax.plot([1, 10], [math.exp(a + b), math.exp(a + 10 * b)], "-", color=PAIR[gid], lw=2.2, label=T[gid])
    xe = [10 + i * 0.5 for i in range(0, 71)]
    ax.plot(xe, [math.exp(a + b * x) for x in xe], "--", color=PAIR[gid], lw=1.6)
    if cross < 45: ax.plot(cross, 1, "o", color="white", ms=9, mec=PAIR[gid], mew=2.2, zorder=5)
ax.set_yscale("log"); ax.set_yticks([0.5, 1, 2, 5, 10, 15]); ax.set_yticklabels(["0,5", "1", "2", "5", "10", "15"])
ax.set_xlim(0.5, 45.5); ax.set_ylim(0.4, 18); ax.grid(True, axis="y")
ax.set_xlabel("номер изменения"); ax.set_ylabel("гексагон дороже простого, раз")
ax.text(5.5, 0.47, "ЗАМЕР", ha="center", fontsize=11, color="#5B6475", fontweight="bold")
ax.text(11.2, 14, "ЭКСТРАПОЛЯЦИЯ: тренд продолжен пунктиром", ha="left", fontsize=11, color="#9A6B00", fontweight="bold")
ax.legend(frameon=False, loc="lower left", bbox_to_anchor=(0.50, 0.66), ncol=2, fontsize=11)
fig.tight_layout(); fig.savefig(os.path.join(HERE, "slide-extrap-price.png"), dpi=200); plt.close(fig)

# --- 3. экстраполяция размера простого варианта
fig, ax = plt.subplots(figsize=(9.2, 4.6))
ax.axvspan(10.5, 51, color="#FFF6DF", zorder=0)
print("pair loc@10 loc@50")
for gid in PAIR:
    g = sorted((r for r in rows if r["mode"] == "blind" and r["group"] == gid), key=lambda r: r["step"])
    y = [float(r["loc_simple"]) for r in g]; xs = list(range(0, 11)); a, b = fit(xs, y)
    print(gid, y[-1], round(a + 50 * b), round(b, 1))
    ax.plot(xs, y, "-o", color=PAIR[gid], lw=2.2, ms=4, mec="white", mew=0.6, label=T[gid])
    ax.plot([10, 50], [a + 10 * b, a + 50 * b], "--", color=PAIR[gid], lw=1.6)
ax.set_xlim(-0.5, 51); ax.set_ylim(0, 3200); ax.grid(True, axis="y")
ax.set_xlabel("номер изменения"); ax.set_ylabel("строк в главном файле простого варианта")
ax.text(5, 2950, "ЗАМЕР", ha="center", fontsize=11, color="#5B6475", fontweight="bold")
ax.text(31, 2950, "ЭКСТРАПОЛЯЦИЯ: линейный рост продолжен пунктиром", ha="center", fontsize=11, color="#9A6B00", fontweight="bold")
ax.legend(frameon=False, loc="upper left", bbox_to_anchor=(0.0, 0.9), fontsize=11)
fig.tight_layout(); fig.savefig(os.path.join(HERE, "slide-extrap-size.png"), dpi=200); plt.close(fig)
