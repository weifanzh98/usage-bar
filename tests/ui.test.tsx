// 面板和输入框上方那一行：显示什么、按了以后变成什么、跨对话的开关怎么同步。
import { expect, test } from 'claude-code/testing'

import { paceCells, BAND, PANE, amount, asst, line, start, title, world } from './kit'

const NOW = Date.parse('2026-12-02T12:00:00.000Z')
const SELF = 'aaaaaaaa-0000-0000-0000-000000000001'
const HOUR = 3600_000

/** 面板里圆环网格中每周窗口那几格的文字（每格：短名、圆环里的百分比、说明行；连在一起） */
const paceText = async ($: any) => {
  const ui = await $.ui.mount(PANE)
  const cells = await paceCells(ui)
  await ui.unmount()
  // 每格依次：短名、圆环里的百分比、说明行
  return cells.map(c => c.name + (c.pct ?? '') + c.lines.join('')).join('')
}
const sid = (i: number) => `dddddddd-0000-0000-0000-${String(i).padStart(12, '0')}`

/** 画一次面板，把看到的东西取出来 */
const look = async ($: any) => {
  const ui = await $.ui.mount(PANE)
  const all = await ui.findAll({})
  await ui.unmount()
  const texts = all.filter((a: any) => a.type === 'Text').map((a: any) => a.text as string)
  const buttons = all.filter((a: any) => a.type === 'Button')
  return {
    texts,
    rows: buttons.filter((b: any) => String(b.key).startsWith('toggle-')).map((b: any) => b.text as string),
    // 当前对话那一行：箭头是强调色
    current: buttons
      .filter((b: any) => String(b.key).startsWith('toggle-') && JSON.stringify(b).includes('"color":"claude"'))
      .map((b: any) => b.text as string),
    folders: buttons.filter((b: any) => String(b.key).startsWith('open-')).map((b: any) => b.text as string),
    buttonKeys: buttons.map((b: any) => b.key as string),
    label: (key: string) => buttons.find((b: any) => b.key === key)?.text as string | undefined,
    has: (text: string) => all.some((a: any) => (a.text as string | undefined)?.includes(text)),
  }
}
const press = async ($: any, key: string) => {
  const ui = await $.ui.mount(PANE)
  await ui.press({ key })
  await ui.unmount()
}

/** 26 个对话：本对话 + 25 个别的，分在两个文件夹，金额各不相同 */
const many = (w: ReturnType<typeof world>) => {
  w.put('proj-a', `${SELF}.jsonl`, line(title(SELF, '本对话')) + line(asst(SELF, 'm0', NOW - HOUR, { output: 5_000 })))
  for (let i = 1; i <= 25; i++) {
    const id = sid(i)
    const cwd = i <= 15 ? 'C:\\Users\\u\\甲项目' : 'C:\\Users\\u\\乙项目'
    w.put(
      i <= 15 ? 'proj-1' : 'proj-2',
      `${id}.jsonl`,
      line(title(id, `对话${i}`)) + line(asst(id, `m${i}`, NOW - i * 60_000, { output: 50_000 * i }, { cwd })),
    )
  }
}

test('列表按费用排序、全部列出，不折叠', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  many(w)
  await start($, w)

  const v = await look($)
  expect(v.rows.length).toBe(26)
  // 最贵的在最前
  expect(v.rows[0]).toBe('▸ 对话25')
  expect(v.rows[9]).toBe('▸ 对话16')
  expect(v.buttonKeys).not.toContain('more')
  // 当前对话默认展开，箭头用强调色标出
  expect(v.rows.at(-1)).toBe('▾ 本对话')
  expect(v.current).toEqual(['▾ 本对话'])
})

test('切到按最近排序、点开别的对话、再收起', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  many(w)
  await start($, w)

  await press($, 'sort')
  let v = await look($)
  expect(v.label('sort')).toBe('最近')
  expect(v.rows[0]).toBe('▸ 对话1')
  expect(w.store.get('prefs')).toEqual({ range: 'today', sort: 'recent', isGrouped: false })

  await press($, `toggle-${sid(1)}`)
  v = await look($)
  expect(v.rows[0]).toBe('▾ 对话1')
  expect(v.has('甲项目')).toBe(true)
  expect(v.has('Opus 5.5 · medium')).toBe(true)
  await press($, `toggle-${sid(1)}`)
  v = await look($)
  expect(v.rows[0]).toBe('▸ 对话1')
  expect(v.has('Opus 5.5 · medium')).toBe(false)
})

test('按文件夹分组：先看文件夹小计，点进去看里面的对话，再返回', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  many(w)
  await start($, w)

  await press($, 'group')
  let v = await look($)
  expect(v.label('group')).toBe('分组')
  expect(v.rows).toEqual([])
  // 乙项目：对话 16..25 合计 $205；甲项目：对话 1..15 合计 $120；本对话在 proj
  expect(v.folders).toEqual(['▸ 乙项目 · 10 个', '▸ 甲项目 · 15 个', '▸ proj · 1 个'])

  await press($, 'open-甲项目')
  v = await look($)
  expect(v.buttonKeys).toContain('back')
  expect(v.rows.length).toBe(15)
  expect(v.rows[0]).toBe('▸ 对话15')
  expect(v.label('more')).toBeUndefined()

  await press($, 'back')
  v = await look($)
  expect(v.folders.length).toBe(3)

  await press($, 'group')
  v = await look($)
  expect(v.rows.length).toBe(26)
})

test('别的对话改了范围、排序、分组，这边几秒内跟上并回到第一页', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  many(w)
  // 面板是开着的（只有开着时才去对这几项设置）
  w.store.set('pane', 'full')
  await start($, w)
  expect((await look($)).rows.length).toBe(26)

  w.store.set('prefs', { range: 'all', sort: 'recent', isGrouped: false })
  await w.clock.advance(5_000)
  const v = await look($)
  expect(v.label('sort')).toBe('最近')
  expect(v.rows.length).toBe(26)
  // 「全部」这个范围会多出一行合计
  expect(v.texts).toContain('全部')

  // 存储里的坏值不理会
  w.store.set('prefs', { range: 'forever', sort: 3, isGrouped: 'yes' })
  await w.clock.advance(5_000)
  expect((await look($)).label('sort')).toBe('最近')
})

test('还没有任何记录时面板和那一行都能画出来', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  await start($, w)
  const v = await look($)
  // 一轮扫完了还是什么都没有：说“暂无”，不是“正在读取”
  expect(v.has('暂无用量记录')).toBe(true)
  expect(v.has('正在读取对话记录')).toBe(false)
  expect(v.rows).toEqual([])

  const band = await $.ui.mount(BAND)
  const text = (await band.findAll({}))[0]?.text
  await band.unmount()
  expect(text).toContain('限额：等待首次响应')
  expect(text).toContain('本对话')
  expect(w.logs).toEqual([])
})

test('输入框上方那一行：限额、本对话、今日合计，数字和面板一致', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.state.cost = 1.5
  w.state.rateLimits = [
    { kind: 'five_hour', percentUsed: 0.4 },
    { kind: 'seven_day', percentUsed: 82, resetsAt: new Date(NOW + 26 * HOUR + 5 * 60_000).toISOString() },
    { kind: 'seven_day_fable', percentUsed: 55, resetsAt: new Date(NOW - 60_000).toISOString() },
  ]
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 50_000 })))
  w.put('proj-b', `${sid(1)}.jsonl`, line(asst(sid(1), 'm1', NOW - HOUR, { output: 100_000 })))
  await start($, w)

  const band = await $.ui.mount(BAND)
  const all = await band.findAll({})
  await band.unmount()
  const text = all[0]?.text as string
  expect(text).toContain('5 小时 ━━━━━━━━ 100%')
  expect(text).toContain('本周 ━━━━━━━━ 18% ↻ 1天2小时')
  // 按模型的窗口不放在这一行，在面板的本周期进度里；已经过了重置时间的不再显示旧百分比
  expect(text).not.toContain('Fable')
  expect(await paceText($)).toContain('Fable已重置')
  // 本对话只写金额；输出、输入、缓存读在面板的详情卡里，今日合计也不在这一行（面板顶上有）
  expect(text).toContain('本对话 ≈$1.50')
  expect(text).not.toContain('输出')
  expect(text).not.toContain('缓存读')
  expect(text).not.toContain('今日')
  // 本对话的总费用是强调的（加粗、上色；用量太少估不出周额度，按美元：$1.50 绿）
  const own = all.find((a: any) => a.type === 'Text' && a.text === '≈$1.50') as any
  expect(own.props.weight).toBe('semibold')
  expect(own.props.color).toBe('success')
  // 5 小时按绝对值（<50 绿）；本周按节奏：82% 而时间已过约 85%，绿
  const colors = all
    .filter((a: any) => a.type === 'Text' && /^(<1|[0-9]+)%$/.test((a.text ?? '').trim()))
    .map((a: any) => a.props?.color)
  expect(colors).toEqual(['success', 'success'])

  const ui = await $.ui.mount(PANE)
  expect(amount((await ui.find({ key: `row-${SELF}` }))?.text)).toBe(1.5)
  expect(amount((await ui.find({ key: 'today' }))?.text)).toBe(3.5)
  await ui.unmount()
})

test('/usage-all 是全局开关：开、关、小组件、别的对话改了这边跟上', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  await start($, w)
  const run = (args: string) => $.command.run({ command: 'usage-all', args } as never)

  expect(w.panes()).toEqual([])
  let r: any = await run('')
  expect(r.text).toContain('已打开')
  // 回执只给人看，不进模型的上下文
  expect(r.isTextDisplayOnly).toBe(true)
  expect(w.store.get('pane')).toBe('full')
  expect(w.panes().map(p => p.id)).toEqual(['usage-all'])
  expect((w.opened.at(-1) as any).placement).toBeUndefined()

  // 定时同步不会把已经开着的面板关了又开
  const opens = w.opened.length
  await w.clock.advance(15_000)
  expect(w.opened.length).toBe(opens)

  r = await run('')
  expect(r.text).toContain('已关闭')
  expect(w.store.get('pane')).toBe('off')
  expect(w.panes()).toEqual([])

  r = await run('mini')
  expect(w.store.get('pane')).toBe('mini')
  expect((w.opened.at(-1) as any).placement).toBe('widget')
  // 从小组件换成完整面板：先关再开
  r = await run('')
  expect(w.store.get('pane')).toBe('full')
  expect((w.opened.at(-1) as any).placement).toBeUndefined()
  expect(w.panes().length).toBe(1)

  // （用户点 ✕ 的那条路测试工具模拟不了：它没法以“用户”的身份发起关闭）

  // 别的对话打开了：这边 5 秒内跟上
  w.store.set('pane', 'full')
  await w.clock.advance(5_000)
  expect(w.panes().map(p => p.id)).toEqual(['usage-all'])

  // 别的对话关掉了：这边也关
  w.store.set('pane', 'off')
  await w.clock.advance(5_000)
  expect(w.panes()).toEqual([])
  expect(w.logs).toEqual([])
})

test('没有界面接着的会话不去开面板', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.state.surfaces = []
  w.store.set('pane', 'full')
  await start($, w)
  await w.clock.advance(15_000)
  expect(w.opened).toEqual([])
})

test('小组件形式只画今日合计和今天花得最多的几个', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  many(w)
  await start($, w)
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, placement: 'widget' } })
  const all = await ui.findAll({})
  await ui.unmount()
  const text = all[0]?.text as string
  expect(text).toContain('今日 ≈$325.10')
  expect(text).toContain('对话25 ≈$25.00')
  expect(text).toContain('另有 22 个')
  expect(all.some((a: any) => a.type === 'Button')).toBe(false)
})

test('很长的标题、表情符号、已删除标记都不会把一行撑破', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const long = sid(1)
  const emoji = sid(2)
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 50_000 })))
  w.put('proj-a', `${long}.jsonl`, line(title(long, '一二三四五六七八九十'.repeat(5))) + line(asst(long, 'm1', NOW - HOUR, { output: 50_000 })))
  w.put('proj-a', `${emoji}.jsonl`, line(title(emoji, '😀'.repeat(40))) + line(asst(emoji, 'm2', NOW - HOUR, { output: 50_000 })))
  await start($, w)
  const v = await look($)
  for (const row of v.rows) {
    // 30 格宽的面板：标题按钮 + 间距 + 金额（≈$1.00，6 个窄字符）不超过一行；汉字和表情按 1.6 格算
    const width = [...row].reduce((n, ch) => n + ((ch.codePointAt(0) ?? 0) > 0x2e7f ? 1.6 : 0.85), 0)
    expect(width + 1 + 6 * 0.85 <= 30).toBe(true)
    // 表情不会被从中间切开
    expect(row.includes('\ufffd')).toBe(false)
    expect(/[\ud800-\udbff]$/.test(row.replace('…', ''))).toBe(false)
  }
  expect(v.rows.some((r: string) => r.endsWith('…'))).toBe(true)
})

test('限额读数在对话之间共享：取更新的那份，闲着的对话手里的旧读数盖不掉新的', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const reset = new Date(NOW + 5 * HOUR).toISOString()
  const bandText = async () => {
    const band = await $.ui.mount(BAND)
    const text = (await band.findAll({}))[0]?.text as string
    await band.unmount()
    return text
  }
  const stored = () => (w.store.get('limits') as any).list
  // 别的对话已经报过 15%；这个对话手里是很久以前的 4%（比如刚重载）：不能把 15% 盖成 4%
  w.store.set('limits', { at: NOW - 1000, list: [{ kind: 'seven_day', percentUsed: 15, resetsAt: reset }] })
  w.state.rateLimits = [{ kind: 'seven_day', percentUsed: 4, resetsAt: reset }]
  await start($, w)
  expect(await bandText()).toContain('本周 ━━━━━━━━ 85%')
  expect(stored()).toEqual([{ kind: 'seven_day', percentUsed: 15, resetsAt: reset }])

  // 别的对话又报了更高的读数（重置时间差了几百毫秒，还是同一个窗口）：这边 5 秒内跟上
  w.store.set('limits', {
    at: w.clock.now(),
    list: [{ kind: 'seven_day', percentUsed: 80, resetsAt: new Date(NOW + 5 * HOUR + 400).toISOString() }],
  })
  await w.clock.advance(5_000)
  expect(await bandText()).toContain('本周 ━━━━━━━━ 20%')
  await w.clock.advance(120_000)
  expect(stored()[0].percentUsed).toBe(80)

  // 这边发了新请求，读数变成 83%，还多了一个 5 小时窗口：汇总后发布出去
  w.state.rateLimits = [
    { kind: 'seven_day', percentUsed: 83, resetsAt: reset },
    { kind: 'five_hour', percentUsed: 12, resetsAt: new Date(NOW + 2 * HOUR).toISOString() },
  ]
  await w.clock.advance(60_000)
  expect(stored().map((l: any) => [l.kind, l.percentUsed])).toEqual([
    ['five_hour', 12],
    ['seven_day', 83],
  ])
  expect(await bandText()).toContain('5 小时 ━━━━━━━━ 88%')

  // 窗口重置后的新读数百分比更低、重置时间更晚：以新窗口为准
  const nextReset = new Date(NOW + 7 * 24 * HOUR).toISOString()
  w.store.set('limits', { at: w.clock.now(), list: [{ kind: 'seven_day', percentUsed: 2, resetsAt: nextReset }] })
  await w.clock.advance(5_000)
  expect(await bandText()).toContain('本周 ━━━━━━━━ 98%')
  // 这边手里那份旧窗口的 83% 也不会再把它盖回去
  await w.clock.advance(120_000)
  expect(stored().find((l: any) => l.kind === 'seven_day').percentUsed).toBe(2)

  // 引擎不再报任何窗口、存档里又是坏数据：保留现有显示，不回到“等待首次响应”
  w.state.rateLimits = []
  w.store.set('limits', { at: w.clock.now(), list: 'nope' })
  await w.clock.advance(60_000)
  expect(await bandText()).not.toContain('等待首次响应')
  expect(w.logs).toEqual([])
})

test('这边按排序时，不会把别的对话刚改的范围用这边的旧值盖回去', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  many(w)
  await start($, w)
  // 别的对话刚把范围改成 7 天，这边还没来得及同步（面板显示的还是今日）
  w.store.set('prefs', { range: 'week', sort: 'cost', isGrouped: false })
  await press($, 'sort')
  expect(w.store.get('prefs')).toEqual({ range: 'week', sort: 'recent', isGrouped: false })
  // 这边的显示也跟到 7 天
  const ui = await $.ui.mount(PANE)
  const week = JSON.stringify(await ui.find({ key: 'range-week' }))
  await ui.unmount()
  expect(week).toContain('underline')
})

test('对话换了工作目录：面板里的文件夹名跟着变；按最近排序看的是最后一条回复的时间', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const a = sid(1)
  const b = sid(2)
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - 5 * HOUR, { output: 50_000 })))
  // 甲：最后一条回复在 3 小时前，但文件 1 分钟前被动过（比如退出时写了一行总账）
  w.put(
    'proj-a',
    `${a}.jsonl`,
    line(title(a, '甲')) +
      line(asst(a, 'm1', NOW - 4 * HOUR, { output: 50_000 }, { cwd: 'C:\\Users\\u\\旧目录' })) +
      line(asst(a, 'm2', NOW - 3 * HOUR, { output: 50_000 }, { cwd: 'C:\\Users\\u\\新目录' })),
    NOW - 60_000,
  )
  // 乙：最后一条回复在 1 小时前
  w.put('proj-a', `${b}.jsonl`, line(title(b, '乙')) + line(asst(b, 'm3', NOW - HOUR, { output: 50_000 })), NOW - HOUR)
  await start($, w)
  await press($, 'sort')
  await press($, `toggle-${a}`)
  const v = await look($)
  expect(v.rows).toEqual(['▸ 乙', '▾ 甲', '▸ ' + SELF.slice(0, 8)])
  expect(v.current).toEqual(['▸ ' + SELF.slice(0, 8)])
  expect(v.has('新目录')).toBe(true)
  expect(v.has('旧目录')).toBe(false)
  expect(v.has('3 小时前')).toBe(true)
})

test('文件夹列表也跟着排序开关走', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  many(w)
  await start($, w)
  await press($, 'group')
  expect((await look($)).folders[0]).toBe('▸ 乙项目 · 10 个')
  await press($, 'sort')
  // 按最近：甲项目里有 1 分钟前的对话，本对话是 1 小时前，乙项目最近的是 16 分钟前
  expect((await look($)).folders).toEqual(['▸ 甲项目 · 15 个', '▸ 乙项目 · 10 个', '▸ proj · 1 个'])
})

test('全部列出时份额条每一段都画得出来', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  many(w)
  // 本对话换成六种份额：30 / 25 / 20 / 15 / 6（并进“其他”）/ 4（后台请求）
  const shares: [string, number][] = [
    ['a', 30],
    ['b', 25],
    ['c', 20],
    ['d', 15],
    ['e', 6],
  ]
  w.put(
    'proj-a',
    `${SELF}.jsonl`,
    line(title(SELF, '本对话')) +
      shares.map(([effort, usd]) => line(asst(SELF, `s-${effort}`, NOW - HOUR, { output: 50_000 * usd }, { effort }))).join(''),
  )
  w.state.cost = 100
  await start($, w)

  const v = await look($)
  expect(v.rows.length).toBe(26)
  // 桌面端的份额条是矢量图：六段，各段颜色互不相同
  const ui2 = await $.ui.mount(PANE)
  const share = (await ui2.findAll({})).find((a: any) => a.type === 'Svg' && String(a.props.alt).includes('其他')) as any
  await ui2.unmount()
  // 桌面端的份额条是矢量图：六段，按模型定色（同一个模型的几段颜色深浅不同或相同），后台请求和「其他」是灰的
  const fills = [...String(share?.props.source).matchAll(/fill="(#[0-9A-F]+)"/g)].map(m => m[1])
  expect(fills.length).toBe(6)
  expect(fills).toContain('#BDBDBD')

  // 终端里 26 格的份额条：8 / 6 / 5 / 4 / 2 / 1，哪一段都不为零
  const term = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const texts = (await term.findAll({})).filter((a: any) => a.type === 'Text').map((a: any) => a.text as string)
  await term.unmount()
  const bars: string[] = texts.filter((t: string) => /^━+$/.test(t))
  expect(bars.some(t => t.length === 26)).toBe(true)
  expect(bars.filter(t => t.length < 26).map(t => t.length)).toEqual([8, 6, 5, 4, 2, 1])
  expect(v.has('后台请求')).toBe(true)
  expect(v.has('其他')).toBe(true)
})

test('对话换了（/clear 或进程内切换）：几秒内认出新的当前对话', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const next = sid(7)
  w.put('proj-a', `${SELF}.jsonl`, line(title(SELF, '旧对话')) + line(asst(SELF, 'm0', NOW - HOUR, { output: 50_000 })))
  w.put('proj-a', `${next}.jsonl`, line(title(next, '新对话')) + line(asst(next, 'm1', NOW - 60_000, { output: 50_000 })))
  await start($, w)
  expect((await look($)).current).toEqual(['▾ 旧对话'])
  w.state.selfPath = `C:/Users/u/.claude/projects/proj-a/${next}.jsonl`
  await w.clock.advance(5_000)
  const v = await look($)
  expect(v.current).toEqual(['▾ 新对话'])
  expect(v.rows).toContain('▸ 旧对话')
})

test('面板里展开一个对话：第一行右边是“合计 金额”（小号字），即使它和所选范围的金额一样', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  // 昨天 $30，今天 $1：所选范围（今日）是 $1，整场是 $31
  w.put(
    'proj-a',
    `${SELF}.jsonl`,
    line(title(SELF, '跨天的对话')) +
      line(asst(SELF, 'm0', NOW - 26 * HOUR, { output: 1_500_000 })) +
      line(asst(SELF, 'm1', NOW - HOUR, { output: 50_000 })),
  )
  w.put('proj-a', `${sid(1)}.jsonl`, line(title(sid(1), '只有今天')) + line(asst(sid(1), 'm2', NOW - HOUR, { output: 100_000 })))
  await start($, w)

  const total = async (id: string) => {
    const ui = await $.ui.mount(PANE)
    const row = await ui.find({ key: `row-${id}` })
    await ui.unmount()
    const json = JSON.stringify(row)
    // “合计 金额”是一段字，样式就在它附近
    const at = json.lastIndexOf('累计≈')
    const after = json.slice(at, at + 400)
    return { text: row?.text as string, isHeading: after.includes('"size":"heading"'), color: /"color":"(\w+)"/.exec(after)?.[1] }
  }
  const self = await total(SELF)
  expect(self.text).toContain('▾ 跨天的对话≈$1.00proj累计≈$31.00')
  // 合计的金额和“合计”两个字一样是小号字；没有每周限额时不上色
  expect(self.isHeading).toBe(false)
  expect(self.color).toBeUndefined()

  await press($, `toggle-${sid(1)}`)
  const other = await total(sid(1))
  expect(other.text).toContain('▾ 只有今天≈$2.00proj累计≈$2.00')
  expect(other.color).toBeUndefined()
})

test('按模型的每周限额：用引擎代持的凭证问账号用量接口，汇进那一行；几个对话合起来 3 分钟问一次', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const reset = new Date(NOW + 30 * HOUR).toISOString()
  // 引擎自己只报“全部模型”的每周窗口
  w.state.rateLimits = [{ kind: 'seven_day', percentUsed: 26, resetsAt: reset }]
  w.state.plan = {
    five_hour: { utilization: 12.34, resets_at: new Date(NOW + 2 * HOUR).toISOString() },
    seven_day: { utilization: 27, resets_at: reset },
    seven_day_opus: { utilization: 53, resets_at: reset },
    seven_day_sonnet: null,
    extra_usage: { is_enabled: false, utilization: 99 },
    // 真实接口里按模型的窗口是这样给的
    limits: [
      { kind: 'weekly_all', group: 'weekly', percent: 27, resets_at: reset, scope: null },
      { kind: 'weekly_scoped', group: 'weekly', percent: 61, resets_at: reset, scope: { model: { id: null, display_name: 'Fable' }, surface: null } },
      { kind: 'mystery', group: 'monthly', percent: 5, resets_at: reset, scope: null },
    ],
  }
  await start($, w)
  const band = await $.ui.mount(BAND)
  const text = (await band.findAll({}))[0]?.text as string
  await band.unmount()
  expect(text).toContain('5 小时 ━━━━━━━━ 88%')
  expect(text).toContain('本周 ━━━━━━━━ 73%')
  // 按模型的窗口在面板里
  expect(text).not.toContain('Fable')
  const pace = await paceText($)
  expect(pace).toContain('Opus47%')
  expect(pace).toContain('Fable39%')
  expect(text + pace).not.toContain('mystery')
  expect(text).not.toContain('extra')
  // 只发给 Anthropic 自己的域名，带的是引擎给的凭证句柄
  expect(w.fetches).toEqual([
    { url: 'https://api.anthropic.com/api/oauth/usage', auth: 'handle-1', headers: { 'anthropic-beta': 'oauth-2025-04-20' } },
  ])
  // 3 分钟内不再问；过了才问第二次
  await w.clock.advance(120_000)
  expect(w.fetches.length).toBe(1)
  await w.clock.advance(120_000)
  expect(w.fetches.length).toBe(2)
  // 别的对话刚问过（存档里有时间）：这边就不问了
  w.store.set('planAt', w.clock.now())
  await w.clock.advance(170_000)
  expect(w.fetches.length).toBe(2)
  expect(w.logs).toEqual([])
})

test('面板里的本周期进度：已用对比时间过了多少；满一天才预测，按此速度到重置约多少、或者多久后用满', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const at = (h: number) => new Date(NOW + h * HOUR).toISOString()
  w.state.rateLimits = [
    // 窗口过了一半（还剩 84 小时）：用了 30%，按此速度到重置约 60%，比时间进度慢，绿
    { kind: 'seven_day', percentUsed: 30, resetsAt: at(84) },
    // 同样过了一半却用了 80%：按此速度再过 21 小时（共 84 × 100/80 = 105 小时）用满，红
    { kind: 'seven_day_fable', percentUsed: 80, resetsAt: at(84) },
    // 刚开始 2 小时：只比进度，不预测
    { kind: 'seven_day_opus', percentUsed: 5, resetsAt: at(166) },
  ]
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 5_000 })))
  await start($, w)
  const ui = await $.ui.mount(PANE)
  const cells = await paceCells(ui)
  await ui.unmount()
  // 桌面端每个窗口一格圆环：百分比和预测写在 Svg 的 alt 里，说明行最多两行（重置倒计时只取最大单位、用满时间）
  const cell = (kind: string) => cells.find(c => c.key === `pace-${kind}`)!
  const all = cell('seven_day')
  const fable = cell('seven_day_fable')
  const opus = cell('seven_day_opus')
  expect(cells.map(c => c.key)).toEqual(['pace-seven_day_fable', 'pace-seven_day_opus', 'pace-seven_day'])
  expect([all.name, all.pct, all.lines]).toEqual(['本周', '70%', ['↻ 3天']])
  expect(all.alt).toBe('本周，还剩 70%，3天12小时 后重置，按此速度重置时约 60%')
  expect([fable.name, fable.pct, fable.lines]).toEqual(['Fable', '20%', ['↻ 3天', '21小时用满']])
  expect(fable.alt).toBe('Fable，还剩 20%，3天12小时 后重置，约 21小时 用满')
  expect([opus.name, opus.pct, opus.lines]).toEqual(['Opus', '95%', ['↻ 6天']])
  expect(opus.alt).toBe('Opus，还剩 95%，6天22小时 后重置')
  expect(opus.alt).not.toContain('按此速度')
  expect(opus.alt).not.toContain('用满')
  // 圆环里百分比的颜色和弧同色：绿、红、绿
  const tint = (c: { source: string }) => /<text[^>]*fill="(#[0-9A-Fa-f]+)"/.exec(c.source)?.[1]
  expect([tint(all), tint(fable), tint(opus)]).toEqual(['#57AB5A', '#E5534B', '#57AB5A'])
  // 输入框那一行只有 5 小时和本周
  const band = await $.ui.mount(BAND)
  const text = (await band.findAll({}))[0]?.text as string
  await band.unmount()
  expect(text).toContain('本周 ━━━━━━━━ 70%')
  expect(text).not.toContain('Fable')
  expect(text).not.toContain('Opus')
})

test('用量接口问不到超过 15 分钟：圆环网格下面写「Claude 限额读数 N 分钟前：原因」，黄色；问到了自动消失', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const reset = new Date(NOW + 30 * HOUR).toISOString()
  w.state.rateLimits = [{ kind: 'seven_day', percentUsed: 26, resetsAt: reset }]
  w.state.plan = { limits: [{ kind: 'weekly_scoped', group: 'weekly', percent: 61, resets_at: reset, scope: { model: { id: null, display_name: 'Fable' }, surface: null } }] }
  await start($, w)
  const notes = async (surface: any = 'desktop') => {
    const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, placement: 'dock', bodyColumns: 44 } })
    const all: any[] = await ui.findAll({})
    await ui.unmount()
    const flat = (n: any): string => typeof n === 'string' ? n : (n?.children ?? []).map(flat).join('')
    const box = all.find(a => a.key === (surface === 'terminal' ? 'pace' : 'rings'))
    return (box?.children ?? []).filter((c: any) => c.type === 'Text').map((c: any) => [flat(c), c.props.color ?? 'dim'])
  }
  expect(await notes()).toEqual([])
  // 断网：旧数留着，14 分钟时还不提
  w.state.planStatus = 'throw'
  await w.clock.advance(14 * 60_000)
  expect(await notes()).toEqual([])
  await w.clock.advance(3 * 60_000)
  expect(await notes()).toEqual([['Claude 限额读数 17 分钟前：问不到用量接口（断网或超时）', 'warning']])
  expect((await notes('terminal'))).toEqual([['Claude 限额读数 17 分钟前：问不到用量接口（断网或超时）', 'warning']])
  // 接口回错误码：原因跟着变
  w.state.planStatus = 503
  await w.clock.advance(3 * 60_000)
  expect((await notes())[0]?.[0]).toBe('Claude 限额读数 20 分钟前：用量接口回了 503')
  // 恢复：这一行消失
  w.state.planStatus = 200
  await w.clock.advance(3 * 60_000)
  expect(await notes()).toEqual([])
})
