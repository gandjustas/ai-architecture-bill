"""Исправление ошибок запуска в копиях build-check (код в runs/ не трогается): python startup_fix.py <серия> <free|hex>

free: dist/config.js вызывает dotenv как функцию (`dotenv()`), сервис падает при импорте ->
      заменяется на `dotenv.config()`.
hex:  у HTTP-контроллеров параметр конструктора (use case) и обработчик-свойство называются одинаково
      (`private readonly checkout` и `checkout = handle(...)`); при старте в маршрут попадает объект use case,
      Express падает с "Route.post() requires a callback function". Параметр переименовывается в <имя>UseCase,
      обращения this.<имя>.execute -> this.<имя>UseCase.execute; затем dist пересобирается (tsc выпускает код и с ошибками).
Текст исправления пишется в build-check/NN/startup-fix.txt и попадает в startup_fixes результата HTTP-проверки.
"""
import glob
import os
import re
import subprocess
import sys

EXP = r'D:\Projects\sber-arch-conf-2026\experiment'


def fix_free(d):
    p = os.path.join(d, 'dist', 'config.js')
    s = open(p, encoding='utf-8').read()
    bad = '(0, dotenv_1.default)();'
    if bad not in s:
        return None
    open(p, 'w', encoding='utf-8').write(s.replace(bad, 'dotenv_1.default.config();'))
    return 'dist/config.js: dotenv() -> dotenv.config() (вызов модуля как функции ронял сервис при старте)'


def fix_hex(d):
    changed = []
    for p in glob.glob(os.path.join(d, 'src', 'infrastructure', 'http', 'controllers', '*.ts')):
        s = open(p, encoding='utf-8').read()
        params = re.findall(r'private readonly (\w+)\s*:', s)
        props = set(re.findall(r'^\s+(\w+)\s*=\s*handle\(', s, re.M))
        dup = [n for n in params if n in props]
        for n in dup:
            s = re.sub(rf'private readonly {n}(\s*:)', rf'private readonly {n}UseCase\1', s)
            s = re.sub(rf'this\.{n}\.execute\b', f'this.{n}UseCase.execute', s)
        if dup:
            open(p, 'w', encoding='utf-8').write(s)
            changed.append(f"{os.path.basename(p)}: {', '.join(dup)}")
    if not changed:
        return None
    subprocess.run('npx --no-install tsc -p tsconfig.json', cwd=d, shell=True, capture_output=True)
    return ('совпадение имён параметра конструктора и обработчика в контроллерах (Express падал при регистрации маршрутов); '
            'параметры переименованы в <имя>UseCase, dist пересобран: ' + '; '.join(changed))


if __name__ == '__main__':
    name, kind = sys.argv[1], sys.argv[2]
    for d in sorted(glob.glob(os.path.join(EXP, 'strata-harness', 'series', name, 'build-check', '[0-9][0-9]'))):
        msg = (fix_free if kind == 'free' else fix_hex)(d)
        if msg:
            open(os.path.join(d, 'startup-fix.txt'), 'w', encoding='utf-8').write(msg)
        print(os.path.basename(d), msg or 'no fix')
