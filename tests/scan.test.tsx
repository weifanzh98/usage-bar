// 扫描这件事本身：一轮读不完的积压怎么接着读、读不了的怎么重试、卡住的一轮怎么被顶替，
// 以及同一个对话有两份、搬了文件夹、旁支里再开旁支时认不认得出谁是谁。
import { expect, test } from 'claude-code/testing'

import { BAND, DAY, PANE, ROOT, amount, asst, derived, line, relocated, start, title, world } from './kit'
import type { World } from './kit'

const NOW = Date.parse('2026-12-02T12:00:00.000Z')
const SELF = 'aaaaaaaa-0000-0000-0000-000000000001'
const OTHER = 'bbbbbbbb-0000-0000-0000-000000000002'
const HOUR = 3600_000
// Opus 5.5 标价下凑出 $1 的 token 数
const OUT1 = { output: 50_000 }
const sid = (i: number) => `f0f0f0f0-0000-0000-0000-${String(i).padStart(12, '0')}`
const pad = (i: number) => String(i).padStart(3, '0')

/** 画一次面板：今日和近 7 天两格、“排队读取”的提示、某个对话那一行的标题和金额 */
const look = async ($: any, id = SELF) => {
  const ui = await $.ui.mount(PANE)
  const row = await ui.find({ key: `row-${id}` })
  const name = (await ui.find({ key: `toggle-${id}` }))?.text as string | undefined
  const today = amount((await ui.find({ key: 'today' }))?.text)
  const week = amount((await ui.find({ key: 'week' }))?.text)
  const queue = ((await ui.find({ type: 'Text', text: '排队读取' }))?.text as string | undefined) ?? ''
  await ui.unmount()
  return { name, usd: amount(row?.text), today, week, queue }
}
const press = async ($: any, key: string) => {
  const ui = await $.ui.mount(PANE)
  await ui.press({ key })
  await ui.unmount()
}
/** 扫描了几轮：每一轮都把项目根目录列一次 */
const scansOf = (w: World) => w.lists.filter(d => d === ROOT).length
const readsOf = (w: World, path: string) => w.reads.filter(r => r.path === path).length

test('别的项目目录里读不完的积压：每 2 秒接着读一轮直到读完，排队的提示一直如实；读完才回到只列活跃的目录', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  // 130 个两天多以前的对话，各 $1：前 70 个一个对话一个目录，后 60 个挤在同一个目录。这些目录最近一天都没有动静
  for (let i = 0; i < 130; i++) {
    const ts = NOW - 2 * DAY - i * 60_000
    w.put(i < 70 ? `proj-c${i}` : 'proj-cold', `${sid(i)}.jsonl`, line(asst(sid(i), `m${i}`, ts, OUT1)), ts)
  }
  await start($, w)
  const seen = async () => {
    const v = await look($)
    return { read: Object.keys(w.digests()).length, week: v.week, queue: v.queue }
  }
  // 一轮最多读 60 个文件：本对话加最近的 59 个
  const t0 = await seen()
  await w.clock.advance(2_000)
  const t2 = await seen()
  await w.clock.advance(2_000)
  const t4 = await seen()
  expect({ t0, t2, t4 }).toEqual({
    t0: { read: 60, week: 60, queue: '还有 71 个记录文件在排队读取' },
    t2: { read: 120, week: 120, queue: '还有 11 个记录文件在排队读取' },
    t4: { read: 131, week: 131, queue: '' },
  })

  // 读完以后，平时那一轮又只列项目根目录和本对话所在的目录
  const mark = w.lists.length
  await w.clock.advance(120_000)
  expect(w.lists.slice(mark).sort()).toEqual([ROOT, `${ROOT}/proj-a`])
})

test('一轮的上限把一个旧对话的子代理记录切在了后面：读完之前每轮都再去翻它的子代理目录，读完就不再翻', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const X = 'eeeeeeee-0000-0000-0000-000000000009'
  const ts = NOW - 3 * DAY
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  // 三天前的对话（超过 36 小时没动，平时不再翻它的子代理目录）：主记录 $1，130 个子代理各 $1
  w.put('proj-a', `${X}.jsonl`, line(title(X, '大工作流')) + line(asst(X, 'x-main', ts, OUT1)), ts)
  for (let i = 0; i < 130; i++) {
    const text = line(asst(X, `x-sub-${i}`, ts - 1000, OUT1, { isSidechain: true }))
    w.put('proj-a', `${X}/subagents/agent-${pad(i)}.jsonl`, text, ts - 1000 - i)
  }
  await start($, w)
  await press($, 'range-week')
  const seen = async () => {
    const v = await look($, X)
    return { row: v.usd, week: v.week, queue: v.queue, owed: w.digests()[X]?.subsLeft }
  }
  // 第一轮 60 个：本对话、它的主记录、58 个子代理；还欠 72 个
  const t0 = await seen()
  await w.clock.advance(2_000)
  const t2 = await seen()
  await w.clock.advance(2_000)
  const t4 = await seen()
  expect({ t0, t2, t4 }).toEqual({
    t0: { row: 59, week: 60, queue: '还有 72 个记录文件在排队读取', owed: 72 },
    t2: { row: 119, week: 120, queue: '还有 12 个记录文件在排队读取', owed: 12 },
    t4: { row: 131, week: 132, queue: '', owed: 0 },
  })
  expect(Object.keys(w.digests()[X].subs).length).toBe(130)

  // 不欠了：它又是个平时不用翻子代理目录的旧对话
  const mark = w.lists.length
  await w.clock.advance(240_000)
  expect(w.lists.slice(mark).filter(d => d.includes('/subagents'))).toEqual([])
})

test('旧对话有一个子代理记录这一轮没读成：摘要里记着还欠一个，按平时的节奏再去翻、再读，不会从此漏掉', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const X = 'eeeeeeee-0000-0000-0000-000000000009'
  const ts = NOW - 3 * DAY
  const sub = (id: string) => line(asst(X, id, ts, OUT1, { isSidechain: true }))
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-a', `${X}.jsonl`, line(asst(X, 'x-main', ts, OUT1)), ts)
  w.put('proj-a', `${X}/subagents/agent-a.jsonl`, sub('x-a'), ts)
  w.put('proj-a', `${X}/subagents/agent-b.jsonl`, sub('x-b'), ts)
  // agent-b 第一次读失败（比如正被别的进程占着）
  w.failOn('proj-a', `${X}/subagents/agent-b.jsonl`, 1)
  await start($, w)
  const seen = async () => {
    const v = await look($)
    return {
      week: v.week,
      queue: v.queue,
      tries: readsOf(w, `${ROOT}/proj-a/${X}/subagents/agent-b.jsonl`),
      owed: w.digests()[X]?.subsLeft,
    }
  }
  const t0 = await seen()
  // 读失败的不会 2 秒一轮地重试，但也不能就此忘掉
  await w.clock.advance(60_000)
  const t60 = await seen()
  await w.clock.advance(60_000)
  const t120 = await seen()
  expect({ t0, t60, t120 }).toEqual({
    t0: { week: 3, queue: '还有 1 个记录文件在排队读取', tries: 1, owed: 1 },
    t60: { week: 3, queue: '还有 1 个记录文件在排队读取', tries: 1, owed: 1 },
    t120: { week: 4, queue: '', tries: 2, owed: 0 },
  })
  expect(w.logs).toEqual([])
})

const WF = 'cccccccc-0000-0000-0000-000000000003'
const OLD = 'dddddddd-0000-0000-0000-000000000004'
/**
 * 本对话闲了 3 小时；还有一个 5 小时前的对话；还有一个跑工作流的对话，放在 dir 里：
 * 主记录 2 小时前就不动了，61 个子代理记录是最近一小时写的。每个文件 $1，一共 64 个文件
 */
const workflow = (w: World, dir: string) => {
  w.put('proj-a', `${SELF}.jsonl`, line(title(SELF, '本对话')) + line(asst(SELF, 'm-self', NOW - 3 * HOUR, OUT1)), NOW - 3 * HOUR)
  w.put('proj-a', `${OLD}.jsonl`, line(title(OLD, '旧对话')) + line(asst(OLD, 'm-old', NOW - 5 * HOUR, OUT1)), NOW - 5 * HOUR)
  w.put(dir, `${WF}.jsonl`, line(title(WF, '工作流')) + line(asst(WF, 'm-wf', NOW - 2 * HOUR, OUT1)), NOW - 2 * HOUR)
  for (let i = 0; i < 61; i++) {
    const ts = NOW - HOUR + i * 1000
    const text = line(asst(WF, `m-sub-${i}`, ts, OUT1, { isSidechain: true }))
    w.put(dir, `${WF}/subagents/workflows/wf_1/agent-${pad(i)}.jsonl`, text, ts)
  }
}
/** 启动时看一眼，过一分钟再看一眼 */
const drain = async ($: any, w: World) => {
  await start($, w)
  const v0 = await look($, WF)
  const band = await $.ui.mount(BAND)
  const bandText = (await band.findAll({}))[0]?.text as string
  await band.unmount()
  const first = {
    reads: w.reads.length,
    head: w.reads.slice(0, 2).map(r => r.path.slice(ROOT.length + 1)),
    // 输入框上方那一行里“本对话”后面写着什么
    band: /本对话[^·]*/.exec(bandText)?.[0].trim(),
    self: (await look($)).usd,
    wf: [v0.name, v0.usd],
    today: v0.today,
    queue: v0.queue,
  }
  await w.clock.advance(60_000)
  const v1 = await look($, WF)
  const after = {
    reads: w.reads.length,
    files: new Set(w.reads.map(r => r.path)).size,
    self: (await look($)).usd,
    wf: [v1.name, v1.usd],
    old: (await look($, OLD)).usd,
    today: v1.today,
    queue: v1.queue,
  }
  return { first, after }
}
const drained = (dir: string) => ({
  // 第一轮 60 个：先是本对话，再是工作流的主记录，然后才是它的 58 个子代理记录
  first: {
    reads: 60,
    head: [`proj-a/${SELF}.jsonl`, `${dir}/${WF}.jsonl`],
    band: '本对话 ≈$1.00',
    self: 1,
    wf: ['▸ 工作流', 59],
    today: 60,
    queue: '还有 4 个记录文件在排队读取',
  },
  // 第二轮读完剩下的 4 个；64 个文件每个只读过一次
  after: { reads: 64, files: 64, self: 1, wf: ['▸ 工作流', 62], old: 1, today: 64, queue: '' },
})

test('子代理记录比主记录新、多到一轮读不完：先读当前对话和主记录，两轮读完，每个文件只读一次', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  workflow(w, 'proj-a')
  expect(await drain($, w)).toEqual(drained('proj-a'))
  // 之后（含一次全量清点）不再有东西要读
  await w.clock.advance(600_000)
  expect(w.reads.length).toBe(64)
  expect(w.logs).toEqual([])
})

test('同样的工作流在一个平时不列的项目目录里：一样两轮读完，不会悄悄漏掉这个对话', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  workflow(w, 'proj-b')
  expect(await drain($, w)).toEqual(drained('proj-b'))
  await w.clock.advance(600_000)
  expect(w.reads.length).toBe(64)
})

test('主记录一时读不了：它的子代理记录也先不读（不留只有子代理的半份摘要），按 2 分钟的节奏重试，不会 2 秒一轮空转', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(title(SELF, '本对话')) + line(asst(SELF, 'm-self', NOW - 3 * HOUR, OUT1)), NOW - 3 * HOUR)
  w.put('proj-a', `${WF}.jsonl`, line(title(WF, '工作流')) + line(asst(WF, 'm-wf', NOW - 2 * HOUR, OUT1)), NOW - 2 * HOUR)
  w.put('proj-a', `${WF}/subagents/agent-a.jsonl`, line(asst(WF, 'm-sub', NOW - HOUR, OUT1, { isSidechain: true })), NOW - HOUR)
  // 主记录头两次读都失败，第三次才读得出来
  w.failOn('proj-a', `${WF}.jsonl`, 1)
  w.failOn('proj-a', `${WF}.jsonl`, 2)
  await start($, w)
  const seen = async () => {
    const v = await look($, WF)
    return {
      // [主记录试了几次, 子代理记录读了几次]
      tries: [readsOf(w, `${ROOT}/proj-a/${WF}.jsonl`), readsOf(w, `${ROOT}/proj-a/${WF}/subagents/agent-a.jsonl`)],
      row: [v.name, v.usd],
      today: v.today,
      queue: v.queue,
    }
  }
  const t0 = await seen()
  await w.clock.advance(60_000)
  const t60 = await seen()
  await w.clock.advance(60_000)
  const t120 = await seen()
  await w.clock.advance(120_000)
  const t240 = await seen()
  const waiting = { row: [undefined, NaN], today: 1, queue: '还有 2 个记录文件在排队读取' }
  expect({ t0, t60, t120, t240 }).toEqual({
    t0: { tries: [1, 0], ...waiting },
    t60: { tries: [1, 0], ...waiting },
    t120: { tries: [2, 0], ...waiting },
    t240: { tries: [3, 1], row: ['▸ 工作流', 2], today: 3, queue: '' },
  })
  expect(w.logs).toEqual([])
})

test('积压还没读完时又来了别的触发（这里是 /usage-all）：只多读它自己那一轮，不会多出一条并行的 2 秒循环', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, { output: 500 })))
  for (let i = 0; i < 600; i++) {
    w.put('proj-many', `${sid(i)}.jsonl`, line(asst(sid(i), `m${i}`, NOW - HOUR - i * 1000, { output: 500 })))
  }
  await start($, w)
  const run = async () => {
    await $.command.run({ command: 'usage-all', args: '' } as never)
    await w.clock.settle()
  }
  // 头两个 2 秒的空档里各来一次：第 0.3 秒、第 2.4 秒
  await w.clock.advance(300)
  await run()
  await w.clock.advance(1_700 + 400)
  await run()
  await w.clock.advance(1_600)
  // [扫描了几轮, 读了几个文件]：到第 4 秒是启动那一轮、两次 /usage-all 各一轮、中间接着读的一轮
  const by4s = [scansOf(w), w.reads.length]
  // 此后每 2 秒还是只有一轮、读 60 个文件
  const per: number[][] = []
  for (let i = 0; i < 3; i++) {
    const before = [scansOf(w), w.reads.length] as const
    await w.clock.advance(2_000)
    per.push([scansOf(w) - before[0], w.reads.length - before[1]])
  }
  expect({ by4s, per }).toEqual({
    by4s: [4, 240],
    per: [
      [1, 60],
      [1, 60],
      [1, 60],
    ],
  })
  // 最后照样全部读完，每个文件一次
  await w.clock.advance(20_000)
  expect([Object.keys(w.digests()).length, w.reads.length]).toEqual([601, 601])
})

/** 本对话和乙各 $1，都在 proj-a */
const pair = (w: World) => {
  w.put('proj-a', `${SELF}.jsonl`, line(title(SELF, '本对话')) + line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-a', `${OTHER}.jsonl`, line(title(OTHER, '乙')) + line(asst(OTHER, 'o0', NOW - HOUR, OUT1)), NOW - 2000)
  return { self: `${ROOT}/proj-a/${SELF}.jsonl`, other: `${ROOT}/proj-a/${OTHER}.jsonl` }
}

test(
  '卡住超过 5 分钟的那一轮由新一轮顶替（按引擎的时钟算）；旧一轮醒来后不把进度拨回去，这期间的新回复不会算两遍',
  { timeoutMs: 15_000 },
  async ($, on) => {
    const w = world(on, { now: NOW, self: SELF })
    const path = pair(w)
    // 启动时那一轮去读本对话的记录，引擎过了 400 秒才应答
    w.slowReads.set(`${path.self}#1`, 400_000)
    await start($, w)
    // 第 100 秒：乙又答了 20 条（比去重记着的最近 16 条多）
    await w.clock.advance(100_000)
    w.append('proj-a', `${OTHER}.jsonl`, Array.from({ length: 20 }, (_, i) => line(asst(OTHER, `o${i + 1}`, NOW, OUT1))).join(''))
    const size = w.size('proj-a', `${OTHER}.jsonl`)

    // 5 分钟没有任何进展：第 360 秒的定时扫描不再等它。卡住的那次读要到第 400 秒才回来
    await w.clock.advance(270_000)
    expect({ scans: scansOf(w), self: (await look($)).usd, other: (await look($, OTHER)).usd }).toEqual({ scans: 2, self: 1, other: 21 })

    // 旧一轮醒来，之后又过了好几轮（含一次全量清点）
    await w.clock.advance(630_000)
    expect((await look($, OTHER)).usd).toBe(21)
    // 乙的记录从头到尾只读过一次；摘要里的进度就是文件的长度
    expect(w.reads.filter(r => r.path === path.other)).toEqual([{ path: path.other, offset: 0, length: size }])
    expect(w.digests()[OTHER].main.offset).toBe(size)
    expect(w.logs).toEqual([])
  },
)

test(
  '顶替上来的那一轮读得慢、但一直有进展：不会再被顶替；被顶替的旧一轮醒来也不解锁，不会多出第三轮同时在跑',
  { timeoutMs: 15_000 },
  async ($, on) => {
    const w = world(on, { now: NOW, self: SELF })
    const path = pair(w)
    // 第一轮卡 400 秒。第 360 秒顶替上来的第二轮：读本对话用了 200 秒，读乙又用了 200 秒，第 760 秒才读完
    w.slowReads.set(`${path.self}#1`, 400_000)
    w.slowReads.set(`${path.self}#2`, 200_000)
    w.slowReads.set(`${path.other}#1`, 200_000)
    await start($, w)

    // 第 750 秒：第二轮已经跑了 390 秒，但第 560 秒读完过一个文件，算有进展；
    // 第 480、600、720 秒的定时扫描都只是排队，第 400 秒醒来的旧一轮也什么都没再做
    await w.clock.advance(750_000)
    expect({ scans: scansOf(w), reads: w.reads.map(r => r.path) }).toEqual({ scans: 2, reads: [path.self, path.self, path.other] })

    // 第二轮读完，补上排队的那一轮：没有新东西可读
    await w.clock.advance(20_000)
    expect({ scans: scansOf(w), reads: w.reads.length, self: (await look($)).usd, other: (await look($, OTHER)).usd }).toEqual({
      scans: 3,
      reads: 3,
      self: 1,
      other: 1,
    })
    expect(w.logs).toEqual([])
  },
)

test('同一个对话在两个项目目录里各有一份：平时只列到旧的那份时，不拿它把读好的摘要冲掉', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const BUSY = 'cccccccc-0000-0000-0000-000000000003'
  const D1 = 'd1d1d1d1-0000-0000-0000-000000000001'
  const D2 = 'd2d2d2d2-0000-0000-0000-000000000002'
  const stale = (id: string) => line(asst(id, 'a1', NOW - 5 * DAY, OUT1))
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-busy', `${BUSY}.jsonl`, line(asst(BUSY, 'm1', NOW - HOUR, OUT1)), NOW - HOUR)
  // 搬家时留下的旧副本（$1）在一直有人用的目录里：一个在本对话的目录，一个在别的对话今天还在用的目录。
  // 新的那份（三天前接着写过）在平时不列的目录里
  w.put('proj-a', `${D1}.jsonl`, stale(D1), NOW - 5 * DAY)
  w.put('proj-quiet', `${D1}.jsonl`, stale(D1) + line(asst(D1, 'a2', NOW - 3 * DAY, OUT1)), NOW - 3 * DAY)
  w.put('proj-busy', `${D2}.jsonl`, stale(D2), NOW - 5 * DAY)
  w.put('proj-calm', `${D2}.jsonl`, stale(D2) + line(asst(D2, 'a2', NOW - 3 * DAY, { output: 100_000 })), NOW - 3 * DAY)
  await start($, w)

  // 近 7 天：本对话 1 + 忙的那个 1 + 两个搬过家的 2 和 3。每 2 分钟看一眼
  const weeks = [(await look($)).week]
  const dirs = new Set<string>()
  const step = async () => {
    await w.clock.advance(120_000)
    weeks.push((await look($)).week)
    for (const id of [D1, D2]) dirs.add(String(w.digests()[id]?.dir).slice(ROOT.length + 1))
  }
  // 平时的一轮只列得到旧副本所在的那两个目录
  const mark = w.lists.length
  await step()
  expect(w.lists.slice(mark).sort()).toEqual([ROOT, `${ROOT}/proj-a`, `${ROOT}/proj-busy`])
  // 一共看 12 分钟：中间有一次全量清点，之后又是平时的清点
  for (let i = 0; i < 5; i++) await step()
  expect(weeks).toEqual([7, 7, 7, 7, 7, 7, 7])
  expect([...dirs].sort()).toEqual(['proj-calm', 'proj-quiet'])
  // 旧副本一次都没读过，新的那份各读一次
  const copies = w.reads.map(r => r.path.slice(ROOT.length + 1)).filter(p => p.includes(D1) || p.includes(D2))
  expect(copies.sort()).toEqual([`proj-calm/${D2}.jsonl`, `proj-quiet/${D1}.jsonl`])
})

test('对话搬到别的文件夹：不用等模型下一次回复，面板里的文件夹马上跟着换；分叉抄来的搬家记录不算数', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const MOVED = 'b1b1b1b1-0000-0000-0000-000000000001'
  const FRESH = 'b2b2b2b2-0000-0000-0000-000000000002'
  const FORK = 'b3b3b3b3-0000-0000-0000-000000000003'
  // 没选文件夹的对话在 app 自建的临时目录里，面板上归在“无文件夹”
  const SCRATCH = 'C:\\Users\\u\\AppData\\Roaming\\Claude\\scratch-workspaces\\x\\scratch-2026-12-01-2de59a'
  const NEW = 'C:\\Users\\u\\newplace'
  w.put('proj-a', `${SELF}.jsonl`, line(title(SELF, '本对话')) + line(asst(SELF, 'm0', NOW - HOUR, { output: 5_000 })))
  // 甲：现在还在临时目录里，等会儿搬
  w.put('scratch-dir', `${MOVED}.jsonl`, line(title(MOVED, '甲')) + line(asst(MOVED, 'm1', NOW - HOUR, OUT1, { cwd: SCRATCH })))
  // 乙：早就搬过了，搬完以后模型还没再回复过；这份记录是头一回读
  w.put(
    'C--Users-u-elsewhere',
    `${FRESH}.jsonl`,
    line(title(FRESH, '乙')) +
      line(asst(FRESH, 'm2', NOW - HOUR, { output: 100_000 }, { cwd: SCRATCH })) +
      line(relocated(FRESH, 'C:\\Users\\u\\elsewhere')),
  )
  // 分叉：父对话（本对话）的行原样抄了过来，里面有一行父对话的搬家记录
  w.put(
    'proj-b',
    `${FORK}.jsonl`,
    line(asst(SELF, 'm0', NOW - HOUR, { output: 5_000 })) +
      line(title(FORK, '叉')) +
      line(asst(FORK, 'm3', NOW - HOUR, { output: 150_000 }, { cwd: 'C:\\Users\\u\\forkdir' })) +
      line(relocated(SELF, NEW)),
  )
  await start($, w)
  await press($, 'group')
  const folders = async () => {
    const ui = await $.ui.mount(PANE)
    const all = await ui.findAll({ type: 'Button' })
    await ui.unmount()
    return all.filter(b => String(b.key).startsWith('open-')).map(b => b.text)
  }
  const before = await folders()

  // 甲搬家：引擎往记录里写一行搬家记录（随后的 user 行也带着新目录），记录文件挪到新的项目目录。模型没有再回复
  const sizeBefore = w.size('scratch-dir', `${MOVED}.jsonl`)
  const readsBefore = w.reads.length
  const metaUser = { type: 'user', isMeta: true, message: { role: 'user', content: '<x>' }, sessionId: MOVED, cwd: NEW }
  w.append('scratch-dir', `${MOVED}.jsonl`, line(relocated(MOVED, NEW)) + line(metaUser))
  w.move('scratch-dir', 'C--Users-u-newplace', MOVED)
  await w.clock.advance(120_000)
  const after = await folders()
  // 按金额从大到小：叉 $3、乙 $2、甲 $1、本对话 $0.10
  expect({ before, after }).toEqual({
    before: ['▸ forkdir · 1 个', '▸ elsewhere · 1 个', '▸ 无文件夹 · 1 个', '▸ proj · 1 个'],
    after: ['▸ forkdir · 1 个', '▸ elsewhere · 1 个', '▸ newplace · 1 个', '▸ proj · 1 个'],
  })
  expect(w.digests()[MOVED].cwd).toBe(NEW)
  // 搬完只读了新增的那两行
  const path = `${ROOT}/C--Users-u-newplace/${MOVED}.jsonl`
  expect(w.reads.slice(readsBefore)).toEqual([{ path, offset: sizeBefore, length: w.size('C--Users-u-newplace', `${MOVED}.jsonl`) - sizeBefore }])
})

// 一串旁支：S(0) 是正经对话，S(i) 是从 S(i-1) 里开出来的旁支提问。每个对话自己花 $1
const S = (i: number) => `e${i}e${i}e${i}e${i}-0000-0000-0000-00000000000${i}`
/** 第 depth 层那个对话的记录：上面各层的内容原样抄下来（还带着它们各自的 sessionId），再加自己的 */
const sideChain = (depth: number) => {
  let text = line(title(S(0), '正经对话')) + line(asst(S(0), 'a0', NOW - 2 * HOUR, OUT1))
  for (let i = 1; i <= depth; i++) {
    text +=
      line(title(S(i), 'Side chat')) +
      line(derived(S(i), S(i - 1))) +
      line(title(S(i), `btw: 第 ${i} 问`)) +
      line(asst(S(i), `a${i}`, NOW - HOUR, OUT1))
  }
  return text
}
/** 面板上有哪些行、各行金额加起来是多少、正经对话那一行写着什么、有没有“未列出”那一行 */
const sideRows = async ($: any) => {
  const ui = await $.ui.mount(PANE)
  const all = await ui.findAll({})
  await ui.unmount()
  const rows: string[] = all.filter((a: any) => String(a.key).startsWith('toggle-')).map((a: any) => a.text)
  const amounts: number[] = all.filter((a: any) => String(a.key).startsWith('row-')).map((a: any) => amount(a.text))
  const main = all.find((a: any) => a.key === `row-${S(0)}`)?.text as string
  return {
    rows: rows.sort(),
    main: amount(main),
    sides: /含 \d+ 个旁支提问/.exec(main)?.[0] ?? '',
    listed: amounts.reduce((n, v) => n + v, 0),
    today: amount(all.find((a: any) => a.key === 'today')?.text),
    hasUnlisted: all.some((a: any) => a.type === 'Text' && a.text === '未列出的更早对话'),
  }
}
/** 正经对话先在，旁支一个接一个地开出来（每 2 分钟一个），每开一个看一眼面板 */
const openSides = async ($: any, w: World, depth: number) => {
  w.put('proj-a', `${SELF}.jsonl`, line(title(SELF, '本对话')) + line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  w.put('proj-b', `${S(0)}.jsonl`, sideChain(0))
  await start($, w)
  await press($, `toggle-${S(0)}`)
  const seen = [await sideRows($)]
  for (let i = 1; i <= depth; i++) {
    w.put('proj-b', `${S(i)}.jsonl`, sideChain(i), w.clock.now())
    await w.clock.advance(120_000)
    seen.push(await sideRows($))
  }
  return seen
}

test('旁支提问里再开的旁支：先开的先读到也一样，都并进最上面那个对话，不会单列出来', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const rows = ['▸ 本对话', '▾ 正经对话']
  expect(await openSides($, w, 2)).toEqual([
    { rows, main: 1, sides: '', listed: 2, today: 2, hasUnlisted: false },
    { rows, main: 2, sides: '含 1 个旁支提问', listed: 3, today: 3, hasUnlisted: false },
    { rows, main: 3, sides: '含 2 个旁支提问', listed: 4, today: 4, hasUnlisted: false },
  ])
})

// 这一条现在不过，是故意留着的：它证明上面那个修复之后还剩下一个问题。
// 顺着“派生自”往上找最多找 4 步，第 5 层的旁支只找到第 1 层那个旁支为止；而第 1 层那个旁支自己已经并进了正经对话，
// 于是第 5 层的用量被加到了一个已经不在列表里的行上：哪一行都不算它，合计里却有它，面板上多出一行“未列出的更早对话”。
// （改之前的代码在这种情况下只是多列出几行“旁支：…”，每一笔用量都还在某一行里。）
test('旁支一层套一层套到第 5 层：每个旁支的用量都还算在某一行里，各行加起来等于今日合计', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const last = (await openSides($, w, 5)).at(-1)!
  // 本对话 $1，正经对话加 5 个旁支一共 $6
  expect({ listed: last.listed, today: last.today, hasUnlisted: last.hasUnlisted }).toEqual({ listed: 7, today: 7, hasUnlisted: false })
})
