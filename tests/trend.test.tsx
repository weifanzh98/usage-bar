// 用量走势：每个每周窗口的实测百分比，变了才记一个点；面板最下方画成折线图，可以看一轮或一个月、往前翻。
import { expect, test } from 'claude-code/testing'

import { PANE, asst, line, start, title, world } from './kit'

const NOW = Date.parse('2026-12-02T12:00:00.000Z')
const SELF = 'aaaaaaaa-0000-0000-0000-000000000001'
const HOUR = 3600_000
const DAY = 24 * HOUR
const WEEK = 7 * DAY
const at = (t: number) => new Date(t).toISOString()

const setup = async ($: any, on: any) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 5_000 })))
  return w
}
const chart = async ($: any, surface: 'desktop' | 'terminal' = 'desktop') => {
  const ui = await $.ui.mount({ ...PANE, surface })
  const box = await ui.find({ key: 'trend' })
  // 走势图是带坐标裁剪区的那张图（进度条也是矢量图）
  const svg = (await ui.findAll({})).find((a: any) => a.type === 'Svg' && String(a.props.source).includes('clipPath')) as any
  // 图的替代文字以选中的那一段开头，比如 11/29–12/6 或 2026年11月
  const label = (svg?.props.alt as string | undefined)?.split(' ')[0]
  await ui.unmount()
  return { text: (box?.text ?? '') as string, source: (svg?.props.source ?? '') as string, alt: svg?.props.alt as string, label, isShown: !!box }
}
const press = async ($: any, key: string) => {
  const ui = await $.ui.mount(PANE)
  await ui.press({ key })
  await ui.unmount()
}

test('百分比变了才记一个点；没变时每半小时只更新一次“最后看到”', async ($, on) => {
  const w = await setup($, on)
  const reset = NOW + 84 * HOUR
  w.state.rateLimits = [{ kind: 'seven_day', percentUsed: 10.2, resetsAt: at(reset) }]
  await start($, w)
  await w.clock.advance(6_000)
  const first = w.store.get('history') as any[]
  expect(first.length).toBe(1)
  expect(first[0].kind).toBe('seven_day')
  expect(first[0].r).toBe(reset)
  // 这一轮开始后 84 小时 = 5040 分钟，取整 10%
  expect(first[0].p).toEqual([5040, 10])

  w.state.rateLimits = [{ kind: 'seven_day', percentUsed: 12.4, resetsAt: at(reset) }]
  await w.clock.advance(60_000)
  const second = (w.store.get('history') as any[])[0]
  expect(second.p.length).toBe(4)
  expect(second.p[3]).toBe(12)
  const seen = second.seen

  // 没变：几分钟内存档不动
  await w.clock.advance(5 * 60_000)
  expect((w.store.get('history') as any[])[0].seen).toBe(seen)
  expect((w.store.get('history') as any[])[0].p.length).toBe(4)
  // 半小时后更新最后看到的时间，点数不变
  await w.clock.advance(30 * 60_000)
  const third = (w.store.get('history') as any[])[0]
  expect(third.seen > seen).toBe(true)
  expect(third.p.length).toBe(4)
  expect(w.logs).toEqual([])
})

test('面板最下方的走势图：这一轮的折线、均匀线、按此速度的预测；终端里是方块字', async ($, on) => {
  const w = await setup($, on)
  const reset = NOW + 84 * HOUR
  const start0 = reset - WEEK
  // 之前记下的这一轮：开始 1 天时 15%，2 天时 25%
  w.store.set('history', [
    { kind: 'seven_day', r: reset, seen: NOW - HOUR, p: [1440, 15, 2880, 25] },
    { kind: 'seven_day_Fable', r: reset, seen: NOW - HOUR, p: [1440, 20, 2880, 30] },
  ])
  w.state.rateLimits = [{ kind: 'seven_day', percentUsed: 30, resetsAt: at(reset) }]
  await start($, w)
  await w.clock.advance(6_000)
  const c = await chart($)
  expect(c.isShown).toBe(true)
  const fmt = (t: number) => `${new Date(t).getMonth() + 1}/${new Date(t).getDate()}`
  expect(c.label).toBe(`${fmt(start0)}–${fmt(reset)}`)
  // 两个窗口各一条线，图例写着最后的百分比
  // 「本周」是中性的浅灰，Fable 是蓝色
  expect(c.source).toContain('stroke="#D0D0D0"')
  expect(c.source).toContain('stroke="#5B95CF"')
  expect(c.source).toContain('本周 30%')
  expect(c.source).toContain('Fable 30%')
  // 均匀线和预测
  expect(c.source).toContain('stroke-dasharray="3 3"')
  expect(c.source).toContain('stroke-dasharray="1 4"')
  // 悬停能看到每个点
  expect(c.source).toContain('<title>')
  expect(c.source).toContain('本周 15%')
  expect(c.alt).toContain('本周 30%')
  // 第一个周期没有更早的，也没有更新的
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ key: 'trend-older' })).toBeFalsy()
  expect(await ui.find({ key: 'trend-newer' })).toBeFalsy()
  await ui.unmount()

  const t = await chart($, 'terminal')
  expect(t.source).toBe('')
  expect(t.text).toContain('本周')
  expect(/[▁▂▃▄▅▆▇█]/.test(t.text)).toBe(true)
  expect(w.logs).toEqual([])
})

test('往前翻一轮；切到月视图，重置处标出那一轮最后到了多少', async ($, on) => {
  const w = await setup($, on)
  const reset = NOW + 84 * HOUR
  const prev = reset - WEEK
  w.store.set('history', [
    { kind: 'seven_day', r: prev, seen: prev - HOUR, p: [600, 5, 5000, 40, 9000, 77] },
    { kind: 'seven_day', r: reset, seen: NOW, p: [60, 2, 4000, 20] },
  ])
  w.state.rateLimits = [{ kind: 'seven_day', percentUsed: 20, resetsAt: at(reset) }]
  await start($, w)
  await w.clock.advance(6_000)
  expect((await chart($)).source).toContain('本周 20%')
  await press($, 'trend-older')
  const older = await chart($)
  expect(older.source).toContain('本周 77%')
  expect(older.source).not.toContain('stroke-dasharray="1 4"')
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ key: 'trend-newer' })).toBeTruthy()
  expect(await ui.find({ key: 'trend-older' })).toBeFalsy()
  await ui.unmount()
  await press($, 'trend-newer')
  expect((await chart($)).source).toContain('本周 20%')

  await press($, 'chart-month')
  const month = await chart($)
  expect(month.label).toBe('2026年12月')
  // 上一轮在 11 月 29 日 0 点重置……这个月里只有这一轮的一部分
  await press($, 'trend-older')
  const nov = await chart($)
  expect(nov.label).toBe('2026年11月')
  expect(nov.source).toContain('>77%<')
  expect(w.logs).toEqual([])
})

test('没有任何记录、也没有每周窗口时不画走势图', async ($, on) => {
  const w = await setup($, on)
  await start($, w)
  await w.clock.advance(6_000)
  expect((await chart($)).isShown).toBe(false)
})

test('有走势图时列表默认只列 6 个，当前对话排在后面也会换上来并展开；按“其余”全部列出、按“收起”收回来', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  // 本对话最便宜，按费用排在最后
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 1_000 })))
  const reset = NOW + 84 * HOUR
  for (let i = 0; i < 20; i++) {
    const id = `eeeeeeee-0000-0000-0000-${String(i).padStart(12, '0')}`
    w.put('proj-b', `${id}.jsonl`, line(asst(id, `x${i}`, NOW - 2 * HOUR, { output: 10_000 * (i + 1) })))
  }
  w.store.set('history', [{ kind: 'seven_day', r: reset, seen: NOW - HOUR, p: [1440, 15] }])
  w.state.rateLimits = [{ kind: 'seven_day', percentUsed: 20, resetsAt: at(reset) }]
  await start($, w)
  await w.clock.advance(6_000)
  const rowsOf = async () => {
    const ui = await $.ui.mount(PANE)
    const all = await ui.findAll({})
    await ui.unmount()
    const toggles = all.filter((a: any) => a.type === 'Button' && String(a.key).startsWith('toggle-'))
    return {
      rows: toggles.length,
      last: String(toggles.at(-1)?.key),
      hasCard: all.some((a: any) => a.type === 'Text' && String(a.text).startsWith('合计≈')),
      hasMore: all.some((a: any) => a.type === 'Button' && a.key === 'more'),
    }
  }
  expect(await rowsOf()).toEqual({ rows: 6, last: `toggle-${SELF}`, hasCard: true, hasMore: true })
  await press($, 'more')
  expect((await rowsOf()).rows).toBe(21)
  // 全部列出以后有“收起”，按了回到 6 个
  await press($, 'less')
  expect(await rowsOf()).toEqual({ rows: 6, last: `toggle-${SELF}`, hasCard: true, hasMore: true })
  await press($, 'more')
  // 换个范围又回到默认的 6 个
  await press($, 'range-week')
  expect((await rowsOf()).rows).toBe(6)
  expect(w.logs).toEqual([])
})

test('有走势图时只折顶层会话：主管列出来了，下属金额再小也跟着列，不折进「其余」（用户 12-10）', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 900_000 })))
  const reset = NOW + 84 * HOUR
  const boss = 'f0f0f0f0-0000-0000-0000-000000000001'
  w.put('proj-m', `${boss}.jsonl`, line(title(boss, '总管理')) + line(asst(boss, 'b', NOW - 2 * HOUR, { output: 800_000 })))
  w.meta('boss', [boss])
  const kids: string[] = []
  for (let i = 0; i < 3; i++) {
    const id = `f1f1f1f1-0000-0000-0000-${String(i).padStart(12, '0')}`
    kids.push(id)
    w.put('proj-m', `${id}.jsonl`, line(title(id, `下属${i}`)) + line(asst(id, `k${i}`, NOW - 2 * HOUR, { output: 1_000 * (i + 1) })))
    w.meta(`kid${i}`, [id], 'boss')
  }
  for (let i = 0; i < 10; i++) {
    const id = `eeeeeeee-0000-0000-0000-${String(i).padStart(12, '0')}`
    w.put('proj-b', `${id}.jsonl`, line(asst(id, `x${i}`, NOW - 2 * HOUR, { output: 100_000 + 10_000 * i })))
  }
  w.store.set('history', [{ kind: 'seven_day', r: reset, seen: NOW - HOUR, p: [1440, 15] }])
  w.state.rateLimits = [{ kind: 'seven_day', percentUsed: 20, resetsAt: at(reset) }]
  await start($, w)
  await w.clock.advance(6_000)
  const ui = await $.ui.mount(PANE)
  const all = await ui.findAll({})
  await ui.unmount()
  const keys = all.filter((a: any) => a.type === 'Button' && String(a.key).startsWith('toggle-')).map((a: any) => String(a.key).slice(7))
  // 6 个顶层：本对话、总管理（连同 3 个下属，最便宜的 $0.02 也在）、再 4 个
  expect(keys.length).toBe(9)
  for (const k of kids) expect(keys).toContain(k)
  expect(keys.indexOf(kids[0]!)).toBeGreaterThan(keys.indexOf(boss))
  const more = all.find((a: any) => a.type === 'Button' && a.key === 'more') as any
  expect(String(more?.props.label ?? more?.text)).toContain('其余 6 个')
})
