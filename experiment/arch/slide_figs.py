"""Два дополнительных рисунка по arch/trajectory.csv:
fig-free-share.png  - какую долю наценки гексагона платит вариант «на выбор» и какую долю его структуры получает (шаг 10);
slide-trajectories.png - компактные траектории (вслепую) для слайда."""
import csv, io, os
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

HERE = os.path.dirname(os.path.abspath(__file__))
rows = list(csv.DictReader(io.open(os.path.join(HERE, "trajectory.csv"), encoding="utf-8-sig")))
T = {"opus-medium": "Opus, средний", "opus-high": "Opus, высокий", "sonnet-medium": "Sonnet, средний",
     "sonnet-high": "Sonnet, высокий", "glm": "GLM Flash", "qwen": "Qwen4-Max", "astra": "GPT Astra", "sol": "GPT Sol"}
COL = {"simple": "#1F8A7A", "free": "#9AA3B5", "hex": "#E4572E"}  # цвета колоды
RU = {"simple": "простой", "free": "на выбор агента", "hex": "гексагон"}
plt.rcParams.update({"font.family": "Arial", "font.size": 11, "axes.spines.top": False, "axes.spines.right": False,
                     "axes.edgecolor": "#9AA3B5", "axes.labelcolor": "#5B6475", "xtick.color": "#5B6475", "ytick.color": "#5B6475",
                     "grid.color": "#E3E6EC", "grid.linewidth": 0.8})

# --- 1. доля цены против доли структуры у варианта «на выбор»
fig, ax = plt.subplots(figsize=(7.6, 6.4))
ax.plot([0, 1.1], [0, 1.1], color="#C9CFDB", lw=1.2, zorder=1)
ax.text(1.02, 1.045, "цена = структура", color="#9AA3B5", fontsize=9, rotation=40, ha="center", va="center")
print("group mode share_tokens share_structure")
for r in rows:
    if r["step"] != "10":
        continue
    ts, tf, th = (float(r[f"tok_{s}"]) for s in ("simple", "free", "hex"))
    i_s, i_f, i_h = (float(r[f"idx_{s}"]) for s in ("simple", "free", "hex"))
    x = (tf - ts) / (th - ts); y = (i_f - i_s) / (i_h - i_s)
    print(r["group"], r["mode"], round(x, 2), round(y, 2))
    blind = r["mode"] == "blind"
    ax.plot(x, y, "o", ms=9, color="#5B6475" if blind else "#E4572E", mec="white", mew=1.5, zorder=3)
    OFF = {("sonnet-high", "blind"): (-8, 6, "right"), ("glm", "test"): (8, -11, "left"), ("qwen", "blind"): (8, 5, "left"),
           ("qwen", "test"): (-8, 3, "right"), ("sonnet-medium", "blind"): (-8, -11, "right"), ("opus-medium", "blind"): (8, 3, "left"),
           ("sonnet-medium", "test"): (8, -12, "left")}
    dx, dy, ha = OFF.get((r["group"], r["mode"]), (8, -3 if blind else 5, "left"))
    ax.annotate(T[r["group"]], (x, y), xytext=(dx, dy), textcoords="offset points", fontsize=9, color="#171A24", ha=ha)
ax.plot([], [], "o", ms=9, color="#5B6475", mec="white", label="вслепую")
ax.plot([], [], "o", ms=9, color="#E4572E", mec="white", label="с запуском и тестами")
ax.legend(frameon=False, loc="upper left")
ax.set_xlim(-0.3, 1.1); ax.set_ylim(0, 1.1); ax.grid(True)
ax.set_xlabel("доля наценки гексагона в токенах, которую заплатил вариант «на выбор»")
ax.set_ylabel("доля структуры гексагона, которую он получил")
ax.set_title("Вариант «на выбор агента» после десяти изменений:\nниже диагонали он платит больше, чем получает структуры", loc="left", fontsize=12, color="#171A24")
fig.tight_layout(); fig.savefig(os.path.join(HERE, "fig-free-share.png"), dpi=150); plt.close(fig)

# --- 2. компактные траектории для слайда (вслепую)
plt.rcParams.update({"font.size": 12})
fig, axes = plt.subplots(2, 4, figsize=(9.2, 5.2), sharey=True)
for ax, gid in zip(axes.ravel(), T):
    g = [r for r in rows if r["mode"] == "blind" and r["group"] == gid]
    for s in ("simple", "free", "hex"):
        x = [float(r[f"tok_{s}"]) / 1000 for r in g]; y = [float(r[f"idx_{s}"]) for r in g]
        ax.plot(x, y, "-", color=COL[s], lw=2.4, label=RU[s])
        ax.plot(x, y, "o", color=COL[s], ms=4, mec="white", mew=0.6)
        ax.plot(x[0], y[0], "o", color="white", ms=8, mec=COL[s], mew=2.2)
    ax.set_title(T[gid], loc="left", fontsize=11, color="#171A24", fontweight="bold")
    ax.set_ylim(-0.04, 1.04); ax.set_xlim(left=0); ax.grid(True, axis="y"); ax.set_yticks([0, 0.5, 1])
for ax in axes[1]:
    ax.set_xlabel("токены, тыс.")
for ax in axes[:, 0]:
    ax.set_ylabel("структурность")
fig.tight_layout(); fig.savefig(os.path.join(HERE, "slide-trajectories.png"), dpi=200); plt.close(fig)
