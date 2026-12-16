"""Перечитывания промпта по шагам серии: python -I prompt_rereads.py <папка серии> [--json out]

По NN.metrics.jsonl (запросы к серверу Strata) считает запросы, где из кэша взято меньше половины промпта
длиной от 20 тыс. токенов (reused < prompt_tokens/2). Время такого запроса до первого токена (prompt_ms)
и есть время перечитывания. Для сравнения: сумма prompt_ms всех запросов и число явных сжатий из NN.run.json.
"""
import glob
import json
import os
import sys

sys.stdout.reconfigure(encoding='utf-8')
d = sys.argv[1]
rows = []
for f in sorted(glob.glob(os.path.join(d, '[0-9][0-9].metrics.jsonl'))):
    nn = os.path.basename(f)[:2]
    reqs = [json.loads(l) for l in open(f, encoding='utf-8') if l.strip()]
    rr = [r for r in reqs if (r.get('prompt_tokens') or 0) >= 20000 and (r.get('reused') or 0) < r['prompt_tokens'] / 2]
    run = json.load(open(os.path.join(d, f'{nn}.run.json'), encoding='utf-8-sig'))
    rows.append({
        'step': nn, 'wall_s': run.get('wall_s'), 'compactions': run.get('compactions'), 'compaction_s': run.get('compaction_s'),
        'requests': len(reqs), 'rereads': len(rr),
        'reread_s': round(sum((r.get('prompt_ms') or 0) for r in rr) / 1000, 1),
        'reread_tokens': sum(r['prompt_tokens'] - (r.get('reused') or 0) for r in rr),
        'prefill_s_all': round(sum((r.get('prompt_ms') or 0) for r in reqs) / 1000, 1),
        'decode_s_all': round(sum((r.get('decode_ms') or 0) for r in reqs) / 1000, 1),
        'max_prompt': max((r.get('prompt_tokens') or 0) for r in reqs) if reqs else 0,
    })
for r in rows:
    print(r)
if '--json' in sys.argv:
    json.dump(rows, open(sys.argv[sys.argv.index('--json') + 1], 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
