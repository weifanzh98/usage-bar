# 拿正在运行的 mod 写进存档的摘要，和从记录文件独立算出来的结果逐项比。
# 只读用量数字，不碰对话内容。
import datetime
import glob
import json
import os
import pathlib
import sys

# Windows 的控制台默认不是 UTF-8：不设的话中文会印成一串转义符
for stream in (sys.stdout, sys.stderr):
    stream.reconfigure(encoding='utf-8')

ROOT = pathlib.Path(os.path.expanduser('~/.claude/projects'))
STORE = glob.glob(os.path.expanduser('~/.claude/plugins/store/usage-bar*.json'))[0]

PRICES = [
    ('fable-5-2', 8, 40, 0.2), ('mythos-5-2', 8, 40, 0.2), ('fable-5', 10, 50, 1), ('mythos', 10, 50, 1),
    ('opus-5-5', 4, 20, 0.2), ('opus-4-1', 15, 75, 1.5), ('opus-4-0', 15, 75, 1.5), ('opus-4-2025', 15, 75, 1.5),
    ('opus', 5, 25, 0.5), ('sonnet-5-5', 2, 10, 0.1), ('sonnet-5', 2, 10, 0.2), ('sonnet', 3, 15, 0.3),
    ('haiku-5-5', 0.1, 0.5, 0.01), ('haiku-4-5', 1, 5, 0.1), ('haiku', 0.8, 4, 0.08),
]


def cost(model, u):
    pin, pout, pread = next(((a, b, c) for k, a, b, c in PRICES if k in model), (4, 20, 0.2))
    cw = u.get('cache_creation_input_tokens') or 0
    c1h = min(cw, (u.get('cache_creation') or {}).get('ephemeral_1h_input_tokens') or 0)
    fast = 2 if u.get('speed') == 'fast' else 1
    web = ((u.get('server_tool_use') or {}).get('web_search_requests') or 0) * 0.01
    return fast * ((u.get('input_tokens') or 0) * pin + (u.get('output_tokens') or 0) * pout
                   + (u.get('cache_read_input_tokens') or 0) * pread + (cw - c1h) * pin * 1.25 + c1h * pin * 2) / 1e6 + web


def model_name(mid):
    p = mid[:48]
    if p.startswith('claude-'):
        p = p[7:]
    parts = p.split('-')
    if len(parts[-1]) == 8 and parts[-1].isdigit():
        parts = parts[:-1]
    return ' '.join(x for x in [parts[0][:1].upper() + parts[0][1:], '.'.join(parts[1:])] if x)


def day_key(ms):
    return datetime.datetime.fromtimestamp(ms / 1000).strftime('%Y-%m-%d')


def parse_ts(s):
    return int(datetime.datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp() * 1000)


store = json.load(open(STORE, encoding='utf-8'))
digests = store.get('digests', {})
mains = {}
for f in ROOT.glob('*/*.jsonl'):
    mt = f.stat().st_mtime
    if f.stem not in mains or mains[f.stem][1] < mt:
        mains[f.stem] = (f, mt)

problems = []
total_expect = total_store = 0.0
for sid, (main, _) in sorted(mains.items()):
    dg = digests.get(sid)
    if not dg:
        problems.append(f'{sid[:8]}: 存档里没有')
        continue
    # 子代理记录的路径常常超过 260 个字符，要用 \\?\ 前缀才能遍历到
    subdir = '\\\\?\\' + os.path.abspath(os.path.join(str(main.parent), sid, 'subagents'))
    files = [('', main)]
    for base, _dirs, names in os.walk(subdir):
        for name in sorted(names):
            if name.startswith('agent-') and name.endswith('.jsonl'):
                full = os.path.join(base, name)
                files.append((os.path.relpath(full, subdir).replace(os.sep, '/'), full))
    days = {}
    seen = set()
    agents_usd = 0.0
    last_main = 0
    ledgers = []
    if dg.get('v') != 6:
        problems.append(f"{sid[:8]}: 摘要版本是 {dg.get('v')}，应为 6")
    for rel, path in files:
        st = dg['main'] if rel == '' else dg['subs'].get(rel)
        if st is None:
            problems.append(f'{sid[:8]} {rel}: 存档里没有这个子代理记录（可能是刚出现的）')
            continue
        # 只比 mod 已经读到的那一段
        data = open(path, 'rb').read()[: st['offset']]
        for raw in data.split(b'\n'):
            if rel == '' and b'"type":"cost-state"' in raw:
                try:
                    c = json.loads(raw)
                except Exception:
                    continue
                own = not isinstance(c.get('sessionId'), str) or c['sessionId'] == sid
                total = c.get('totalCostUSD')
                if c.get('type') == 'cost-state' and own and isinstance(total, (int, float)) and total >= 0:
                    start = c.get('startTime') if isinstance(c.get('startTime'), (int, float)) and c['startTime'] > 0 else 0
                    dur = c.get('totalDuration')
                    exit_at = max(last_main, start + dur) if start > 0 and isinstance(dur, (int, float)) and dur >= 0 else last_main
                    ledgers.append((last_main, total, start, exit_at))
                continue
            if b'"type":"assistant"' not in raw:
                continue
            try:
                o = json.loads(raw)
            except Exception:
                continue
            m = o.get('message') if isinstance(o, dict) else None
            if o.get('type') != 'assistant' or not isinstance(m, dict) or not isinstance(m.get('usage'), dict):
                continue
            mid, model = m.get('id'), m.get('model')
            if not isinstance(mid, str) or not isinstance(model, str) or model.startswith('<'):
                continue
            if isinstance(o.get('sessionId'), str) and o['sessionId'] != sid:
                continue
            if mid in seen:
                continue
            seen.add(mid)
            u = m['usage']
            eff = o.get('effort') if isinstance(o.get('effort'), str) else ''
            key = model_name(model) + (f' · {eff[:16]}' if eff else '') + (' · fast' if u.get('speed') == 'fast' else '')
            day = day_key(parse_ts(o['timestamp']))
            b = days.setdefault(day, {}).setdefault(key, [0.0, 0, 0, 0])
            b[0] += cost(model, u)
            if rel == '':
                last_main = max(last_main, parse_ts(o['timestamp']))
            else:
                agents_usd += cost(model, u)
            b[1] += (u.get('input_tokens') or 0) + (u.get('cache_creation_input_tokens') or 0)
            b[2] += u.get('cache_read_input_tokens') or 0
            b[3] += u.get('output_tokens') or 0
    for day in set(days) | set(dg['days']):
        for key in set(days.get(day, {})) | set(dg['days'].get(day, {})):
            want = days.get(day, {}).get(key, [0, 0, 0, 0])
            got = dg['days'].get(day, {}).get(key, {'usd': 0, 'input': 0, 'cacheRead': 0, 'output': 0})
            total_expect += want[0]
            total_store += got['usd']
            if abs(want[0] - got['usd']) > 1e-6 or (want[1], want[2], want[3]) != (got['input'], got['cacheRead'], got['output']):
                problems.append(f"{sid[:8]} {day} {key}: 存档 ${got['usd']:.4f} / 独立计算 ${want[0]:.4f}")

    # 子代理的时间记号加起来应该等于子代理的全部用量
    marked = sum(m[1] for m in dg.get('subMarks') or [])
    if abs(marked - agents_usd) > 1e-6:
        problems.append(f'{sid[:8]}: 子代理记号合计 ${marked:.4f} / 独立计算 ${agents_usd:.4f}')
    # 每笔总账：退出前最后一条主回复的时间、金额、起始时间、退出时间
    snaps = dg.get('snaps') or []
    if len(snaps) != len(ledgers):
        problems.append(f'{sid[:8]}: 存档里 {len(snaps)} 笔总账 / 记录里 {len(ledgers)} 笔')
    for n, (snap, want) in enumerate(zip(snaps, ledgers)):
        got = (snap[0], snap[1], snap[3], snap[5] if len(snap) > 5 else None)
        if got != want:
            problems.append(f'{sid[:8]} 第 {n + 1} 笔总账: 存档 {got} / 独立计算 {want}')
    snap_count = globals().get('snap_count', 0) + len(snaps)

for sid in digests:
    if sid not in mains and not digests[sid].get('gone'):
        problems.append(f'{sid[:8]}: 存档里有、磁盘上没有，却没标成已删除')

print(f'对话 {len(mains)} 个，存档摘要 {len(digests)} 份，总账 {globals().get("snap_count", 0)} 笔')
print(f'独立计算合计 ${total_expect:.4f}，存档合计 ${total_store:.4f}')
print('不一致：' + ('无' if not problems else ''))
for p in problems:
    print('  -', p)
