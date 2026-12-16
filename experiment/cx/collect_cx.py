# Сводка по прогонам Codex: cx/results/<run>/NN.jsonl -> cx/results-cx.csv
import csv, glob, io, json, os, re
root = os.path.dirname(os.path.abspath(__file__))
rows = []
RUNCMD = re.compile(r'\b(npm|npx|node|tsc|psql|pnpm|yarn|tsx|ts-node|vitest|jest)\b')
for d in sorted(glob.glob(os.path.join(root, 'results', '*'))):
    run = os.path.basename(d)
    for f in sorted(glob.glob(os.path.join(d, '[0-9][0-9].jsonl'))):
        nn = os.path.basename(f)[:2]
        u = dict(input_tokens=0, cached_input_tokens=0, output_tokens=0, reasoning_output_tokens=0)
        cmds = runcmds = edits = msgs = 0
        for line in io.open(f, encoding='utf-8'):
            try: e = json.loads(line)
            except Exception: continue
            if e.get('type') == 'turn.completed':
                for k in u: u[k] += e['usage'].get(k, 0)
            if e.get('type') == 'item.completed':
                it = e['item']; t = it.get('type')
                if t == 'command_execution':
                    cmds += 1
                    if RUNCMD.search(it.get('command', '')): runcmds += 1
                elif t == 'file_change': edits += 1
                elif t == 'agent_message': msgs += 1
        tries = sorted(glob.glob(os.path.join(d, nn + '.try*.jsonl')))
        if not tries:  # попытки завершённых шагов могли уехать в limitN вместе с оборванными
            tries = [t for t in sorted(glob.glob(os.path.join(d, 'limit*', nn + '.try*.jsonl')))
                     if '"type":"turn.completed"' in open(t, encoding='utf-8').read()] or [os.path.join(d, nn + '.none.jsonl')]
        last = tries[-1][:-6]
        try: sec = int(open(last + '.end').read()) - int(open(last + '.start').read())
        except Exception: sec = ''
        files = added = deleted = 0
        ns = os.path.join(d, nn + '.numstat')
        if os.path.exists(ns):
            for l in io.open(ns, encoding='utf-8', errors='replace'):
                p = l.split('\t')
                if len(p) == 3 and 'package-lock' not in p[2]:
                    files += 1
                    if p[0].isdigit(): added += int(p[0]); deleted += int(p[1])
        rows.append([run, nn, len(tries), u['input_tokens'], u['cached_input_tokens'], u['output_tokens'],
                     u['reasoning_output_tokens'], cmds, runcmds, edits, msgs, sec, files, added, deleted])
# Счётчики в turn.completed накопительные по всей сессии (thread), поэтому расход шага это разница с предыдущим шагом.
prev = {}
for r in rows:
    cur = r[3:7]
    p = prev.get(r[0], [0, 0, 0, 0])
    r[3:7] = [c - q for c, q in zip(cur, p)]
    prev[r[0]] = cur
with open(os.path.join(root, 'results-cx.csv'), 'w', newline='', encoding='utf-8') as f:
    w = csv.writer(f)
    w.writerow('run step attempts input_total cache_read output reasoning commands run_commands edits messages seconds files added deleted'.split())
    w.writerows(rows)
runs = {}
for r in rows: runs.setdefault(r[0], []).append(r)
for run, rs in runs.items():
    o = [r[5] for r in rs]
    print(f"{run:26s} steps={len(rs):2d} out={sum(o):7d} start={o[0]:6d} in={sum(r[3] for r in rs)/1e6:5.1f}M cmds={sum(r[7] for r in rs):4d} run={sum(r[8] for r in rs):3d} files={sum(r[12] for r in rs[1:]):4d} min={sum(r[11] or 0 for r in rs)/60:4.0f}")
