"""Распаковывает журнал сессии DSH (session.v4.jsonl.zstd, несколько кадров zstd подряд).

Запуск: python session_dump.py <путь к .zstd> [--raw | --summary]
--raw      весь журнал как JSONL
--summary  (по умолчанию) типы событий и имена инструментов, объявленных модели
"""
import json
import sys
from compression import zstd


def load(path):
    data = open(path, 'rb').read()
    text = zstd.decompress(data).decode('utf-8')
    return [json.loads(line) for line in text.splitlines() if line.strip()]


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    path = sys.argv[1]
    mode = sys.argv[2] if len(sys.argv) > 2 else '--summary'
    events = load(path)
    if mode == '--raw':
        for e in events:
            print(json.dumps(e, ensure_ascii=False))
        return
    types = {}
    for e in events:
        types[e.get('type')] = types.get(e.get('type'), 0) + 1
    print('event types:', json.dumps(types))
    text = json.dumps(events)
    import re
    print('names seen:', ' '.join(sorted(set(re.findall(r'"name": "([a-z_]+)"', text)))))


if __name__ == '__main__':
    main()
