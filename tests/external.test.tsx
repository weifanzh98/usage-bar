import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { PANE, ROOT, start, world } from './kit'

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
  // 每项的 children 依次是：head（Box）、进度条（桌面是 Svg，终端是 mono 的 Text）、说明行（Text）
  const items = all.filter(a => /^external-\d+$/.test(a.key))
  const isBar = (c: any) => c.type === 'Svg' || (c.type === 'Text' && c.props?.mono)
  const meter = (i: number) => byKey(`external-${i}`)?.children.find((c: any) => c.type === 'Svg')
  const walk = (node: any): any[] => typeof node === 'string' ? [] : [node, ...(node?.children ?? []).flatMap(walk)]
  /** 外部工具区里文字恰好是 text 的 Text 节点（带 props，可查颜色） */
  const texts = (text: string) => walk(byKey('external')).filter(a => a.type === 'Text' && flat(a) === text)
  return {
    all, byKey, meter, texts,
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
    expect(v.has('今日') && v.has('分组')).toBe(true)
  })
}

test('样例的四项按顺序显示，标题用最早的读数，只有前三项标时间进度', async ($, on) => {
  const w = setup(on, sample)
  await start($, w)
  const v = await look($)
  expect(v.byKey('external-title').children.map(flat)).toEqual(['外部工具', '12 分钟前'])
  expect(v.heads).toEqual([
    ['Cursor', '26%'], ['Antigravity Gemini', '91%'], ['Antigravity 第三方', '51%'], ['OpenAI', '3%'],
  ])
  expect(v.notes).toEqual([
    '21天3小时 后重置 · 按量 $0.00',
    '19小时02分 后重置 · 5小时 0%',
    '19小时02分 后重置 · 5小时 20%',
    '剩约 $81.55 · 14天3小时 后到期',
  ])
  expect(!!v.byKey('rule-external')).toBe(true)
  const t = await look($, 'terminal')
  for (const i of [0, 1, 2, 3]) {
    expect(v.meter(i).props.source.includes('#BBB')).toBe(i < 3)
    expect(t.byKey(`external-${i}`).text.includes('┃')).toBe(i < 3)
  }
  expect((await look($, 'desktop', 30, 'widget')).has('外部工具')).toBe(false)
})

test('错误只占一行，不回显错误内容；没额度时只报已花金额', async ($, on) => {
  const w = setup(on, { cursor: { ...sample.cursor, error: '不可公开' }, openai: { spentUsd: 4 } })
  await start($, w)
  const v = await look($)
  expect(v.heads).toEqual([['Cursor', '读不到'], ['OpenAI']])
  expect(v.notes).toEqual(['已花 $4.00'])
  expect(v.has('不可公开')).toBe(false)
  expect(v.all.some(a => /^external-\d+$/.test(a.key) && a.children.some((c: any) => c.type === 'Svg'))).toBe(false)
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
  expect(v.heads).toEqual([['Cursor', '26%'], ['Antigravity Gemini', '91%'], ['Antigravity other', '40%']])
  expect(v.notes).toEqual(['21天3小时 后重置 · 按量 $1.25 / $200.00', '19小时02分 后重置'])
  for (const text of ['1 天前', '$1.25']) {
    const item = v.texts(text)[0]
    expect(item.props.color).toBe('warning')
    expect(!!item.props.dimColor).toBe(false)
  }
})

test('每分钟只读一次，改写后下一轮更新，文件损坏时撤掉上次的读数', async ($, on) => {
  const w = setup(on, sample)
  await start($, w)
  const count = () => w.externalReads.count
  expect(count()).toBe(1)
  w.putAbsolute(FILE, JSON.stringify({ openai: { grantUsd: 5, spentUsd: 6 } }))
  await w.clock.advance(59_000)
  expect((await look($)).heads.length).toBe(4)
  await w.clock.advance(1_000)
  expect(count()).toBe(2)
  const v = await look($)
  expect(v.heads).toEqual([['OpenAI', '120%']])
  expect(v.notes).toEqual(['剩 $0.00'])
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
  expect(v.meter(0).props.alt).toBe('已用 50%，时间过了 13%')
  const colors = (text: string) => v.texts(text).map(a => a.props.color)
  expect(colors('50%')).toEqual(['warning'])
  expect(colors('60%')).toEqual(['error'])
  expect(colors('80%')).toEqual(['error', 'error'])
})

test('grantExpires 只写日期：按那天本地时间结束（次日 0 点）算到期，和写成那天本地 24:00 一致', async ($, on) => {
  const doc = (grantExpires: string) => ({ openai: { spentUsd: 2.45, grantUsd: 84, grantExpires } })
  const w = setup(on, doc('2026-12-31'))
  await start($, w)
  const dateOnly = (await look($)).notes
  // 期望值用本地时间算（不带 Z 的时间串按本地时区解析），不写死时区
  const local = new Date(2026, 11, 31 + 1, 0, 0, 0)
  const pad = (n: number) => String(n).padStart(2, '0')
  const endOfDay = `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}T00:00:00`
  expect(dateOnly.length).toBe(1)
  expect(dateOnly[0].includes('后到期')).toBe(true)
  w.putAbsolute(FILE, JSON.stringify(doc(endOfDay)))
  await w.clock.advance(60_000) // 下一轮读到新内容；现在时间只差这 60 秒，到期时间的写法不受影响
  expect((await look($)).notes).toEqual(dateOnly)
})

test('非有限数字不作读数，缺额度保留已花金额', async ($, on) => {
  const w = setup(on, '{"cursor":{"usedPercent":1e999},"openai":{"spentUsd":2,"grantUsd":1e999}}')
  await start($, w)
  const v = await look($)
  expect(v.heads).toEqual([['OpenAI']])
  expect(v.notes).toEqual(['已花 $2.00'])
})

for (const surface of ['desktop', 'terminal']) {
  test(`${surface} 的外部工具每行都在面板内，名字给百分比让位`, async ($, on) => {
    const w = setup(on, sample)
    await start($, w)
    const terminal = surface === 'terminal'
    const cells = (s: string) => [...s].reduce((n, ch) => n + ((ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1), 0)
    const small = terminal ? 1 : 0.86
    const over: string[] = []
    for (let columns = 20; columns <= 64; columns++) {
      const v = await look($, surface, columns)
      expect(v.heads.length).toBe(4)
      expect(v.notes.length >= 4).toBe(true)
      const check = (s: string, width: number) => {
        if (width > columns + 1e-6) over.push(`${columns} 格：“${s}”需要 ${width} 格`)
      }
      for (const [name, pct] of v.heads) check(name + ' ' + pct, cells(name) + 1 + cells(pct))
      const [left, right] = v.byKey('external-title').children.map(flat)
      check(left + ' ' + right, (cells(left) + cells(right)) * small + 1)
      for (const note of v.notes) check(note, cells(note) * small)
      if (terminal) {
        for (const i of [0, 1, 2, 3]) {
          const bar = /[━┃]+/.exec(v.byKey(`external-${i}`).text)?.[0] ?? ''
          expect(bar.length > 0).toBe(true)
          check(bar, cells(bar))
        }
      }
    }
    expect(over).toEqual([])
  })
}
