"""Статистика shell по шагам серии: python shell_usage.py <series-dir> [--json out.json]
Берёт принятые попытки <nn>.events.jsonl. Для каждого шага считает вызовы pwsh (и фоновые), job_kill,
классы команд (npm install, build, tsc, test, запуск сервиса, HTTP-запросы, psql) и правки после ошибок компиляции.

Правка после ошибки компиляции: результат build/tsc/test с текстом `error TS`, после которого идёт хотя бы одна
правка файла (write/edit) и затем снова build/tsc/test. Считается число таких эпизодов (раундов исправления).
Итог шага: код выхода последнего build и последнего test в шаге (по пометке `[exit code: N]` в результате).
"""
import glob
import json
import os
import re
import sys

sys.stdout.reconfigure(encoding='utf-8')

CLASSES = [
    ('install', re.compile(r'\bnpm(\.cmd|-cli\.js)?"?\s+(i|install|ci|add)\b', re.I)),
    ('build', re.compile(r'\bnpm(\.cmd|-cli\.js)?"?\s+run\s+build\b', re.I)),
    ('tsc', re.compile(r'\btsc\b', re.I)),
    ('test', re.compile(r'\bnpm(\.cmd|-cli\.js)?"?\s+(run\s+)?test\b|\b(jest|vitest|mocha)\b|node\s+--test', re.I)),
    ('service', re.compile(r'\bnpm(\.cmd|-cli\.js)?"?\s+(run\s+)?(start|dev)\b|\bnode\s+(\.?[\\/])?dist[\\/]|\bts-node\b|\btsx\s+(watch\s+)?src|-ArgumentList\s+["\x27]?dist[\\/]', re.I)),
    ('http', re.compile(r'Invoke-WebRequest|Invoke-RestMethod|fetch\(|http\.(get|request)\(|\biwr\b|\birm\b|\bcurl(\.exe)?\b|\bnode\s+\S*smoke', re.I)),
    ('psql', re.compile(r'psql', re.I)),
]
EXIT = re.compile(r'\[exit code: (-?\d+)\]')
TS_ERR = re.compile(r'error TS\d+')


def load(path):
    out = []
    for line in open(path, encoding='utf-8', errors='replace'):
        try:
            out.append(json.loads(line))
        except Exception:
            pass
    return out


def step_stats(path):
    ev = load(path)
    results = {e.get('callId'): e for e in ev if e.get('type') == 'tool_result'}
    st = {k: 0 for k, _ in CLASSES}
    st.update(pwsh=0, pwsh_bg=0, job_kill=0, job_other=0, edits=0, fix_rounds=0, ts_error_results=0)
    last_build = last_test = None
    pending_err = False   # была ошибка компиляции, ждём правку
    edited_after_err = False
    for e in ev:
        if e.get('type') != 'tool_call':
            continue
        tool = e.get('tool')
        inp = e.get('input') or {}
        res = results.get(e.get('callId')) or {}
        text = res.get('result') if isinstance(res.get('result'), str) else json.dumps(res.get('result'), ensure_ascii=False)
        text = text or ''
        if tool in ('write', 'edit', 'str_replace_editor', 'multi_edit'):
            st['edits'] += 1
            if pending_err:
                edited_after_err = True
            continue
        if tool == 'job_kill':
            st['job_kill'] += 1
            continue
        if tool and tool.startswith('job_'):
            st['job_other'] += 1
            continue
        if tool != 'pwsh':
            continue
        st['pwsh'] += 1
        if inp.get('run_in_background'):
            st['pwsh_bg'] += 1
        cmd = inp.get('command') or ''
        kinds = [k for k, rx in CLASSES if rx.search(cmd)]
        for k in kinds:
            st[k] += 1
        m = EXIT.search(text)
        code = int(m.group(1)) if m else 0
        compiles = any(k in kinds for k in ('build', 'tsc', 'test'))
        if compiles:
            if pending_err and edited_after_err:
                st['fix_rounds'] += 1
                pending_err = edited_after_err = False
            if TS_ERR.search(text):
                st['ts_error_results'] += 1
                pending_err, edited_after_err = True, False
        if 'build' in kinds or 'tsc' in kinds:
            last_build = code
        if 'test' in kinds:
            last_test = code
    st['last_build_exit'] = last_build
    st['last_test_exit'] = last_test
    return st


def main():
    d = sys.argv[1]
    rows = {}
    for p in sorted(glob.glob(os.path.join(d, '[0-9][0-9].events.jsonl'))):
        rows[os.path.basename(p)[:2]] = step_stats(p)
    if '--json' in sys.argv:
        json.dump(rows, open(sys.argv[sys.argv.index('--json') + 1], 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    cols = ['pwsh', 'pwsh_bg', 'job_kill', 'install', 'build', 'tsc', 'test', 'service', 'http', 'psql', 'edits',
            'ts_error_results', 'fix_rounds', 'last_build_exit', 'last_test_exit']
    print('step ' + ' '.join(cols))
    tot = {c: 0 for c in cols[:13]}
    for nn, st in rows.items():
        print(nn, ' '.join(str(st[c]) for c in cols))
        for c in tot:
            tot[c] += st[c]
    print('sum', ' '.join(str(tot[c]) for c in cols[:13]))


if __name__ == '__main__':
    main()
