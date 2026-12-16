"""Проверка одного шага серии: python step_check.py <events.jsonl> <run.json>
Печатает JSON со сводкой и выходит с 0, если шаг завершён чисто (final + turn_end completed, нет обрыва,
нет сырых вызовов инструментов в тексте), иначе 1. Критерий тот же, что в summarize.py.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from summarize import RAW_CALL, jsonl  # noqa: E402

sys.stdout.reconfigure(encoding='utf-8')
ev = jsonl(sys.argv[1])
info = json.load(open(sys.argv[2], encoding='utf-8-sig'))
final = [e for e in ev if e.get('type') == 'final']
turn_end = [e for e in ev if e.get('type') == 'status' and e.get('phase') == 'turn_end']
texts = [e.get('text', '') for e in ev if e.get('type') in ('text', 'final')]
raw = sum(1 for t in texts if t and RAW_CALL.search(t))
reason = (turn_end[-1].get('reason') or {}) if turn_end else {}
ok = bool(final and final[-1].get('text')) and not info.get('killed') and reason.get('kind') == 'completed' and raw == 0
sid = next((e.get('sessionId') for e in ev if e.get('type') == 'session'), None)
print(json.dumps({'ok': ok, 'killed': info.get('killed'), 'turn_end': reason, 'raw_call_texts': raw,
                  'has_final': bool(final), 'session_id': sid}, ensure_ascii=False))
sys.exit(0 if ok else 1)
