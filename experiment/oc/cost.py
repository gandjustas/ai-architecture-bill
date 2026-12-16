"""cost.py [limit_usd]: суммарная стоимость всех сессий из oc/results по базе opencode. Код 1, если лимит превышен."""
import glob, io, json, os, sqlite3, sys
HERE = os.path.dirname(os.path.abspath(__file__))
con = sqlite3.connect("file:" + os.path.expanduser("~/.local/share/opencode/opencode.db").replace(os.sep, "/") + "?mode=ro", uri=True)
total = 0.0
for f in glob.glob(os.path.join(HERE, "results", "*", "session-id.txt")):
    sid = io.open(f).read().strip()
    for (d,) in con.execute("select data from session_message where session_id=? and type='assistant'", (sid,)):
        total += json.loads(d).get("cost") or 0
print(f"{total:.4f}")
limit = float(sys.argv[1]) if len(sys.argv) > 1 else None
ov = os.path.join(HERE, "budget.txt")  # позволяет поменять потолок у уже запущенных прогонов
if os.path.exists(ov):
    limit = float(io.open(ov).read().strip())
sys.exit(1 if limit is not None and total > limit else 0)
