// 记账口径：每条 API 回复只算一次、算给对的对话、记到对的那一天。
import { expect, test } from 'claude-code/testing'

import { BAND, DAY, PANE, ROOT, amount, asst, derived, ledger, line, near, start, title, world } from './kit'

const NOW = Date.parse('2026-12-02T12:00:00.000Z')
const SELF = 'aaaaaaaa-0000-0000-0000-000000000001'
const OTHER = 'bbbbbbbb-0000-0000-0000-000000000002'
const HOUR = 3600_000
// Opus 5.5 标价下各凑出 $1 的 token 数
const OUT1 = { output: 50_000 }

const paneRow = async ($: any, id: string) => {
  const ui = await $.ui.mount(PANE)
  const row = await ui.find({ key: `row-${id}` })
  const today = amount((await ui.find({ key: 'today' }))?.text)
  const week = amount((await ui.find({ key: 'week' }))?.text)
  await ui.unmount()
  return { text: row?.text as string | undefined, usd: amount(row?.text), today, week }
}

test('一条回复写成几行只算一次，各种 token 按标价算', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const full = { output: 50_000, input: 250_000, cacheRead: 5_000_000, cache5m: 200_000, cache1h: 125_000 }
  w.put(
    'proj-a',
    `${SELF}.jsonl`,
    line(title(SELF, '甲')) +
      line(asst(SELF, 'msg_a', NOW - HOUR, full)) +
      line(asst(SELF, 'msg_a', NOW - HOUR, full)) +
      line(asst(SELF, 'msg_a', NOW - HOUR, full)) +
      line(asst(SELF, 'msg_b', NOW - HOUR, { output: 50_000, fast: true })) +
      line(asst(SELF, 'msg_c', NOW - HOUR, { webSearch: 3 })) +
      line({ ...asst(SELF, 'msg_d', NOW - HOUR, OUT1), message: { id: 'msg_d', model: '<synthetic>', usage: { output_tokens: 50_000 } } }),
  )
  await start($, w)

  const dg = w.digests()[SELF]
  // 五种各 $1，fast 那条 $2，三次联网搜索 $0.03
  expect(near(dg.main.sumUsd, 7.03)).toBe(true)
  const day = Object.keys(dg.days)[0]!
  expect(near(dg.days[day]['Opus 5.5 · medium'].usd, 5.03)).toBe(true)
  expect(near(dg.days[day]['Opus 5.5 · medium · fast'].usd, 2)).toBe(true)
  expect(dg.days[day]['Opus 5.5 · medium'].input).toBe(250_000 + 200_000 + 125_000)
  expect(dg.days[day]['Opus 5.5 · medium'].cacheRead).toBe(5_000_000)
  expect(dg.days[day]['Opus 5.5 · medium'].output).toBe(50_000)
  expect((await paneRow($, SELF)).usd).toBe(7.03)
  expect(w.logs).toEqual([])
})

test('分叉出来的对话不重复计父对话的用量，抄来的子代理记录也不算', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const parentLines = line(asst(SELF, 'msg_p1', NOW - 3 * HOUR, OUT1)) + line(asst(SELF, 'msg_p2', NOW - 2 * HOUR, OUT1))
  const subLines = line(asst(SELF, 'msg_s1', NOW - 2 * HOUR, OUT1, { isSidechain: true }))
  w.put('proj-a', `${SELF}.jsonl`, line(title(SELF, '父')) + parentLines)
  w.put('proj-a', `${SELF}/subagents/agent-x.jsonl`, subLines)
  // 分叉：父对话的行原样抄过来（还带着父对话的 sessionId），再加自己的一条
  w.put(
    'proj-a',
    `${OTHER}.jsonl`,
    parentLines + line(title(OTHER, '旁支')) + line(asst(OTHER, 'msg_f1', NOW - HOUR, { output: 25_000 })),
  )
  w.put('proj-a', `${OTHER}/subagents/agent-x.jsonl`, subLines)
  await start($, w)

  const parent = await paneRow($, SELF)
  const fork = await paneRow($, OTHER)
  expect(parent.usd).toBe(3)
  expect(fork.usd).toBe(0.5)
  expect(parent.today).toBe(3.5)
})

test('子代理和工作流子代理（更深一层目录）算进所属对话，旁边的日志文件不算', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(title(SELF, '甲')) + line(asst(SELF, 'msg_1', NOW - HOUR, OUT1)))
  w.put('proj-a', `${SELF}/subagents/agent-a.jsonl`, line(asst(SELF, 'msg_2', NOW - HOUR, OUT1, { isSidechain: true })))
  w.put(
    'proj-a',
    `${SELF}/subagents/workflows/wf_1/agent-b.jsonl`,
    line(asst(SELF, 'msg_3', NOW - HOUR, OUT1, { isSidechain: true, effort: 'low' })),
  )
  w.put('proj-a', `${SELF}/subagents/workflows/wf_1/journal.jsonl`, line(asst(SELF, 'msg_4', NOW - HOUR, OUT1)))
  w.put('proj-a', `${SELF}/custom-title.json`, '{}')
  await start($, w)

  const row = await paneRow($, SELF)
  expect(row.usd).toBe(3)
  expect(row.text).toContain('Opus 5.5 · low')
  expect(Object.keys(w.digests()[SELF].subs).sort()).toEqual(['agent-a.jsonl', 'workflows/wf_1/agent-b.jsonl'])
})

test('对话换工作目录、记录搬到别处：不重读、不重复计、不显示成已删除', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(title(SELF, '甲')) + line(asst(SELF, 'msg_1', NOW - HOUR, { output: 100_000 })))
  w.put('proj-a', `${SELF}/subagents/agent-a.jsonl`, line(asst(SELF, 'msg_2', NOW - HOUR, OUT1)))
  await start($, w)
  expect((await paneRow($, SELF)).usd).toBe(3)
  const readsBefore = w.reads.length
  const sizeBefore = w.size('proj-a', `${SELF}.jsonl`)

  w.move('proj-a', 'proj-b', SELF)
  w.state.selfPath = `${ROOT}/proj-b/${SELF}.jsonl`
  await w.clock.advance(120_000)
  const moved = await paneRow($, SELF)
  expect(moved.usd).toBe(3)
  expect(moved.today).toBe(3)
  expect(moved.text).not.toContain('已删除')
  expect(w.reads.length).toBe(readsBefore)
  expect(w.digests()[SELF].dir).toBe(`${ROOT}/proj-b`)

  // 搬完以后接着写：只读新增的部分
  w.append('proj-b', `${SELF}.jsonl`, line(asst(SELF, 'msg_3', NOW - 60_000, OUT1)))
  await w.clock.advance(120_000)
  expect((await paneRow($, SELF)).usd).toBe(4)
  expect(w.reads.slice(readsBefore)).toEqual([
    { path: `${ROOT}/proj-b/${SELF}.jsonl`, offset: sizeBefore, length: w.size('proj-b', `${SELF}.jsonl`) - sizeBefore },
  ])
})

test('同一个对话在两个目录里各有一份时只认最近改过的那份', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-old', `${OTHER}.jsonl`, line(asst(OTHER, 'msg_1', NOW - 5 * HOUR, OUT1)), NOW - 5 * HOUR)
  w.put(
    'proj-new',
    `${OTHER}.jsonl`,
    line(asst(OTHER, 'msg_1', NOW - 5 * HOUR, OUT1)) + line(asst(OTHER, 'msg_2', NOW - HOUR, OUT1)),
    NOW - HOUR,
  )
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'msg_9', NOW - HOUR, OUT1)))
  await start($, w)
  const row = await paneRow($, OTHER)
  expect(row.usd).toBe(2)
  expect(row.today).toBe(3)
})

test('增量读取：只读新增的字节，没写完的半行等写完再算', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const first = line(asst(SELF, 'msg_1', NOW - HOUR, OUT1))
  const second = line(asst(SELF, 'msg_2', NOW - HOUR, { output: 100_000 }, { note: '中文内容' }))
  const cut = Math.floor(second.length / 2)
  w.put('proj-a', `${SELF}.jsonl`, first + second.slice(0, cut))
  await start($, w)
  expect((await paneRow($, SELF)).usd).toBe(1)
  expect(w.digests()[SELF].main.offset).toBe(first.length)

  w.append('proj-a', `${SELF}.jsonl`, second.slice(cut))
  await w.clock.advance(120_000)
  expect((await paneRow($, SELF)).usd).toBe(3)
  expect(w.reads.at(-1)?.offset).toBe(first.length)
  const dg = w.digests()[SELF]
  expect(dg.main.offset).toBe(dg.main.size)

  // 没有变化就不再读
  const n = w.reads.length
  await w.clock.advance(120_000)
  expect(w.reads.length).toBe(n)
})

test('大文件分块读：多字节字符正好被块边界切开也不丢不重；读到一半失败不留半截', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const CHUNK = 3 * 1024 * 1024
  const enc = new TextEncoder()
  const ids = [0, 1, 2].map(i => `cccccccc-0000-0000-0000-00000000000${i}`)
  for (const [i, id] of ids.entries()) {
    // 第二行末尾是一长串汉字（每个 3 字节）；三个文件各错开一个字节，保证至少有一个把汉字切开
    const b = line(asst(id, 'msg_b', NOW - HOUR, OUT1, { note: '汉'.repeat(600) }))
    const c = line(asst(id, 'msg_c', NOW - HOUR, OUT1))
    const bare = line(asst(id, 'msg_a', NOW - HOUR, OUT1, { pad: '' }))
    const target = CHUNK - enc.encode(b).length + 900 + i
    const a = line(asst(id, 'msg_a', NOW - HOUR, OUT1, { pad: 'x'.repeat(target - bare.length) }))
    expect(a.length).toBe(target)
    w.put('proj-a', `${id}.jsonl`, a + b + c)
  }
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'msg_s', NOW - HOUR, OUT1)))
  // 第一个文件：第二块第一次读失败
  w.failOn('proj-a', `${ids[0]}.jsonl`, 2)
  await start($, w)

  expect(w.digests()[ids[0]!]).toBeUndefined()
  for (const id of ids.slice(1)) {
    const dg = w.digests()[id]
    expect(near(dg.main.sumUsd, 3)).toBe(true)
    expect(dg.main.offset).toBe(dg.main.size)
  }
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: '排队读取' }))?.text).toContain('1 个')
  await ui.unmount()

  await w.clock.advance(120_000)
  expect(near(w.digests()[ids[0]!].main.sumUsd, 3)).toBe(true)
  expect((await paneRow($, ids[0]!)).usd).toBe(3)
  expect(w.logs).toEqual([])
})

test('后台请求按引擎每次退出时的总账增量逐日记账', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const yesterday = NOW - DAY
  // 普通：昨天 $1 + 后台 $0.30，今天 $2 + 后台 $0.50
  const A = 'a1a1a1a1-0000-0000-0000-000000000001'
  w.put(
    'proj-a',
    `${A}.jsonl`,
    line(asst(A, 'm1', yesterday, OUT1)) +
      line(ledger(A, 1.3)) +
      line(asst(A, 'm2', NOW - HOUR, { output: 100_000 })) +
      line(ledger(A, 3.8)),
  )
  // 进程被强杀过一次：总账只记到后一段，比记录里列出的还少，后台算 0
  const K = 'a2a2a2a2-0000-0000-0000-000000000002'
  w.put('proj-a', `${K}.jsonl`, line(asst(K, 'm1', NOW - 2 * HOUR, OUT1)) + line(asst(K, 'm2', NOW - HOUR, OUT1)) + line(ledger(K, 1.2)))
  // 总账中途从头记起：后一段按它自己的增量算
  const R = 'a3a3a3a3-0000-0000-0000-000000000003'
  w.put(
    'proj-a',
    `${R}.jsonl`,
    line(asst(R, 'm1', NOW - 2 * HOUR, OUT1)) + line(ledger(R, 1.5)) + line(asst(R, 'm2', NOW - HOUR, OUT1)) + line(ledger(R, 1.1)),
  )
  // 有子代理：总账包含子代理的用量，子代理列出的部分不算后台
  const Q = 'a4a4a4a4-0000-0000-0000-000000000004'
  w.put('proj-a', `${Q}.jsonl`, line(asst(Q, 'm1', NOW - HOUR, OUT1)) + line(ledger(Q, 2.25)))
  w.put('proj-a', `${Q}/subagents/agent-a.jsonl`, line(asst(Q, 'm2', NOW - 2 * HOUR, OUT1)))
  // 别的对话的总账行被抄进来（分叉）：不算
  const F = 'a5a5a5a5-0000-0000-0000-000000000005'
  w.put('proj-a', `${F}.jsonl`, line(ledger(A, 99)) + line(asst(F, 'm1', NOW - HOUR, OUT1)))
  // 本对话：昨天 $1 + 后台 $0.40；今天 $1，引擎实时数字 2.9 → 今天的后台 $0.50
  w.put(
    'proj-a',
    `${SELF}.jsonl`,
    line(asst(SELF, 'm1', yesterday, OUT1)) + line(ledger(SELF, 1.4)) + line(asst(SELF, 'm2', NOW - HOUR, OUT1)),
  )
  w.state.cost = 2.9
  await start($, w)

  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'range-all' })
  await ui.unmount()
  const all: Record<string, number> = {}
  for (const id of [A, K, R, Q, F, SELF]) all[id] = (await paneRow($, id)).usd
  expect(all).toEqual({ [A]: 3.8, [K]: 2, [R]: 2.6, [Q]: 2.25, [F]: 1, [SELF]: 2.9 })

  const back = await $.ui.mount(PANE)
  await back.press({ key: 'range-today' })
  await back.unmount()
  expect((await paneRow($, A)).usd).toBe(2.5)
  const self = await paneRow($, SELF)
  expect(self.usd).toBe(1.5)
  expect(self.text).toContain('累计≈$2.90')
  expect(self.text).toContain('后台请求')
  // 今天：A 2.5 + K 2 + R 2.6 + Q 2.25 + F 1 + 本对话 1.5
  expect(self.today).toBe(11.85)
  expect(self.week).toBe(14.55)
})

test('今日 / 7 天 / 30 天 / 全部的边界按本地日历日算', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put(
    'proj-a',
    `${SELF}.jsonl`,
    [0, 6, 7, 29, 30].map((d, i) => line(asst(SELF, `m${i}`, NOW - d * DAY, OUT1))).join(''),
  )
  await start($, w)
  let row = await paneRow($, SELF)
  expect([row.today, row.week, row.usd]).toEqual([1, 2, 1])

  for (const [key, want] of [
    ['range-week', 2],
    ['range-month', 4],
    ['range-all', 5],
  ] as const) {
    const ui = await $.ui.mount(PANE)
    await ui.press({ key })
    await ui.unmount()
    row = await paneRow($, SELF)
    expect(row.usd).toBe(want)
  }
})

test('过了本地零点，“今日”自动换一天', async ($, on) => {
  // 从本地时间 23:58 开始，免得快进时要跑上万次定时器
  const late = new Date(NOW)
  late.setHours(23, 58, 0, 0)
  const w = world(on, { now: late.getTime(), self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm1', late.getTime() - HOUR, OUT1)), late.getTime() - HOUR)
  await start($, w)
  expect((await paneRow($, SELF)).today).toBe(1)

  await w.clock.advance(151_000)
  const row = await paneRow($, SELF)
  expect(row.today).toBe(0)
  expect(row.week).toBe(1)
})

test('对话被删除后数字还在并标出来；文件回来了标记就去掉；列目录失败不当成删除', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const other = line(title(OTHER, '乙')) + line(asst(OTHER, 'm1', NOW - HOUR, OUT1))
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-b', `${OTHER}.jsonl`, other)
  await start($, w)
  expect((await paneRow($, OTHER)).text).not.toContain('已删除')

  w.failLists.add(`${ROOT}/proj-b`)
  await w.clock.advance(120_000)
  expect((await paneRow($, OTHER)).text).not.toContain('已删除')
  w.failLists.clear()

  // 平时只列活跃的目录，不下“被删了”的结论；要等每 10 分钟一次的全量清点
  w.remove('proj-b', `${OTHER}.jsonl`)
  await w.clock.advance(120_000)
  expect((await paneRow($, OTHER)).text).not.toContain('已删除')
  await w.clock.advance(600_000)
  const gone = await paneRow($, OTHER)
  expect(gone.text).toContain('乙 · 已删除')
  expect(gone.usd).toBe(1)
  expect(gone.today).toBe(2)

  w.put('proj-b', `${OTHER}.jsonl`, other)
  await w.clock.advance(120_000)
  expect((await paneRow($, OTHER)).text).not.toContain('已删除')
})

test('太久没动的记录不读；过期的摘要清掉后不会每轮又被重读', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const old = NOW - 100 * DAY
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-a', `${OTHER}.jsonl`, line(asst(OTHER, 'm1', old, OUT1)), old)
  w.put('proj-a', `${OTHER}/subagents/agent-a.jsonl`, line(asst(OTHER, 'm2', old, OUT1)), old)
  await start($, w)
  await w.clock.advance(120_000)
  await w.clock.advance(120_000)
  expect(w.reads.map(r => r.path)).toEqual([`${ROOT}/proj-a/${SELF}.jsonl`])
  expect(Object.keys(w.digests())).toEqual([SELF])
})

test('别的对话已经读过的摘要直接拿来用；存储里的旧格式和坏数据被忽略', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const text = line(asst(OTHER, 'm1', NOW - HOUR, OUT1))
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-a', `${OTHER}.jsonl`, text)
  const day = new Date(NOW - HOUR)
  const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
  const fine = { size: 1, offset: 1, mtimeMs: NOW, recent: [], sumUsd: 5, lastTs: NOW }
  w.store.set('digests', {
    [OTHER]: {
      v: 7,
      id: OTHER,
      dir: `${ROOT}/proj-a`,
      gone: 0,
      main: { size: text.length, offset: text.length, mtimeMs: NOW - 1000, recent: ['m1'], sumUsd: 9, lastTs: NOW - HOUR },
      subs: {},
      title: '别处读过的',
      aiTitle: '',
      prompt: '',
      cwd: '',
      days: { [key]: { 'Opus 5.5 · medium': { input: 0, cacheRead: 0, output: 450_000, usd: 9 } } },
      snaps: [],
      marks: [],
      subMarks: [],
      subsLeft: 0,
      inherit: [0, 0],
      parent: '',
      isSide: false,
    },
    'C:/old/path.jsonl': { v: 3, id: 'x', days: {}, offset: 5 },
    junk: null,
    worse: { v: 7, id: 'worse', main: 'nope' },
    mismatch: { v: 7, id: 'someone-else', main: fine, subs: {}, days: {}, snaps: [], marks: [], subMarks: [] },
    nan: { v: 7, id: 'nan', main: { ...fine, sumUsd: null }, subs: {}, days: {}, snaps: [], marks: [], subMarks: [] },
    // 这一版的摘要必须带着子代理的时间记号；总账只能是 5 项或 6 项数字
    nomarks: { v: 7, id: 'nomarks', main: fine, subs: {}, days: {}, snaps: [], marks: [] },
    badmarks: { v: 7, id: 'badmarks', main: fine, subs: {}, days: {}, snaps: [], marks: [], subMarks: [[1, 'x']] },
    badsnap: { v: 7, id: 'badsnap', main: fine, subs: {}, days: {}, snaps: [[1, 2, 3]], marks: [], subMarks: [] },
  })
  await start($, w)
  const row = await paneRow($, OTHER)
  expect(row.usd).toBe(9)
  expect(row.text).toContain('别处读过的')
  expect(w.reads.map(r => r.path)).toEqual([`${ROOT}/proj-a/${SELF}.jsonl`])
  expect(Object.keys(w.digests()).sort()).toEqual([SELF, OTHER].sort())
  expect(w.logs).toEqual([])
})

test('记录里的怪数据不会搞坏统计：__proto__ 之类的键名、不是数字的 token、缺时间', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const weird = (id: string, model: string, usage: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    type: 'assistant',
    message: { id, model, usage },
    sessionId: SELF,
    timestamp: new Date(NOW - HOUR).toISOString(),
    ...extra,
  })
  w.put(
    'proj-a',
    `${SELF}.jsonl`,
    line(weird('m1', '__proto__', { output_tokens: 50_000 })) +
      line(weird('m2', 'constructor', { output_tokens: 50_000 })) +
      line(weird('m3', 'claude-opus-5-5', { output_tokens: '50000', input_tokens: -5, cache_read_input_tokens: null })) +
      line(weird('m4', 'claude-opus-5-5', { output_tokens: 50_000 }, { timestamp: 'not a date', effort: 7 })) +
      line({ type: 'assistant', message: 'oops', sessionId: SELF }) +
      line({ type: 'cost-state', sessionId: SELF, totalCostUSD: 'NaN' }) +
      'not json at all\n' +
      line([1, 2, 3]),
  )
  await start($, w)
  expect((({}) as any).usd).toBeUndefined()
  expect((Object as any).usd).toBeUndefined()
  // 认不出的模型按 Opus 5.5 的价算：m1、m2、m4 各 $1，m3 的 token 不是数字，算 0
  expect(near(w.digests()[SELF].main.sumUsd, 3)).toBe(true)
  expect((await paneRow($, SELF)).usd).toBe(3)
  expect(w.logs).toEqual([])
})

test('记录文件被重写变短：整份重来，不保留旧数字', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm1', NOW - HOUR, OUT1)) + line(asst(SELF, 'm2', NOW - HOUR, OUT1)))
  await start($, w)
  expect((await paneRow($, SELF)).usd).toBe(2)
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm9', NOW - HOUR, { output: 25_000 })), NOW)
  await w.clock.advance(120_000)
  expect((await paneRow($, SELF)).usd).toBe(0.5)
})

test('引擎拿不到用量、拿不到记录路径时不崩，也不刷屏报错', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm1', NOW - HOUR, OUT1)))
  w.state.isUsageBroken = true
  await start($, w)
  expect((await paneRow($, SELF)).usd).toBe(1)
  w.state.selfPath = ''
  await w.clock.advance(120_000)
  await w.clock.advance(120_000)
  // 定位不到自己时沿用已有的摘要，不标删除
  const ui = await $.ui.mount(PANE)
  const row = await ui.find({ key: `row-${SELF}` })
  expect(row?.text).not.toContain('已删除')
  await ui.unmount()
  expect(w.logs).toEqual([])
})

test('算法升级时：已删除对话的旧摘要留着，文件还在的旧摘要作废重读', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const gone = 'eeeeeeee-0000-0000-0000-000000000009'
  const day = new Date(NOW - HOUR)
  const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
  const old = (id: string, usd: number, goneAt: number) => ({
    v: 3,
    id,
    dir: `${ROOT}/proj-a`,
    gone: goneAt,
    main: { size: 10, offset: 10, mtimeMs: NOW - HOUR, recent: [], sumUsd: usd, lastTs: NOW - HOUR },
    subs: {},
    title: '旧摘要',
    aiTitle: '',
    prompt: '',
    cwd: '',
    days: { [key]: { 'Opus 5.5 · medium': { input: 0, cacheRead: 0, output: 50_000 * usd, usd } } },
    snaps: [],
    marks: [],
    isMarksCut: false,
  })
  w.store.set('digests', { [gone]: old(gone, 7, NOW - 2 * HOUR), [OTHER]: old(OTHER, 9, 0) })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-a', `${OTHER}.jsonl`, line(asst(OTHER, 'm1', NOW - HOUR, OUT1)))
  await start($, w)
  const kept = await paneRow($, gone)
  expect(kept.usd).toBe(7)
  expect(kept.text).toContain('已删除')
  // 文件还在的那个按新算法重读：$1，不是旧摘要里的 $9
  expect((await paneRow($, OTHER)).usd).toBe(1)
  expect(w.digests()[OTHER].v).toBe(7)
  expect(kept.today).toBe(9)
})

test('旧版本留下的已删除对话：子代理用量照原样转成时间记号，后台部分算出来和以前一样', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const gone = 'eeeeeeee-0000-0000-0000-000000000008'
  const t = NOW - 3 * HOUR
  const d = new Date(t)
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const file = (usd: number, lastTs: number) => ({ size: 10, offset: 10, mtimeMs: lastTs, recent: [], sumUsd: usd, lastTs })
  // 第 5 版的摘要：主记录 $1、退出前跑完的子代理 $2、退出后才跑的子代理 $4；总账 3.5（5 项，没有退出时间）
  w.store.set('digests', {
    [gone]: {
      v: 5,
      id: gone,
      dir: `${ROOT}/proj-a`,
      gone: NOW - HOUR,
      main: file(1, t),
      subs: { 'agent-before.jsonl': file(2, t - 60_000), 'agent-after.jsonl': file(4, t + HOUR) },
      title: '删掉的',
      aiTitle: '',
      prompt: '',
      cwd: '',
      days: { [key]: { 'Opus 5.5 · medium': { input: 0, cacheRead: 0, output: 350_000, usd: 7 } } },
      snaps: [[t, 3.5, 1, t - HOUR, 1]],
      marks: [],
      isMarksCut: false,
      parent: '',
      isSide: false,
    },
  })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  await start($, w)
  // 列出 7，加上那笔总账比当时列出的（1 + 2）多出来的 0.5
  expect((await paneRow($, gone)).usd).toBe(7.5)
  const kept = w.digests()[gone]
  expect(kept.v).toBe(5)
  expect(kept.gone).toBe(NOW - HOUR)
})

test('后台请求：每笔总账只和它自己那一段比（退出后才跑的子代理、被强杀后另起的一本账、还在跑的这一段）', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const yesterday = NOW - DAY
  // M：昨天退出时总账 3.0（列出 1.0，后台 2.0）；今天才跑了一个 $1.5 的子代理，还没再退出
  const M = 'b1b1b1b1-0000-0000-0000-000000000001'
  w.put('proj-a', `${M}.jsonl`, line(asst(M, 'm1', yesterday, OUT1)) + line(ledger(M, 3, yesterday - HOUR)))
  w.put('proj-a', `${M}/subagents/agent-a.jsonl`, line(asst(M, 'm2', NOW - HOUR, { output: 75_000 })))
  // K：先花了 $1.15，进程被强杀（没留下总账）；重开后另起一本账，这一段列出 $0.80，总账 0.97
  const K = 'b2b2b2b2-0000-0000-0000-000000000002'
  const restart = NOW - 2 * HOUR
  w.put(
    'proj-a',
    `${K}.jsonl`,
    line(asst(K, 'k1', restart - 3 * 60_000, { output: 57_500 })) +
      line(asst(K, 'k2', restart + 60_000, { output: 40_000 })) +
      line(ledger(K, 0.97, restart)),
  )
  // C：同一本账记了两次（正常退出再恢复，起始时间不变）：看增量
  const C = 'b3b3b3b3-0000-0000-0000-000000000003'
  w.put(
    'proj-a',
    `${C}.jsonl`,
    line(asst(C, 'c1', yesterday, OUT1)) +
      line(ledger(C, 1.25, yesterday - HOUR)) +
      line(asst(C, 'c2', NOW - HOUR, OUT1)) +
      line(ledger(C, 2.75, yesterday - HOUR)),
  )
  // 本对话：昨天那本账退出时 1.4（后台 0.4）；之后进程被强杀过（s2 那一段没留下总账）。
  // 引擎恢复时接着最后一笔总账往下记、起始时间不变：现在这一段列出 $1（s3）、后台 0.3，实时总账 1.4 + 1.3。
  // 被强杀那一段列出的 $1 没进过账，却会从这一段的增量里扣掉：后台 0.3 被抵成 0（宁可少算）
  w.put(
    'proj-a',
    `${SELF}.jsonl`,
    line(asst(SELF, 's1', yesterday, OUT1)) +
      line(ledger(SELF, 1.4, yesterday - HOUR)) +
      line(asst(SELF, 's2', NOW - 3 * HOUR, OUT1)) +
      line(asst(SELF, 's3', NOW - 30 * 60_000, OUT1)),
  )
  w.state.cost = 2.7
  w.state.startedAt = yesterday - HOUR
  await start($, w)

  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'range-all' })
  await ui.unmount()
  const all: Record<string, number> = {}
  for (const id of [M, K, C, SELF]) all[id] = (await paneRow($, id)).usd
  // M 1+2+1.5；K 1.15+0.80+0.17；C 2+0.25+0.5；本对话 3+0.4+0
  expect(all).toEqual({ [M]: 4.5, [K]: 2.12, [C]: 2.75, [SELF]: 3.4 })

  const back = await $.ui.mount(PANE)
  await back.press({ key: 'range-today' })
  await back.unmount()
  // 今天：M 的子代理 1.5；C 今天 1 + 0.5；本对话今天 2 + 0；K 全在今天 2.12
  expect((await paneRow($, M)).usd).toBe(1.5)
  expect((await paneRow($, C)).usd).toBe(1.5)
  expect((await paneRow($, SELF)).usd).toBe(2)
  expect((await paneRow($, K)).usd).toBe(2.12)
})

test('本对话还没写过总账就被强杀、重开后另起一本账：只和重开之后列出的用量比', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  // 第一段花了 $1（进程被强杀，没有总账）；重开后列出 $1，实时总账 1.3 → 后台 0.3，记在今天
  w.put(
    'proj-a',
    `${SELF}.jsonl`,
    line(asst(SELF, 's1', NOW - 3 * HOUR, OUT1)) + line(asst(SELF, 's2', NOW - 30 * 60_000, OUT1)),
  )
  w.state.cost = 1.3
  w.state.startedAt = NOW - HOUR
  await start($, w)
  const row = await paneRow($, SELF)
  expect(row.usd).toBe(2.3)
  expect(row.today).toBe(2.3)
})

test('平时只列活跃的项目目录，新出现的目录马上列，每 10 分钟全部列一遍', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const hot = 'c1c1c1c1-0000-0000-0000-000000000001'
  const cold = 'c2c2c2c2-0000-0000-0000-000000000002'
  const fresh = 'c3c3c3c3-0000-0000-0000-000000000003'
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-hot', `${hot}.jsonl`, line(asst(hot, 'm1', NOW - HOUR, OUT1)))
  w.put('proj-cold', `${cold}.jsonl`, line(asst(cold, 'm2', NOW - 3 * DAY, OUT1)), NOW - 3 * DAY)
  await start($, w)
  const dirsOf = (from: number) => w.lists.slice(from).map(d => d.slice(ROOT.length + 1)).sort()
  // 第一轮是全量
  expect(dirsOf(0)).toEqual(['', 'proj-a', 'proj-cold', 'proj-hot'])
  expect((await paneRow($, cold)).week).toBe(3)

  let mark = w.lists.length
  await w.clock.advance(120_000)
  expect(dirsOf(mark)).toEqual(['', 'proj-a', 'proj-hot'])

  // 别的对话在一个新目录里开了张：下一轮就能看到
  w.put('proj-new', `${fresh}.jsonl`, line(asst(fresh, 'm3', NOW, OUT1)), w.clock.now())
  mark = w.lists.length
  await w.clock.advance(120_000)
  expect(dirsOf(mark)).toEqual(['', 'proj-a', 'proj-hot', 'proj-new'])
  expect((await paneRow($, fresh)).usd).toBe(1)

  // 满 10 分钟：全部再列一遍
  mark = w.lists.length
  await w.clock.advance(360_000)
  expect(dirsOf(mark)).toContain('proj-cold')
})

test('对话多到超过列表上限时，当前对话仍然留在列表里', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - 10 * DAY, { output: 600_000 })), NOW - 10 * DAY)
  for (let i = 0; i < 305; i++) {
    const id = `f0f0f0f0-0000-0000-0000-${String(i).padStart(12, '0')}`
    w.put('proj-many', `${id}.jsonl`, line(asst(id, `m${i}`, NOW - HOUR - i * 1000, { output: 500 })))
  }
  await start($, w)
  // 一轮最多读 60 个文件，读不完的隔 2 秒接着读
  await w.clock.advance(20_000)
  expect(Object.keys(w.digests()).length).toBe(306)
  const band = await $.ui.mount(BAND)
  const text = (await band.findAll({}))[0]?.text as string
  await band.unmount()
  expect(text).toContain('本对话 ≈$12.00')
})

test('旁支提问（Side chat）并进它派生自的对话；所属对话不在了、或者当前就在旁支里，才单列', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const side = 'd1d1d1d1-0000-0000-0000-000000000001'
  const orphan = 'd2d2d2d2-0000-0000-0000-000000000002'
  const fork = 'd3d3d3d3-0000-0000-0000-000000000003'
  const copied = line(asst(OTHER, 'p1', NOW - 3 * HOUR, OUT1))
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  // 所属对话：$1
  w.put('proj-b', `${OTHER}.jsonl`, line(title(OTHER, '正经对话')) + copied)
  // 它的旁支：抄了父对话的历史，自己花了 $0.5，退出时总账 0.6（后台 0.1）
  w.put(
    'proj-b',
    `${side}.jsonl`,
    line(title(OTHER, '正经对话')) +
      copied +
      line(title(side, 'Side chat')) +
      line(derived(side, OTHER)) +
      line(title(side, 'btw: 这句话是什么意思')) +
      line(asst(side, 's1', NOW - 2 * HOUR, { output: 25_000 }, { effort: 'low' })) +
      line(ledger(side, 0.6, NOW - 2 * HOUR - 60_000)),
  )
  // 所属对话已经不在了的旁支：单列，标明是旁支
  w.put(
    'proj-b',
    `${orphan}.jsonl`,
    line(title(orphan, 'Side chat')) +
      line(derived(orphan, 'ffffffff-0000-0000-0000-00000000dead')) +
      line(title(orphan, 'btw: 没有家的旁支')) +
      line(asst(orphan, 'o1', NOW - HOUR, OUT1)),
  )
  // 改了名的分叉（不是旁支提问，标题也和来源不同）：照常单列；标题没改的分叉会并进来源（见后面的测试，用户 12-09 嫌重复）
  w.put(
    'proj-b',
    `${fork}.jsonl`,
    copied + line(derived(fork, OTHER)) + line(title(fork, '分叉出来的新对话')) + line(asst(fork, 'f1', NOW - HOUR, OUT1)),
  )
  await start($, w)

  const ui = await $.ui.mount(PANE)
  await ui.press({ key: `toggle-${OTHER}` })
  const all = await ui.findAll({})
  await ui.unmount()
  const rows = all.filter((a: any) => String(a.key).startsWith('toggle-')).map((a: any) => a.text as string)
  expect(rows.sort()).toEqual(['▸ ' + SELF.slice(0, 8), '▸ 分叉出来的新对话', '▸ 旁支：没有家的旁支', '▾ 正经对话'].sort())
  const parent = all.find((a: any) => a.key === `row-${OTHER}`)?.text as string
  // 父对话 $1 + 旁支 $0.5 + 旁支的后台 $0.1
  expect(amount(parent)).toBe(1.6)
  expect(parent).toContain('含 1 个旁支提问')
  expect(parent).toContain('Opus 5.5 · low')
  expect(parent).toContain('后台请求')
  // 合计不因为合并而变：本对话 1 + 父 1 + 旁支 0.6 + 孤儿旁支 1 + 分叉 1
  expect(amount(all.find((a: any) => a.key === 'today')?.text)).toBe(4.6)
})

test('当前就在旁支提问里：这一行单列，那一行“本对话”说的是旁支自己', async ($, on) => {
  const side = 'd1d1d1d1-0000-0000-0000-000000000001'
  const w = world(on, { now: NOW, self: side, selfDir: 'proj-b' })
  w.put('proj-b', `${OTHER}.jsonl`, line(title(OTHER, '正经对话')) + line(asst(OTHER, 'p1', NOW - 3 * HOUR, OUT1)))
  w.put(
    'proj-b',
    `${side}.jsonl`,
    line(title(side, 'Side chat')) +
      line(derived(side, OTHER)) +
      line(title(side, 'btw: 这句话是什么意思')) +
      line(asst(side, 's1', NOW - HOUR, { output: 25_000 })),
  )
  await start($, w)
  expect((await paneRow($, side)).usd).toBe(0.5)
  expect((await paneRow($, side)).text).toContain('旁支：这句话是')
  expect((await paneRow($, OTHER)).usd).toBe(1)
  const band = await $.ui.mount(BAND)
  const text = (await band.findAll({}))[0]?.text as string
  await band.unmount()
  expect(text).toContain('本对话 ≈$0.50')
})

test('Haiku 5.5 按每条请求的提示长度分档：不超过 10 万 token 用低档价，超过了整条（含缓存读写）用高档价；没单列的旧模型按同族标价', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const haiku = (id: string, u: Record<string, number>, model = 'claude-haiku-5-5') => {
    const a = asst(SELF, id, NOW - HOUR, u)
    return line({ ...a, message: { ...a.message, model } })
  }
  w.put(
    'proj-a',
    `${SELF}.jsonl`,
    // 9 万提示（1 万未缓存 + 7 万缓存读 + 1 万 5 分钟缓存写），输出 1 万：
    // 低档 $0.10/$0.50/读 $0.01：0.001 + 0.0007 + 0.00125 + 0.005 = $0.00795
    haiku('h1', { input: 10_000, cacheRead: 70_000, cache5m: 10_000, output: 10_000 }) +
      // 11 万提示（1 万 + 9 万读 + 1 万 1 小时写），输出 1 万：
      // 高档 $0.50/$2.50/读 $0.05：0.005 + 0.0045 + 0.01 + 0.025 = $0.0445
      haiku('h2', { input: 10_000, cacheRead: 90_000, cache1h: 10_000, output: 10_000 }) +
      // 正好 10 万不算超过：低档 0.01 + 0.005 = $0.015
      haiku('h3', { input: 100_000, output: 10_000 }) +
      // 表里没单列的模型落到同族那一行：Opus 4.8 $5/$25，Fable 5.1 $10/$50
      haiku('o1', { input: 100_000, output: 10_000 }, 'claude-opus-4-8') +
      haiku('f1', { input: 100_000, output: 10_000 }, 'claude-fable-5-1'),
  )
  await start($, w)

  const dg = w.digests()[SELF]
  const day = Object.keys(dg.days)[0]!
  const usd = (k: string) => dg.days[day][k].usd as number
  expect(near(usd('Haiku 5.5 · medium'), 0.00795 + 0.0445 + 0.015)).toBe(true)
  expect(near(usd('Opus 4.8 · medium'), 0.5 + 0.25)).toBe(true)
  expect(near(usd('Fable 5.1 · medium'), 1 + 0.5)).toBe(true)
  expect(w.logs).toEqual([])
})

test('同一个对话分叉出来、标题没改的新会话并成一行（顺着整串找最早那个）；当前就在分叉里时并到当前这一行', async ($, on) => {
  const root = 'e1e1e1e1-0000-0000-0000-000000000001'
  const f1 = 'e2e2e2e2-0000-0000-0000-000000000002'
  const f2 = 'e3e3e3e3-0000-0000-0000-000000000003'
  const renamed = 'e4e4e4e4-0000-0000-0000-000000000004'
  const put = (w: any) => {
    w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
    w.put('proj-m', `${root}.jsonl`, line(title(root, '总管理')) + line(asst(root, 'r1', NOW - 5 * HOUR, OUT1)))
    // 第一个分叉：抄了父对话的历史，自己 $0.5
    w.put('proj-m', `${f1}.jsonl`,
      line(title(root, '总管理')) + line(asst(root, 'r1', NOW - 5 * HOUR, OUT1)) +
      line(derived(f1, root)) + line(title(f1, '总管理')) + line(asst(f1, 'a1', NOW - 3 * HOUR, { output: 25_000 })))
    // 分叉的分叉：记录里写的来源是最早那个，$0.5
    w.put('proj-m', `${f2}.jsonl`,
      line(derived(f2, root)) + line(title(f2, '总管理')) + line(asst(f2, 'b1', NOW - 2 * HOUR, { output: 25_000 })))
    // 改了名的分叉：照常单列
    w.put('proj-m', `${renamed}.jsonl`,
      line(derived(renamed, root)) + line(title(renamed, '另一件事')) + line(asst(renamed, 'c1', NOW - 2 * HOUR, OUT1)))
  }
  const rowsOf = async () => {
    const ui = await $.ui.mount(PANE)
    const all = await ui.findAll({})
    await ui.unmount()
    return all
  }

  let w = world(on, { now: NOW, self: SELF })
  put(w)
  await start($, w)
  let all = await rowsOf()
  let names = all.filter((a: any) => String(a.key).startsWith('toggle-')).map((a: any) => a.text as string)
  expect(names.filter(n => n.includes('总管理'))).toEqual(['▸ 总管理'])
  expect(names.some(n => n.includes('另一件事'))).toBe(true)
  // 并到最早那一行：$1 + $0.5 + $0.5
  const row = all.find((a: any) => a.key === `row-${root}`)?.text as string
  expect(amount(row)).toBe(2)
  // 合计不因为合并而变：本对话 1 + 总管理一串 2 + 改名的 1
  expect(amount(all.find((a: any) => a.key === 'today')?.text)).toBe(4)
})

test('当前就在同名分叉里：整串并到当前这一行（展开、标强调色），详情里写含几个分叉', async ($, on) => {
  const root = 'e1e1e1e1-0000-0000-0000-000000000001'
  const w = world(on, { now: NOW, self: SELF, selfDir: 'proj-m' })
  w.put('proj-m', `${root}.jsonl`, line(title(root, '总管理')) + line(asst(root, 'r1', NOW - 5 * HOUR, OUT1)))
  w.put('proj-m', `${SELF}.jsonl`, line(derived(SELF, root)) + line(title(SELF, '总管理')) + line(asst(SELF, 'm0', NOW - HOUR, { output: 25_000 })))
  await start($, w)
  const ui = await $.ui.mount(PANE)
  const all = await ui.findAll({})
  await ui.unmount()
  const names = all.filter((a: any) => String(a.key).startsWith('toggle-')).map((a: any) => a.text as string)
  expect(names).toEqual(['▾ 总管理'])
  const row = all.find((a: any) => a.key === `row-${SELF}`)?.text as string
  expect(amount(row)).toBe(1.5)
  expect(row).toContain('含 1 个分叉')
})

test('同名但确实是不同的会话（每次单独启动的巡检）：名字后面加最短的区分，同一天写开始时刻，不同天写日期；时刻也一样就不加', async ($, on) => {
  const a = 'f1f1f1f1-0000-0000-0000-000000000001'
  const b = 'f2f2f2f2-0000-0000-0000-000000000002'
  const c = 'f3f3f3f3-0000-0000-0000-000000000003'
  const w = world(on, { now: NOW, self: SELF })
  const at = (h: number, m: number) => { const d = new Date(NOW); d.setHours(h, m, 0, 0); return d.getTime() }
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-p', `${a}.jsonl`, line(title(a, '睡眠耗电巡检')) + line(asst(a, 'a1', Math.min(at(9, 5), NOW - 3 * HOUR), OUT1)))
  w.put('proj-p', `${b}.jsonl`, line(title(b, '睡眠耗电巡检')) + line(asst(b, 'b1', Math.min(at(10, 40), NOW - 2 * HOUR), OUT1)))
  // 别的名字只出现一次：不加
  w.put('proj-p', `${c}.jsonl`, line(title(c, '只有一个')) + line(asst(c, 'c1', NOW - 2 * HOUR, OUT1)))
  await start($, w)
  const ui = await $.ui.mount(PANE)
  const all = await ui.findAll({})
  await ui.unmount()
  const names = all.filter((x: any) => String(x.key).startsWith('toggle-')).map((x: any) => x.text as string)
  const hm = (t: number) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
  expect(names).toContain(`▸ 睡眠耗电巡检 ${hm(Math.min(at(9, 5), NOW - 3 * HOUR))}`)
  expect(names).toContain(`▸ 睡眠耗电巡检 ${hm(Math.min(at(10, 40), NOW - 2 * HOUR))}`)
  expect(names).toContain('▸ 只有一个')
})

test('按侧栏的嵌套排（用户 12-10）：子会话缩进挂在主管下面，嵌几层缩几层；主管那一行只算它自己的', async ($, on) => {
  const boss = 'b0b0b0b0-0000-0000-0000-000000000001'
  const kid = 'b1b1b1b1-0000-0000-0000-000000000002'
  const grand = 'b2b2b2b2-0000-0000-0000-000000000003'
  const other = 'b3b3b3b3-0000-0000-0000-000000000004'
  const usd = (n: number) => ({ output: 50_000 * n })
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 5_000 })))
  w.put('proj-m', `${boss}.jsonl`, line(title(boss, '总管理')) + line(asst(boss, 'x1', NOW - HOUR, usd(3))))
  w.put('proj-m', `${kid}.jsonl`, line(title(kid, '控制中心')) + line(asst(kid, 'k1', NOW - HOUR, usd(1))))
  w.put('proj-m', `${grand}.jsonl`, line(title(grand, '远程执行管理')) + line(asst(grand, 'g1', NOW - HOUR, usd(2))))
  w.put('proj-o', `${other}.jsonl`, line(title(other, '别的事')) + line(asst(other, 'o1', NOW - HOUR, usd(2.5))))
  w.meta('s-boss', [boss])
  w.meta('s-kid', [kid], 's-boss')
  w.meta('s-grand', [grand], 's-kid')
  w.meta('s-other', [other])
  await start($, w)
  const look = async () => {
    const ui = await $.ui.mount(PANE)
    const all = await ui.findAll({})
    await ui.unmount()
    const names = all.filter((x: any) => String(x.key).startsWith('toggle-')).map((x: any) => x.text as string)
    const pad = (id: string) => (all.find((x: any) => x.key === `row-${id}`) as any)?.props.paddingLeft ?? 0
    return { names, pad, all }
  }
  const { names, pad, all } = await look()
  // 按金额排：总管理 $3 在别的事 $2.5 前面；它的子会话、孙会话紧跟着它，不按自己的金额散开
  const order = ['总管理', '控制中心', '远程执行管理', '别的事'].map(n => names.findIndex(x => x.endsWith(n)))
  expect(order.every(i => i >= 0)).toBe(true)
  expect([...order].sort((a, b) => a - b)).toEqual(order)
  expect(pad(boss)).toBe(0)
  expect(pad(kid)).toBe(1.5)
  expect(pad(grand)).toBe(3)
  expect(pad(other)).toBe(0)
  // 主管那一行只算它自己的 $3，不把下属加进去
  const texts = all.map((x: any) => x.text)
  expect(texts).toContain('≈$3.00')
  expect(texts).not.toContain('≈$6.00')

})

test('同一个侧栏会话用过的几个记录文件（/clear 以后接着开的）并成一行；读不到桌面版元数据时照旧平铺', async ($, on) => {
  const old = 'c0c0c0c0-0000-0000-0000-000000000001'
  const cur = 'c1c1c1c1-0000-0000-0000-000000000002'
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 5_000 })))
  w.put('proj-m', `${old}.jsonl`, line(title(old, '旧标题')) + line(asst(old, 'o1', NOW - 2 * HOUR, OUT1)))
  w.put('proj-m', `${cur}.jsonl`, line(title(cur, '总管理')) + line(asst(cur, 'c1', NOW - HOUR, { output: 100_000 })))
  w.meta('s-main', [cur, old])
  await start($, w)
  const ui = await $.ui.mount(PANE)
  const all = await ui.findAll({})
  await ui.unmount()
  const names = all.filter((x: any) => String(x.key).startsWith('toggle-')).map((x: any) => x.text as string)
  expect(names.filter(n => n.endsWith('总管理') || n.endsWith('旧标题')).length).toBe(1)
  expect(all.map((x: any) => x.text)).toContain('≈$3.00')
})

test('主管不在这个时间范围里（今天没用量）：子会话照样列出、顶格；孙会话照样挂在子会话下面', async ($, on) => {
  const boss = 'd0d0d0d0-0000-0000-0000-000000000001'
  const kid = 'd1d1d1d1-0000-0000-0000-000000000002'
  const grand = 'd2d2d2d2-0000-0000-0000-000000000003'
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 5_000 })))
  w.put('proj-m', `${boss}.jsonl`, line(title(boss, '总管理')) + line(asst(boss, 'x1', NOW - 3 * DAY, OUT1)), NOW - 3 * DAY)
  w.put('proj-m', `${kid}.jsonl`, line(title(kid, '控制中心')) + line(asst(kid, 'k1', NOW - HOUR, OUT1)))
  w.put('proj-m', `${grand}.jsonl`, line(title(grand, '远程执行管理')) + line(asst(grand, 'g1', NOW - HOUR, OUT1)))
  w.meta('s-boss', [boss])
  w.meta('s-kid', [kid], 's-boss')
  w.meta('s-grand', [grand], 's-kid')
  await start($, w)
  const ui = await $.ui.mount(PANE)
  const all = await ui.findAll({})
  await ui.unmount()
  const names = all.filter((x: any) => String(x.key).startsWith('toggle-')).map((x: any) => x.text as string)
  const pad = (id: string) => (all.find((x: any) => x.key === `row-${id}`) as any)?.props.paddingLeft ?? 0
  expect(names.some(n => n.endsWith('总管理'))).toBe(false)
  expect(names.some(n => n.endsWith('控制中心'))).toBe(true)
  expect(pad(kid)).toBe(0)
  expect(pad(grand)).toBe(1.5)
})

test('用户在侧栏把子会话移到了顶层（lineageDetached）：面板里也顶格，不再挂在原来的主管下面；它自己的下属照样挂着', async ($, on) => {
  const boss = 'e0e0e0e0-0000-0000-0000-000000000001'
  const moved = 'e1e1e1e1-0000-0000-0000-000000000002'
  const under = 'e2e2e2e2-0000-0000-0000-000000000003'
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 5_000 })))
  w.put('proj-m', `${boss}.jsonl`, line(title(boss, '总管理')) + line(asst(boss, 'x1', NOW - HOUR, { output: 150_000 })))
  w.put('proj-m', `${moved}.jsonl`, line(title(moved, '分流中心')) + line(asst(moved, 'm1', NOW - HOUR, OUT1)))
  w.put('proj-m', `${under}.jsonl`, line(title(under, 'Cursor')) + line(asst(under, 'u1', NOW - HOUR, OUT1)))
  w.meta('s-boss', [boss])
  w.meta('s-moved', [moved], 's-boss', { lineageDetached: true, lineageDetachedBy: 'user' })
  w.meta('s-under', [under], 's-moved')
  await start($, w)
  const ui = await $.ui.mount(PANE)
  const all = await ui.findAll({})
  await ui.unmount()
  const pad = (id: string) => (all.find((x: any) => x.key === `row-${id}`) as any)?.props.paddingLeft ?? 0
  expect(pad(boss)).toBe(0)
  expect(pad(moved)).toBe(0)
  expect(pad(under)).toBe(1.5)
})

test('主管列出来了：它在侧栏里没归档的下属，这个范围里没花钱也跟着列（整行暗色、金额写 —），逐层往下；归档的、没花钱的顶层会话不列（用户 12-10）', async ($, on) => {
  const boss = 'a1a1a1a1-0000-0000-0000-000000000001'
  const idle = 'a2a2a2a2-0000-0000-0000-000000000002'
  const idleKid = 'a3a3a3a3-0000-0000-0000-000000000003'
  const gone = 'a4a4a4a4-0000-0000-0000-000000000004'
  const lone = 'a5a5a5a5-0000-0000-0000-000000000005'
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 5_000 })))
  w.put('proj-m', `${boss}.jsonl`, line(title(boss, '总管理')) + line(asst(boss, 'x1', NOW - HOUR, OUT1)))
  // 昨天花过钱、今天没有
  w.put('proj-m', `${idle}.jsonl`, line(title(idle, 'Claude任务管理')) + line(asst(idle, 'i1', NOW - 2 * DAY, OUT1)), NOW - 2 * DAY)
  w.put('proj-m', `${idleKid}.jsonl`, line(title(idleKid, '再下一层')) + line(asst(idleKid, 'k1', NOW - 2 * DAY, OUT1)), NOW - 2 * DAY)
  w.put('proj-m', `${gone}.jsonl`, line(title(gone, '归档了的')) + line(asst(gone, 'g1', NOW - 2 * DAY, OUT1)), NOW - 2 * DAY)
  w.put('proj-m', `${lone}.jsonl`, line(title(lone, '没花钱的顶层')) + line(asst(lone, 'l1', NOW - 2 * DAY, OUT1)), NOW - 2 * DAY)
  w.meta('s-boss', [boss])
  w.meta('s-idle', [idle], 's-boss')
  w.meta('s-idlekid', [idleKid], 's-idle')
  w.meta('s-gone', [gone], 's-boss', { isArchived: true })
  w.meta('s-lone', [lone])
  // 侧栏里有、一条记录都没有的下属
  w.meta('s-new', ['ffffffff-0000-0000-0000-00000000000f'], 's-boss', { title: '刚开的下属', cwd: 'C:/work/new' })
  await start($, w)
  const ui = await $.ui.mount(PANE)
  const all = await ui.findAll({})
  await ui.unmount()
  const toggles = all.filter((x: any) => x.type === 'Button' && String(x.key).startsWith('toggle-')) as any[]
  const names = toggles.map(x => x.text as string)
  const pad = (id: string) => (all.find((x: any) => x.key === `row-${id}`) as any)?.props.paddingLeft ?? -1
  expect(names.some(n => n.endsWith('Claude任务管理'))).toBe(true)
  expect(names.some(n => n.endsWith('再下一层'))).toBe(true)
  expect(names.some(n => n.endsWith('刚开的下属'))).toBe(true)
  expect(names.some(n => n.endsWith('归档了的'))).toBe(false)
  expect(names.some(n => n.endsWith('没花钱的顶层'))).toBe(false)
  expect(pad(idle)).toBe(1.5)
  expect(pad(idleKid)).toBe(3)
  expect(pad('local_s-new')).toBe(1.5)
  // 暗色、金额写 —；有花费的主管照常
  expect(toggles.find(x => String(x.text).endsWith('Claude任务管理')).props.dimColor).toBe(true)
  expect(toggles.find(x => String(x.text).endsWith('总管理')).props.dimColor).toBeFalsy()
  expect(all.filter((x: any) => x.type === 'Text' && x.text === '—').length).toBe(3)
  // 换到「全部」：昨天那几笔算进来，就照常写金额、不暗
  const sw = await $.ui.mount(PANE)
  await sw.press({ key: 'range-all' })
  await sw.unmount()
  const ui2 = await $.ui.mount(PANE)
  const all2 = await ui2.findAll({})
  await ui2.unmount()
  const t2 = all2.filter((x: any) => x.type === 'Button' && String(x.key).startsWith('toggle-')) as any[]
  expect(t2.find(x => String(x.text).endsWith('Claude任务管理')).props.dimColor).toBeFalsy()
})

test('有桌面版元数据时，文件夹按侧栏会话自己的工作目录，不跟着最近一条回复所在的子文件夹走（12-10 真实截图里分流中心写成了 cursor）', async ($, on) => {
  const boss = 'dcdcdcdc-0000-0000-0000-00000000000d'
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 5_000 })))
  w.put(
    'proj-d',
    `${boss}.jsonl`,
    line(title(boss, '分流中心')) + line(asst(boss, 'd1', NOW - HOUR, OUT1, { cwd: 'C:/work/dispatch-center/cursor' })),
  )
  w.meta('s-dc', [boss], '', { cwd: 'C:/work/dispatch-center' })
  await start($, w)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: `toggle-${boss}` })
  const all = await ui.findAll({})
  await ui.unmount()
  const texts = all.map((x: any) => x.text)
  expect(texts).toContain('dispatch-center')
  expect(texts).not.toContain('cursor')
})
