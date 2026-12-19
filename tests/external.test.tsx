import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { PANE, ROOT, ringCells, start, world } from './kit'

const NOW = Date.parse('2026-12-17T20:21:30Z')
const FILE = ROOT.slice(0, ROOT.lastIndexOf('/')) + '/usage-bar-external.json'
const sample = {
  "updatedAt": "2026-12-17T20:10:00Z",
  "cursor": {
    "readAt": "2026-12-17T20:10:00Z",
    "usedPercent": 25.7,
    "resetsAt": "2027-01-08T00:00:00Z",
    "payAsYouGo": { "usedCents": 0, "limitCents": 20000 }
  },
  "antigravity": {
    "readAt": "2026-12-17T20:09:30Z",
    "buckets": [
      { "id": "gemini-weekly", "remainingFraction": 0.09, "resetAt": "2026-12-18T15:24:00Z" },
      { "id": "gemini-5h", "remainingFraction": 1, "resetAt": "2026-12-18T01:00:00Z" },
      { "id": "3p-weekly", "remainingFraction": 0.49, "resetAt": "2026-12-18T15:24:00Z" },
      { "id": "3p-5h", "remainingFraction": 0.8, "resetAt": "2026-12-17T23:00:00Z" }
    ]
  },
  "openai": {
    "readAt": "2026-12-17T20:10:00Z",
    "spentUsd": 2.45,
    "grantUsd": 84,
    "grantExpires": "2026-12-31T23:59:59Z",
    "nextGrantUsd": 180,
    "lagging": true
  }
}

const setup = (on: On, data?: unknown) => {
  const w = world(on, { now: NOW, self: 'aaaaaaaa-0000-0000-0000-000000000001' })
  if (data !== undefined) w.putAbsolute(FILE, typeof data === 'string' ? data : JSON.stringify(data))
  return w
}
const flat = (node: any): string => typeof node === 'string' ? node : (node?.children ?? []).map(flat).join('')
const look = async ($: any, surface = 'desktop', bodyColumns = 44, placement = 'dock') => {
  const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, placement, bodyColumns } })
  const all: any[] = await ui.findAll({})
  await ui.unmount()
  const byKey = (key: string) => all.find(a => a.key === key)
  // 官方引擎的 findAll 只给 Box 留 key，Text / Svg 没有：从 external-N 这个 Box 的 children 里取
  // 终端每项的 children 依次是：head（Box）、字符进度条（mono 的 Text）、说明行（Text）
  // 桌面每项（Box external-N）的 children 依次是：圆环 Svg、短名 Text、0–2 行说明 Text
  const items = all.filter(a => /^external-\d+$/.test(a.key))
  const isBar = (c: any) => c.type === 'Svg' || (c.type === 'Text' && c.props?.mono)
  const meter = (i: number) => byKey(`external-${i}`)?.children.find((c: any) => c.type === 'Svg')
  const walk = (node: any): any[] => typeof node === 'string' ? [] : [node, ...(node?.children ?? []).flatMap(walk)]
  /** 外部工具区里文字恰好是 text 的 Text 节点（带 props，可查颜色） */
  const cellOf = (i: number) => byKey(`external-${i}`)?.children ?? []
  const names = items.map(a => flat(a.children.find((c: any) => c.type === 'Text')))
  const lines = items.map(a => a.children.filter((c: any) => c.type === 'Text').slice(1).map(flat))
  const alts = (): string[] => items.map(a => a.children.find((c: any) => c.type === 'Svg')?.props.alt)
  const TONE_OF: Record<string, string> = { '#57AB5A': 'success', '#E0A030': 'warning', '#E5534B': 'error' }
  /** 圆环里百分比文字的颜色（和弧同色）；空圆环（读不到、没有百分比）是 undefined */
  const tone = (i: number) => TONE_OF[/<text[^>]*fill="(#[0-9A-Fa-f]+)"/.exec(meter(i)?.props.source ?? '')?.[1] ?? '']
  const ringText = (i: number) => /<text[^>]*>([^<]*)<\/text>/.exec(meter(i)?.props.source ?? '')?.[1]
  const texts = (text: string) => items.flatMap(walk).filter(a => a.type === 'Text' && flat(a) === text)
  /** 网格下面（终端：外部工具那块最后）说读数为什么旧的几行（超过 2 小时才有）；Text 没有 key，按位置取 */
  const footnotes: any[] = (byKey('rings') ?? byKey('external'))?.children.filter((c: any) => c.type === 'Text') ?? []
  const footnote = footnotes[0]
  return {
    all, byKey, meter, texts, footnote, footnotes, cellOf, names, lines, alts, tone, ringText,
    has: (text: string) => all.some(a => a.text?.includes(text)),
    heads: all.filter(a => /^external-\d+-head$/.test(a.key)).map(a => a.children.map(flat)),
    notes: items.flatMap(a => a.children.filter((c: any) => c.type === 'Text' && !isBar(c)).map(flat)),
  }
}

for (const [label, data] of [['没有文件', undefined], ['坏 JSON', '{'], ['没有服务', {}]] as const) {
  test(`${label}时不画外部工具，面板其他部分照常`, async ($, on) => {
    const w = setup(on, data)
    await start($, w)
    const v = await look($)
    expect(v.has('外部工具')).toBe(false)
    expect(!!v.byKey('rule-external')).toBe(false)
    expect(!!v.byKey('rings') || !!v.byKey('rule-rings')).toBe(false)
    expect(v.has('今日') && v.has('分组')).toBe(true)
  })
}

test('样例的四项按顺序显示，标题用最早的读数，只有前三项标时间进度', async ($, on) => {
  const w = setup(on, sample)
  await start($, w)
  const v = await look($)
  // 桌面端没有“外部工具”标题；读数 12 分钟前，不到 6 小时，网格下面不提
  expect(v.byKey('external-title')).toBeUndefined()
  expect(v.footnote).toBeUndefined()
  expect(v.byKey('external')).toBeUndefined()
  expect(v.byKey('pace')).toBeUndefined()
  expect(v.names).toEqual(['OpenAI', 'AG Gemini', 'AG 第三方', 'Cursor'])
  // 没有 usage-bar-estimates.json 时，只有带 lagging 的 OpenAI 算估算，百分比带 ≈
  expect([0, 1, 2, 3].map(i => v.ringText(i))).toEqual(['≈97%', '9%', '49%', '74%'])
  // 说明行只留最要紧的；14天3小时 到期、按量 $0.00、5 小时 0% / 20% 这些不显示，写在圆环的 alt 里
  expect(v.lines).toEqual([['剩 ≈$81'], ['↻ 19小时', '14小时用满'], ['↻ 19小时'], ['↻ 21天']])
  expect(v.alts()).toEqual([
    'OpenAI，还剩 ≈97%，剩约 $81.55，14天3小时 后到期',
    'Antigravity Gemini，还剩 9%，19小时02分 后重置，约 14小时43分 用满，5小时 剩 100%',
    'Antigravity 第三方，还剩 49%，19小时02分 后重置，5小时 剩 80%',
    'Cursor，还剩 74%，21天3小时 后重置，按量 $0.00',
  ])
  expect(!!v.byKey('rule-rings')).toBe(true)
  expect(!!v.byKey('rule-external')).toBe(false)
  const t = await look($, 'terminal')
  // 终端：标题行和外部工具横排照旧
  expect(t.byKey('external-title').children.map(flat)).toEqual(['外部工具', '12 分钟前'])
  // 终端的分隔线是一行 ─ 的字，不是带 key 的 Box
  expect(t.all.some(a => a.type === 'Text' && /^─+$/.test(a.text ?? ''))).toBe(true)
  expect(!!t.byKey('rings')).toBe(false)
  for (const i of [0, 1, 2, 3]) {
    expect(v.meter(i).props.source.includes('#BBB')).toBe(i > 0)
    expect(t.byKey(`external-${i}`).text.includes('┃')).toBe(i > 0)
  }
  // 终端照旧横排，顺序和圆环一样（12-17 用户调过：OpenAI、AG Gemini、AG 第三方、Cursor）
  expect(t.heads).toEqual([
    ['OpenAI', '≈97%'], ['Antigravity Gemini', '9%'], ['Antigravity 第三方', '49%'], ['Cursor', '74%'],
  ])
  expect(t.notes).toEqual([
    '剩约 $81.55 · 14天3小时 后到期',
    '19小时02分 后重置 · 约 14小时43分 用满',
    '5小时 剩 100%',
    '19小时02分 后重置 · 5小时 剩 80%',
    '21天3小时 后重置 · 按量 $0.00',
  ])
  expect((await look($, 'desktop', 30, 'widget')).has('外部工具')).toBe(false)
})

test('读失败又没有旧数：整格写读不到，原因写在网格下面；没额度时只报已花金额', async ($, on) => {
  const w = setup(on, { cursor: { error: '读余量超时' }, openai: { spentUsd: 4 } })
  await start($, w)
  const v = await look($)
  expect(v.names).toEqual(['OpenAI', 'Cursor'])
  expect(v.lines).toEqual([['已花 $4'], ['读不到']])
  expect(v.alts()).toEqual(['OpenAI，已花 $4.00', 'Cursor'])
  expect(flat(v.footnote)).toBe('Cursor：读余量超时')
  expect(v.footnote.props.color).toBe('warning')
  // 两个圆环都是空的：没有弧、没有百分比
  for (const i of [0, 1]) {
    expect(v.meter(i).props.source.includes('<path')).toBe(false)
    expect(v.ringText(i)).toBe('')
  }
  const t = await look($, 'terminal')
  expect(t.heads).toEqual([['OpenAI'], ['Cursor', '读不到']])
  expect(t.notes).toEqual(['已花 $4.00'])
})

test('有按量费才写上限，旧读数和按量费变黄；未知组排在 Gemini 后面', async ($, on) => {
  const w = setup(on, {
    cursor: { ...sample.cursor, payAsYouGo: { usedCents: 125, limitCents: 20000 } },
    antigravity: {
      readAt: '2026-12-16T20:21:29Z',
      buckets: [null, { id: 'other-weekly', remainingFraction: 0.6 }, sample.antigravity.buckets[0]],
    },
    openai: { spentUsd: '2' },
  })
  await start($, w)
  const v = await look($)
  expect(v.names).toEqual(['AG Gemini', 'AG other', 'Cursor'])
  expect([0, 1, 2].map(i => v.ringText(i))).toEqual(['9%', '60%', '74%'])
  expect(v.lines).toEqual([['↻ 19小时', '14小时用满'], [], ['↻ 21天', '按量 $2']])
  expect(v.alts()[2]).toBe('Cursor，还剩 74%，21天3小时 后重置，按量 $1.25 / $200.00')
  expect(v.alts()[0]).toBe('Antigravity Gemini，还剩 9%，19小时02分 后重置，约 14小时43分 用满')
  expect(v.alts()[1]).toBe('Antigravity other，还剩 60%')
  // 读数是 1 天前的：网格下面的提示用 warning 色（不是暗色）；按量费（$1.25 向上取整成 $2）也是 warning
  // 只有 AG 的读数旧（Cursor 是新的）：一家一行，AG 两组算一家
  expect(v.footnotes.map(flat)).toEqual(['AG 读数 1 天前'])
  expect(v.footnote.props.color).toBe('warning')
  expect(!!v.footnote.props.dimColor).toBe(false)
  expect(v.texts('$2')[0].props.color).toBe('warning')
})

test('每分钟只读一次，改写后下一轮更新，文件损坏时撤掉上次的读数', async ($, on) => {
  const w = setup(on, sample)
  await start($, w)
  const count = () => w.externalReads.count
  expect(count()).toBe(1)
  w.putAbsolute(FILE, JSON.stringify({ openai: { grantUsd: 5, spentUsd: 6 } }))
  await w.clock.advance(59_000)
  expect((await look($)).names.length).toBe(4)
  await w.clock.advance(1_000)
  expect(count()).toBe(2)
  const v = await look($)
  expect(v.names).toEqual(['OpenAI'])
  expect(v.ringText(0)).toBe('0%')
  expect(v.lines).toEqual([['剩 $0']])
  expect(v.alts()).toEqual(['OpenAI，还剩 0%，剩 $0.00'])
  w.putAbsolute(FILE, '{')
  await w.clock.advance(60_000)
  expect((await look($)).has('外部工具')).toBe(false)
})

test('月末回推到上月最后一天，窗口前七分之一不预测；周用量和短窗口分别上色', async ($, on) => {
  const w = world(on, { now: Date.parse('2027-03-04T00:00:00Z'), self: 'aaaaaaaa-0000-0000-0000-000000000001' })
  w.putAbsolute(FILE, JSON.stringify({
    cursor: { usedPercent: 50, resetsAt: '2027-03-31T00:00:00Z' },
    antigravity: { buckets: [
      { id: 'gemini-5h', remainingFraction: 0.2 },
      { id: 'gemini-weekly', remainingFraction: 0.4, resetAt: '2027-03-07T12:00:00Z' },
    ] },
    openai: { spentUsd: 8, grantUsd: 10 },
  }))
  await start($, w)
  const v = await look($)
  // 月末回推：窗口起点是 2 月 28 日，3 月 4 日只过了 13%，不预测；圆环上不写时间进度，只在 alt 里写重置时间
  expect(v.alts()[2]).toBe('Cursor，还剩 50%，27天0小时 后重置')
  expect(v.lines[2]).toEqual(['↻ 27天'])
  // 圆环（和圈里的百分比）按周用量 / 节奏上色；5 小时窗口的行按绝对值上色
  expect([0, 1, 2].map(i => v.tone(i))).toEqual(['error', 'error', 'warning'])
  expect(v.lines[1]).toEqual(['↻ 3天', '2天用满', '5h 剩 20%'])
  expect(v.texts('20%').map(a => a.props.color)).toEqual(['error'])
})

test('grantExpires 只写日期：按那天本地时间结束（次日 0 点）算到期，和写成那天本地 24:00 一致', async ($, on) => {
  const doc = (grantExpires: string) => ({ openai: { spentUsd: 2.45, grantUsd: 84, grantExpires } })
  const w = setup(on, doc('2026-12-31'))
  await start($, w)
  const dateOnly = (await look($)).alts()
  // 期望值用本地时间算（不带 Z 的时间串按本地时区解析），不写死时区
  const local = new Date(2026, 11, 31 + 1, 0, 0, 0)
  const pad = (n: number) => String(n).padStart(2, '0')
  const endOfDay = `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}T00:00:00`
  expect(dateOnly.length).toBe(1)
  expect(dateOnly[0]?.includes('后到期')).toBe(true)
  w.putAbsolute(FILE, JSON.stringify(doc(endOfDay)))
  await w.clock.advance(60_000) // 下一轮读到新内容；现在时间只差这 60 秒，到期时间的写法不受影响
  expect((await look($)).alts()).toEqual(dateOnly)
})

test('非有限数字不作读数，缺额度保留已花金额', async ($, on) => {
  const w = setup(on, '{"cursor":{"usedPercent":1e999},"openai":{"spentUsd":2,"grantUsd":1e999}}')
  await start($, w)
  const v = await look($)
  expect(v.names).toEqual(['OpenAI'])
  expect(v.lines).toEqual([['已花 $2']])
  expect(v.alts()).toEqual(['OpenAI，已花 $2.00'])
})

const cellsOf = (s: string) => [...s].reduce((n, ch) => n + ((ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1), 0)
// 说明行尽量都出现：按量费、5 小时窗口过半、三天内到期
const busy = {
  cursor: { ...sample.cursor, payAsYouGo: { usedCents: 125, limitCents: 20000 } },
  antigravity: { buckets: [
    { id: 'gemini-weekly', remainingFraction: 0.09, resetAt: '2026-12-18T15:24:00Z' },
    { id: 'gemini-5h', remainingFraction: 0.1, resetAt: '2026-12-18T01:00:00Z' },
    { id: '3p-weekly', remainingFraction: 0.49, resetAt: '2026-12-18T15:24:00Z' },
    { id: '3p-5h', remainingFraction: 0.05, resetAt: '2026-12-17T23:00:00Z' },
  ] },
  openai: { spentUsd: 3, grantUsd: 84, grantExpires: '2026-12-19T00:00:00Z', lagging: true },
}

// 外部工具 5 个（Cursor、AG 三组、OpenAI）再加一个每周窗口 = 6 个圆环
const six = { ...sample, antigravity: { ...sample.antigravity, buckets: [...sample.antigravity.buckets, { id: 'other-weekly', remainingFraction: 0.6 }] } }
const weekly = [{ kind: 'seven_day', percentUsed: 30, resetsAt: new Date(NOW + 84 * 3600_000).toISOString() }]

for (const [label, data, count, windows] of [['样例', sample, 4, []], ['说明行最多', busy, 4, []], ['6 个', six, 6, weekly]] as const) {
test(`desktop 的圆环网格（${label}）：每格短名和说明行估宽不超过格宽，一行格子加间隔不超过面板，20 / 30 / 44 / 64 格各排几个`, async ($, on) => {
  const over: string[] = []
  const layouts: Record<number, number[]> = {}
  const w = setup(on, data)
  w.state.rateLimits = [...windows]
  await start($, w)
  for (const columns of [20, 30, 44, 64]) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: columns } })
    const cells = await ringCells(ui)
    const all: any[] = await ui.findAll({})
    await ui.unmount()
    expect(cells.length).toBe(count)
    const fit = Math.max(1, Math.floor((columns + 1) / 10))
    const perRow = Math.ceil(count / Math.ceil(count / fit))
    const cell = Math.floor((columns - (perRow - 1)) / perRow)
    const rows = all.filter(a => /^ring-row-\d+$/.test(a.key))
    layouts[columns] = rows.map(r => r.children.length)
    expect(rows.length).toBe(Math.ceil(count / perRow))
    rows.forEach((row, r) => {
      expect(row.children.length).toBe(Math.min(perRow, count - r * perRow))
      // 格子的 width 属性就是 cell；一行的总宽 = 格宽 × 个数 + 间隔
      for (const c of row.children) expect(c.props?.width).toBe(cell)
      const width = row.children.length * cell + (row.children.length - 1)
      if (width > columns + 1e-6) over.push(`${label} ${columns} 格：一行 ${row.children.length} 个共需要 ${width} 格`)
    })
    for (const c of cells) {
      for (const text of [c.name, ...c.lines]) {
        const need = cellsOf(text) * 0.86
        if (need > cell + 1e-6) over.push(`${label} ${columns} 格：“${text}”需要 ${need} 格，格宽 ${cell}`)
      }
    }
  }
  expect(over).toEqual([])
  const expected: Record<number, Record<number, number[]>> = {
    4: { 20: [2, 2], 30: [2, 2], 44: [4], 64: [4] },
    6: { 20: [2, 2, 2], 30: [3, 3], 44: [3, 3], 64: [6] },
  }
  expect(layouts).toEqual(expected[count])
})
}

for (const [hours, text, color] of [[1, undefined, undefined], [3, '外部工具读数 3 小时前', undefined], [30, '外部工具读数 1 天前', 'warning']] as const) {
test(`外部工具的读数过了 ${hours} 小时：${text ? `圆环网格下面多一行“${text}”${color ? '，warning 色' : ''}` : '不到 2 小时，网格下面不提'}`, async ($, on) => {
  // 最早的读数是 20:09:30，现在是它之后 hours 小时多一点
  const w = world(on, { now: NOW + hours * 3600_000, self: 'aaaaaaaa-0000-0000-0000-000000000001' })
  w.putAbsolute(FILE, JSON.stringify(sample))
  w.state.rateLimits = [{ kind: 'seven_day', percentUsed: 30, resetsAt: new Date(NOW + (hours + 84) * 3600_000).toISOString() }]
  await start($, w)
  const v = await look($)
  expect(v.footnote && flat(v.footnote)).toBe(text)
  expect(v.footnote?.props.color).toBe(color)
  // 终端在外部工具那块最后写同一行
  const t = await look($, 'terminal')
  expect(t.footnote && flat(t.footnote)).toBe(text)
})
}

test('desktop 的说明行：三天内到期另起一行，按量费和 5 小时过半各写一行，颜色分别是 warning / limitColor', async ($, on) => {
  const w = setup(on, busy)
  await start($, w)
  const v = await look($)
  expect(v.names).toEqual(['OpenAI', 'AG Gemini', 'AG 第三方', 'Cursor'])
  expect(v.lines).toEqual([['剩 ≈$81', '1天 到期'], ['↻ 19小时', '14小时用满', '5h 剩 10%'], ['↻ 19小时', '5h 剩 5%'], ['↻ 21天', '按量 $2']])
  expect(v.texts('$2')[0].props.color).toBe('warning')
  expect(v.texts('1天')[0].props.color).toBe('warning')
  expect(v.texts('10%').map(a => a.props.color)).toEqual(['error'])
})

test('terminal 的外部工具每行都在面板内，名字给百分比让位', async ($, on) => {
  const w = setup(on, sample)
  await start($, w)
  const over: string[] = []
  for (let columns = 20; columns <= 64; columns++) {
    const v = await look($, 'terminal', columns)
    expect(v.heads.length).toBe(4)
    expect(v.notes.length >= 4).toBe(true)
    const check = (s: string, width: number) => {
      if (width > columns + 1e-6) over.push(`${columns} 格：“${s}”需要 ${width} 格`)
    }
    for (const [name, pct] of v.heads) check(name + ' ' + pct, cellsOf(name) + 1 + cellsOf(pct))
    const [left, right] = v.byKey('external-title').children.map(flat)
    check(left + ' ' + right, cellsOf(left) + cellsOf(right) + 1)
    for (const note of v.notes) check(note, cellsOf(note))
    for (const i of [0, 1, 2, 3]) {
      const bar = /[━┃]+/.exec(v.byKey(`external-${i}`).text)?.[0] ?? ''
      expect(bar.length > 0).toBe(true)
      check(bar, cellsOf(bar))
    }
  }
  expect(over).toEqual([])
})

test('usage-bar-estimates.json 定哪些算估算：标了的百分比和金额带 ≈，没标的不带；claude-limits 管本周这些窗口（圆环、终端横条、输入框上方那一行）', async ($, on) => {
  const w = setup(on, sample)
  w.putAbsolute(FILE.replace('usage-bar-external.json', 'usage-bar-estimates.json'),
    JSON.stringify({ 'claude-limits': true, cursor: true, antigravity: false, openai: false }))
  w.state.rateLimits = [{ kind: 'seven_day', percentUsed: 30, resetsAt: new Date(NOW + 3 * 86400000).toISOString() }]
  await start($, w)
  const v = await look($)
  expect([0, 1, 2, 3].map(i => v.ringText(i))).toEqual(['97%', '9%', '49%', '≈74%'])
  // OpenAI 没标估算：即使 JSON 里 lagging 为真，也不带 ≈
  expect(v.lines[0]).toEqual(['剩 $81'])
  const week = v.byKey('pace-seven_day')
  const ring = week?.children.find((c: any) => c.type === 'Svg')
  expect(/<text[^>]*>([^<]*)<\/text>/.exec(ring?.props.source ?? '')?.[1]).toBe('≈70%')
  const t = await look($, 'terminal')
  expect(t.heads[3]).toEqual(['Cursor', '≈74%'])
  expect(t.heads[0]).toEqual(['OpenAI', '97%'])
  expect(t.has('≈70%')).toBe(true)
})

// OpenAI 赠额有起点（periodStart）和到期日时，和别的窗口一样看节奏、做预测
// 起点 12-07 00:00Z，到期 12-31 23:59:59Z，现在 12-17 20:21Z：时间过了约 43%
const PERIOD = { grantUsd: 84, periodStart: '2026-12-07T00:00:00Z', grantExpires: '2026-12-31T23:59:59Z' }
const day = 86400_000
const elapsedOf = () => (NOW - Date.parse(PERIOD.periodStart)) / (Date.parse(PERIOD.grantExpires) - Date.parse(PERIOD.periodStart))

test('OpenAI 有 periodStart：会提前用完的变红、有时间刻度、圆环下多一行用满，终端说明和悬停提示夹在剩余和到期之间', async ($, on) => {
  const spent = 60 // 已用 71%，时间才过 43%：按这个速度约 15.2 天（从起点算）就用完，早于到期
  const w = setup(on, { openai: { ...PERIOD, spentUsd: spent } })
  await start($, w)
  const v = await look($)
  const fullAt = Date.parse(PERIOD.periodStart) + (NOW - Date.parse(PERIOD.periodStart)) * 84 / spent
  expect(fullAt).toBeLessThan(Date.parse(PERIOD.grantExpires))
  const left = fullAt - NOW // 约 4.3 天
  expect(left).toBeGreaterThan(4 * day)
  expect(left).toBeLessThan(5 * day)
  expect(v.tone(0)).toBe('error')
  expect(v.meter(0).props.source.includes('#BBB')).toBe(true)
  expect(v.lines).toEqual([['剩 $24', '4天用满']])
  expect(v.alts()[0]).toBe('OpenAI，还剩 29%，剩 $24.00，约 4天8小时 用满，14天3小时 后到期')
  const t = await look($, 'terminal')
  // 终端宽 44 格，三段放不下一行，在分隔点换行
  expect(t.notes).toEqual(['剩 $24.00 · 约 4天8小时 用满', '14天3小时 后到期'])
  expect(t.byKey('external-0').text.includes('┃')).toBe(true)
})

test('OpenAI 有 periodStart：不会用完的是绿色、有刻度、没有用满那一行；三天内到期那行仍放最后', async ($, on) => {
  const w = setup(on, { openai: { ...PERIOD, spentUsd: 20 } })
  await start($, w)
  const v = await look($)
  expect(elapsedOf()).toBeGreaterThan(0.4)
  expect(v.tone(0)).toBe('success')
  expect(v.meter(0).props.source.includes('#BBB')).toBe(true)
  expect(v.lines).toEqual([['剩 $64']])
  expect(v.alts()[0]?.includes('用满')).toBe(false)
})

test('OpenAI 有 periodStart 又三天内到期：用满一行在前，到期那行仍放最后', async ($, on) => {
  const w2 = setup(on, { openai: { grantUsd: 84, spentUsd: 80, periodStart: '2026-12-10T00:00:00Z', grantExpires: '2026-12-19T12:00:00Z' } })
  await start($, w2)
  const v2 = await look($)
  expect(v2.lines[0]?.length).toBe(3)
  expect(v2.lines[0]?.[1]?.endsWith('用满')).toBe(true)
  expect(v2.lines[0]?.[2]).toBe('1天 到期')
})

test('OpenAI 的 periodStart 只写日期：取那天本地时间 0 点，和写成本地 00:00:00 一致，不是次日 0 点', async ($, on) => {
  const doc = (periodStart: string) => ({ openai: { spentUsd: 60, grantUsd: 84, periodStart, grantExpires: '2026-12-31T23:59:59Z' } })
  const w = setup(on, doc('2026-12-07'))
  await start($, w)
  const dateOnly = (await look($)).alts()
  expect(dateOnly[0]?.includes('用满')).toBe(true)
  w.putAbsolute(FILE, JSON.stringify(doc('2026-12-07T00:00:00'))) // 不带 Z：按本地时区解析
  await w.clock.advance(60_000)
  expect((await look($)).alts()).toEqual(dateOnly)
  w.putAbsolute(FILE, JSON.stringify(doc('2026-12-08T00:00:00')))
  await w.clock.advance(60_000)
  expect((await look($)).alts()).not.toEqual(dateOnly)
})

for (const extra of [{}, { periodStart: 'x' }, { periodStart: '2027-01-05' }]) {
test(`OpenAI 缺 periodStart（${JSON.stringify(extra)}，或起点不早于到期日）：和以前一样，按绝对值上色、没有刻度、不预测`, async ($, on) => {
  {
    const w = setup(on, { openai: { grantUsd: 84, spentUsd: 60, grantExpires: '2026-12-31T23:59:59Z', ...extra } })
    await start($, w)
    const v = await look($)
    // 已用 71% 只到 limitColor 的警告档，不会因为节奏变红
    expect(v.tone(0)).toBe('warning')
    expect(v.meter(0).props.source.includes('#BBB')).toBe(false)
    expect(v.lines).toEqual([['剩 $24']])
    expect((await look($, 'terminal')).byKey('external-0').text.includes('┃')).toBe(false)
  }
})
}

const pay = (payAsYouGo: unknown) => ({ cursor: { ...sample.cursor, payAsYouGo } })
for (const [payAsYouGo, note, lines] of [
    [{ mode: 'disabled', usedCents: 0, limitCents: null }, '21天3小时 后重置 · 按量 已关', ['↻ 21天']],
    [{ mode: 'disabled', usedCents: 250, limitCents: null }, '21天3小时 后重置 · 按量 $2.50（已关）', ['↻ 21天', '按量 $3']],
    [{ usedCents: 0, limitCents: null }, '21天3小时 后重置 · 按量 $0.00', ['↻ 21天']],
    [{ usedCents: 125, limitCents: 20000 }, '21天3小时 后重置 · 按量 $1.25 / $200.00', ['↻ 21天', '按量 $2']],
    [{ mode: 'enabled', usedCents: 0, limitCents: 20000 }, '21天3小时 后重置 · 按量 $0.00', ['↻ 21天']],
  ] as const) {
test(`cursor 按量计费 ${JSON.stringify(payAsYouGo)}：带 mode、limitCents 为 null 不出错；已关写「已关」，关之前花过的写金额加（已关）；老格式不变`, async ($, on) => {
    const w = setup(on, pay(payAsYouGo))
    await start($, w)
    const v = await look($)
    expect(v.names).toEqual(['Cursor'])
    expect(v.lines).toEqual([lines])
    expect(v.alts()[0]).toBe(`Cursor，还剩 74%，${note.replace(' · ', '，')}`)
    expect((await look($, 'terminal')).notes).toEqual([note])
})
}

test('cursor 关了按量但关之前花过：圆环下「按量 $N」仍是黄字', async ($, on) => {
  const w = setup(on, pay({ mode: 'disabled', usedCents: 250, limitCents: null }))
  await start($, w)
  expect((await look($)).texts('$3')[0].props.color).toBe('warning')
})

test('整份取不到（fetchError）：网格下面写原因，旧数字照留', async ($, on) => {
  const w = world(on, { now: NOW + 3 * 3600_000, self: 'aaaaaaaa-0000-0000-0000-000000000001' })
  w.putAbsolute(FILE, JSON.stringify({ ...sample, fetchError: '台式连不上（关机、睡眠或断网）' }))
  await start($, w)
  const v = await look($)
  expect(v.names).toEqual(['OpenAI', 'AG Gemini', 'AG 第三方', 'Cursor'])
  expect(v.footnotes.map(flat)).toEqual(['外部工具读数 3 小时前：台式连不上（关机、睡眠或断网）'])
  expect(v.footnote.props.color).toBe('warning')
  const t = await look($, 'terminal')
  expect(t.footnotes.map(flat)).toEqual(['外部工具读数 3 小时前：台式连不上（关机、睡眠或断网）'])
})

test('读数还新时 fetchError 不提；某一家读失败但留着旧数：数照常显示，超过 2 小时才写那一家的原因', async ($, on) => {
  const old = new Date(NOW - 3 * 3600_000).toISOString()
  const w = setup(on, { ...sample, cursor: { ...sample.cursor, readAt: old, error: '读余量超时', triedAt: sample.cursor.readAt } })
  await start($, w)
  const v = await look($)
  expect(v.names).toEqual(['OpenAI', 'AG Gemini', 'AG 第三方', 'Cursor'])
  expect(v.ringText(3)).toBe('74%')
  expect(v.footnotes.map(flat)).toEqual(['Cursor 读数 3 小时前：读余量超时'])
  expect(v.footnote.props.color).toBe('warning')

  w.putAbsolute(FILE, JSON.stringify({ ...sample, fetchError: '台式连不上（关机、睡眠或断网）' }))
  await w.clock.advance(60_000)
  expect((await look($)).footnotes).toEqual([])
})

test('重置时间已经过了、新读数还没到：圈下写已重置，不写 ↻ 0分钟', async ($, on) => {
  const w = world(on, { now: Date.parse('2026-12-18T16:00:00Z'), self: 'aaaaaaaa-0000-0000-0000-000000000001' })
  w.putAbsolute(FILE, JSON.stringify(sample))
  await start($, w)
  const v = await look($)
  expect(v.lines[1]).toEqual(['已重置'])
  expect(v.lines[2]).toEqual(['已重置'])
  expect(v.alts()[1]).toContain('已重置，等下次读数')
  expect(v.has('0分钟')).toBe(false)
})

test('面板开着时取回外部读数：fetchedAt 旧了才跑 usage-bar-external-refresh.json 里的命令，10 分钟内不重跑，没有这个文件就不跑', async ($, on) => {
  const runs: string[][] = []
  on('process.run', (_, e: any) => {
    runs.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '' } as never }
  })
  const REFRESH = FILE.replace('usage-bar-external.json', 'usage-bar-external-refresh.json')
  const w = setup(on, { ...sample, fetchedAt: new Date(NOW - 2 * 3600_000).toISOString() })
  w.store.set('pane', 'full')
  await start($, w)
  await w.clock.advance(60_000)
  expect(runs).toEqual([])
  w.putAbsolute(REFRESH, JSON.stringify({ argv: ['bash', 'export.sh'] }))
  await w.clock.advance(60_000)
  expect(runs).toEqual([['bash', 'export.sh']])
  await w.clock.advance(5 * 60_000)
  expect(runs.length).toBe(1)
  // 有窗口过了重置时间、但文件 10 分钟内刚取过（别的对话取的）：不跑
  w.putAbsolute(FILE, JSON.stringify({ ...sample, cursor: { ...sample.cursor, resetsAt: new Date(NOW).toISOString() }, fetchedAt: new Date(NOW + 8 * 60_000).toISOString() }))
  await w.clock.advance(6 * 60_000)
  expect(runs.length).toBe(1)
  // 同样过了重置、文件已经旧过 10 分钟：跑
  w.putAbsolute(FILE, JSON.stringify({ ...sample, cursor: { ...sample.cursor, resetsAt: new Date(NOW).toISOString() }, fetchedAt: new Date(NOW - 15 * 60_000).toISOString() }))
  await w.clock.advance(60_000)
  expect(runs.length).toBe(2)
  // 取回后文件是新的：过了 10 分钟也不再跑
  w.putAbsolute(FILE, JSON.stringify({ ...sample, fetchedAt: new Date(NOW + 13 * 60_000).toISOString() }))
  await w.clock.advance(10 * 60_000)
  expect(runs.length).toBe(2)
  // 面板关了：再旧也不跑
  w.store.set('pane', 'off')
  w.putAbsolute(FILE, JSON.stringify({ ...sample, fetchedAt: new Date(NOW - 5 * 3600_000).toISOString() }))
  await w.clock.advance(20 * 60_000)
  expect(runs.length).toBe(2)
})
