// 补漏：下面这些行为以前没有测试盯着——把对应的那段逻辑去掉，原来的测试照样全过。
// 这里每一条都要在它说的那个行为被去掉时失败。
import { expect, test } from 'claude-code/testing'

import { BAND, DAY, PANE, ROOT, amount, asst, derived, ledger, line, start, title, world } from './kit'

const NOW = Date.parse('2026-12-02T12:00:00.000Z')
const SELF = 'aaaaaaaa-0000-0000-0000-000000000001'
const OTHER = 'bbbbbbbb-0000-0000-0000-000000000002'
const HOUR = 3600_000
const MIN = 60_000
// Opus 5.5 标价下凑出 $1 的 token 数
const OUT1 = { output: 50_000 }

const paneRow = async ($: any, id: string) => {
  const ui = await $.ui.mount(PANE)
  const row = await ui.find({ key: `row-${id}` })
  const today = amount((await ui.find({ key: 'today' }))?.text)
  const week = amount((await ui.find({ key: 'week' }))?.text)
  await ui.unmount()
  return { text: row?.text as string | undefined, usd: amount(row?.text), today, week }
}
/** 面板上的全部文字，和列表里各行的标题 */
const pane = async ($: any) => {
  const ui = await $.ui.mount(PANE)
  const all = await ui.findAll({})
  await ui.unmount()
  return {
    text: (all[0]?.text ?? '') as string,
    rows: all.filter((a: any) => String(a.key).startsWith('toggle-')).map((a: any) => a.text as string),
  }
}
const press = async ($: any, key: string) => {
  const ui = await $.ui.mount(PANE)
  await ui.press({ key })
  await ui.unmount()
}
const bandText = async ($: any) => {
  const band = await $.ui.mount(BAND)
  const text = (await band.findAll({}))[0]?.text as string
  await band.unmount()
  return text
}
/** 本地日期 YYYY-MM-DD */
const dayOf = (ts: number) => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
/**
 * 存档里一份别的对话读好的摘要（和 mod 自己写进去的一个样）：size 字节全读完了，at 那一刻花了 $1。
 * v 要和 register.tsx 里的 DIGEST_V 一致：版本对不上、文件又还在的摘要会被当成旧算法留下的丢掉
 */
const digest = (id: string, at: number, size: number, more: Record<string, unknown> = {}) => ({
  v: 7,
  id,
  dir: `${ROOT}/proj-a`,
  gone: 0,
  main: { size, offset: size, mtimeMs: at, recent: [], sumUsd: 1, lastTs: at },
  subs: {},
  title: '',
  aiTitle: '',
  prompt: '',
  cwd: '',
  days: { [dayOf(at)]: { 'Opus 5.5 · medium': { input: 0, cacheRead: 0, output: 50_000, usd: 1 } } },
  snaps: [],
  marks: [],
  subMarks: [],
  subsLeft: 0,
  inherit: [0, 0],
  parent: '',
  isSide: false,
  ...more,
})

// ───────── 扫描：列目录、读文件、和存档对账 ─────────

test('全量清点时有目录列不出来（一个项目目录，甚至整个总目录）：没列到的对话不当成已删除；列得出来了、文件确实没了才标', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const cold = 'c2c2c2c2-0000-0000-0000-000000000002'
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-b', `${OTHER}.jsonl`, line(title(OTHER, '乙')) + line(asst(OTHER, 'm1', NOW - HOUR, OUT1)))
  // 三天没动的目录平时不列，只有全量清点才列：用它认出哪一轮是全量
  w.put('proj-cold', `${cold}.jsonl`, line(asst(cold, 'm2', NOW - 3 * DAY, OUT1)), NOW - 3 * DAY)
  await start($, w)

  // 乙所在的目录从现在起列不出来，一直到满 10 分钟的那次全量清点
  w.failLists.add(`${ROOT}/proj-b`)
  const mark = w.lists.length
  await w.clock.advance(601_000)
  expect(w.lists.slice(mark)).toContain(`${ROOT}/proj-cold`)
  expect((await paneRow($, OTHER)).text).not.toContain('已删除')
  expect(w.digests()[OTHER].gone).toBe(0)

  // 下一轮连总目录都列不出来（上一次全量没列全，这一轮还是全量）：一个对话都没列到，也不能全标成已删除
  w.failLists.clear()
  w.failLists.add(ROOT)
  await w.clock.advance(120_000)
  expect((await pane($)).text).not.toContain('已删除')
  expect([SELF, OTHER, cold].map(id => w.digests()[id].gone)).toEqual([0, 0, 0])

  // 都列得出来了，乙的文件也确实没了：这才标成已删除，数字还在
  w.failLists.clear()
  w.remove('proj-b', `${OTHER}.jsonl`)
  await w.clock.advance(120_000)
  const gone = await paneRow($, OTHER)
  expect(gone.text).toContain('乙 · 已删除')
  expect(gone.usd).toBe(1)
  expect(w.logs).toEqual([])
})

test('读过一部分的文件接着读、读到一半失败：这一轮它的数字原样不动，下一轮从原处重读，分毫不差', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const CHUNK = 3 * 1024 * 1024
  const first = line(asst(OTHER, 'a', NOW - HOUR, OUT1))
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-a', `${OTHER}.jsonl`, first)
  await start($, w)
  expect((await paneRow($, OTHER)).usd).toBe(1)

  // 新增 20 条回复（比去重记住的 16 条还多），后面跟一行超过 3 MiB 的和最后一条：新增的部分要分两块读
  let more = ''
  for (let i = 0; i < 20; i++) more += line(asst(OTHER, `s${i}`, NOW - HOUR, OUT1))
  more += line(asst(OTHER, 'big', NOW - HOUR, OUT1, { pad: 'x'.repeat(3_300_000) })) + line(asst(OTHER, 'c', NOW - HOUR, OUT1))
  w.append('proj-a', `${OTHER}.jsonl`, more)
  // 这个文件第 1 次读是启动时那次，第 2 次是新增部分的第一块，第 3 次（第二块）失败
  w.failOn('proj-a', `${OTHER}.jsonl`, 3)
  await w.clock.advance(120_000)
  // 第一块里的 20 条已经解析过了，但这一轮没读成：一条都不能算进去
  const half = await paneRow($, OTHER)
  expect(half.usd).toBe(1)
  expect(half.today).toBe(2)
  expect((await pane($)).text).toContain('还有 1 个记录文件在排队读取')

  await w.clock.advance(120_000)
  const done = await paneRow($, OTHER)
  expect(done.usd).toBe(23)
  expect(done.today).toBe(24)
  expect((await pane($)).text).not.toContain('排队读取')
  expect(w.reads.filter(r => r.path === `${ROOT}/proj-a/${OTHER}.jsonl`).map(r => r.offset)).toEqual([
    0,
    first.length,
    first.length + CHUNK,
    first.length,
    first.length + CHUNK,
  ])
  expect(w.logs).toEqual([])
})

test('两个对话读过同一份记录：存档里读得更远的那份直接拿来用、不再读文件；存档被别人用旧的盖掉了，这边不退回去、不重读，把自己的写回去', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const l1 = line(asst(OTHER, 'm1', NOW - HOUR, OUT1))
  const l2 = line(asst(OTHER, 'm2', NOW - HOUR, OUT1))
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-b', `${OTHER}.jsonl`, l1)
  await start($, w)
  expect((await paneRow($, OTHER)).usd).toBe(1)
  const behind = JSON.parse(JSON.stringify(w.digests()))

  // 文件变长了，别的对话先读到并存了摘要（金额故意写成对不上的 $9，好认出用的是哪一份）
  w.append('proj-b', `${OTHER}.jsonl`, l2)
  const ahead = JSON.parse(JSON.stringify(behind))
  ahead[OTHER].main.size = ahead[OTHER].main.offset = l1.length + l2.length
  ahead[OTHER].main.sumUsd = 9
  ahead[OTHER].days[dayOf(NOW - HOUR)]['Opus 5.5 · medium'].usd = 9
  w.store.set('digests', ahead)
  const n = w.reads.length
  await w.clock.advance(120_000)
  expect((await paneRow($, OTHER)).usd).toBe(9)
  expect(w.reads.length).toBe(n)

  // 第三个对话手里的还是旧的，把它那份写进了存档
  w.store.set('digests', behind)
  await w.clock.advance(120_000)
  expect((await paneRow($, OTHER)).usd).toBe(9)
  expect(w.reads.length).toBe(n)
  expect(w.digests()[OTHER].main.offset).toBe(l1.length + l2.length)
})

test('存档里已经过期（90 天没动）的摘要被清掉：文件还在的不会又读回来，已删除的也不再留着；没过期的已删除对话照旧', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const old = NOW - 100 * DAY
  const goneOld = 'eeeeeeee-0000-0000-0000-000000000008'
  const goneRecent = 'eeeeeeee-0000-0000-0000-000000000009'
  const text = line(asst(OTHER, 'm1', old, OUT1))
  w.put('proj-a', `${SELF}.jsonl`, line(title(SELF, '本对话')) + line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-a', `${OTHER}.jsonl`, text, old)
  w.store.set('digests', {
    [OTHER]: digest(OTHER, old, text.length, { title: '过期了、文件还在' }),
    [goneOld]: digest(goneOld, old, 10, { title: '过期了、早就删了', gone: old + DAY }),
    [goneRecent]: digest(goneRecent, NOW - 30 * DAY, 10, { title: '上个月删的', gone: NOW - 29 * DAY }),
  })
  await start($, w)
  await w.clock.advance(120_000)
  expect(Object.keys(w.digests()).sort()).toEqual([SELF, goneRecent].sort())
  expect(w.reads.map(r => r.path)).toEqual([`${ROOT}/proj-a/${SELF}.jsonl`])
  // “全部”范围里也只剩这两个
  await press($, 'range-all')
  const v = await pane($)
  expect(v.rows.sort()).toEqual(['▾ 本对话', '▸ 上个月删的 · 已删除'].sort())
  expect(v.text).toContain('全部≈$2.00')
})

test('存档快放不下：从最久没动的对话丢起，把保留期限收紧到留下来的最老的那个并记进存档，面板上有说明；丢掉的对话文件还在也不会又读回来', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  // 别的对话读好的 40 份摘要，每份用一段很长的文字撑到 10 万字符，合起来 400 万，超过 300 万的预算。
  // 编号越大越久没动，文件都还在
  const ids = Array.from({ length: 40 }, (_, i) => `e0e0e0e0-0000-0000-0000-${String(i).padStart(12, '0')}`)
  const seed: Record<string, unknown> = {}
  for (const [i, id] of ids.entries()) {
    const at = NOW - (i + 1) * MIN
    const text = line(asst(id, `m${i}`, at, OUT1))
    w.put('proj-old', `${id}.jsonl`, text, at)
    seed[id] = digest(id, at, text.length, { dir: `${ROOT}/proj-old`, prompt: 'x'.repeat(100_000) })
  }
  w.store.set('digests', seed)
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - 30_000, OUT1)), NOW - 30_000)
  await start($, w)

  expect(JSON.stringify(w.store.get('digests')).length).toBeLessThanOrEqual(3_000_000)
  // 留下的是本对话和最近动过的那一批，没有多丢太多；期限就是留下来的里面最老的那个
  const kept = Object.keys(w.digests()).length - 1
  expect(kept).toBeGreaterThanOrEqual(25)
  expect(kept).toBeLessThan(40)
  expect(Object.keys(w.digests()).sort()).toEqual([SELF, ...ids.slice(0, kept)].sort())
  expect(w.store.get('retainFrom')).toBe(NOW - kept * MIN)
  expect((await pane($)).text).toContain(`存档已满，只统计 ${dayOf(NOW - kept * MIN)} 之后的对话`)
  expect((await paneRow($, SELF)).today).toBe(kept + 1)

  // 被丢掉的对话文件还在磁盘上：下一轮、下一次全量清点都不能把它们读回来（不然就是丢了又读、读了又丢）
  await w.clock.advance(120_000)
  await w.clock.advance(600_000)
  expect(w.reads.map(r => r.path)).toEqual([`${ROOT}/proj-a/${SELF}.jsonl`])
  expect(Object.keys(w.digests()).length).toBe(kept + 1)
  expect((await pane($)).text).toContain('存档已满')
  expect(w.logs).toEqual([])
})

test('别的对话已经把保留期限收紧过：这边照着办，期限以前的记录不读、摘要不留，面板上有说明；存档里的期限要是个将来的时间就不理会', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const before = 'c5c5c5c5-0000-0000-0000-000000000005'
  const after = 'c6c6c6c6-0000-0000-0000-000000000006'
  const gone = 'c7c7c7c7-0000-0000-0000-000000000007'
  // 期限是 10 天前：20 天前的记录、15 天前动过的已删除对话都在期限以外，5 天前的在期限以内
  w.store.set('retainFrom', NOW - 10 * DAY)
  w.store.set('digests', { [gone]: digest(gone, NOW - 15 * DAY, 10, { gone: NOW - 14 * DAY }) })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-a', `${before}.jsonl`, line(asst(before, 'm1', NOW - 20 * DAY, OUT1)), NOW - 20 * DAY)
  w.put('proj-a', `${after}.jsonl`, line(asst(after, 'm2', NOW - 5 * DAY, OUT1)), NOW - 5 * DAY)
  await start($, w)
  expect(Object.keys(w.digests()).sort()).toEqual([SELF, after].sort())
  expect(w.reads.map(r => r.path).sort()).toEqual([`${ROOT}/proj-a/${SELF}.jsonl`, `${ROOT}/proj-a/${after}.jsonl`].sort())
  expect((await pane($)).text).toContain(`存档已满，只统计 ${dayOf(NOW - 10 * DAY)} 之后的对话`)

  // 期限被写成了将来的时间（坏值）：照它办的话所有对话都会被清掉。不理会，回到默认的 90 天
  w.store.set('retainFrom', w.clock.now() + DAY)
  await w.clock.advance(120_000)
  expect(Object.keys(w.digests()).sort()).toEqual([SELF, before, after].sort())
  expect((await pane($)).text).not.toContain('存档已满')
})

test('一轮最多读 48 MiB：超出的文件排队，面板上写着还有几个，2 秒后接着读完', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const big = [1, 2, 3].map(i => `cccccccc-0000-0000-0000-00000000000${i}`)
  const small = 'cccccccc-0000-0000-0000-000000000009'
  const pad = 'x'.repeat(20 * 1024 * 1024)
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  // 三个 20 MiB 的记录（各 $2），加一个更早的小记录
  for (const [i, id] of big.entries()) {
    w.put('proj-a', `${id}.jsonl`, line(asst(id, 'm_big', NOW - HOUR, OUT1, { pad })) + line(asst(id, 'm_2', NOW - HOUR, OUT1)), NOW - (i + 1) * MIN)
  }
  w.put('proj-a', `${small}.jsonl`, line(asst(small, 'm_3', NOW - HOUR, OUT1)), NOW - 10 * MIN)
  await start($, w)
  // 读完两个大的是 40 MiB，还没到上限，接着读第三个；读完 60 MiB 就停，小的那个这一轮没轮到
  expect(Object.keys(w.digests()).sort()).toEqual([SELF, ...big].sort())
  expect((await pane($)).text).toContain('还有 1 个记录文件在排队读取')

  await w.clock.advance(2_000)
  expect((await paneRow($, small)).usd).toBe(1)
  expect((await paneRow($, big[2]!)).usd).toBe(2)
  expect((await pane($)).text).not.toContain('排队读取')
})

test('同一条回复的几行不挨着（中间隔着十几条别的回复，或者隔着一轮扫描）也只算一次', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const reply = (id: string) => line(asst(SELF, id, NOW - HOUR, OUT1))
  // 两条回复的内容块交错着写；r0 的两行中间隔了 15 条别的回复
  const between = Array.from({ length: 15 }, (_, i) => reply(`r${i + 1}`)).join('')
  w.put('proj-a', `${SELF}.jsonl`, reply('m_a') + reply('m_b') + reply('m_a') + reply('m_b') + reply('r0') + between + reply('r0'))
  await start($, w)
  // m_a、m_b、r0 … r15：一共 18 条
  expect((await paneRow($, SELF)).usd).toBe(18)

  // 扫描正好落在一条回复的两行之间：后一行下一轮才读到，也不能再算一遍
  w.append('proj-a', `${SELF}.jsonl`, reply('r15') + reply('m_new'))
  await w.clock.advance(120_000)
  expect((await paneRow($, SELF)).usd).toBe(19)
})

// ───────── 子代理记录 ─────────

test('主记录没动、子代理还在往下写：当前对话的（哪怕主记录三天没动）、最近活跃的别的对话的，都只接着读新增的部分；闲了五天的对话不再去翻它的子代理目录', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const idle = 'c4c4c4c4-0000-0000-0000-000000000004'
  const subA = line(asst(SELF, 's1', NOW - HOUR, OUT1))
  const subB = line(asst(OTHER, 's2', NOW - HOUR, OUT1))
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm1', NOW - 3 * DAY, OUT1)), NOW - 3 * DAY)
  w.put('proj-a', `${SELF}/subagents/agent-a.jsonl`, subA)
  // 别的对话：主记录 2 小时前动过，子代理在工作流那一层目录里
  w.put('proj-b', `${OTHER}.jsonl`, line(asst(OTHER, 'm2', NOW - 2 * HOUR, OUT1)), NOW - 2 * HOUR)
  w.put('proj-b', `${OTHER}/subagents/workflows/wf/agent-b.jsonl`, subB)
  w.put('proj-a', `${idle}.jsonl`, line(asst(idle, 'm3', NOW - 5 * DAY, OUT1)), NOW - 5 * DAY)
  w.put('proj-a', `${idle}/subagents/agent-c.jsonl`, line(asst(idle, 's5', NOW - 5 * DAY, OUT1)), NOW - 5 * DAY)
  await start($, w)
  // 几天前的回复不在“今日”里：这条测试看 7 天的金额
  await press($, 'range-week')
  expect((await paneRow($, SELF)).usd).toBe(2)
  expect((await paneRow($, OTHER)).usd).toBe(2)
  expect((await paneRow($, idle)).usd).toBe(2)

  const n = w.reads.length
  const mark = w.lists.length
  w.append('proj-a', `${SELF}/subagents/agent-a.jsonl`, line(asst(SELF, 's3', NOW, OUT1)))
  w.append('proj-b', `${OTHER}/subagents/workflows/wf/agent-b.jsonl`, line(asst(OTHER, 's4', NOW, OUT1)))
  await w.clock.advance(120_000)
  expect((await paneRow($, SELF)).usd).toBe(3)
  expect((await paneRow($, OTHER)).usd).toBe(3)
  // 只读了新增的那两段，主记录没有重读
  expect(w.reads.slice(n).map(r => `${r.path.slice(ROOT.length + 1)} @${r.offset}`).sort()).toEqual([
    `proj-a/${SELF}/subagents/agent-a.jsonl @${subA.length}`,
    `proj-b/${OTHER}/subagents/workflows/wf/agent-b.jsonl @${subB.length}`,
  ])
  const listed = w.lists.slice(mark)
  expect(listed).toContain(`${ROOT}/proj-a/${SELF}/subagents`)
  expect(listed).toContain(`${ROOT}/proj-b/${OTHER}/subagents`)
  expect(listed).not.toContain(`${ROOT}/proj-a/${idle}/subagents`)
})

test('主记录没动、子代理记录被重写变短：这个对话整份重来（主记录也从头读），旧数字一点不留', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-b', `${OTHER}.jsonl`, line(asst(OTHER, 'm1', NOW - 2 * HOUR, OUT1)), NOW - 2 * HOUR)
  w.put(
    'proj-b',
    `${OTHER}/subagents/agent-a.jsonl`,
    line(asst(OTHER, 's1', NOW - 2 * HOUR, OUT1)) + line(asst(OTHER, 's2', NOW - 2 * HOUR, OUT1)),
    NOW - 2 * HOUR,
  )
  await start($, w)
  expect((await paneRow($, OTHER)).usd).toBe(3)

  const n = w.reads.length
  const shorter = line(asst(OTHER, 's9', NOW - HOUR, { output: 25_000 }))
  w.put('proj-b', `${OTHER}/subagents/agent-a.jsonl`, shorter, NOW)
  await w.clock.advance(120_000)
  const row = await paneRow($, OTHER)
  expect(row.usd).toBe(1.5)
  expect(row.today).toBe(2.5)
  // 两个文件都从头读了一遍
  expect(w.reads.slice(n).map(r => `${r.path.slice(ROOT.length + 1)} @${r.offset}`).sort()).toEqual([
    `proj-b/${OTHER}.jsonl @0`,
    `proj-b/${OTHER}/subagents/agent-a.jsonl @0`,
  ])
  expect((await pane($)).text).not.toContain('排队读取')
})

test('写完不再动的子代理记录，去重用的 id 不留在存档里占地方；还在写的照留', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-a', `${SELF}/subagents/agent-old.jsonl`, line(asst(SELF, 's1', NOW - 3 * DAY, OUT1)), NOW - 3 * DAY)
  w.put('proj-a', `${SELF}/subagents/agent-new.jsonl`, line(asst(SELF, 's2', NOW - HOUR, OUT1)), NOW - HOUR)
  await start($, w)
  const dg = w.digests()[SELF]
  expect(dg.subs['agent-old.jsonl'].recent).toEqual([])
  expect(dg.subs['agent-new.jsonl'].recent).toEqual(['s2'])
  expect(dg.main.recent).toEqual(['m0'])
  // 金额不受影响
  expect((await paneRow($, SELF)).week).toBe(3)
})

test('被强杀后另起的一本账：这一段里子代理列出的用量也要从总账里扣掉，更早那一段的子代理不扣', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const K = 'b2b2b2b2-0000-0000-0000-000000000002'
  const restart = NOW - 2 * HOUR
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  // 第一段：主记录 $1.15、子代理 $0.25，进程被强杀，没留下总账。
  // 重开后另起一本账（从 restart 记起）：主记录 $0.80、子代理 $0.50，退出时总账 1.47 → 后台 0.17
  w.put(
    'proj-a',
    `${K}.jsonl`,
    line(asst(K, 'k1', restart - 3 * MIN, { output: 57_500 })) +
      line(asst(K, 'k2', restart + 2 * MIN, { output: 40_000 })) +
      line(ledger(K, 1.47, restart, restart + 5 * MIN)),
  )
  w.put('proj-a', `${K}/subagents/agent-a.jsonl`, line(asst(K, 'k0', restart - 2 * MIN, { output: 12_500 })))
  w.put('proj-a', `${K}/subagents/agent-b.jsonl`, line(asst(K, 'k3', restart + MIN, { output: 25_000 })))
  await start($, w)
  await press($, `toggle-${K}`)
  const row = await paneRow($, K)
  // 列出 1.15 + 0.25 + 0.80 + 0.50，加后台 0.17
  expect(row.usd).toBe(2.87)
  expect(row.text).toMatch(/后台请求\d+% · \$0\.17/)
})

// ───────── 旁支提问 ─────────

test('旁支提问并进所属对话时，token 和最后活动时间也一起并；从旁支再分叉出来的普通对话抄了“Side chat”标题，不算旁支', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const side = 'd1d1d1d1-0000-0000-0000-000000000001'
  const fork = 'd3d3d3d3-0000-0000-0000-000000000003'
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - 5 * HOUR, OUT1)))
  // 所属对话：3 小时前，输出 50k
  w.put('proj-b', `${OTHER}.jsonl`, line(title(OTHER, '正经对话')) + line(asst(OTHER, 'p1', NOW - 3 * HOUR, OUT1)), NOW - 3 * HOUR)
  // 它的旁支：2 小时前，输出 25k、输入 300k、缓存读 2M（$0.50 + $1.20 + $0.40）
  const sideText =
    line(title(side, 'Side chat')) +
    line(derived(side, OTHER)) +
    line(title(side, 'btw: 这句话是什么意思')) +
    line(asst(side, 's1', NOW - 2 * HOUR, { output: 25_000, input: 300_000, cacheRead: 2_000_000 }))
  w.put('proj-b', `${side}.jsonl`, sideText, NOW - 2 * HOUR)
  // 从旁支再分叉出来的普通对话：抄来的行里有“Side chat”“btw:”两个标题，但那是旁支的（sessionId 不是它自己）
  w.put(
    'proj-b',
    `${fork}.jsonl`,
    sideText + line(derived(fork, side)) + line(title(fork, '从旁支分叉的新对话')) + line(asst(fork, 'f1', NOW - HOUR, OUT1)),
  )
  await start($, w)
  await press($, `toggle-${OTHER}`)

  expect((await pane($)).rows.sort()).toEqual(['▸ ' + SELF.slice(0, 8), '▸ 从旁支分叉的新对话', '▾ 正经对话'].sort())
  const parent = await paneRow($, OTHER)
  expect(parent.usd).toBe(3.1)
  expect(parent.text).toContain('含 1 个旁支提问')
  expect(parent.text).toContain('输出75k')
  expect(parent.text).toContain('输入300k')
  expect(parent.text).toContain('缓存读2.0M')
  // 最后活动时间是旁支那条回复的，不是父对话自己 3 小时前那条
  expect(parent.text).toContain('2 小时前')
})

// ───────── 引擎推来的事件、定时器 ─────────

test('两轮扫描之间过了本地零点：30 秒一次的定时器发现换了一天，“今日”马上归零，不用等下一轮扫描', async ($, on) => {
  // 本地 23:59:10 开始，走 61 秒：2 分钟一轮的扫描还没到点，只有 30 秒的定时器在 00:00:10 响了一次
  const late = new Date(NOW)
  late.setHours(23, 59, 10, 0)
  const w = world(on, { now: late.getTime(), self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm1', late.getTime() - HOUR, OUT1)), late.getTime() - HOUR)
  await start($, w)
  expect((await paneRow($, SELF)).today).toBe(1)

  await w.clock.advance(61_000)
  const row = await paneRow($, SELF)
  expect(row.today).toBe(0)
  expect(row.week).toBe(1)
  expect(await bandText($)).not.toContain('今日')
})

test('引擎推来新的用量（session.measure）：那一行马上换成新的限额和费用，倒计时按当下的时间算，读数也共享给别的对话', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  // 引擎自己对这个事件的应答
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await start($, w)
  expect(await bandText($)).toContain('限额：等待首次响应')

  // 过了 20 秒（30 秒一次的定时器还没响过），第一条回复带回了读数
  await w.clock.advance(20_000)
  const resetsAt = new Date(NOW + 2 * HOUR).toISOString()
  await $.session.measure({
    context: { window: 1_000_000 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 42, resetsAt }],
    cost: { usd: 4.2 },
    changed: ['context', 'rateLimits', 'cost'],
  })
  const text = await bandText($)
  expect(text).toContain('5 小时 ━━━━━━━━ 42% ↻ 1小时59分')
  expect(text).toContain('本对话 ≈$4.20')
  expect(text).not.toContain('等待首次响应')
  expect((w.store.get('limits') as any).list).toEqual([{ kind: 'five_hour', percentUsed: 42, resetsAt }])
})

test('一个回合结束（turn.complete）：主对话的回合马上重新扫描，不用等 2 分钟；子代理的回合只累计 token、不扫描', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  // 引擎自己对这个事件的应答
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await start($, w)
  const turn = async (agentId?: string) => {
    await $.turn.complete({
      reason: 'answer',
      answer: 'ok',
      durationMs: 5,
      isAborted: false,
      turnId: 't1',
      usage: { input_tokens: 10, output_tokens: 7_000, cache_creation_input_tokens: 5, cache_read_input_tokens: 0, model: 'claude-opus-5-5' },
      ...(agentId ? { agentId } : {}),
    })
    await w.clock.settle()
  }
  // 记录里还没有本对话：回合报上来的 token 数先顶着，那一行不再挂着“等待首次响应”
  await turn()
  expect(await bandText($)).not.toContain('等待首次响应')

  // 记录文件写出来了。先是子代理的一个回合结束：token 照样累计，但不触发扫描，面板上还没有这个对话
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm1', NOW - MIN, OUT1)))
  const lists = w.lists.length
  await turn('agent-1')
  expect(w.lists.length).toBe(lists)
  expect((await pane($)).rows).toEqual([])

  // 主对话的回合结束：马上扫描，面板和那一行都换成记录里的数
  await turn()
  expect((await paneRow($, SELF)).usd).toBe(1)
  expect(await bandText($)).toContain('本对话 ≈$1.00')
})

test('长回合进行中本对话的实时费用涨了：60 秒一次的刷新发现后马上重扫，面板和那一行不用等到 2 分钟', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.state.cost = 1
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  await start($, w)
  expect((await paneRow($, SELF)).usd).toBe(1)

  // 记录里还没有新的一行，引擎的总账先涨了 $0.50
  w.state.cost = 1.5
  await w.clock.advance(60_000)
  const row = await paneRow($, SELF)
  expect(row.usd).toBe(1.5)
  expect(row.text).toContain('后台请求')
  expect(await bandText($)).toContain('本对话 ≈$1.50')
})

test('$.state 被清空（/clear 之后）：5 秒内把限额、费用、各对话的统计重新填回去，而且只填一次', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  // 被清空的值读出来是“从没写过”，直到 mod 再写一次
  const wiped = new Set<string>()
  on('state.get', async (_, e, next) => (wiped.has(e.key) ? { value: { value: undefined, version: 0 } } : next(e)))
  on('state.set', (_, e, next) => {
    wiped.delete(e.key)
    return next(e)
  })
  // 本对话还没有记录（那一行的费用用的是引擎的实时数字），别的对话有一条
  w.state.cost = 1.5
  w.state.rateLimits = [{ kind: 'five_hour', percentUsed: 33, resetsAt: new Date(NOW + HOUR).toISOString() }]
  w.put('proj-b', `${OTHER}.jsonl`, line(asst(OTHER, 'm0', NOW - HOUR, OUT1)))
  await start($, w)
  const filled = async () => {
    const text = await bandText($)
    expect(text).toContain('5 小时 ━━━━━━━━ 33%')
    expect(text).toContain('本对话 ≈$1.50')
    expect((await paneRow($, OTHER)).usd).toBe(1)
  }
  await filled()

  // mod 的全部状态（键名和 types/index.d.ts 里的一致）
  for (const key of ['limits', 'tokens', 'costUsd', 'now', 'rows', 'summary', 'view']) wiped.add(key)
  expect(await bandText($)).toContain('限额：等待首次响应')
  expect((await pane($)).rows).toEqual([])

  await w.clock.advance(5_000)
  await filled()
  // 填回去以后就不再折腾：下一个 5 秒不会又扫一遍
  const lists = w.lists.length
  await w.clock.advance(5_000)
  expect(w.lists.length).toBe(lists)
  await filled()
})

// ───────── 限额 ─────────

test('限额窗口过了重置时间：一周以内的显示“已重置”，超过一周的不再留着（那一行不显示，存档里也清掉）', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const at = (ms: number) => new Date(NOW + ms).toISOString()
  w.store.set('limits', {
    at: NOW - 8 * DAY,
    list: [
      { kind: 'five_hour', percentUsed: 10, resetsAt: at(HOUR) },
      // 差 1 分钟满一周
      { kind: 'seven_day', percentUsed: 30, resetsAt: at(-7 * DAY + MIN) },
      // 一周零 1 分钟以前就重置了
      { kind: 'seven_day_opus', percentUsed: 70, resetsAt: at(-7 * DAY - MIN) },
    ],
  })
  await start($, w)
  let text = await bandText($)
  expect(text).toContain('5 小时 ━━━━━━━━ 10%')
  expect(text).toContain('本周 ━━━━━━━━ 已重置')
  expect(text).not.toContain('Opus')
  expect((w.store.get('limits') as any).list.map((l: any) => l.kind)).toEqual(['five_hour', 'seven_day'])

  // 再过一分多钟，“本周”那个窗口也满一周了
  await w.clock.advance(65_000)
  text = await bandText($)
  expect(text).toContain('5 小时 ━━━━━━━━ 10%')
  expect(text).not.toContain('本周')
  expect((w.store.get('limits') as any).list.map((l: any) => l.kind)).toEqual(['five_hour'])
})

// ───────── 上下文 ─────────

test('那一行写本对话的上下文用了窗口的多少：取引擎推来的读数，和 5 小时窗口同一套颜色；压缩后还没回复时先不写', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await start($, w)
  // 还没有回复：引擎只给窗口大小，不写上下文
  expect(await bandText($)).not.toContain('上下文')

  const push = async (context: { tokens?: number; window: number; percent?: number }) => {
    await $.session.measure({ context, rateLimits: [], cost: { usd: 1 }, changed: ['context', 'cost'] })
    await w.clock.settle()
  }
  const tint = async () => {
    const band = await $.ui.mount(BAND)
    const all = await band.findAll({})
    await band.unmount()
    const pct = all.find((a: any) => a.type === 'Text' && /^\d+%$/.test(a.text) && all.some((b: any) => b.text === '上下文 '))
    return [all[0]?.text as string, (pct as any)?.props.color, (pct as any)?.props.weight]
  }

  await push({ tokens: 84_000, window: 200_000, percent: 42 })
  let [text, color, weight] = await tint()
  expect(text).toContain('本对话 ≈$1.00上下文 42%')
  expect(color).toBe('success')
  expect(weight).toBe('semibold')
  // 输出、输入、缓存读不在这一行
  expect(text).not.toContain('输出')

  // 1M 窗口：同样按比例写
  await push({ tokens: 650_000, window: 1_000_000, percent: 65 })
  ;[text, color] = await tint()
  expect(text).toContain('上下文 65%')
  expect(color).toBe('warning')

  // 引擎没给 percent 时自己算
  await push({ tokens: 170_000, window: 200_000 })
  ;[text, color] = await tint()
  expect(text).toContain('上下文 85%')
  expect(color).toBe('error')

  // 压缩完、下一次回复之前：引擎不给 tokens，先不写，不留旧数
  await push({ window: 200_000 })
  expect(await bandText($)).not.toContain('上下文')

  // 压缩后的第一次回复：变小
  await push({ tokens: 20_000, window: 200_000, percent: 10 })
  expect(await bandText($)).toContain('上下文 10%')
})

test('设了 autoCompactWindow：分母是压缩窗口（和 app 的 Context 面板一致），不是模型的 1M 窗口', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  // 总管理那次：442.7K / 500K，app 写 89%，这里原来按 1M 写成 44%
  w.state.compactWindow = 500_000
  w.state.context = { tokens: 442_700, window: 1_000_000, percent: 44 }
  await start($, w)
  expect(await bandText($)).toContain('上下文 89%')
  const asked = w.state.breakdownCalls
  expect(asked).toBeGreaterThan(0)

  // 引擎推送的读数也按 500K 算；压缩窗口记着，不每次都重新估
  await $.session.measure({
    context: { tokens: 250_000, window: 1_000_000, percent: 25 },
    rateLimits: [],
    cost: { usd: 1 },
    changed: ['context', 'cost'],
  })
  await w.clock.settle()
  expect(await bandText($)).toContain('上下文 50%')
  await w.clock.advance(60_000)
  expect(w.state.breakdownCalls).toBe(asked)

  // 设置改回去（不设）：过一阵重新问到的就是模型窗口
  w.state.compactWindow = undefined
  w.state.context = { tokens: 250_000, window: 1_000_000, percent: 25 }
  await w.clock.advance(6 * 60_000)
  expect(await bandText($)).toContain('上下文 25%')

  // 引擎给不出拆分（比如没有绑定会话）：照旧按模型窗口
  w.state.compactWindow = 0
  await w.clock.advance(6 * 60_000)
  expect(await bandText($)).toContain('上下文 25%')
})

test('上下文读数也跟着 60 秒一次的刷新走（没有推送时）；换了对话（/clear）就清掉旧对话的读数', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.state.context = { tokens: 300_000, window: 1_000_000, percent: 30 }
  await start($, w)
  expect(await bandText($)).toContain('上下文 30%')

  w.state.context = { tokens: 310_000, window: 1_000_000, percent: 31 }
  await w.clock.advance(60_000)
  expect(await bandText($)).toContain('上下文 31%')

  // /clear：记录文件换了，新对话还没有回复
  w.state.context = { window: 1_000_000 }
  w.state.selfPath = `${ROOT}/proj-a/aaaaaaaa-0000-0000-0000-000000000009.jsonl`
  await w.clock.advance(5_000)
  expect(await bandText($)).not.toContain('上下文')
})
