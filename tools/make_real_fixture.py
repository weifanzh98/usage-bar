# 从真实对话记录里抽出“用量骨架”（不含任何对话内容），生成测试数据，
# 并用和 mod 无关的写法独立算出期望值：
#   1. 每个对话、每天、每个“模型 · effort”列出的用量；
#   2. 每个对话的“后台请求”（引擎总账比列出的多出来的部分），直接按每条回复的时间归段，不经过 mod 里的记号和合并。
import datetime
import json
import os
import pathlib
import sys

# Windows 的控制台默认不是 UTF-8：不设的话中文会印成一串转义符
for stream in (sys.stdout, sys.stderr):
    stream.reconfigure(encoding='utf-8')

ROOT = pathlib.Path(os.path.expanduser('~/.claude/projects'))
if len(sys.argv) != 2 or not os.path.isdir(sys.argv[1]) or not os.path.exists(os.path.join(sys.argv[1], 'kit.ts')):
    sys.exit('用法：python make_real_fixture.py <临时副本的 tests 目录>\n'
             '会在里面写 real.fixture.ts（真实记录的用量骨架，不含对话内容）和 real.test.tsx，然后对那个副本跑 plugin test。\n'
             '不要对着正在使用的 mod 文件夹跑：这两个文件只用于本机核对。')
OUT = pathlib.Path(sys.argv[1]) / 'real.fixture.ts'
TEST = pathlib.Path(sys.argv[1]) / 'real.test.tsx'
TEST_SOURCE = "// 只用于本机核对：真实记录的用量骨架跑一遍，和独立算出来的期望值逐项比。\nimport { expect, test } from 'claude-code/testing'\n\nimport { PANE, amount, line, world } from './kit'\nimport { EFFORTS, EXPECT, FILES, MODELS, MTIMES, NOW } from './real.fixture'\n\nconst dayKey = (ts: number) => {\n  const d = new Date(ts)\n  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`\n}\n\n/** 夹具里的一行数字还原成记录文件里的一行（或连续重复的几行） */\nconst expand = (sid: string, r: (number | null)[]) => {\n  const who = (isOwn: number | null | undefined) => (isOwn ? sid : 'ffffffff-0000-0000-0000-00000000ffff')\n  if (r[0] === 2) return line({ type: 'custom-title', customTitle: `T${sid.slice(0, 6)}`, sessionId: sid })\n  if (r[0] === 1) {\n    return line({\n      type: 'cost-state',\n      sessionId: who(r[1]),\n      totalCostUSD: r[2],\n      ...(r[3] === null ? {} : { startTime: r[3] }),\n      ...(r[4] === null ? {} : { totalDuration: r[4] }),\n    })\n  }\n  const [, id, model, input, output, cacheRead, cacheWrite, cache1h, web, fast, isOwn, ts, effort, times] = r\n  const one = line({\n    type: 'assistant',\n    message: {\n      id: (id ?? -1) < 0 ? null : `msg_${id}`,\n      model: MODELS[model ?? 0],\n      usage: {\n        input_tokens: input,\n        output_tokens: output,\n        cache_read_input_tokens: cacheRead,\n        cache_creation_input_tokens: cacheWrite,\n        cache_creation: { ephemeral_1h_input_tokens: cache1h, ephemeral_5m_input_tokens: (cacheWrite ?? 0) - (cache1h ?? 0) },\n        server_tool_use: { web_search_requests: web, web_fetch_requests: 0 },\n        speed: fast ? 'fast' : 'standard',\n      },\n    },\n    sessionId: who(isOwn),\n    timestamp: ts ? new Date(ts).toISOString() : 'unknown',\n    effort: EFFORTS[effort ?? 0],\n    cwd: 'C:\\\\x\\\\proj',\n    isSidechain: false,\n  })\n  return one.repeat(times ?? 1)\n}\n\ntest('真实记录：每个对话、每天、每个“模型 · effort”都和独立计算一致；后台请求也一致', async ($, on) => {\n  const w = world(on, { now: NOW, self: 'nobody' })\n  for (const rel of Object.keys(FILES)) {\n    const i = rel.indexOf('/')\n    const sid = rel.slice(i + 1).split(/[/.]/)[0]!\n    w.put(rel.slice(0, i), rel.slice(i + 1), FILES[rel]!.map(r => expand(sid, r)).join(''), MTIMES[rel]!)\n  }\n  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true } as never)\n  await w.clock.settle()\n  for (let i = 0; i < 6; i++) await w.clock.advance(120_000)\n\n  const got = w.digests()\n  const problems: string[] = []\n  for (const id of Object.keys(EXPECT)) {\n    const want = EXPECT[id]!\n    const dg = got[id]\n    if (!dg) {\n      problems.push(`${id}: 没有摘要`)\n      continue\n    }\n    const subs = Object.values(dg.subs as Record<string, { sumUsd: number }>).reduce((n, s) => n + s.sumUsd, 0)\n    const listed = dg.main.sumUsd + subs\n    if (Math.abs(listed - want.listed) > 1e-4) problems.push(`${id}: 合计 ${listed.toFixed(4)}，应为 ${want.listed.toFixed(4)}`)\n    // 子代理的时间记号加起来就是子代理的全部用量：合并记号不能丢钱\n    const marked = (dg.subMarks as [number, number][]).reduce((n, m) => n + m[1], 0)\n    if (Math.abs(marked - subs) > 1e-4) problems.push(`${id}: 子代理记号合计 ${marked.toFixed(4)}，应为 ${subs.toFixed(4)}`)\n    for (const day of Object.keys(want.days)) {\n      for (const key of Object.keys(want.days[day]!)) {\n        const have = dg.days?.[day]?.[key]?.usd ?? 0\n        if (Math.abs(have - want.days[day]![key]!) > 1e-4) {\n          problems.push(`${id} ${day} ${key}: ${have.toFixed(4)}，应为 ${want.days[day]![key]!.toFixed(4)}`)\n        }\n      }\n    }\n    for (const day of Object.keys(dg.days ?? {})) {\n      for (const key of Object.keys(dg.days[day])) {\n        if (want.days[day]?.[key] === undefined) problems.push(`${id} ${day} ${key}: 多出来的 ${dg.days[day][key].usd.toFixed(4)}`)\n      }\n    }\n  }\n  for (const id of Object.keys(got)) if (!EXPECT[id]) problems.push(`${id}: 期望里没有这个对话`)\n\n  // 面板上每个对话的“全部”金额 = 列出的 + 后台请求；“今日”那一格 = 今天列出的 + 记在今天的后台请求\n  let ui = await $.ui.mount(PANE)\n  await ui.press({ key: 'range-all' })\n  for (let i = 0; i < 40 && (await ui.find({ key: 'more' })); i++) {\n    await ui.press({ key: 'more' })\n    await ui.unmount()\n    ui = await $.ui.mount(PANE)\n  }\n  const today = dayKey(NOW)\n  let wantToday = 0\n  for (const id of Object.keys(EXPECT)) {\n    const want = EXPECT[id]!\n    const shown = amount((await ui.find({ key: `row-${id}` }))?.text)\n    const total = want.listed + want.bg\n    if (!(Math.abs(shown - total) < 0.0101)) problems.push(`${id}: 面板 ${shown}，应为 ${total.toFixed(4)}（其中后台 ${want.bg.toFixed(4)}）`)\n    wantToday += Object.values(want.days[today] ?? {}).reduce((n, v) => n + v, 0) + (want.bgDays[today] ?? 0)\n  }\n  const shownToday = amount((await ui.find({ key: 'today' }))?.text)\n  await ui.unmount()\n  if (!(Math.abs(shownToday - wantToday) < 0.0101)) problems.push(`今日合计：面板 ${shownToday}，应为 ${wantToday.toFixed(4)}`)\n\n  expect(problems).toEqual([])\n  expect(w.logs).toEqual([])\n})\n"

PRICES = [
    ('fable-5-2', 8, 40, 0.2), ('mythos-5-2', 8, 40, 0.2), ('fable-5', 10, 50, 1), ('mythos', 10, 50, 1),
    ('opus-5-5', 4, 20, 0.2), ('opus-4-1', 15, 75, 1.5), ('opus-4-0', 15, 75, 1.5), ('opus-4-2025', 15, 75, 1.5),
    ('opus', 5, 25, 0.5), ('sonnet-5-5', 2, 10, 0.1), ('sonnet-5', 2, 10, 0.2), ('sonnet', 3, 15, 0.3),
    ('haiku-5-5', 0.1, 0.5, 0.01), ('haiku-4-5', 1, 5, 0.1), ('haiku', 0.8, 4, 0.08),
]


def price(model):
    for key, pin, pout, pread in PRICES:
        if key in model:
            return pin, pout, pread
    return 4, 20, 0.2


def cost(model, u):
    pin, pout, pread = price(model)
    cw = u.get('cache_creation_input_tokens') or 0
    c1h = min(cw, (u.get('cache_creation') or {}).get('ephemeral_1h_input_tokens') or 0)
    c5m = cw - c1h
    fast = 2 if u.get('speed') == 'fast' else 1
    web = ((u.get('server_tool_use') or {}).get('web_search_requests') or 0) * 0.01
    return fast * ((u.get('input_tokens') or 0) * pin + (u.get('output_tokens') or 0) * pout
                   + (u.get('cache_read_input_tokens') or 0) * pread + c5m * pin * 1.25 + c1h * pin * 2) / 1e6 + web


def model_name(mid):
    p = mid[:48]
    if p.startswith('claude-'):
        p = p[len('claude-'):]
    parts = p.split('-')
    if len(parts[-1]) == 8 and parts[-1].isdigit():
        parts = parts[:-1]
    head = parts[0]
    return ' '.join(x for x in [head[:1].upper() + head[1:], '.'.join(parts[1:])] if x)


def day_key(ts_ms):
    d = datetime.datetime.fromtimestamp(ts_ms / 1000)
    return d.strftime('%Y-%m-%d')


def parse_ts(s):
    return int(datetime.datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp() * 1000)


def is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def walk_agents(base):
    # 子代理记录的路径常常超过 260 个字符，要用 \\?\ 前缀才能遍历到
    out = []
    top = '\\\\?\\' + os.path.abspath(str(base))
    for cur, _dirs, names in os.walk(top):
        for name in sorted(names):
            if name.startswith('agent-') and name.endswith('.jsonl'):
                full = os.path.join(cur, name)
                out.append((os.path.relpath(full, top).replace(os.sep, '/'), full))
    return sorted(out)


files = {}    # 假世界里的相对路径 -> 骨架：每行一个数组，见文件末尾的说明
mtimes = {}
models = []   # 模型名表
efforts = []  # effort 表


def index_of(table, value):
    if value not in table:
        table.append(value)
    return table.index(value)


mains = {}    # 对话 id -> (项目目录, mtime)
for f in ROOT.glob('*/*.jsonl'):
    sid = f.stem
    mt = int(f.stat().st_mtime * 1000)
    if sid not in mains or mains[sid][1] < mt:
        mains[sid] = (f.parent.name, mt)

expect = {}
stats = {'sessions': 0, 'lines': 0, 'dup_far': 0, 'cross_file_dups': 0, 'foreign': 0, 'ledgers': 0, 'agent_files': 0}
for sid, (proj, _) in sorted(mains.items()):
    main_path = ROOT / proj / f'{sid}.jsonl'
    paths = [('', str(main_path))] + walk_agents(ROOT / proj / sid / 'subagents')
    seen = {}
    ids = {}      # 回复 id -> 这个对话里的序号（夹具里不放真实的 id）
    days = {}
    listed = 0.0
    main_events = []   # 主记录里按文件顺序：('r', 时间, 金额) 或 ('c', 总账, 起始, 退出时间)
    agent_resp = []    # 子代理的每条回复：(时间, 金额)
    for sub_rel, path in paths:
        is_main = sub_rel == ''
        rel = f'{proj}/{sid}.jsonl' if is_main else f'{proj}/{sid}/subagents/{sub_rel}'
        if not is_main:
            stats['agent_files'] += 1
        out = []
        last_ids = []
        last_ts = 0
        file_mtime = int(os.stat(path).st_mtime * 1000)
        with open(path, encoding='utf-8', errors='replace') as fh:
            for raw in fh:
                try:
                    o = json.loads(raw)
                except Exception:
                    continue
                if not isinstance(o, dict):
                    continue
                t = o.get('type')
                if t == 'assistant' and isinstance(o.get('message'), dict) and isinstance(o['message'].get('usage'), dict):
                    m = o['message']
                    u = m['usage']
                    stats['lines'] += 1
                    mid, model = m.get('id'), m.get('model')
                    try:
                        ts_raw = parse_ts(o.get('timestamp'))
                    except Exception:
                        ts_raw = 0
                    row = [
                        0,
                        ids.setdefault(mid, len(ids)) if isinstance(mid, str) else -1,
                        index_of(models, model if isinstance(model, str) else None),
                        u.get('input_tokens') or 0,
                        u.get('output_tokens') or 0,
                        u.get('cache_read_input_tokens') or 0,
                        u.get('cache_creation_input_tokens') or 0,
                        (u.get('cache_creation') or {}).get('ephemeral_1h_input_tokens') or 0,
                        ((u.get('server_tool_use') or {}).get('web_search_requests') or 0),
                        1 if u.get('speed') == 'fast' else 0,
                        0 if isinstance(o.get('sessionId'), str) and o['sessionId'] != sid else 1,
                        ts_raw,
                        index_of(efforts, o.get('effort') if isinstance(o.get('effort'), str) else None),
                        1,
                    ]
                    if out and out[-1][:13] == row[:13]:
                        out[-1][13] += 1
                    else:
                        out.append(row)
                    if not isinstance(mid, str) or not isinstance(model, str) or model.startswith('<'):
                        continue
                    if isinstance(o.get('sessionId'), str) and o['sessionId'] != sid:
                        stats['foreign'] += 1
                        continue
                    if mid in seen:
                        if seen[mid] != rel:
                            stats['cross_file_dups'] += 1
                        elif mid not in last_ids[-16:]:
                            stats['dup_far'] += 1
                        continue
                    seen[mid] = rel
                    last_ids.append(mid)
                    try:
                        ts = parse_ts(o.get('timestamp'))
                    except Exception:
                        ts = last_ts or file_mtime
                    last_ts = max(last_ts, ts)
                    c = cost(model, u)
                    eff = o.get('effort') if isinstance(o.get('effort'), str) else ''
                    key = model_name(model) + (f' · {eff[:16]}' if eff else '') + (' · fast' if u.get('speed') == 'fast' else '')
                    b = days.setdefault(day_key(ts), {}).setdefault(key, 0.0)
                    days[day_key(ts)][key] = b + c
                    listed += c
                    if is_main:
                        main_events.append(('r', ts, c))
                    else:
                        agent_resp.append((ts, c))
                elif t == 'cost-state' and is_main:
                    total = o.get('totalCostUSD')
                    own = not isinstance(o.get('sessionId'), str) or o['sessionId'] == sid
                    out.append([1, 1 if own else 0, total if is_num(total) else None,
                                o['startTime'] if is_num(o.get('startTime')) else None,
                                o['totalDuration'] if is_num(o.get('totalDuration')) else None])
                    if own and is_num(total) and total >= 0:
                        start = o['startTime'] if is_num(o.get('startTime')) and o['startTime'] > 0 else 0
                        dur = o.get('totalDuration')
                        exit_at = max(last_ts, start + dur) if start > 0 and is_num(dur) and dur >= 0 else last_ts
                        main_events.append(('c', total, start, exit_at or file_mtime, last_ts))
                        stats['ledgers'] += 1
                elif t == 'custom-title' and is_main:
                    if not (out and out[-1] == [2]):
                        out.append([2])
        files[rel] = out
        mtimes[rel] = file_mtime

    # 后台请求：每笔总账只和它那一段（上一笔退出之后、这一笔退出之前）里列出的用量比
    bg_days = {}
    prev_total = 0.0
    prev_exit = 0
    prev_start = 0
    span_main = []      # 上一笔总账之后主记录里的回复
    for ev in main_events:
        if ev[0] == 'r':
            span_main.append((ev[1], ev[2]))
            continue
        _, total, start, exit_at, last_main = ev
        if start > 0 and prev_exit > 0 and (start == prev_start or start <= prev_exit):
            grown = total - prev_total
            in_span = sum(c for _, c in span_main) + sum(c for ts, c in agent_resp if prev_exit < ts <= exit_at)
        elif start > 0:
            grown = total
            in_span = sum(c for ts, c in span_main if ts >= start) + sum(c for ts, c in agent_resp if start <= ts <= exit_at)
        else:
            grown = total - prev_total if total >= prev_total else total
            in_span = sum(c for _, c in span_main) + sum(c for ts, c in agent_resp if prev_exit < ts <= exit_at)
        extra = grown - max(0.0, in_span)
        since = max(prev_exit, 0 if start == prev_start else start)
        if extra >= 0.0005:
            day = day_key(last_main if last_main > since else exit_at)
            bg_days[day] = bg_days.get(day, 0.0) + extra
        prev_total, prev_exit, prev_start = total, exit_at, start
        span_main = []

    if listed > 0:
        expect[sid] = {
            'listed': round(listed, 6),
            'days': {d: {k: round(v, 6) for k, v in ks.items()} for d, ks in days.items()},
            'bg': round(sum(bg_days.values()), 6),
            'bgDays': {d: round(v, 6) for d, v in bg_days.items()},
        }
        stats['sessions'] += 1

now = max(mtimes.values()) + 1000
OUT.write_text(
    '// 自动生成：真实对话记录的用量骨架，不含对话内容。只用于本机核对，不随 mod 发布。\n'
    'export const NOW = ' + str(now) + '\n'
    '// 每行：[0, 回复序号, 模型, 输入, 输出, 缓存读, 缓存写, 其中1小时缓存, 联网搜索, fast, 是否本对话, 时间, effort, 连续重复几行]\n'
    '//   或 [1, 是否本对话, 总账金额, 起始时间, 记了多久]（总账）  或 [2]（标题）\n'
    'export const MODELS: (string | null)[] = ' + json.dumps(models) + '\n'
    'export const EFFORTS: (string | null)[] = ' + json.dumps(efforts) + '\n'
    'export const FILES: Record<string, (number | null)[][]> = ' + json.dumps(files, separators=(',', ':')) + '\n'
    'export const MTIMES: Record<string, number> = ' + json.dumps(mtimes) + '\n'
    'export const EXPECT: Record<string, { listed: number; days: Record<string, Record<string, number>>; bg: number; bgDays: Record<string, number> }> = '
    + json.dumps(expect, ensure_ascii=False) + '\n',
    encoding='utf-8')
TEST.write_text(TEST_SOURCE, encoding='utf-8', newline='\n')
if OUT.stat().st_size > 1000000:
    print('注意：real.fixture.ts 超过了测试工具 1 MiB 的上限，测试会读不进来；记录太多时需要删减。')
print(json.dumps(stats), 'files', len(files), 'bytes', OUT.stat().st_size,
      'total listed', round(sum(e['listed'] for e in expect.values()), 4),
      'total bg', round(sum(e['bg'] for e in expect.values()), 4))
for sid, e in expect.items():
    print(' ', sid[:8], 'listed', round(e['listed'], 4), 'bg', e['bg'], e['bgDays'])
