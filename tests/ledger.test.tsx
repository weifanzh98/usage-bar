// 总账（cost-state）口径：每笔总账只和它自己那一段里列出的用量比，
// 多出来的才是后台请求，不多算、不漏算，记在对的那一天。
// 夹具照引擎真实的写法：进程正常退出时写一笔总账（带起始时间和记了多久）；之后每次恢复都接着同一本账记，
// 起始时间不变；被强杀的那一段没有总账；只有还没写过总账的对话，重开时才另起一本；
// 分叉出来的对话把父对话的行原样抄过去（还带着父对话的 sessionId）。
import { expect, test } from 'claude-code/testing'

import { BAND, DAY, PANE, amount, asst, derived, ledger, line, start, title, world } from './kit'

const NOW = Date.parse('2026-12-02T12:00:00.000Z')
const SELF = 'aaaaaaaa-0000-0000-0000-000000000001'
const OTHER = 'bbbbbbbb-0000-0000-0000-000000000002'
const HOUR = 3600_000
const MIN = 60_000
// Opus 5.5 标价下凑出 $1、$0.5、1 分钱的 token 数
const OUT1 = { output: 50_000 }
const HALF = { output: 25_000 }
const CENT = { output: 500 }
// 子代理记录里的行
const SIDE = { isSidechain: true }
const cid = (n: number) => `cccccccc-0000-0000-0000-${String(n).padStart(12, '0')}`

/** 面板里一个对话那一行：范围切到“全部”并把它展开。usd 是整场金额，bg 是详情里“后台请求”那一项（没有这一项就是 0） */
const look = async ($: any, id: string) => {
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'range-all' })
  let row = await ui.find({ key: `row-${id}` })
  if (row && !String(row.text).includes('合计')) {
    await ui.press({ key: `toggle-${id}` })
    row = await ui.find({ key: `row-${id}` })
  }
  await ui.unmount()
  const text = row?.text as string | undefined
  const bg = /后台请求(?:<?[0-9]+% · )?\$([0-9]+\.[0-9]{2})/.exec(text ?? '')
  return { text, usd: amount(text), bg: bg ? Number(bg[1]) : 0 }
}
/** [整场金额, 其中的后台请求] */
const usdAndBg = async ($: any, id: string) => {
  const row = await look($, id)
  return [row.usd, row.bg]
}
/** 面板顶上“今日”“近 7 天”两格的金额 */
const tiles = async ($: any) => {
  const ui = await $.ui.mount(PANE)
  const today = amount((await ui.find({ key: 'today' }))?.text)
  const week = amount((await ui.find({ key: 'week' }))?.text)
  await ui.unmount()
  return { today, week }
}
/** 输入框上方那一行写了什么 */
const bandText = async ($: any) => {
  const band = await $.ui.mount(BAND)
  const text = (await band.findAll({}))[0]?.text as string
  await band.unmount()
  return text
}

test('主对话最后一条回复之后子代理还在答、进程就退出了：子代理的用量算在这一段里，不会又当成后台请求再算一遍', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const S = NOW - 3 * HOUR
  const [X, Y, Z] = [cid(1), cid(2), cid(3)]
  // 子代理从 S+2 分起答了三条、共 $3，最后一条在 S+10 分
  const agent = (id: string) => [2, 6, 10].map(m => line(asst(id, `a${m}`, S + m * MIN, OUT1, SIDE))).join('')
  // X：主对话在 S 回了一条（$1）就去等子代理；S+11 分进程正常退出，总账 4.2（后台 0.2）
  w.put('proj-a', `${X}.jsonl`, line(asst(X, 'm1', S, OUT1)) + line(ledger(X, 4.2, S - MIN, S + 11 * MIN)))
  w.put('proj-a', `${X}/subagents/agent-a.jsonl`, agent(X))
  // Y：同上，之后恢复（接着同一本账）又列出 $1、后台 0.1，再退出时总账 5.3
  w.put(
    'proj-a',
    `${Y}.jsonl`,
    line(asst(Y, 'm1', S, OUT1)) +
      line(ledger(Y, 4.2, S - MIN, S + 11 * MIN)) +
      line(asst(Y, 'm2', S + HOUR, OUT1)) +
      line(ledger(Y, 5.3, S - MIN, S + HOUR + MIN)),
  )
  w.put('proj-a', `${Y}/subagents/agent-a.jsonl`, agent(Y))
  // Z：两个子代理，主对话在它们之间回过一条；第二个（工作流的子代理）答完 1 分钟后退出，总账 4.1（后台 0.1）
  w.put(
    'proj-a',
    `${Z}.jsonl`,
    line(asst(Z, 'm1', S, OUT1)) + line(asst(Z, 'm2', S + 5 * MIN, OUT1)) + line(ledger(Z, 4.1, S - MIN, S + 10 * MIN)),
  )
  w.put('proj-a', `${Z}/subagents/agent-a.jsonl`, line(asst(Z, 'a1', S + 3 * MIN, OUT1, SIDE)))
  w.put('proj-a', `${Z}/subagents/workflows/wf_1/agent-b.jsonl`, line(asst(Z, 'b1', S + 9 * MIN, OUT1, SIDE)))
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 's1', NOW - HOUR, OUT1)))
  await start($, w)

  // 列出的 4 / 5 / 3 之外，后台请求只有总账多出来的那一点
  expect(await usdAndBg($, X)).toEqual([4.2, 0.2])
  expect(await usdAndBg($, Y)).toEqual([5.3, 0.3])
  expect(await usdAndBg($, Z)).toEqual([4.1, 0.1])
  // 今日：本对话 1 + 4.2 + 5.3 + 4.1
  expect((await tiles($)).today).toBe(14.6)
  // 存下来的那笔总账带着进程退出的时间
  expect(w.digests()[X].snaps[0][5]).toBe(S + 11 * MIN)
})

test('对话还在跑的时候就扫过一轮，子代理答完进程才退出：总账后到，算出来和一次读完一样', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const X = cid(1)
  const S = NOW - 30 * MIN
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 's1', NOW - HOUR, OUT1)))
  // 主对话回了一条（$1），子代理刚答了第一条（$1）。这时还没有总账，后台部分无从得知
  w.put('proj-a', `${X}.jsonl`, line(asst(X, 'm1', S, OUT1)))
  w.put('proj-a', `${X}/subagents/agent-a.jsonl`, line(asst(X, 'a1', S + 2 * MIN, OUT1, SIDE)))
  await start($, w)
  expect(await usdAndBg($, X)).toEqual([2, 0])

  // 子代理又答了两条（$2），答完 1 分钟进程正常退出，总账 4.2（后台 0.2）
  w.append('proj-a', `${X}/subagents/agent-a.jsonl`, line(asst(X, 'a2', NOW + MIN, OUT1, SIDE)) + line(asst(X, 'a3', NOW + 2 * MIN, OUT1, SIDE)))
  w.append('proj-a', `${X}.jsonl`, line(ledger(X, 4.2, S - MIN, NOW + 3 * MIN)))
  await w.clock.advance(5 * MIN)
  expect(await usdAndBg($, X)).toEqual([4.2, 0.2])
})

test('当前对话是分叉出来的，引擎让它接着父对话的账本记：父对话已经记到的那部分不算它花的', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF, selfDir: 'proj-b' })
  const T0 = NOW - 3 * HOUR
  // 父对话：列出 $1，正常退出过一次，总账 1.2（后台 0.2）
  const parent =
    line(title(OTHER, '父对话')) + line(asst(OTHER, 'p1', T0 + 10 * MIN, OUT1)) + line(ledger(OTHER, 1.2, T0, T0 + 20 * MIN))
  w.put('proj-b', `${OTHER}.jsonl`, parent)
  // 分叉：父对话的行原样抄过来（那笔总账也在），自己列出 $0.5、后台 0.05。
  // 引擎报的实时总账是父对话的 1.2 加上它自己的 0.55，起始时间也还是父对话那本账的
  w.put(
    'proj-b',
    `${SELF}.jsonl`,
    parent + line(derived(SELF, OTHER)) + line(title(SELF, '分叉')) + line(asst(SELF, 'f1', NOW - HOUR, HALF)),
  )
  w.state.cost = 1.75
  w.state.startedAt = T0
  await start($, w)

  expect(await usdAndBg($, SELF)).toEqual([0.55, 0.05])
  expect(await usdAndBg($, OTHER)).toEqual([1.2, 0.2])
  expect((await tiles($)).today).toBe(1.75)
  expect(await bandText($)).toContain('本对话 ≈$0.55')

  // 它正常退出（写下自己的第一笔总账 1.75）再恢复、接着记：还是只算它自己的
  w.append('proj-b', `${SELF}.jsonl`, line(ledger(SELF, 1.75, T0, w.clock.now())))
  await w.clock.advance(2 * MIN)
  expect(await usdAndBg($, SELF)).toEqual([0.55, 0.05])
  expect((await tiles($)).today).toBe(1.75)
})

test('退出过的旁支提问和普通分叉：自己的第一笔总账里扣掉抄来的父对话那本账，以最后抄到的一笔为准', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const T0 = NOW - 3 * HOUR
  const [side, fork, early] = [cid(1), cid(2), cid(3)]
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - HOUR, OUT1)))
  // 父对话：列出 $1 → 第一次退出，总账 1.2；恢复后又列出 $1 → 第二次退出，总账 2.5（同一本账，后台 0.2 + 0.3）
  const head = line(title(OTHER, '父对话')) + line(asst(OTHER, 'p1', T0 + 10 * MIN, OUT1))
  const once = head + line(ledger(OTHER, 1.2, T0, T0 + 20 * MIN))
  const twice = once + line(asst(OTHER, 'p2', T0 + 40 * MIN, OUT1)) + line(ledger(OTHER, 2.5, T0, T0 + 50 * MIN))
  w.put('proj-b', `${OTHER}.jsonl`, twice)
  // 旁支提问：父对话第一次退出之后开的，抄到了第一笔总账；自己列出 $0.5、后台 0.05，退出时总账 1.2 + 0.55
  w.put(
    'proj-b',
    `${side}.jsonl`,
    once +
      line(title(side, 'Side chat')) +
      line(derived(side, OTHER)) +
      line(title(side, 'btw: 这句话是什么意思')) +
      line(asst(side, 's1', T0 + 30 * MIN, HALF)) +
      line(ledger(side, 1.75, T0, T0 + 35 * MIN)),
  )
  // 普通分叉：父对话第二次退出之后分出来的，两笔总账都抄到了；退出时总账 2.5 + 0.55
  w.put(
    'proj-b',
    `${fork}.jsonl`,
    twice +
      line(derived(fork, OTHER)) +
      line(title(fork, '分叉出来的新对话')) +
      line(asst(fork, 'f1', NOW - 2 * HOUR, HALF)) +
      line(ledger(fork, 3.05, T0, NOW - 2 * HOUR + 5 * MIN)),
  )
  // 父对话还没写过总账时分出去的：没有账可接，自己另起一本，照常只和自己列出的比
  w.put(
    'proj-b',
    `${early}.jsonl`,
    head +
      line(derived(early, OTHER)) +
      line(title(early, '早先的分叉')) +
      line(asst(early, 'e1', T0 + 15 * MIN, HALF)) +
      line(ledger(early, 0.55, T0 + 12 * MIN, T0 + 16 * MIN)),
  )
  await start($, w)

  // 旁支并进父对话那一行：2.5 + 0.55，后台 0.2 + 0.3 + 0.05
  const parent = await look($, OTHER)
  expect([parent.usd, parent.bg]).toEqual([3.05, 0.55])
  expect(parent.text).toContain('含 1 个旁支提问')
  expect(await usdAndBg($, fork)).toEqual([0.55, 0.05])
  expect(await usdAndBg($, early)).toEqual([0.55, 0.05])
  // 今日：本对话 1 + 父对话那一行 3.05 + 两个分叉各 0.55
  expect((await tiles($)).today).toBe(5.15)
})

test('一个对话写过 64 笔以上的总账：最早的几笔丢掉以后，整本账不会只和最后一段比、把前面几段当成后台请求重算', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const A = cid(1)
  const S = NOW - 3 * HOUR
  // 开头一段被强杀（$1，没有总账）；之后另起一本账，正常退出又恢复了 70 次：
  // 每段列出 $1、后台 0.1，总账一直累计；第 3 段里还跑了一个 $2 的子代理
  let text = line(asst(A, 'k0', S - 10 * MIN, OUT1))
  for (let i = 1; i <= 70; i++) {
    const at = S + i * 2 * MIN
    text += line(asst(A, `m${i}`, at, OUT1)) + line(ledger(A, (110 * i + (i >= 3 ? 200 : 0)) / 100, S, at + 30_000))
  }
  w.put('proj-a', `${A}.jsonl`, text)
  w.put('proj-a', `${A}/subagents/agent-a.jsonl`, line(asst(A, 'a1', S + 6 * MIN + 10_000, { output: 100_000 }, SIDE)))
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 's1', NOW - HOUR, OUT1)))
  await start($, w)

  expect(w.digests()[A].snaps.length).toBe(64)
  // 列出 1 + 70 + 2，后台 70 × 0.1
  expect(await usdAndBg($, A)).toEqual([80, 7])
})

test('窗口开着过了零点：昨天花的后台部分留在昨天，“今日”不凭空多出一笔；进程退出后也不换天', async ($, on) => {
  // 从本地时间 23:50 开始
  const late = new Date(NOW)
  late.setHours(23, 50, 0, 0)
  const T = late.getTime()
  const w = world(on, { now: T, self: SELF })
  // 23:45 列出 $10，引擎的实时总账 12：后台 2
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 's1', T - 5 * MIN, { output: 500_000 })), T - 5 * MIN)
  w.state.cost = 12
  w.state.startedAt = T - 2 * HOUR
  await start($, w)
  expect(await tiles($)).toEqual({ today: 12, week: 12 })

  // 闲置到 00:10：今天什么都没花
  await w.clock.advance(20 * MIN)
  expect(await tiles($)).toEqual({ today: 0, week: 12 })
  expect(await bandText($)).not.toContain('今日')

  // 进程正常退出、写下总账，再恢复（接着同一本账，实时总账还是 12）：后台 2 仍记在最后一条回复那天
  w.append('proj-a', `${SELF}.jsonl`, line(ledger(SELF, 12, T - 2 * HOUR, w.clock.now())))
  await w.clock.advance(2 * MIN)
  expect(await tiles($)).toEqual({ today: 0, week: 12 })
  expect(await usdAndBg($, SELF)).toEqual([12, 2])
})

test('一直开着的对话只在十天前有过回复：实时总账多出来的部分记在那一天，不跟着日历进“今日”和“近 7 天”', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const then = NOW - 10 * DAY
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 's1', then, { output: 500_000 })), then)
  w.state.cost = 12
  w.state.startedAt = then - HOUR
  await start($, w)

  expect(await tiles($)).toEqual({ today: 0, week: 0 })
  expect(await bandText($)).not.toContain('今日')
  expect(await usdAndBg($, SELF)).toEqual([12, 2])

  // 后来这个进程被强杀了（没留下总账，那 2 无从得知）。今天重开、另起一本账，还没有新回复就花了 0.25：
  // 这本账记起之后没有主回复，这一段又还没结束，记在今天
  w.state.cost = 0.25
  w.state.startedAt = w.clock.now()
  await w.clock.advance(2 * MIN)
  expect(await tiles($)).toEqual({ today: 0.25, week: 0.25 })
  expect(await usdAndBg($, SELF)).toEqual([10.25, 0.25])
})

test('一段里一条主回复都没有：后台部分记在这一段结束的时候（退出了的记在退出那天，还在跑的记在今天）', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const [X, K] = [cid(1), cid(2)]
  // X：十天前列出 $1，退出时总账 1.2；两天前恢复过一次（接着同一本账），没等到回复就退出了，总账涨到 1.5
  const xs = NOW - 10 * DAY - HOUR
  w.put(
    'proj-a',
    `${X}.jsonl`,
    line(asst(X, 'x1', NOW - 10 * DAY, OUT1)) + line(ledger(X, 1.2, xs, NOW - 10 * DAY + 5 * MIN)) + line(ledger(X, 1.5, xs, NOW - 2 * DAY)),
    NOW - 2 * DAY,
  )
  // K：十天前列出 $1 就被强杀了（没有总账）；两天前重开、另起一本账，同样没等到回复就退出，总账 0.5
  w.put(
    'proj-a',
    `${K}.jsonl`,
    line(asst(K, 'k1', NOW - 10 * DAY, OUT1)) + line(ledger(K, 0.5, NOW - 2 * DAY - 10 * MIN, NOW - 2 * DAY)),
    NOW - 2 * DAY,
  )
  // 本对话：三天前列出 $1，退出时总账 1.2；现在恢复了（接着同一本账），还没有新回复，实时总账已经 1.5
  const ss = NOW - 3 * DAY - HOUR
  w.put(
    'proj-a',
    `${SELF}.jsonl`,
    line(asst(SELF, 's1', NOW - 3 * DAY, OUT1)) + line(ledger(SELF, 1.2, ss, NOW - 3 * DAY + 5 * MIN)),
    NOW - 3 * DAY + 5 * MIN,
  )
  w.state.cost = 1.5
  w.state.startedAt = ss
  await start($, w)

  // 今日：本对话这一段的 0.3。
  // 近 7 天：本对话 1 + 0.2 + 0.3，加上 X 两天前那 0.3 和 K 两天前那 0.5（它们十天前的部分不在里面）
  expect(await tiles($)).toEqual({ today: 0.3, week: 2.3 })
  expect(await usdAndBg($, X)).toEqual([1.5, 0.5])
  expect(await usdAndBg($, K)).toEqual([1.5, 0.5])
  expect(await usdAndBg($, SELF)).toEqual([1.5, 0.5])
})

test('一次运行里主回复超过 400 条：被强杀后另起的那本账，后台部分还在，费用不会不升反降', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const RESTART = NOW - HOUR
  // 先被强杀的一段：三条回复共 $2，没有总账。10 分钟后重开、另起一本账，之后每 2 秒一条 1 分钱的回复
  const killed = (id: string) =>
    line(asst(id, 'k1', RESTART - 10 * MIN - 40_000, OUT1)) +
    line(asst(id, 'k2', RESTART - 10 * MIN - 20_000, HALF)) +
    line(asst(id, 'k3', RESTART - 10 * MIN, HALF))
  const cents = (id: string, from: number, to: number) => {
    let text = ''
    for (let i = from; i < to; i++) text += line(asst(id, `r${i}`, RESTART + 30_000 + i * 2000, CENT))
    return text
  }
  // 本对话：这本账里先有 399 条，引擎的实时总账比列出的多 $1
  w.put('proj-a', `${SELF}.jsonl`, killed(SELF) + cents(SELF, 0, 399))
  w.state.cost = 3.99 + 1
  w.state.startedAt = RESTART
  // 另一个对话：1300 条之后正常退出，总账 13 + 1
  w.put('proj-a', `${OTHER}.jsonl`, killed(OTHER) + cents(OTHER, 0, 1300) + line(ledger(OTHER, 14, RESTART, NOW - 10 * MIN)))
  await start($, w)
  expect(await usdAndBg($, SELF)).toEqual([6.99, 1])
  expect(await usdAndBg($, OTHER)).toEqual([16, 1])

  // 本对话又来 51 条，过了 400：后台那 $1 还在，金额只升不降
  w.append('proj-a', `${SELF}.jsonl`, cents(SELF, 399, 450))
  w.state.cost = 4.5 + 1
  await w.clock.advance(2 * MIN)
  expect(await usdAndBg($, SELF)).toEqual([7.5, 1])
  // 记号并过了，存档里还是只留 400 条
  expect(w.digests()[SELF].marks.length).toBe(400)
})

test('被强杀后重开、没等到回复就正常退出，之后又恢复：还是同一本账，第一笔总账不会算两遍', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const S = NOW - 2 * HOUR
  const [P, Q] = [cid(1), cid(2)]
  // 先被强杀的一段列出 $1（没有总账）；重开后另起一本账（从 S 记起），只花了后台的 0.5 就退出；
  // 恢复后接着同一本账：列出 $1、后台 0.1，总账到 1.6
  const killedThenIdleExit = (id: string, exitAt?: number) => line(asst(id, 'p1', S - HOUR, OUT1)) + line(ledger(id, 0.5, S, exitAt))
  // P：之后又正常退出了一次，两笔总账都带着退出时间（真实记录都带）
  w.put(
    'proj-a',
    `${P}.jsonl`,
    killedThenIdleExit(P, S + 5 * MIN) + line(asst(P, 'p2', NOW - HOUR, OUT1)) + line(ledger(P, 1.6, S, NOW - 55 * MIN)),
  )
  // Q：同样的经过，但总账里没写记了多久，只能靠“起始时间相同”认出是同一本账
  w.put('proj-a', `${Q}.jsonl`, killedThenIdleExit(Q) + line(asst(Q, 'p2', NOW - HOUR, OUT1)) + line(ledger(Q, 1.6, S)))
  // 本对话：恢复后的这一段还在跑，实时总账 1.6
  w.put('proj-a', `${SELF}.jsonl`, killedThenIdleExit(SELF) + line(asst(SELF, 'p2', NOW - HOUR, OUT1)))
  w.state.cost = 1.6
  w.state.startedAt = S
  await start($, w)

  // 列出 2，后台 0.5 + 0.1
  expect(await usdAndBg($, P)).toEqual([2.6, 0.6])
  expect(await usdAndBg($, Q)).toEqual([2.6, 0.6])
  expect(await usdAndBg($, SELF)).toEqual([2.6, 0.6])
  expect(await bandText($)).toContain('本对话 ≈$2.60')
})

test('同一个子代理跨过一次退出接着跑：它的用量按每条回复的时间归到各自那一段，前一段不会被改写成后台请求', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const Q = cid(1)
  const S = NOW - 3 * HOUR
  // 第一段：子代理 $1、主对话 $1，退出时总账 2.2（后台 0.2）。恢复后同一个子代理又答了 $1，主对话 $1
  const main = (id: string) =>
    line(asst(id, 'm1', S + 11 * MIN, OUT1)) + line(ledger(id, 2.2, S, S + 12 * MIN)) + line(asst(id, 'm2', NOW - 10 * MIN, OUT1))
  const agent = (id: string) => line(asst(id, 'a1', S + 10 * MIN, OUT1, SIDE)) + line(asst(id, 'a2', NOW - 20 * MIN, OUT1, SIDE))
  // Q：第二段也正常退出了，总账 4.4（这一段的后台 0.2）
  w.put('proj-a', `${Q}.jsonl`, main(Q) + line(ledger(Q, 4.4, S, NOW - 5 * MIN)))
  w.put('proj-a', `${Q}/subagents/agent-a.jsonl`, agent(Q))
  // 本对话：第二段还在跑，引擎的实时总账 4.4
  w.put('proj-a', `${SELF}.jsonl`, main(SELF))
  w.put('proj-a', `${SELF}/subagents/agent-a.jsonl`, agent(SELF))
  w.state.cost = 4.4
  w.state.startedAt = S
  await start($, w)

  // 列出 4，后台 0.2 + 0.2
  expect(await usdAndBg($, Q)).toEqual([4.4, 0.4])
  expect(await usdAndBg($, SELF)).toEqual([4.4, 0.4])
})

test('已经结算过的一段，不会因为同一个子代理文件后来又变长而被改写', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const Q = cid(1)
  const S = NOW - 3 * HOUR
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 's0', NOW - HOUR, OUT1)))
  // 子代理 $1、主对话 $1，退出时总账 2.2
  w.put('proj-a', `${Q}.jsonl`, line(asst(Q, 'm1', S + 11 * MIN, OUT1)) + line(ledger(Q, 2.2, S, S + 12 * MIN)))
  w.put('proj-a', `${Q}/subagents/agent-a.jsonl`, line(asst(Q, 'a1', S + 10 * MIN, OUT1, SIDE)))
  await start($, w)
  expect(await usdAndBg($, Q)).toEqual([2.2, 0.2])

  // 别的窗口里恢复了这个对话（还没再退出，这一段没有总账）：同一个子代理接着答了 $1，主对话又列出 $1
  w.append('proj-a', `${Q}/subagents/agent-a.jsonl`, line(asst(Q, 'a2', NOW + MIN, OUT1, SIDE)))
  w.append('proj-a', `${Q}.jsonl`, line(asst(Q, 'm2', NOW + 2 * MIN, OUT1)))
  await w.clock.advance(5 * MIN)
  // 多列出的 $2 照常算进去，第一段的后台还是 0.2
  expect(await usdAndBg($, Q)).toEqual([4.2, 0.2])
})

/**
 * 一个对话里子代理答了 300 条、中间隔着一次进程重启：每 20 秒一条 1 分钱的回复。
 * 前一段 150 条，最后一条是 $1 的大回复，它答完 5 秒进程就没了；马上重开，再过 5 秒又答了 150 条。
 * 主对话两段各列出 $1。跨着重启的那两条回复只隔 10 秒，是所有相邻回复里挨得最近的。
 * - 'exit'：前一段是正常退出，总账 1 + 2.49 + 后台 0.2 = 3.69；后一段没有后台，同一本账再涨 1.5 + 1，到 6.19
 * - 'kill'：前一段是被强杀的，没有总账；重开后另起一本账，这一段有后台 0.2，退出时总账 1.5 + 1 + 0.2 = 2.7
 * - 'kill, running'：同上，只是重开后的这一段还没退出，还没有总账
 * 都是：列出 2 + 2.49 + 1.5，后台 0.2，一共 6.19
 */
const longAgents = (id: string, firstRunEnds: 'exit' | 'kill' | 'kill, running') => {
  const begin = NOW - 3 * HOUR
  const gone = begin + 55 * MIN
  const restart = gone + 2000
  const exit2 = gone + 5000 + 150 * 20_000
  let before = ''
  for (let i = 0; i < 150; i++) before += line(asst(id, `a${i}`, gone - 5000 - (149 - i) * 20_000, i === 149 ? OUT1 : CENT, SIDE))
  let after = ''
  for (let i = 0; i < 150; i++) after += line(asst(id, `b${i}`, gone + 5000 + i * 20_000, CENT, SIDE))
  const main =
    line(asst(id, 'm1', begin + MIN, OUT1)) +
    (firstRunEnds === 'exit' ? line(ledger(id, 3.69, begin, gone)) : '') +
    line(asst(id, 'm2', exit2 - 10_000, OUT1)) +
    (firstRunEnds === 'exit' ? line(ledger(id, 6.19, begin, exit2)) : '') +
    (firstRunEnds === 'kill' ? line(ledger(id, 2.7, restart, exit2)) : '')
  return { main, before, after, restart }
}

test('子代理的回复多到要把时间记号并起来时，不会跨着一次退出或一本新账的开头去并：每一段的用量还是各归各的', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const [W, K] = [cid(1), cid(2)]
  // W：正常退出又恢复，同一个子代理接着答
  const exited = longAgents(W, 'exit')
  w.put('proj-a', `${W}.jsonl`, exited.main)
  w.put('proj-a', `${W}/subagents/agent-a.jsonl`, exited.before + exited.after)
  // K：被强杀后重开，新的一段另派了一个子代理
  const killed = longAgents(K, 'kill')
  w.put('proj-a', `${K}.jsonl`, killed.main)
  w.put('proj-a', `${K}/subagents/agent-a.jsonl`, killed.before)
  w.put('proj-a', `${K}/subagents/agent-b.jsonl`, killed.after)
  // 本对话：经过和 K 一样，只是重开后的这一段还在跑，引擎的实时总账 2.7
  const running = longAgents(SELF, 'kill, running')
  w.put('proj-a', `${SELF}.jsonl`, running.main)
  w.put('proj-a', `${SELF}/subagents/agent-a.jsonl`, running.before)
  w.put('proj-a', `${SELF}/subagents/agent-b.jsonl`, running.after)
  w.state.cost = 2.7
  w.state.startedAt = running.restart
  await start($, w)

  // 重启前那条 $1 的回复没有被并到重启之后去：后台还是只有 0.2
  expect(await usdAndBg($, W)).toEqual([6.19, 0.2])
  expect(await usdAndBg($, K)).toEqual([6.19, 0.2])
  // 300 条回复在存档里并成了 200 个记号
  expect(w.digests()[W].subMarks.length).toBe(200)
  expect(w.digests()[K].subMarks.length).toBe(200)
  // 本对话还没有总账，没有分界可认，那两条挨得最近的就并在了一起（时间取后一条的）：
  // 这一段列出的用量只会被算多、后台只会被抵掉，宁可少算，不能比实际的 6.19 多
  const self = await look($, SELF)
  expect(Math.max(self.usd, 6.19)).toBe(6.19)
})

// ───────── 已知缺口：下面两条现在是红的，留着当证据，修好了自然会变绿 ─────────

// 分叉刚开出来、自己还没有任何回复时，摘要里没有它的用量，面板里就没有它那一行，
// 输入框上方那一行只好退回去用引擎的实时总账——而那本账是接着父对话记的。
// 前面两条测试覆盖的是“有了自己的用量之后”；这个空档里“本对话”显示的还是父对话的整本账，
// 等它答完第一句才掉回自己的数。
test('刚开出来、自己还没有回复的旁支提问：“本对话”不显示父对话那本账的金额', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF, selfDir: 'proj-b' })
  const T0 = NOW - 3 * HOUR
  const parent =
    line(title(OTHER, '父对话')) + line(asst(OTHER, 'p1', T0 + 10 * MIN, OUT1)) + line(ledger(OTHER, 1.2, T0, T0 + 20 * MIN))
  w.put('proj-b', `${OTHER}.jsonl`, parent)
  // 旁支刚打开：只有抄来的行和它自己的名字，引擎报的实时总账就是父对话记到的 1.2
  w.put('proj-b', `${SELF}.jsonl`, parent + line(title(SELF, 'Side chat')) + line(derived(SELF, OTHER)))
  w.state.cost = 1.2
  w.state.startedAt = T0
  await start($, w)
  expect(await bandText($)).not.toContain('本对话 ≈$1.20')

  // 它答了第一句（$0.5，后台 0.05）
  w.append('proj-b', `${SELF}.jsonl`, line(title(SELF, 'btw: 这句话是什么意思')) + line(asst(SELF, 's1', NOW + MIN, HALF)))
  w.state.cost = 1.75
  await w.clock.advance(2 * MIN)
  expect(await bandText($)).toContain('本对话 ≈$0.55')
})

// 记号是照着“已经读到的总账”来并的，所以同一个对话里主记录排在子代理记录前面读。
// 可主记录这一轮没读成（文件一时读不了）时，子代理记录照样读了进去：这时还不知道有过哪几次退出，
// 记号就跨着退出并在了一起，并过的拆不回来，下一轮读到总账也晚了。
test('主记录有一轮没读成、下一轮才读到：子代理的用量照样各归各的那一段', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const W = cid(1)
  const files = longAgents(W, 'exit')
  w.put('proj-a', `${W}.jsonl`, files.main)
  w.put('proj-a', `${W}/subagents/agent-a.jsonl`, files.before + files.after)
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 's0', NOW - HOUR, OUT1)))
  // 主记录第一次读失败，下一轮（2 分钟后）才读成
  w.failOn('proj-a', `${W}.jsonl`, 1)
  await start($, w)
  await w.clock.advance(2 * MIN)

  // 和上面那条的 W 一样：列出 2 + 2.49 + 1.5，后台只有第一段的 0.2
  expect(await usdAndBg($, W)).toEqual([6.19, 0.2])
})

test('顶部右边那格是本周期（每周额度这一轮，从重置时刻往前推 7 天），和走势图同一个周期；开始那天整天算；没有每周限额读数时退回近 7 天（用户 12-10）', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  const D = 86400000
  const reset = NOW + 3.5 * D // 本周期从 NOW - 3.5 天开始
  const c = 'cccccccc-0000-0000-0000-00000000000c'
  w.put('proj-a', `${SELF}.jsonl`, line(asst(SELF, 'm0', NOW - 3_600_000, { output: 50_000 })))
  // 5 天前：在近 7 天里，不在本周期里；2 天前：在本周期里
  w.put('proj-b', `${c}.jsonl`, line(asst(c, 'c1', NOW - 5 * D, { output: 100_000 })) + line(asst(c, 'c2', NOW - 2 * D, { output: 150_000 })))
  w.state.rateLimits = [{ kind: 'seven_day', percentUsed: 30, resetsAt: new Date(reset).toISOString() }]
  await start($, w)
  await w.clock.advance(120_000)
  const ui = await $.ui.mount(PANE)
  const all = await ui.findAll({})
  const week = amount((await ui.find({ key: 'week' }))?.text)
  await ui.unmount()
  const texts = all.map((x: any) => x.text)
  expect(texts).toContain('本周期')
  expect(texts).not.toContain('近 7 天')
  expect(week).toBe(4) // $1 本对话 + $3 两天前；5 天前的 $2 不算
})
