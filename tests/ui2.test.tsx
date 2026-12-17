// 第二轮复核确认的界面问题，每条配一个（或几个）回归测试：没带重置时间的限额读数、写不进存档的设置、
// 排着队处理的按键、详情卡片每一行的宽度、空状态、进位的边界、截成半个的表情；
// 最后六条补的是上一版测试没有真正守住的几处显示。
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { paceCells, BAND, DAY, PANE, ROOT, asst, line, start, title, world } from './kit'

const NOW = Date.parse('2026-12-02T12:00:00.000Z')
const SELF = 'aaaaaaaa-0000-0000-0000-000000000001'
const HOUR = 3600_000
const sid = (i: number) => `dddddddd-0000-0000-0000-${String(i).padStart(12, '0')}`
const iso = (ts: number) => new Date(ts).toISOString()
/** 本地日期 YYYY-MM-DD：面板上和摘要里的日期都按本地日历 */
const localDay = (ts: number) => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 在某个界面上画一次，把画出来的元素全取出来 */
const draw = async ($: any, target: unknown): Promise<any[]> => {
  const ui = await $.ui.mount(target)
  const all = await ui.findAll({})
  await ui.unmount()
  return all
}
const paneOn = (surface: 'desktop' | 'terminal', bodyColumns: number) => ({ ...PANE, surface, props: { ...PANE.props, bodyColumns } })
/** 一个元素里画出来的全部文字 */
const flat = (node: any): string => (typeof node === 'string' ? node : ((node?.children ?? []) as unknown[]).map(flat).join(''))

/** 画一次面板 */
const look = async ($: any, target: unknown = PANE) => {
  const all = await draw($, target)
  const texts = all.filter(a => a.type === 'Text')
  const buttons = all.filter(a => a.type === 'Button')
  return {
    texts: texts.map(a => a.text as string),
    rows: buttons.filter(b => String(b.key).startsWith('toggle-')).map(b => b.text as string),
    buttonKeys: buttons.map(b => b.key as string),
    label: (key: string) => buttons.find(b => b.key === key)?.text as string | undefined,
    /** 带着这个 key 的元素（某一行、某一格）里的文字 */
    textOf: (key: string) => all.find(a => a.key === key)?.text as string | undefined,
    has: (text: string) => all.some(a => (a.text as string).includes(text)),
    /** 正好写着这段文字的那些 Text 各是什么颜色 */
    colors: (text: string) => texts.filter(a => a.text === text).map(a => a.props.color as string | undefined),
  }
}
/** 按面板里的按钮；一次给几个就是同时按（上一下还没处理完，下一下已经按下去了） */
const press = async ($: any, ...keys: string[]) => {
  const ui = await $.ui.mount(PANE)
  await Promise.all(keys.map(key => ui.press({ key })))
  await ui.unmount()
}
/** 输入框上方那一行的文字 */

/** 面板里圆环网格中每周窗口那几格的文字（每格：短名、圆环里的百分比、说明行；连在一起） */
const paceText = async ($: any) => {
  const ui = await $.ui.mount(PANE)
  const cells = await paceCells(ui)
  await ui.unmount()
  // 每格依次：短名、圆环里的百分比、说明行
  return cells.map(c => c.name + (c.pct ?? '') + c.lines.join('')).join('')
}
const bandText = async ($: any) => ((await draw($, BAND))[0]?.text ?? '') as string

/** 26 个对话：本对话 $0.10 + 25 个别的（第 i 个 $i、i 分钟前），前 15 个在甲项目，后 10 个在乙项目 */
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

// ───────── 没带重置时间的限额读数 ─────────

test('没带重置时间的限额读数只在本对话里显示，跟着来源能降下去，不写进共享存档', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  // 网关之类的来源报的额度窗口没有重置时间：先是 120%，额度调高以后降到 5%
  w.state.rateLimits = [{ kind: 'spend_limit', percentUsed: 120 }]
  await start($, w)
  expect(await bandText($)).toContain('spend_limit ━━━━━━━━ 0%')
  w.state.rateLimits = [{ kind: 'spend_limit', percentUsed: 5 }]
  await w.clock.advance(60_000)
  expect(await bandText($)).toContain('spend_limit ━━━━━━━━ 95%')
  // 分不出新旧的读数不进存档：进去了就只升不降，别的对话也跟着卡在已用 120%
  expect(w.store.has('limits')).toBe(false)
})

test('存档里旧版本留下的没带重置时间的读数不再作数：压不住新读数，带时间的读数一来就把它们清出存档', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  // 旧版本把没带重置时间的读数也写进存档，而且只升不降：几天前留下的 90% 和 91%
  w.store.set('limits', {
    at: NOW - 5 * DAY,
    list: [
      { kind: 'five_hour', percentUsed: 90 },
      { kind: 'seven_day', percentUsed: 91 },
    ],
  })
  const reset = iso(NOW + 167 * HOUR)
  // 这边手里的新读数：5 小时 3%（没带时间），本周 3%（带时间）
  w.state.rateLimits = [
    { kind: 'five_hour', percentUsed: 3 },
    { kind: 'seven_day', percentUsed: 3, resetsAt: reset },
  ]
  await start($, w)
  await w.clock.advance(60_000)
  // 两个窗口都是新读数，照常按 5 小时、本周的顺序排；带时间的那个有倒计时
  expect(await bandText($)).toContain('5 小时 ━━━━━━━━ 97%本周 ━━━━━━━━ 97% ↻ 6天22小时')
  expect((w.store.get('limits') as any).list).toEqual([{ kind: 'seven_day', percentUsed: 3, resetsAt: reset }])
})

test('手里没带时间的读数只在那种窗口没有还在走的带时间读数时才顶上：过期的不再显示“已重置”，还在走的不会被它盖掉', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const stored = {
    at: NOW - 2 * HOUR,
    list: [
      // 上一轮 5 小时窗口，一小时前就过了重置时间
      { kind: 'five_hour', percentUsed: 91, resetsAt: iso(NOW - HOUR) },
      // 本周窗口还在走
      { kind: 'seven_day', percentUsed: 40, resetsAt: iso(NOW + 30 * HOUR) },
    ],
  }
  w.store.set('limits', stored)
  // 这边手里两种窗口都没带重置时间：5 小时 3%，本周 95%
  w.state.rateLimits = [
    { kind: 'five_hour', percentUsed: 3 },
    { kind: 'seven_day', percentUsed: 95 },
  ]
  await start($, w)
  await w.clock.advance(60_000)
  const text = await bandText($)
  expect(text).toContain('5 小时 ━━━━━━━━ 97%')
  expect(text).not.toContain('已重置')
  expect(text).toContain('本周 ━━━━━━━━ 60% ↻')
  // 存档原样没动：没带时间的读数既没混进去，也没引得谁去改写它
  expect(w.store.get('limits')).toEqual(stored)
})

test('账号用量接口对还没开始走的窗口答 0%、不给重置时间：显示 0% 而不是一直“已重置”；真的用起来以后换成带时间的读数', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const past = iso(NOW - HOUR)
  w.store.set('limits', {
    at: NOW - 2 * HOUR,
    list: [
      { kind: 'five_hour', percentUsed: 90, resetsAt: past },
      { kind: 'seven_day_opus', percentUsed: 55, resetsAt: past },
    ],
  })
  w.state.plan = { five_hour: { utilization: 0, resets_at: null }, seven_day_opus: { utilization: 0, resets_at: null } }
  await start($, w)
  await w.clock.advance(5_000)
  let text = await bandText($)
  expect(text).toContain('5 小时 ━━━━━━━━ 100%')
  expect(await paceText($)).toBe('Opus100%')
  expect(text).not.toContain('已重置')

  // 窗口真的开始走了：接口带回新一轮的重置时间（3 分钟问一次）
  const next = [iso(NOW + 5 * HOUR), iso(NOW + 7 * DAY)]
  w.state.plan = { five_hour: { utilization: 2, resets_at: next[0] }, seven_day_opus: { utilization: 1, resets_at: next[1] } }
  await w.clock.advance(240_000)
  text = await bandText($)
  expect(text).toContain('5 小时 ━━━━━━━━ 98% ↻')
  expect(await paceText($)).toContain('Opus99%')
  expect((w.store.get('limits') as any).list).toEqual([
    { kind: 'five_hour', percentUsed: 2, resetsAt: next[0] },
    { kind: 'seven_day_opus', percentUsed: 1, resetsAt: next[1] },
  ])
})

// ───────── 范围 / 排序 / 分组：写不进存档、别处刚改过、连着按 ─────────

test('排序写不进存档时只改这边的显示：过了同步也不会被改回去、页数不动；别的对话之后再改设置，这边照样跟上', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  many(w)
  const stored = { range: 'today', sort: 'cost', isGrouped: false }
  w.store.set('pane', 'full')
  w.store.set('prefs', stored)
  await start($, w)
  expect((await look($)).rows.length).toBe(26)

  w.failSets.add('prefs')
  await press($, 'sort')
  // 刚按完、过了一次同步（5 秒）、过了一分钟：都是这边按出来的样子，存档里还是原来那份
  for (const wait of [0, 5_000, 60_000]) {
    await w.clock.advance(wait)
    const v = await look($)
    expect([v.label('sort'), v.rows.length, w.store.get('prefs')]).toEqual(['最近', 26, stored])
  }

  // 存档又能写了，别的对话把范围改成 7 天：这边 5 秒内跟上，排序也回到存档里的按费用
  w.failSets.clear()
  w.store.set('prefs', { range: 'week', sort: 'cost', isGrouped: false })
  await w.clock.advance(5_000)
  const v = await look($)
  expect([v.label('sort'), v.rows.length]).toEqual(['费用', 26])
  expect(JSON.stringify((await draw($, PANE)).find(a => a.key === 'range-week'))).toContain('underline')
  // 写不进去只是悄悄退回到“只改这边”，不往对话里报错
  expect(w.logs).toEqual([])
})

test('点进文件夹以后别的对话关了分组，这边没等同步就按排序或范围：列回全部对话，不留着文件夹过滤', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  many(w)
  w.store.set('pane', 'full')
  await start($, w)
  const seen: unknown[] = []
  const note = async () => {
    const v = await look($)
    seen.push([v.label('group'), v.buttonKeys.includes('back'), v.label('more')])
  }
  for (const key of ['sort', 'range-week']) {
    // 按文件夹分组，点进甲项目（15 个对话），再翻一页把它们全列出来
    await press($, 'group')
    await press($, 'open-甲项目')
    await note()
    // 别的对话把分组关了；这边还没到 5 秒一次的同步就按了一下
    w.store.set('prefs', { ...(w.store.get('prefs') as object), isGrouped: false })
    await press($, key)
    await note()
    // 之后的同步也不会把它弄回去
    await w.clock.advance(10_000)
    await note()
  }
  // 不分组就是 26 个对话全列、回到第一页：没有“← 全部文件夹”，“其余”是 16 个（按最近排：对话 11–25 和本对话）
  const all = ['分组', false, undefined]
  expect(seen).toEqual([
    ['分组', true, undefined],
    all,
    all,
    ['分组', true, undefined],
    all,
    all,
  ])
})

test('按键一下一下排着队处理：同时按两下排序（或分组）是切换两次，同时按排序和分组两项都生效；排在关分组后面的那一下点进文件夹不作数', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  many(w)
  await start($, w)
  const seen: unknown[] = []
  for (const keys of [
    ['sort', 'sort'],
    ['group', 'group'],
    ['sort', 'group'],
  ]) {
    await press($, ...keys)
    const v = await look($)
    seen.push([v.label('sort'), v.label('group'), w.store.get('prefs')])
  }
  expect(seen).toEqual([
    ['费用', '分组', { range: 'today', sort: 'cost', isGrouped: false }],
    ['费用', '分组', { range: 'today', sort: 'cost', isGrouped: false }],
    ['最近', '分组', { range: 'today', sort: 'recent', isGrouped: true }],
  ])

  // 现在是文件夹列表。同时按“▤”（关掉分组）和上一帧画出来的文件夹“甲项目”：关分组排在前面，
  // 后到的那一下把文件夹记进了画面状态，可不分组时它不作数：照样列全部 26 个对话，没有“← 全部文件夹”
  await press($, 'group', 'open-甲项目')
  const v = await look($)
  expect([v.label('group'), v.buttonKeys.includes('back'), v.label('more')]).toEqual(['分组', false, undefined])
})

// ───────── 展开的详情卡片：每一行都不超过卡片的宽度 ─────────

/**
 * 本对话（默认展开）：文件夹名 25 个字符；三种“模型 · effort”份额 $1,234.56 / $164.28 / $20.00，
 * 引擎的总账比列出的多 $3（后台请求）
 */
const cardWorld = (on: On, lastAt: number) => {
  const w = world(on, { now: NOW, self: SELF })
  const cwd = 'C:\\Users\\u\\my-awesome-project-folder'
  w.put(
    'proj-a',
    `${SELF}.jsonl`,
    line(title(SELF, '本对话')) +
      line(asst(SELF, 'm1', lastAt, { output: 30_864_000, fast: true }, { cwd })) +
      line(asst(SELF, 'm2', lastAt, { output: 4_107_000, fast: true }, { cwd, effort: 'high' })) +
      line(asst(SELF, 'm3', lastAt, { output: 1_000_000 }, { cwd, effort: 'low' })),
  )
  w.state.cost = 1421.84
  return w
}
/** 卡片里的两种行：第一行文件夹 + “整场合计 金额”；每个份额一行（名字 + 数字） */
const card = async ($: any, surface: 'desktop' | 'terminal', bodyColumns: number) => {
  const all = await draw($, paneOn(surface, bodyColumns))
  const at = all.findIndex(a => a.type === 'Text' && String(a.text).startsWith('累计≈'))
  return {
    folder: [all[at - 1]?.text, all[at]?.text] as string[],
    parts: all.filter(a => String(a.key).startsWith('part-')).map(p => (p.children as unknown[]).map(flat)),
  }
}

test('终端里展开的详情：文件夹 + 整场合计那行和每个份额那行都不超过卡片的宽度（放不下时先省掉占比，再截短名字）', async ($, on) => {
  const w = cardWorld(on, NOW - 25 * 60_000)
  await start($, w)
  // 终端里汉字占两格、其余一格；卡片内部 = 面板宽度减去边框和内边距共 4 格；两段文字之间至少隔一格
  const cells = (s: string) => [...s].reduce((n, ch) => n + ((ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1), 0)
  const over: string[] = []
  for (const columns of [20, 24, 30, 36, 44, 64]) {
    const c = await card($, 'terminal', columns)
    expect(c.parts.length).toBe(4)
    for (const [left = '', right = ''] of [c.folder, ...c.parts]) {
      const width = cells(left) + 1 + cells(right)
      if (width > columns - 4) over.push(`${columns} 格宽的面板：“${left}” + “${right}” 要 ${width} 格`)
    }
  }
  expect(over).toEqual([])

  // 30 格宽（卡片内 26 格）时具体画成什么
  const c = await card($, 'terminal', 30)
  // “累计≈$1,421.84”占 14 格，文件夹名让到 10 格
  expect(c.folder).toEqual(['my-awesome…', '累计≈$1,421.84'])
  // 窄到 20 格：文件夹放不下 4 格就不写
  expect((await card($, 'terminal', 20)).folder).toEqual(['', '累计≈$1,421.84'])
  expect(c.parts).toEqual([
    // 占比省掉了还放不下：名字也截短
    ['● Opus 5.5 · me…', '$1,234.56'],
    ['● Opus 5.5 · high…', '$164.28'],
    // 省掉占比就放得下：名字是完整的
    ['● Opus 5.5 · low', '$20.00'],
    // 本来就放得下：占比和金额都在
    ['● 后台请求', '<1% · $3.00'],
  ])
})

test('桌面端展开的详情：只有明显放不下的份额行才省掉占比、截短名字；文件夹名给“累计金额”让位', async ($, on) => {
  // 最后一条回复在半分钟前：右边写的是“刚刚”，比“25 分钟前”窄得多
  const w = cardWorld(on, NOW - 30_000)
  await start($, w)
  const c = await card($, 'desktop', 30)
  expect(c.parts).toEqual([
    // 省掉占比还放不下：名字也截短（小号字按正文 0.92 倍估、再留一格，宁可多截一点也不折行）
    ['● Opus 5.5 · medi…', '$1,234.56'],
    ['● Opus 5.5 · high ·…', '$164.28'],
    // 短的这两行放得下：原样
    ['● Opus 5.5 · low', '1% · $20.00'],
    ['● 后台请求', '<1% · $3.00'],
  ])
  expect(c.folder).toEqual(['my-awesome-p…', '累计≈$1,421.84'])
  // 面板够宽就什么都不省
  expect((await card($, 'desktop', 60)).parts[0]).toEqual(['● Opus 5.5 · medium · fast', '87% · $1,234.56'])
})

// ───────── 空状态 ─────────

test('一轮扫完没有可列的对话就说“暂无用量记录”；还没扫完、或者还有文件排着队时才说“正在读取”', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const path = `${ROOT}/proj-a/${SELF}.jsonl`
  // 本对话刚说了第一句话、还没等到回复；别的记录是 100 天前的（超过保留期限，不读）
  w.put('proj-a', `${SELF}.jsonl`, line({ type: 'user', sessionId: SELF, message: { role: 'user', content: '第一句话' } }))
  w.put('proj-b', `${sid(1)}.jsonl`, line(asst(sid(1), 'm1', NOW - 100 * DAY, { output: 50_000 })), NOW - 100 * DAY)
  const state = async () => {
    const v = await look($)
    return [v.has('正在读取对话记录…'), v.has('暂无用量记录'), v.rows.length]
  }
  // 第一轮扫描还卡在读文件上（1 秒后才读完）：是在读
  w.slowReads.set(`${path}#1`, 1_000)
  await start($, w)
  expect(await state()).toEqual([true, false, 0])
  // 扫完了，一条用量都没有：不是还在读，是真的没有
  await w.clock.advance(1_000)
  expect(await state()).toEqual([false, true, 0])
  expect(w.reads.map(r => r.path)).toEqual([path])

  // 第一条回复写进来了，可这一轮读它的时候出了错：有文件排着队，又是“正在读取”
  w.append('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', w.clock.now(), { output: 5_000 })))
  w.failOn('proj-a', `${SELF}.jsonl`, 2)
  await w.clock.advance(120_000)
  expect(await state()).toEqual([true, false, 0])
  expect((await look($)).has('还有 1 个记录文件在排队读取')).toBe(true)
  // 下一轮读成了：列出来了，两句话都不再出现
  await w.clock.advance(120_000)
  expect(await state()).toEqual([false, false, 1])
  expect(w.logs).toEqual([])
})

// 用 API 密钥或网关登录时根本没有限额窗口，读数永远等不来。下面三种迹象，任何一种都说明这个对话已经有用量了
const SIGNS: [string, ($: any, w: ReturnType<typeof world>) => Promise<void>][] = [
  [
    '记录里读到了本对话的回复',
    async (_, w) => {
      w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW, { output: 5_000 })), NOW)
      await w.clock.advance(120_000)
    },
  ],
  [
    '引擎报了本对话的费用',
    async (_, w) => {
      w.state.cost = 0.1
      await w.clock.advance(60_000)
    },
  ],
  [
    '有一个回合结束时带着用量',
    async ($, w) => {
      const usage = { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, model: 'claude-opus-5-5' }
      await $.turn.complete({ answer: '好', durationMs: 1_000, isAborted: false, turnId: 't1', reason: 'answer', usage })
      await w.clock.settle()
    },
  ],
]
for (const [sign, happen] of SIGNS) {
  test(`没有限额窗口的登录方式：${sign}以后，那一行不再挂着“限额：等待首次响应”`, async ($, on) => {
    on('turn.complete', () => ({ text: '' }))
    const w = world(on, { now: NOW, self: SELF })
    await start($, w)
    // 一次请求都还没发过：确实是在等
    expect(await bandText($)).toContain('限额：等待首次响应…')
    await happen($, w)
    const text = await bandText($)
    expect(text).not.toContain('等待首次响应')
    expect(text).toContain('本对话')
  })
}

// ───────── 进位的边界 ─────────

test('999,500 个 token 起写成 1.0M：那一行和详情里都不会出现“1000k”', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 999_700, input: 999_499, cacheRead: 999_960 })))
  await start($, w)
  const v = await look($)
  expect(['输出', '输入', '缓存读'].map(v.textOf)).toEqual(['输出1.0M', '输入999k', '缓存读1.0M'])
})

/**
 * 四个限额窗口、四个对话（最后一个是本对话）各给一个数，看它们画成什么颜色：
 * 那一行里每个窗口的百分比、那一行里本对话的金额、面板里每个带颜色的金额
 */
const tints = async ($: any, on: On, percents: number[], outputs: number[], kinds = ['five_hour', 'other_a', 'other_b', 'other_c']) => {
  const w = world(on, { now: NOW, self: SELF })
  w.state.rateLimits = percents.map((percentUsed, i) => ({ kind: kinds[i]!, percentUsed, resetsAt: iso(NOW + 3 * HOUR) }))
  outputs.forEach((output, i) => {
    const id = i === outputs.length - 1 ? SELF : sid(i)
    w.put('proj-a', `${id}.jsonl`, line(asst(id, `m${i}`, NOW - HOUR, { output })))
  })
  await start($, w)
  const tinted = (all: any[], what: RegExp) => [
    ...new Set(
      all.filter(a => a.type === 'Text' && what.test(a.text.trim()) && a.props.color).map(a => `${a.text.trim()} ${a.props.color}`),
    ),
  ]
  const bandAll = await draw($, BAND)
  const pane = await draw($, PANE)
  return {
    limits: tinted(bandAll, /^(<1|\d+)%$/),
    own: tinted(bandAll, /^≈\$/),
    amounts: tinted(pane, /^≈\$/),
    texts: pane.filter((a: any) => a.type === 'Text').map((a: any) => a.text as string),
    quota: pane.filter((a: any, i: number) => a.type === 'Text' && (String(a.text).startsWith('周额度') || String(a.text).startsWith('累计≈'))).map((a: any) => `${a.text} ${a.props?.color ?? a.color ?? ''}`.trim()),
  }
}
// 显示的是还剩多少（100 − 已用），颜色仍按已用：已用 49.4 / 49.6 / 79.4 / 79.6 显示 51 / 50 / 21 / 20。
// 没有每周限额（按 API 计费）时：已用低于 50% 绿、50%–80% 黄、80% 以上红；金额不到 $1 不上色、$1 起绿、$10 起黄、$50 起红
const THREE_TIERS = {
  limits: ['51% success', '50% warning', '21% warning', '20% error'],
  own: ['≈$50.00 error'],
  // 面板按费用排；整场合计不上色
  amounts: ['≈$50.00 error', '≈$49.99 warning', '≈$10.00 warning', '≈$9.99 success'],
}
const noTexts = ({ texts, quota, ...rest }: any) => rest

test('颜色跟着显示出来的数走：49.6% 写成 50% 就是黄的、79.6% 写成 80% 就是红的；$9.996 写成 $10.00 是黄的、$49.996 写成 $50.00 是红的', async ($, on) => {
  // 原始读数带一位小数；输出 token 数凑出 $9.994 / $9.996 / $49.994 / $49.996
  expect(noTexts(await tints($, on, [49.4, 49.6, 79.4, 79.6], [499_700, 499_800, 2_499_700, 2_499_800]))).toEqual(THREE_TIERS)
})

test('有每周限额时金额按占周额度多少分四档：不到 1% 白、1% 起绿、5% 起黄、15% 起红；整场合计写明相当于多少周额度', async ($, on) => {
  // 这一轮已用 20%，一共花了 $20：每 1% 值 $1。四个对话 $0.50 / $2 / $7.50 / $10（本对话）……
  // 本对话 $10 = 10%（黄）；$7.50 黄；$2 绿；$0.50 白
  const v = await tints($, on, [20], [25_000, 100_000, 375_000, 500_000], ['seven_day'])
  expect(v.amounts).toEqual(['≈$10.00 warning', '≈$7.50 warning', '≈$2.00 success'])
  expect(v.own).toEqual(['≈$10.00 warning'])
  // 展开的本对话：合计的金额和周额度 10% 同一套颜色：黄
  expect(v.quota).toEqual(['累计≈$10.00 warning', '周额度 10% warning'])
  // 本周还剩 80%（已用 20%）、时间过了 98%：节奏很慢，绿
  expect(v.limits).toEqual(['80% success'])
})

// ───────── 截成半个的表情 ─────────

test('按固定长度截断不会留下半个表情：第一句话、标题、effort；旧版本已经存下的半个，画之前也丢掉', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const face = String.fromCodePoint(0x1f600)
  const [asked, old] = [sid(1), sid(2)]
  // 本对话：标题的第 200 个字符、effort 的第 16 个字符正好是表情
  w.put(
    'proj-a',
    `${SELF}.jsonl`,
    line(title(SELF, 'b'.repeat(199) + face + '后面还有')) +
      line(asst(SELF, 'm0', NOW - HOUR, { output: 50_000 }, { effort: 'e'.repeat(15) + face })),
  )
  // 没有标题的对话拿第一句话当名字：第 40 个字符是表情
  w.put(
    'proj-a',
    `${asked}.jsonl`,
    line({ type: 'user', sessionId: asked, message: { role: 'user', content: 'a'.repeat(39) + face + ' 后面还有' } }) +
      line(asst(asked, 'm1', NOW - HOUR, { output: 100_000 })),
  )
  // 旧版本存下的一份已删除对话的摘要：标题末尾留着半个表情
  w.store.set('digests', {
    [old]: {
      v: 5,
      id: old,
      dir: `${ROOT}/proj-a`,
      gone: NOW - HOUR,
      main: { size: 10, offset: 10, mtimeMs: NOW - 2 * HOUR, recent: [], sumUsd: 3, lastTs: NOW - 2 * HOUR },
      subs: {},
      title: `旧标题${face.charAt(0)}`,
      aiTitle: '',
      prompt: '',
      cwd: '',
      days: { [localDay(NOW)]: { 'Opus 5.5 · medium': { input: 0, cacheRead: 0, output: 150_000, usd: 3 } } },
      snaps: [],
      marks: [],
    },
  })
  await start($, w)

  // 存下来的：表情要么整个留着，要么整个不要
  const dg = w.digests()
  expect(dg[asked].prompt).toBe('a'.repeat(39) + face)
  expect(dg[SELF].title).toBe('b'.repeat(199))
  const label = `Opus 5.5 · ${'e'.repeat(15)}`
  expect(Object.values(dg[SELF].days).flatMap(day => Object.keys(day as object))).toEqual([label])

  // 画出来的：60 格宽的面板放得下 40 个字符的名字，260 格宽才放得下 200 个字符的标题
  const wide = await look($, paneOn('desktop', 60))
  const widest = await look($, paneOn('desktop', 260))
  expect(wide.rows.slice(0, 2)).toEqual(['▸ 旧标题 · 已删除', '▸ ' + 'a'.repeat(39) + face])
  expect(wide.texts).toContain(`● ${label}`)
  expect(widest.rows[2]).toBe('▾ ' + 'b'.repeat(199))
  // 哪儿都没有落单的半个表情，也没有引擎拿来顶替它的 U+FFFD
  const isBroken = (s: string) => /\ufffd|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s)
  expect([...wide.texts, ...wide.rows, ...widest.rows].filter(isBroken)).toEqual([])
  expect(w.logs).toEqual([])
})

// ───────── 上一版测试没有真正守住的几处显示 ─────────

test('已删除标记配长标题、上千的金额配长标题：标题按这一行实际的标记和金额让位，一行不超宽', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const [gone, big] = [sid(1), sid(2)]
  const long = '一二三四五六七八九十'.repeat(5)
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 50_000 })))
  w.put('proj-b', `${gone}.jsonl`, line(title(gone, long)) + line(asst(gone, 'm1', NOW - HOUR, { output: 50_000 })))
  w.put('proj-a', `${big}.jsonl`, line(title(big, long)) + line(asst(big, 'm2', NOW - HOUR, { output: 61_728_000 })))
  await start($, w)
  // 删掉一个：要等每 10 分钟一次的全量清点才标成已删除
  w.remove('proj-b', `${gone}.jsonl`)
  await w.clock.advance(720_000)

  const v = await look($)
  const seen = [SELF, gone, big].map(id => {
    const label = v.textOf(`toggle-${id}`) ?? ''
    // 这一行自己的金额紧跟在标题按钮的文字后面
    const money = /^≈\$[0-9,]+\.[0-9]{2}/.exec((v.textOf(`row-${id}`) ?? '').slice(label.length))?.[0] ?? ''
    return [label, money]
  })
  expect(seen).toEqual([
    [`▾ ${SELF.slice(0, 8)}`, '≈$1.00'],
    ['▸ 一二三四五… · 已删除', '≈$1.00'],
    ['▸ 一二三四五六七…', '≈$1,234.56'],
  ])
  // 30 格宽的面板：标题按钮 + 间距 + 金额不超过一行（汉字按 1.6 格、其余按 0.85 格估；金额按画出来的实际长度）
  for (const [label = '', money = ''] of seen) {
    const width = [...label].reduce((n, ch) => n + ((ch.codePointAt(0) ?? 0) > 0x2e7f ? 1.6 : 0.85), 0)
    expect(width + 1 + money.length * 0.85 <= 30).toBe(true)
  }
})

test('30 天和全部这两个范围另起一行写合计：认的是金额，不是“全部”那两个字', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  // 今天 $1，20 天前 $3，40 天前 $7
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 50_000 })))
  w.put('proj-a', `${sid(1)}.jsonl`, line(asst(sid(1), 'm1', NOW - 20 * DAY, { output: 150_000 })))
  w.put('proj-a', `${sid(2)}.jsonl`, line(asst(sid(2), 'm2', NOW - 40 * DAY, { output: 350_000 })))
  await start($, w)
  // 每个范围下，面板上有没有 30 天的合计 $4、全部的合计 $11
  const totals: Record<string, boolean[]> = {}
  for (const range of ['today', 'week', 'month', 'all']) {
    await press($, `range-${range}`)
    const v = await look($)
    totals[range] = [v.texts.includes('≈$4.00'), v.texts.includes('≈$11.00')]
  }
  expect(totals).toEqual({ today: [false, false], week: [false, false], month: [true, false], all: [false, true] })
})

test('颜色的分界：限额 49% 绿、50% 和 79% 黄、80% 红；没有每周限额时金额 $9.99 绿、$10 和 $49.99 黄、$50 红', async ($, on) => {
  expect(noTexts(await tints($, on, [49, 50, 79, 80], [499_500, 500_000, 2_499_500, 2_500_000]))).toEqual(THREE_TIERS)
})

test('超过列表上限的更早对话不单列，另起一行写出它们的合计', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - 30 * 60_000, { output: 50_000 })))
  // 305 个对话各 $0.01，一个比一个早：列表只列最近 300 个（含本对话），剩下 6 个只计入合计
  for (let i = 0; i < 305; i++) {
    const id = `f0f0f0f0-0000-0000-0000-${String(i).padStart(12, '0')}`
    w.put('proj-many', `${id}.jsonl`, line(asst(id, `m${i}`, NOW - HOUR - i * 1000, { output: 500 })))
  }
  await start($, w)
  // 一轮最多读 60 个文件，读不完的隔 2 秒接着读
  await w.clock.advance(20_000)
  const v = await look($)
  expect(v.has('未列出的更早对话≈$0.06')).toBe(true)
  // 合计里有它们：本对话 $1 + 305 个 $0.01
  expect(v.textOf('today')).toContain('≈$4.05')
})

test('存档放不下、保留期限收紧过：面板写明只统计哪天之后的对话，更早的不读也不算', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 50_000 })))
  w.put('proj-a', `${sid(1)}.jsonl`, line(asst(sid(1), 'm1', NOW - 20 * DAY, { output: 50_000 })), NOW - 20 * DAY)
  // 别的对话存盘时放不下，把期限收紧到了 10 天前
  w.store.set('retainFrom', NOW - 10 * DAY)
  await start($, w)
  const v = await look($)
  expect(v.texts).toContain(`存档已满，只统计 ${localDay(NOW - 10 * DAY)} 之后的对话`)
  expect(Object.keys(w.digests())).toEqual([SELF])
})

test('一轮扫描出了错：面板写明“读取对话记录出错”，对话里只提一次；后面一轮好了就撤掉', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const bad = sid(1)
  w.put('proj-a', `${SELF}.jsonl`, line(title(SELF, '本对话')) + line(asst(SELF, 'm0', NOW - HOUR, { output: 50_000 })))
  // 存档里一份已删除对话的旧摘要坏了一处（某一天的数据成了 null）：汇总到它的时候，这一轮会抛错
  w.store.set('digests', {
    [bad]: {
      v: 5,
      id: bad,
      dir: `${ROOT}/proj-a`,
      gone: NOW - HOUR,
      main: { size: 9_999, offset: 9_999, mtimeMs: NOW - HOUR, recent: [], sumUsd: 1, lastTs: NOW - HOUR },
      subs: {},
      title: '坏掉的',
      aiTitle: '',
      prompt: '',
      cwd: '',
      days: { [localDay(NOW)]: null },
      snaps: [],
      marks: [],
    },
  })
  await start($, w)
  let v = await look($)
  expect(v.colors('读取对话记录出错，稍后会自动重试')).toEqual(['warning'])
  // 出错的那一轮没能列出任何对话：这时既不说“暂无”，也不说“正在读取”
  expect([v.has('暂无用量记录'), v.has('正在读取对话记录'), v.rows.length]).toEqual([false, false, 0])

  // 下一轮照样出错：面板上那句话还在；对话里只提第一次，之后的只进调试日志
  await w.clock.advance(120_000)
  expect((await look($)).has('读取对话记录出错')).toBe(true)
  expect(w.logs.map(l => [l.includes('扫描对话记录失败'), l.includes('debug')])).toEqual([
    [true, false],
    [true, true],
  ])

  // 那个对话的记录又回来了：旧摘要作废、整份重读，这一轮就好了
  w.put('proj-a', `${bad}.jsonl`, line(asst(bad, 'm1', NOW - HOUR, { output: 100_000 })), w.clock.now())
  await w.clock.advance(120_000)
  v = await look($)
  expect(v.has('读取对话记录出错')).toBe(false)
  expect(v.rows).toEqual([`▸ ${bad.slice(0, 8)}`, '▾ 本对话'])
})

test('缩进的行展开详情：卡片宽度扣掉缩进，份额行按卡片实际的宽度省占比、截名字（用户 12-10 截图里被挤成两行）', async ($, on) => {
  const w = cardWorld(on, NOW - 30_000)
  const boss = 'b9b9b9b9-0000-0000-0000-000000000009'
  w.put('proj-m', `${boss}.jsonl`, line(title(boss, '主管')) + line(asst(boss, 'b1', NOW - 60_000, { output: 50_000 })))
  w.meta('s-boss', [boss])
  w.meta('s-self', [SELF], 's-boss')
  await start($, w)
  // 本对话缩进一层（桌面端一格半）：30 格的面板里，卡片按 28 格面板的宽度排（名字截得更短），不按 30 格
  const c = await card($, 'desktop', 30)
  expect(c.folder).toEqual(['my-awesome…', '累计≈$1,421.84'])
  expect(c.parts[0]).toEqual(['● Opus 5.5 · m…', '$1,234.56'])
})
