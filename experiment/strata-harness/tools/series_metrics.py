"""Метрики серии по шагам: python series_metrics.py <папка серии в series/>

Для каждого шага NN берёт NN.run.json, NN.events.jsonl, NN.metrics.jsonl, NN.numstat (зачтённая попытка),
число попыток (NN.tryK.run.json) и, если есть, build-check/NN.build.txt.
Пишет steps.json и steps.csv в папку серии.
"""
import csv
import glob
import json
import os
import re
import sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from summarize import RAW_CALL, jsonl  # noqa: E402


def numstat(path):
    files = add = dele = 0
    if not os.path.exists(path):
        return None
    for line in open(path, encoding='utf-8', errors='replace'):
        p = line.rstrip('\n').split('\t')
        if len(p) < 3:
            continue
        name = p[2]
        if name.endswith('package-lock.json') or 'node_modules/' in name:
            continue
        files += 1
        add += int(p[0]) if p[0].isdigit() else 0
        dele += int(p[1]) if p[1].isdigit() else 0
    return files, add, dele


def build(series, nn):
    p = os.path.join(series, 'build-check', f'{nn}.build.txt')
    if not os.path.exists(p):
        return {}
    return dict(kv.split('=', 1) for kv in open(p, encoding='utf-8').read().split())


def step(series, nn):
    info = json.load(open(os.path.join(series, f'{nn}.run.json'), encoding='utf-8-sig'))
    ev = jsonl(os.path.join(series, f'{nn}.events.jsonl'))
    calls = [e for e in ev if e.get('type') == 'tool_call']
    results = [e for e in ev if e.get('type') == 'tool_result']
    texts = [e.get('text', '') for e in ev if e.get('type') in ('text', 'final')]
    m = jsonl(os.path.join(series, f'{nn}.metrics.jsonl'))
    out_tok = sum(r.get('output_tokens') or 0 for r in m)
    dec_ms = sum(r.get('decode_ms') or 0 for r in m)
    ns = numstat(os.path.join(series, f'{nn}.numstat')) or (None, None, None)
    tries = len(glob.glob(os.path.join(series, f'{nn}.try*.run.json')))
    b = build(series, nn)
    final = [e for e in ev if e.get('type') == 'final']
    return {
        'step': nn, 'tries': tries, 'wall_s': info.get('wall_s'),
        'requests': len(m), 'output_tokens': out_tok,
        'prompt_tokens': sum(r.get('prompt_tokens') or 0 for r in m),
        'reused_tokens': sum(r.get('reused') or 0 for r in m),
        'decode_tok_s': round(out_tok / (dec_ms / 1000), 1) if dec_ms else None,
        'tool_calls': len(calls), 'tool_errors': sum(1 for r in results if r.get('status') != 'completed'),
        'tools': dict(Counter(c['tool'] for c in calls)),
        'raw_call_texts': sum(1 for t in texts if t and RAW_CALL.search(t)),
        'files_changed': ns[0], 'lines_added': ns[1], 'lines_deleted': ns[2],
        'npm_install': b.get('npm_install'), 'tsc_errors': b.get('tsc_errors'), 'npm_run_build': b.get('npm_run_build'),
        'final_text_head': ((final[-1].get('text') if final else '') or '')[:400],
    }


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    series = os.path.abspath(sys.argv[1])
    steps = sorted({re.match(r'(\d\d)\.ok$', os.path.basename(p)).group(1)
                    for p in glob.glob(os.path.join(series, '*.ok'))})
    rows = [step(series, nn) for nn in steps]
    json.dump(rows, open(os.path.join(series, 'steps.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    cols = [k for k in rows[0] if k not in ('tools', 'final_text_head')] if rows else []
    with open(os.path.join(series, 'steps.csv'), 'w', encoding='utf-8', newline='') as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction='ignore')
        w.writeheader()
        w.writerows(rows)
    for r in rows:
        print(json.dumps({k: r[k] for k in cols}, ensure_ascii=False))
