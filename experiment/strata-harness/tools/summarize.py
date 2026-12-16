"""Сводка по прогонам harness Strata: python summarize.py <папка прогона> [...]  (или без аргументов: все */run.json).

Берёт run.json (время, обрыв), events.jsonl (поток --json harness), metrics.jsonl (записи /metrics сервера)
и файлы в work/. Печатает одну JSON-строку на прогон и пишет summary.json рядом с run.json.
"""
import glob
import json
import os
import re
import sys
from collections import Counter

# признаки вызова инструмента, оставшегося сырым текстом вместо настоящего tool_call
RAW_CALL = re.compile(r'<\|?tool_call|</?tool_call>|<\|message_tool|<function=|"tool_calls"\s*:|\{"name":\s*"(read|write|edit|glob|grep|bash|shell)"', re.I)
STUB = re.compile(r'\b(TODO|FIXME|not implemented|implement (this|later)|stub)\b', re.I)


def jsonl(path):
    out = []
    if os.path.exists(path):
        for line in open(path, encoding='utf-8-sig'):
            line = line.strip()
            if line:
                try:
                    out.append(json.loads(line))
                except json.JSONDecodeError:
                    pass
    return out


def summarize(run):
    info = json.load(open(os.path.join(run, 'run.json'), encoding='utf-8-sig'))
    ev = jsonl(os.path.join(run, 'events.jsonl'))
    calls = [e for e in ev if e.get('type') == 'tool_call']
    results = [e for e in ev if e.get('type') == 'tool_result']
    steps = [e for e in ev if e.get('type') == 'status' and e.get('phase') == 'step_end']
    usage = Counter()
    for s in steps:
        for k, v in (s.get('usage') or {}).items():
            usage[k] += v
    final = [e for e in ev if e.get('type') == 'final']
    final_text = final[-1]['text'] if final else None
    turn_end = [e for e in ev if e.get('type') == 'status' and e.get('phase') == 'turn_end']
    texts = [e.get('text', '') for e in ev if e.get('type') in ('text', 'final')]
    raw_calls = sum(1 for t in texts if t and RAW_CALL.search(t))
    sig = Counter(f"{c['tool']} {json.dumps(c.get('input'), sort_keys=True, ensure_ascii=False)}" for c in calls)
    repeats = sum(n - 1 for n in sig.values() if n > 1)

    m = jsonl(os.path.join(run, 'metrics.jsonl'))
    out_tok = sum(r.get('output_tokens') or 0 for r in m)
    dec_ms = sum(r.get('decode_ms') or 0 for r in m)
    pre_ms = sum(r.get('prompt_ms') or 0 for r in m)
    prompt_tok = sum(r.get('prompt_tokens') or 0 for r in m)
    reused = sum(r.get('reused') or 0 for r in m)
    offered = sum(r.get('drafts_offered') or 0 for r in m)
    accepted = sum(r.get('drafts_accepted') or 0 for r in m)
    first = min(m, key=lambda r: r.get('time') or 0) if m else None

    work = os.path.join(run, 'work')
    files = [os.path.relpath(p, work) for p in glob.glob(os.path.join(work, '**', '*'), recursive=True)
             if os.path.isfile(p) and 'node_modules' not in p]
    code = [f for f in files if f.endswith(('.ts', '.js', '.sql'))]
    lines = 0
    stubs = 0
    for f in code:
        t = open(os.path.join(work, f), encoding='utf-8', errors='replace').read()
        lines += t.count('\n') + (0 if t.endswith('\n') or not t else 1)
        stubs += len(STUB.findall(t))
    has_sql = any(f.endswith('.sql') for f in files) or any(
        'CREATE TABLE' in open(os.path.join(work, f), encoding='utf-8', errors='replace').read().upper()
        for f in code)

    s = {
        'run': os.path.basename(run), 'model': info.get('model'), 'drafting': info.get('engine_drafting'),
        'wall_s': info.get('wall_s'), 'killed': info.get('killed'), 'exit_code': info.get('exit_code'),
        'clean_finish': bool(final_text) and not info.get('killed') and bool(turn_end) and
                        (turn_end[-1].get('reason') or {}).get('kind') == 'completed' and raw_calls == 0,
        'turn_end': (turn_end[-1].get('reason') if turn_end else None),
        'steps': len(steps), 'tool_calls': len(calls), 'tool_errors': sum(1 for r in results if r.get('status') != 'completed'),
        'tools': dict(Counter(c['tool'] for c in calls)), 'repeated_calls': repeats, 'raw_call_texts': raw_calls,
        'harness_usage': dict(usage),
        'requests': len(m), 'server_output_tokens': out_tok, 'server_prompt_tokens': prompt_tok, 'server_reused_tokens': reused,
        'decode_tok_s': round(out_tok / (dec_ms / 1000), 1) if dec_ms else None,
        'prefill_s_total': round(pre_ms / 1000, 1), 'decode_s_total': round(dec_ms / 1000, 1),
        'ttft_first_s': first.get('first_engine_token_s') if first else None,
        'drafts_offered': offered, 'drafts_accepted': accepted,
        'files': sorted(files), 'code_files': len(code), 'code_lines': lines, 'stub_marks': stubs,
        'has_package_json': 'package.json' in files, 'has_schema': has_sql,
        'final_text_head': (final_text or '')[:300],
    }
    json.dump(s, open(os.path.join(run, 'summary.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    return s


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    runs = sys.argv[1:] or sorted(os.path.dirname(p) for p in glob.glob(os.path.join(here, '*', 'run.json')))
    for r in runs:
        print(json.dumps(summarize(r), ensure_ascii=False))
