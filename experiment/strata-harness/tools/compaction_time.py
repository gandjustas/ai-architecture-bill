"""Время сжатия контекста DSH за попытку: python compaction_time.py <dsh-home> <с какого момента, unix ms>

Читает все session.v4.jsonl.zstd в <dsh-home>/sessions (кадры zstd подряд; недописанный последний кадр пропускается),
берёт пары compaction/start -> compaction/end, начавшиеся не раньше заданного момента. Незавершённое сжатие
считается до текущего момента. Печатает JSON: {"seconds": ..., "count": ..., "open": true|false}.
"""
import glob
import json
import os
import sys
import time
from compression import zstd


def frames(data):
    out = b''
    while data:
        d = zstd.ZstdDecompressor()
        try:
            chunk = d.decompress(data)
        except Exception:
            break
        out += chunk
        if not d.eof:
            break
        data = d.unused_data
    return out


def main():
    home, since = sys.argv[1], float(sys.argv[2])
    starts, total, count, open_ = {}, 0.0, 0, False
    for path in glob.glob(os.path.join(home, 'sessions', '**', 'session.v4.jsonl.zstd'), recursive=True):
        for line in frames(open(path, 'rb').read()).decode('utf-8', 'replace').splitlines():
            try:
                e = json.loads(line)
            except ValueError:
                continue
            t, d = e.get('type'), e.get('data') or {}
            if t == 'compaction/start' and e.get('time', 0) >= since:
                starts[d.get('compactionId')] = e['time']
            elif t == 'compaction/end' and d.get('compactionId') in starts:
                total += e['time'] - starts.pop(d['compactionId'])
                count += 1
    now = time.time() * 1000
    for s in starts.values():
        total += now - s
        count += 1
        open_ = True
    print(json.dumps({'seconds': round(total / 1000, 1), 'count': count, 'open': open_}))


if __name__ == '__main__':
    main()
