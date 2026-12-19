import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Amounts, Context, ExternalItem, HistCycle, Limit, Range, Row, Share, Summary, Tokens, View } from '../types'

// ───────── 可调参数 ─────────
const LIMIT_WARN = 50 // 限额用量 ≥50% 变黄
const LIMIT_HIGH = 80 // ≥80% 变红
// 金额按“占周额度多少”分四档：不到 1% 白（零头），1% 起绿，5% 起黄，15%（大约一天的额度）起红。
// 换算比例 = 这一轮已经花的钱 ÷ 这一轮已用的百分比，随数据自动校准
const QUOTA_GREEN = 1
const QUOTA_WARN = 5
const QUOTA_HIGH = 15
// 没有每周限额的登录方式（按 API 计费）用美元：不到 $1 白，$1 起绿，$10 起黄，$50 起红
const COST_GREEN = 1
const COST_WARN = 10
const COST_HIGH = 50
const RETAIN_DAYS = 90 // 对话摘要保留多少天（含已删除的对话）
const ROWS_MAX = 300 // 面板最多列出最近多少个对话；更早的只计入合计
const SCAN_FILES = 60 // 每轮扫描最多读多少个有变化的记录文件
const SCAN_BYTES = 48 * 1024 * 1024 // 每轮扫描最多读多少字节
// 列表的 limit：0 表示自动——有走势图时默认只列 LIST_FOLDED 个，保证最下面的走势图总能看到，
// 其余的折进“＋ 其余 N 个”（当前对话总会列出）；按了它就全部列出（ROWS_MAX 个，更早的只计入合计）
const PAGE = 0
const LIST_FOLDED = 6
const WEB_SEARCH_USD = 0.01 // 每次联网搜索的标价（和引擎账本核对过）

// API 标价，美元 / 百万 token：[模型名包含, 输入, 输出, 缓存读取]。靠前的优先匹配。
// 缓存写入按输入价的 1.25 倍（5 分钟）或 2 倍（1 小时）计，fast 模式整体 2 倍。
// Opus 5.5、Fable 5.2、Haiku 5.5 三行已和引擎自己的账本逐项核对过，分毫不差。
const PRICES: [string, number, number, number][] = [
  ['fable-5-2', 8, 40, 0.2],
  ['mythos-5-2', 8, 40, 0.2],
  ['fable-5', 10, 50, 1],
  ['mythos', 10, 50, 1],
  ['opus-5-5', 4, 20, 0.2],
  ['opus-4-1', 15, 75, 1.5],
  ['opus-4-0', 15, 75, 1.5],
  ['opus-4-2025', 15, 75, 1.5],
  ['opus', 5, 25, 0.5],
  ['sonnet-5-5', 2, 10, 0.1],
  ['sonnet-5', 2, 10, 0.2],
  ['sonnet', 3, 15, 0.3],
  ['haiku-5-5', 0.1, 0.5, 0.01],
  ['haiku-4-5', 1, 5, 0.1],
  ['haiku', 0.8, 4, 0.08],
]
const DEFAULT_PRICE: [string, number, number, number] = ['opus-5-5', 4, 20, 0.2]
// 按提示长度分档的模型：[模型名包含, 提示 token 数超过多少, 输入, 输出, 缓存读取]。
// 提示 = 未缓存输入 + 缓存读 + 缓存写；超过了整条都按高档价，缓存写也按高档的输入价折算
const LONG_PRICES: [string, number, number, number, number][] = [['haiku-5-5', 100_000, 0.5, 2.5, 0.05]]
const priceOf = (model: string, prompt = 0): [string, number, number, number] => {
  const long = LONG_PRICES.find(p => model.includes(p[0]) && prompt > p[1])
  if (long) return [long[0], long[2], long[3], long[4]]
  return PRICES.find(p => model.includes(p[0])) ?? DEFAULT_PRICE
}

// ───────── 状态 ─────────
const PANE = 'usage-all'
const BG = '后台请求'
const DAY = 86400000
const ACTIVE_MS = 36 * 3600 * 1000 // 这段时间内动过的对话才去翻它的子代理目录
const STORE_BUDGET = 3_000_000 // 摘要存盘的字符数上限，留在引擎 4 MiB 限制以内
const zero = (): Amounts => ({ today: 0, week: 0, month: 0, all: 0, cycle: 0 })

const limitsA = atom({ plugin: 'usage-bar', key: 'limits' } as const, [] as Limit[])
const tokensA = atom({ plugin: 'usage-bar', key: 'tokens' } as const, { input: 0, output: 0 } as Tokens)
const costA = atom({ plugin: 'usage-bar', key: 'costUsd' } as const, null as number | null)
const contextA = atom({ plugin: 'usage-bar', key: 'context' } as const, null as Context | null)
const nowA = atom({ plugin: 'usage-bar', key: 'now' } as const, 0)
// 字段变了就换 shape 标签，旧版本存下的值会被丢弃
const rowsA = atom({ plugin: 'usage-bar', key: 'rows' } as const, [] as Row[], { shape: 'rows-9' })
const summaryA = atom(
  { plugin: 'usage-bar', key: 'summary' } as const,
  { usd: zero(), tok: zero(), pending: 0, since: 0, failed: false, scannedAt: 0, base: 0, days: {}, cycleFrom: 0 } as Summary,
  { shape: 'summary-8' },
)
const viewA = atom(
  { plugin: 'usage-bar', key: 'view' } as const,
  { range: 'today', sort: 'cost', isGrouped: false, folder: null, expanded: 'self', limit: PAGE, chart: 'cycle', chartBack: 0 } as View,
  // limit 的含义改过（0 = 自动折叠）：换标签，丢掉旧版本存下的 limit
  { shape: 'view-3' },
)
const externalA = atom({ plugin: 'usage-bar', key: 'external' } as const, [] as ExternalItem[], { shape: 'external-4' })
const externalFetchA = atom({ plugin: 'usage-bar', key: 'externalFetchError' } as const, null as string | null)
const claudeFetchA = atom({ plugin: 'usage-bar', key: 'claudeFetch' } as const, { okAt: 0, error: null as string | null })
// Claude 的限额百分比算不算估算（usage-bar-estimates.json 的 claude-limits）
const claudeEstA = atom({ plugin: 'usage-bar', key: 'claudeEstimate' } as const, false)
const historyA = atom({ plugin: 'usage-bar', key: 'history' } as const, [] as HistCycle[], { shape: 'history-1' })

// ───────── 格式化 ─────────
// 颜色按显示出来的那个数定：写着 50% 就该是黄的，写着 $5.00 也一样（原始值可能是 49.6、4.996）
const limitColor = (raw: number) => {
  const p = Math.round(raw)
  return p >= LIMIT_HIGH ? 'error' : p >= LIMIT_WARN ? 'warning' : 'success'
}
// 白、绿、黄、红四档：零头不上色
const spendColor = (raw: number, perPct: number | null) => {
  const [v, green, warn, high] = perPct
    ? [raw / perPct, QUOTA_GREEN, QUOTA_WARN, QUOTA_HIGH]
    : [Math.round(raw * 100) / 100, COST_GREEN, COST_WARN, COST_HIGH]
  return v >= high ? 'error' : v >= warn ? 'warning' : v >= green ? 'success' : undefined
}
// 份额条和走势图按模型定色：Fable 蓝、Opus 紫、Sonnet / Haiku 绿，同一个模型 effort 越高越深；
// 后台请求灰、「其他」浅灰；认不出的模型用金色
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const FAMILIES: [RegExp, string[]][] = [
  [/fable|mythos/i, ['#A9CBEB', '#86B4E0', '#5B95CF', '#3F7CC0', '#2A64A6']],
  [/opus/i, ['#CDB9E6', '#B39BD8', '#977BC8', '#7E61B8', '#664A9E']],
  [/sonnet|haiku/i, ['#B2DBAC', '#8CC585', '#66AE5E', '#4A9A42', '#37802F']],
]
const OTHER_MODELS = ['#C9A227', '#D9BC5C', '#A8861A']
const familyColor = (name: string, effort: string, i: number) => {
  const fam = FAMILIES.find(([re]) => re.test(name))
  if (!fam) return OTHER_MODELS[i % OTHER_MODELS.length]!
  const at = EFFORTS.indexOf(effort.trim().toLowerCase())
  return fam[1][at < 0 ? 1 : at]!
}
const segColor = (label: string, i: number) =>
  label === BG ? '#8A8A8A' : label === '其他' ? '#BDBDBD' : familyColor(label.split('·')[0] ?? '', label.split('·')[1] ?? '', i)
const RANGE_KEYS = ['today', 'week', 'month', 'all'] as const
// 每行、合计里记的几种金额：四个范围，加上顶部那格的「本周期」
const AMOUNT_KEYS = [...RANGE_KEYS, 'cycle'] as const
// 控制区里的范围按钮只写一个字，和排序、分组挤在窄面板的一行里（「周」是近 7 天，不是限额的本周）
const RANGE_TABS: Record<Range, string> = { today: '日', week: '周', month: '月', all: '全部' }
const RANGES: [Range, string][] = [
  ['today', '今日'],
  ['week', '7 天'],
  ['month', '30 天'],
  ['all', '全部'],
]

// 999,500 起就进位成 1.0M，不会出现 “1000k”
const fmtTok = (n: number) =>
  n >= 999_500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${Math.round(n)}`
// 金额：两位小数，上千加千分位
const fmtUsd = (usd: number) => {
  const [whole = '0', cents = '00'] = (Number.isFinite(usd) ? usd : 0).toFixed(2).split('.')
  let grouped = ''
  for (let i = 0; i < whole.length; i++) {
    if (i > 0 && (whole.length - i) % 3 === 0 && whole[i - 1] !== '-') grouped += ','
    grouped += whole[i]
  }
  return `$${grouped}.${cents}`
}
const fmtPct = (p: number) => (p > 0 && p < 1 ? '<1' : `${Math.round(p)}`)
// 还剩多少（用户 12-17 要百分比一律写还剩的）；用超了的按 0 算，不写负数
const leftOf = (used: number) => Math.max(0, 100 - used)
// 带 % 的百分比；算估算的前面加 ≈（和金额的 ≈ 一个意思）
const pctText = (p: number, isEstimate = false) => `${isEstimate ? '≈' : ''}${fmtPct(p)}%`

const fmtLeft = (resetsAt: string | undefined, now: number) => {
  if (!resetsAt) return ''
  const ms = Date.parse(resetsAt) - now
  if (!(ms > 0)) return '0m'
  const m = Math.floor(ms / 60000)
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  const mm = m % 60
  return d > 0 ? `${d}d${h}h` : h > 0 ? `${h}h${String(mm).padStart(2, '0')}m` : `${mm}m`
}

// 预测里的“多久用满”“多久后重置”写成中文：1天22小时、21小时05分、45分钟
const fmtLeftZh = (ms: number) => {
  const m = Math.max(0, Math.floor(ms / 60000))
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  const mm = m % 60
  return d > 0 ? `${d}天${h}小时` : h > 0 ? (mm > 0 ? `${h}小时${String(mm).padStart(2, '0')}分` : `${h}小时`) : `${mm}分钟`
}

const fmtAgo = (ms: number) => {
  const m = Math.floor(ms / 60000)
  if (m < 1) return '刚刚'
  if (m < 60) return `${m} 分钟前`
  if (m < 1440) return `${Math.floor(m / 60)} 小时前`
  return `${Math.floor(m / 1440)} 天前`
}

// 本地日期，YYYY-MM-DD，可以直接按字符串比较先后
const dayKey = (ts: number) => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
// 往前数 days 个日历日的那一天（按日历算，夏令时换时那天也不会错位）
const dayBefore = (now: number, days: number) => {
  const d = new Date(now)
  d.setDate(d.getDate() - days)
  return dayKey(d.getTime())
}

// 按模型（或按用途）的窗口叫什么：认得的给个名字，认不出的把首字母大写直接用
const WINDOW_NAMES: Record<string, string> = { opus: 'Opus', sonnet: 'Sonnet', oauth_apps: '第三方应用' }
// 本对话的上下文读数：最近一次回复的输入侧（引擎的 tokens，和状态栏同一个数）占压缩窗口多少。
// 分母和 app 的 Context 面板一致：设了 autoCompactWindow（或环境变量）就是那个更小的窗口，到那里就压缩；
// 没设就是模型窗口。压缩窗口取引擎 /context 那套算出来的 rawMaxTokens，不自己读设置去猜。
// 新对话、刚压缩完、还没有回复时引擎不给 tokens，这时清空，那一行就先不显示
const noteContext = async ($: EngineInterface, c: { tokens?: number; window: number; percent?: number } | undefined) => {
  const cw = c && isNum(c.window) && c.window > 0 ? await compactWindowOf($, c.window) : null
  const win = c && cw !== null ? Math.min(c.window, cw) : (c?.window ?? 0)
  const next: Context | null =
    c && isNum(c.tokens) && win > 0
      ? {
          tokens: c.tokens,
          window: win,
          percent: win === c.window && isNum(c.percent) ? c.percent : Math.round((c.tokens / win) * 100),
        }
      : null
  const cur = await read($, contextA)
  if (JSON.stringify(cur) !== JSON.stringify(next)) await update($, contextA, () => next)
}

// 按侧栏嵌套分好的组：每组是一个顶层会话，后面紧跟它的子会话（再往下的照样跟着），同级保持传进来的顺序。
// 主管不在列表里的子会话自成一组、顶格；万一嵌套成了环，也都列出来，一个不丢
const treeGroups = (list: Row[]) => {
  const bySid = new Map(list.filter(r => r.sid).map(r => [r.sid, r] as const))
  const kids = new Map<Row, Row[]>()
  const roots: Row[] = []
  for (const r of list) {
    const up = r.up ? bySid.get(r.up) : undefined
    if (up && up !== r) kids.set(up, [...(kids.get(up) ?? []), r])
    else roots.push(r)
  }
  const groups: Row[][] = []
  const seen = new Set<Row>()
  const walk = (r: Row, out: Row[]) => {
    if (seen.has(r)) return
    seen.add(r)
    out.push(r)
    for (const k of kids.get(r) ?? []) walk(k, out)
  }
  for (const r of [...roots, ...list]) {
    if (seen.has(r)) continue
    const g: Row[] = []
    walk(r, g)
    groups.push(g)
  }
  return groups
}

// 这个范围里有用量（当前对话总是算）
const isSpent = (r: Row, range: Range) => r.usd[range] >= 0.005 || r.isSelf

// 面板列表怎么排、哪些列出来、哪些折进「其余」、每行缩进几层。面板和核对用的是同一份
const listLayout = (rows: Row[], view: View, folder: string | null, hasTrend: boolean) => {
  const range = view.range
  // 有用量的对话，加上它们在侧栏里没归档的下属（逐层往下）：主管列出来了，下属哪怕这个范围里没花钱也跟着列。
  // 顶层的会话没花钱照旧不列（用户 12-10）
  const active = new Set(rows.filter(r => isSpent(r, range)))
  const bySid = new Map(rows.filter(r => r.sid).map(r => [r.sid, r] as const))
  for (let grew = true, rounds = 0; grew && rounds < 8; rounds++) {
    grew = false
    for (const r of rows) {
      if (active.has(r) || r.isArchived || !r.up) continue
      const up = bySid.get(r.up)
      if (up && active.has(up)) {
        active.add(r)
        grew = true
      }
    }
  }
  const bySort = (a: Row, b: Row) => (view.sort === 'cost' ? b.usd[range] - a.usd[range] : b.lastAt - a.lastAt)
  // 按侧栏的嵌套排：子会话紧跟在它的主管下面，同级之间照常按金额或时间排
  const picked = [...active].filter(r => folder === null || r.folder === folder)
  const groups = treeGroups(picked.sort(bySort))
  const list = groups.flat()
  // 自动折叠：有走势图时默认只列 LIST_FOLDED 个顶层会话，保证最下面的走势图露在面板里。
  // 只折顶层：主管列出来了，它的下属一律跟着列，金额再小也不折进「其余」（用户 12-10）
  const fitCount = hasTrend ? LIST_FOLDED : groups.length
  const cap = view.limit > 0 ? view.limit : fitCount
  let shown = groups.slice(0, cap).flat()
  let rest = groups.slice(cap).flat()
  // 当前对话排在折叠区里时，把它换上来（占最后一个顶层的位置），它的详情卡照样默认展开。
  // 它自己是主管就连下属一起换上来；它是下属（主管被折叠了）就单独顶格
  const selfGroupAt = groups.findIndex((g, i) => i >= cap && g.some(r => r.isSelf))
  if (selfGroupAt >= 0 && cap > 0) {
    const g = groups[selfGroupAt]!
    const up = g[0]!.isSelf ? g : g.filter(r => r.isSelf)
    rest = [...groups.slice(cap - 1, cap).flat(), ...rest.filter(r => !up.includes(r))]
    shown = [...groups.slice(0, cap - 1).flat(), ...up]
  }
  // 缩进几层：主管也列在上面时才缩进；主管不在这个范围里（或者被折叠了）就顶格单列
  const depthOf = new Map<Row, number>()
  const shownBySid = new Map(shown.filter(r => r.sid).map(r => [r.sid, r] as const))
  for (const r of shown) {
    const up = r.up ? shownBySid.get(r.up) : undefined
    depthOf.set(r, up && up !== r && depthOf.has(up) ? depthOf.get(up)! + 1 : 0)
  }
  return { groups, list, shown, rest, depthOf, fitCount }
}

// 列表里同名的几个对话（不是同一串分叉，确实是不同的会话，比如每次单独启动的巡检）：名字后面加最短的区分。
// 同一天的写开始时刻，不在同一天的写日期，两样都有时都写
const dupSuffixes = (rows: Row[]) => {
  const out = new Map<string, string>()
  const groups = new Map<string, Row[]>()
  for (const r of rows) groups.set(r.title, [...(groups.get(r.title) ?? []), r])
  const day = (t: number) => new Date(t).toDateString()
  for (const g of groups.values()) {
    if (g.length < 2) continue
    const days = g.map(r => day(r.startAt))
    const needDate = new Set(days).size > 1
    const needTime = new Set(days).size < g.length
    const labels = g.map(r => {
      const d = new Date(r.startAt)
      const date = `${d.getMonth() + 1}/${d.getDate()}`
      const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
      return [needDate ? date : '', needTime ? time : ''].filter(Boolean).join(' ')
    })
    // 连开始时刻都一样，加了也分不出来：不加
    if (new Set(labels).size < 2) continue
    g.forEach((r, i) => out.set(r.id, labels[i]!))
  }
  return out
}
// 名字放不下时截名字，区分用的后缀（时刻 / 日期）整段保留
const titleWith = (r: Row, width: number, suffixes: Map<string, string>, isTerminal: boolean) => {
  const sfx = suffixes.get(r.id)
  return sfx ? `${clip(r.title, width - widthOf(` ${sfx}`, isTerminal), isTerminal)} ${sfx}` : clip(r.title, width, isTerminal)
}

const windowName = (suffix: string) =>
  (Object.hasOwn(WINDOW_NAMES, suffix) ? WINDOW_NAMES[suffix] : undefined) ??
  suffix.charAt(0).toUpperCase() + suffix.slice(1).replace(/_/g, ' ')

// 引擎报了几个限额窗口就显示几个；认不出的种类直接显示它的名字
const limitLabel = (kind: string) =>
  kind === 'five_hour'
    ? '5 小时'
    : kind === 'seven_day'
      ? '本周'
      : kind.startsWith('seven_day_')
        ? `本周·${windowName(kind.slice(10))}`
        : kind.startsWith('five_hour_')
          ? `5 小时·${windowName(kind.slice(10))}`
          : kind

// claude-fable-5-2 → Fable 5.2
const modelName = (id: string) => {
  const p = id.slice(0, 48).replace(/^claude-/, '').replace(/-\d{8}$/, '').split('-')
  const head = p[0] ?? id
  return [head.charAt(0).toUpperCase() + head.slice(1), p.slice(1).join('.')].filter(Boolean).join(' ')
}

// 对话所在文件夹的名字；没选文件夹的对话在 app 自建的临时目录里
const folderOf = (cwd: string) => {
  if (!cwd) return '未知'
  if (cwd.includes('scratch-workspaces')) return '无文件夹'
  const p = cwd.replace(/\\/g, '/').replace(/\/+$/, '').split('/')
  return p[p.length - 1] || cwd
}

// 对话记录里来的文字（标题、文件夹、模型名）要画到界面上：引擎遇到控制字符会拒画整个面板，
// 所以进来时就把控制字符换成空格。按固定长度截断时可能把一个表情截成两半，剩下的那半个也在这里丢掉
const clean = (s: string) => {
  let out = ''
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp >= 0xd800 && cp <= 0xdfff) continue
    out += cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) ? ' ' : ch
  }
  return out
}

// 文字宽度，以“格”计（一格 = 一个等宽字符）。
// 终端里中日韩字符占 2 格、其余 1 格。桌面端用比例字体，按截图量出来的：
// 汉字约 1.85 格，其余字符平均约 0.95 格，省略号约 1.2 格；金额是半粗的数字，每个字符约 1.1 格。
const charWidth = (ch: string, isTerminal: boolean) => {
  const cp = ch.codePointAt(0) ?? 0
  // 中日韩和表情，加上基本平面里几段画成宽字符的符号（✅ ⭐ ⚠ 之类）
  const isWide = cp > 0x2e7f || (cp >= 0x2600 && cp <= 0x27bf) || (cp >= 0x2b00 && cp <= 0x2bff)
  if (isTerminal) return isWide ? 2 : 1
  return isWide ? 1.85 : ch === '…' ? 1.2 : 0.95
}
const amountWidth = (s: string, isTerminal: boolean) => [...s].length * (isTerminal ? 1 : 1.1)
const widthOf = (s: string, isTerminal: boolean) => {
  let w = 0
  for (const ch of s) w += charWidth(ch, isTerminal)
  return w
}
// 按宽度截断，超出的部分换成省略号
const clip = (text: string, width: number, isTerminal: boolean) => {
  // 别的版本写进存档的摘要也可能带着控制字符：画之前再过一遍
  const s = clean(text)
  if (widthOf(s, isTerminal) <= width) return s
  let w = charWidth('…', isTerminal)
  let out = ''
  for (const ch of s) {
    const cw = charWidth(ch, isTerminal)
    if (w + cw > width) break
    w += cw
    out += ch
  }
  return out + '…'
}

const utf8Len = (s: string) => {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c < 0xdc00 ? (i++, 4) : 3
  }
  return n
}

// 对话记录里的内容不可信：键名可能是 __proto__ 之类，只认对象自己的属性
const own = <T,>(o: Record<string, T>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined)
const slot = <T,>(o: Record<string, T>, k: string, make: () => T): T => {
  if (!Object.hasOwn(o, k)) {
    Object.defineProperty(o, k, { value: make(), enumerable: true, writable: true, configurable: true })
  }
  return o[k]!
}
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

// ───────── 对话摘要 ─────────
// 每个对话压成一份摘要：主记录和它的子代理记录合在一起，按“日期 × 模型·effort”汇总。
// 摘要按对话 id 存进 $.store（跨对话、跨重启），所以对话再多也只增量读新增的部分；
// 对话换了工作目录、记录文件搬到别处时，认 id 不认路径，不会重读也不会算两遍；
// 对话被删除后摘要仍保留 RETAIN_DAYS 天，合计不会因为删对话而变小。
// 摘要的算法变了就加一，旧摘要作废、全部重读。
const DIGEST_V = 7
const RECENT = 16 // 同一条回复会按内容块写成相邻的几行，记住最近这么多条的 id 用来去重
const MAX_SNAPS = 64
const MAX_MARKS = 400
const MAX_SUB_MARKS = 200
type Bucket = { input: number; cacheRead: number; output: number; usd: number }
/** 一条（或并在一起的几条）回复：[时间, 金额] */
type Mark = [number, number]
/**
 * 引擎退出时写下的一笔总账：
 * [退出前主记录里最后一条回复的时间, 总账金额, 当时主记录里已列出的合计, 这本账从什么时候记起,
 *  记起之后主记录里列出了多少（算不出为 -1）, 进程退出的时间]
 * 旧版本留下的只有前 5 项，退出时间就用最后一条回复的时间顶替。
 */
type Snap = [number, number, number, number, number, number?]
const exitOf = (s: Snap) => num(s[5]) || num(s[0])
/** 一个记录文件读到哪了 */
type FileState = {
  size: number
  offset: number
  mtimeMs: number
  recent: string[]
  sumUsd: number
  lastTs: number
}
type Digest = {
  v: number
  id: string
  /** 记录文件现在所在的项目目录 */
  dir: string
  /** 发现文件不在了的时间；0 表示文件还在 */
  gone: number
  main: FileState
  /** 子代理记录，键是它相对 <id>/subagents/ 的路径 */
  subs: Record<string, FileState>
  title: string
  aiTitle: string
  prompt: string
  cwd: string
  days: Record<string, Record<string, Bucket>>
  snaps: Snap[]
  /** 上一笔总账之后主记录里的回复，按时间排。用来算“新开的一本账”记起之后列出了多少 */
  marks: Mark[]
  /**
   * 所有子代理记录里的回复，按时间排。每笔总账只和它那一段时间里列出的用量比，
   * 所以子代理的用量要按回复的时间归段，不能整个文件算在一处（同一个子代理可能跨着一次退出接着跑）
   */
  subMarks: Mark[]
  /** 子代理目录列过了、但还有几个文件没读完：不为 0 时每轮都要再去列，直到读完 */
  subsLeft: number
  /** 分叉出来的对话会接着父对话的账本记：[那本账的起始时间, 抄过来的最后一笔总账金额]；不是分叉就是 [0, 0] */
  inherit: [number, number]
  /** 这个对话是从哪个对话分叉出来的（记录里的 derived-from），没有就是空串 */
  parent: string
  /** 是 app 里的“旁支提问”（Side chat）：边栏里不单列，统计时并进它派生自的对话 */
  isSide: boolean
  /** 主记录里这个对话自己的第一条回复的时间；0 表示还没有 */
  firstTs: number
}

const newFileState = (): FileState => ({ size: 0, offset: 0, mtimeMs: 0, recent: [], sumUsd: 0, lastTs: 0 })
const newDigest = (id: string, dir: string): Digest => ({
  v: DIGEST_V,
  id,
  dir,
  gone: 0,
  main: newFileState(),
  subs: {},
  title: '',
  aiTitle: '',
  prompt: '',
  cwd: '',
  days: {},
  snaps: [],
  marks: [],
  subMarks: [],
  subsLeft: 0,
  inherit: [0, 0],
  parent: '',
  isSide: false,
  firstTs: 0,
})
const locateTranscript = (transcript: string) => /^((.+)\/[^/]+)\/([^/]+)\.jsonl$/.exec(transcript.replace(/\\/g, '/'))
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isMarks = (m: unknown): m is Mark[] =>
  Array.isArray(m) && m.every(x => Array.isArray(x) && x.length === 2 && isNum(x[0]) && isNum(x[1]))
const isFileState = (f: unknown): f is FileState => {
  const s = f as FileState
  return (
    !!s &&
    typeof s === 'object' &&
    isNum(s.size) &&
    isNum(s.offset) &&
    isNum(s.mtimeMs) &&
    isNum(s.sumUsd) &&
    isNum(s.lastTs) &&
    Array.isArray(s.recent)
  )
}
const isDigest = (d: unknown): d is Digest => {
  const g = d as Digest
  return (
    !!g &&
    typeof g === 'object' &&
    // 旧算法留下的摘要一般作废重读；但对话已经被删、没法重读的，只要格式还认得就留着，
    // 不然每次改算法，已删除对话的历史就全没了
    (g.v === DIGEST_V || (typeof g.v === 'number' && g.gone > 0)) &&
    typeof g.id === 'string' &&
    isFileState(g.main) &&
    !!g.subs &&
    typeof g.subs === 'object' &&
    Object.keys(g.subs).every(rel => isFileState(g.subs[rel])) &&
    !!g.days &&
    typeof g.days === 'object' &&
    Array.isArray(g.snaps) &&
    g.snaps.every(s => Array.isArray(s) && (s.length === 5 || s.length === 6) && s.every(isNum)) &&
    Array.isArray(g.marks) &&
    // 这一版的摘要必须带着子代理的时间记号；更早的版本没有，由 upgrade 补上
    (g.v !== DIGEST_V || isMarks(g.subMarks))
  )
}
const subsOf = (dg: Digest) => Object.keys(dg.subs).map(rel => dg.subs[rel]!)
/** 存档里读出来的摘要：补上旧版本没有的字段 */
const upgrade = (d: Digest) => {
  if (typeof d.parent !== 'string') d.parent = ''
  d.isSide = d.isSide === true
  if (!isNum(d.firstTs)) d.firstTs = 0
  // 旧版本把一个子代理文件的用量整个记在它最后一条回复的时间上：照原样转成记号
  if (!isMarks(d.subMarks)) {
    d.subMarks = subsOf(d)
      .filter(s => s.sumUsd > 0)
      .map((s): Mark => [s.lastTs, s.sumUsd])
      .sort((a, b) => a[0] - b[0])
  }
  if (!isNum(d.subsLeft)) d.subsLeft = 0
  if (!Array.isArray(d.inherit) || d.inherit.length !== 2 || !d.inherit.every(isNum)) d.inherit = [0, 0]
  return d
}
/** 这份摘要一共读过多少字节：两个对话都读过同一份记录时，谁读得远用谁的 */
const progress = (dg: Digest) => subsOf(dg).reduce((n, s) => n + s.offset, dg.main.offset)
/** 这个对话最后一次有动静是什么时候。子代理也算：主记录还没读到、只读了子代理记录的摘要不能被当成过期的清掉 */
const lastActive = (dg: Digest) =>
  subsOf(dg).reduce((n, s) => Math.max(n, s.lastTs, s.mtimeMs), Math.max(dg.main.lastTs, dg.main.mtimeMs))
/** 上一笔总账之后、从 start 起主记录里列出了多少；不知道 start 时算不出，返回 -1 */
const listedSince = (dg: Digest, start: number) => {
  if (start <= 0) return -1
  return dg.marks.reduce((n, m) => n + (num(m?.[0]) >= start ? num(m?.[1]) : 0), 0)
}
/**
 * 往按时间排好的记号里加一条。超过上限时把挨得最近的两条并成一条（时间取后一条的）：
 * 一段连续的活动里回复挨得近，进程重启前后隔得远，所以先并掉的总是同一段里的；
 * cuts 是已经知道的分界时间（各笔总账的退出时间和起始时间），跨着分界的两条不并。
 */
const addMark = (marks: Mark[], ts: number, usd: number, max: number, cuts: number[]) => {
  let at = marks.length
  while (at > 0 && marks[at - 1]![0] > ts) at -= 1
  marks.splice(at, 0, [ts, usd])
  if (marks.length <= max) return
  let best = -1
  let bestGap = Infinity
  let c = 0
  for (let i = 0; i + 1 < marks.length; i++) {
    const a = marks[i]![0]
    const b = marks[i + 1]![0]
    while (c < cuts.length && cuts[c]! < a) c += 1
    const isCut = a < b && c < cuts.length && cuts[c]! <= b
    if (!isCut && b - a < bestGap) {
      best = i
      bestGap = b - a
    }
  }
  // 每一对都跨着分界（分界比记号还多，实际不会出现）：并掉最早的一对
  if (best < 0) best = 0
  marks[best + 1]![1] += marks[best]![1]
  marks.splice(best, 1)
}
/** 一个对话已经知道的分界时间，从小到大 */
const cutsOf = (dg: Digest) => {
  const cuts: number[] = []
  for (const s of dg.snaps) {
    if (exitOf(s) > 0) cuts.push(exitOf(s))
    if (num(s[3]) > 0) cuts.push(num(s[3]))
  }
  return cuts.sort((a, b) => a - b)
}

// 读一行记录。只有主记录里的标题、总账、第一句话才算数；用量行主记录和子代理记录都算。
const parseLine = (line: string, dg: Digest, file: FileState, isMain: boolean, fallbackTs: number) => {
  // 先用子串粗筛，筛中的再整行解析一次，按顶层的 type 分派
  const isCandidate =
    line.includes('"type":"assistant"') ||
    (isMain &&
      (line.includes('"type":"custom-title"') ||
        line.includes('"type":"ai-title"') ||
        line.includes('"type":"cost-state"') ||
        line.includes('"type":"derived-from"') ||
        line.includes('"type":"relocated"') ||
        (!dg.prompt && line.includes('"type":"user"'))))
  if (!isCandidate) return
  let o: any
  try {
    o = JSON.parse(line)
  } catch {
    return // 半行或坏行
  }
  if (!o || typeof o !== 'object') return
  // 分叉出来的对话（比如 /btw 的旁支）会把父对话的历史整段抄进自己的记录，
  // 抄来的行还带着父对话的 sessionId：那些用量属于父对话，这里不算
  const isOwn = typeof o.sessionId !== 'string' || o.sessionId === dg.id

  if (o.type === 'assistant') {
    const m = o.message
    const u = m?.usage
    if (!u || typeof u !== 'object' || typeof m.id !== 'string' || typeof m.model !== 'string') return
    if (m.model.startsWith('<') || !isOwn) return
    if (file.recent.includes(m.id)) return
    file.recent.push(m.id)
    if (file.recent.length > RECENT) file.recent.shift()
    if (isMain && typeof o.cwd === 'string' && o.cwd) dg.cwd = clean(o.cwd.slice(0, 400))
    const fast = u.speed === 'fast' ? 2 : 1
    const cr = num(u.cache_read_input_tokens)
    const cw = num(u.cache_creation_input_tokens)
    const c1h = Math.min(cw, num(u.cache_creation?.ephemeral_1h_input_tokens))
    const c5m = cw - c1h
    const inp = num(u.input_tokens)
    const [, pin, pout, pread] = priceOf(m.model, inp + cr + cw)
    const out = num(u.output_tokens)
    const usd =
      (fast * (inp * pin + out * pout + cr * pread + c5m * pin * 1.25 + c1h * pin * 2)) / 1e6 +
      num(u.server_tool_use?.web_search_requests) * WEB_SEARCH_USD
    const ts = Date.parse(o.timestamp) || file.lastTs || fallbackTs
    if (isMain && (!dg.firstTs || ts < dg.firstTs)) dg.firstTs = ts
    const effort = typeof o.effort === 'string' ? o.effort.slice(0, 16) : ''
    const key = clean(modelName(m.model) + (effort ? ` · ${effort}` : '') + (fast === 2 ? ' · fast' : ''))
    const b = slot(slot(dg.days, dayKey(ts), () => ({}) as Record<string, Bucket>), key, () => ({
      input: 0,
      cacheRead: 0,
      output: 0,
      usd: 0,
    }))
    b.input += inp + cw
    b.cacheRead += cr
    b.output += out
    b.usd += usd
    file.sumUsd += usd
    file.lastTs = Math.max(file.lastTs, ts)
    if (isMain) addMark(dg.marks, ts, usd, MAX_MARKS, [])
    else addMark(dg.subMarks, ts, usd, MAX_SUB_MARKS, dg.subMarks.length >= MAX_SUB_MARKS ? cutsOf(dg) : [])
    return
  }
  if (!isMain) return
  if (o.type === 'custom-title') {
    if (typeof o.customTitle === 'string') {
      const text = clean(o.customTitle.slice(0, 200)).trim()
      // app 开旁支提问时先给它起名 Side chat，再换成 “btw: 问的那句话”
      if (isOwn && (text === 'Side chat' || text.startsWith('btw:'))) dg.isSide = true
      if (text !== 'Side chat') dg.title = text
    }
  } else if (o.type === 'derived-from') {
    // 这个对话派生自哪个对话：[{ id, via: 'fork' }, …]
    const from = isOwn && Array.isArray(o.sessions) ? o.sessions.find((x: any) => x?.via === 'fork' && typeof x.id === 'string') : undefined
    if (from && from.id !== dg.id) dg.parent = from.id.slice(0, 80)
  } else if (o.type === 'relocated') {
    // 对话搬到了别的文件夹：不用等模型下一次回复，文件夹马上跟着换
    if (isOwn && typeof o.relocatedCwd === 'string' && o.relocatedCwd) dg.cwd = clean(o.relocatedCwd.slice(0, 400))
  } else if (o.type === 'ai-title') {
    if (typeof o.aiTitle === 'string') dg.aiTitle = clean(o.aiTitle.slice(0, 200)).trim()
  } else if (o.type === 'cost-state') {
    const total = o.totalCostUSD
    if (!isNum(total) || total < 0) return
    const start = isNum(o.startTime) && o.startTime > 0 ? o.startTime : 0
    if (!isOwn) {
      // 分叉时抄过来的父对话的总账：引擎会让分叉接着这本账往下记，记住它记到了多少（以最后抄到的一笔为准）
      if (start > 0) dg.inherit = [start, total]
      return
    }
    // 进程是什么时候退出的：这本账的起始时间 + 记了多久。最后一条主回复之后才答完的子代理也在这笔账里，
    // 所以这一段到退出时间为止，不是到最后一条主回复为止
    const exitAt =
      start > 0 && isNum(o.totalDuration) && o.totalDuration >= 0 ? Math.max(file.lastTs, start + o.totalDuration) : file.lastTs
    dg.snaps.push([file.lastTs, total, file.sumUsd, start, listedSince(dg, start), exitAt])
    if (dg.snaps.length > MAX_SNAPS) {
      // 太多就丢掉最早的一笔。后一笔若接着同一本账，它“记起之后列出了多少”要把丢掉的那一段也算上，
      // 不然整本账的累计金额只和最后一段列出的用量比，前面几段会被当成后台请求再算一遍
      const old = dg.snaps.shift()!
      const first = dg.snaps[0]!
      if (first[3] > 0 && (first[3] === old[3] || first[3] <= exitOf(old))) {
        first[4] = old[4] >= 0 && first[4] >= 0 ? old[4] + first[4] : -1
      }
    }
    dg.marks = []
  } else if (o.type === 'user' && !dg.prompt && !o.isSidechain && !o.isMeta) {
    const c = o.message?.content
    const text = typeof c === 'string' ? c : Array.isArray(c) ? (c.find((b: any) => b?.type === 'text')?.text ?? '') : ''
    const t = clean(String(text).slice(0, 400)).trim()
    // 按字符数截（不是按 UTF-16 单元），不会把一个表情截成两半
    if (t && !t.startsWith('<')) dg.prompt = [...t.replace(/\s+/g, ' ')].slice(0, 40).join('')
  }
}

const digests = new Map<string, Digest>()
let isScanning = false
// 正在跑的那一轮最近一次有进展的时间；每开一轮编号加一，被顶替掉的旧一轮发现编号变了就收手
let scanBeatAt = 0
let scanGen = 0
// 最近一次从引擎问到的时间（定时器每 30 秒问一次）。判断“上一轮是不是卡住了”用它：不用等、也不依赖系统时钟
let knownNow = 0
let isRescanWanted = false
// 还有没读完的文件时约好的“稍后接着读”：同一时间只留一个
let rerun: { cancel: () => void } | undefined
let hasStoreWarned = false
let hasScanWarned = false
let hasOpenWarned = false
// 上一轮扫描是哪天、当时本对话的实时费用是多少、本对话的记录是哪个文件：变了就该再扫一轮
let scannedDay = ''
let scannedLive = -1
let scannedTranscript: string | null = null
// 压缩窗口（引擎的 rawMaxTokens）：要估一遍整段对话，不便宜，所以记下来，
// 模型窗口变了（换模型）、换了对话、或者过了 5 分钟（设置可能改了）才重新问
let compactWin: { window: number; value: number | null; at: number } | null = null
// 桌面版侧栏的嵌套（谁是谁派出来的子会话）：只在桌面版自己的会话元数据里有，记录文件里没有。
// 每个侧栏会话一个 local_*.json，在 %LOCALAPPDATA%/Claude-Data/claude_*/claude-code-sessions/<账号>/<组织>/ 下
// （Windows 桌面版的数据目录；插件读不到引擎程序路径那个变量，只能按这个找）；只读。
// 读到的是：会话 id、嵌在谁下面（spawnedFrom；用户在侧栏把它移到顶层的，lineageDetached 为真，就算顶层）、
// 用过的记录文件（cliSessionId 和以前的几个）。和桌面版 list_sessions 的 nestedUnder 对过，一致。
// 文件没变（大小和修改时间一样）就不重新解析；格式是桌面版内部的，读不到就当没有层级，照旧平铺
type MetaFile = {
  size: number
  mtimeMs: number
  sid: string
  up: string
  clis: string[]
  title: string
  cwd: string
  isArchived: boolean
  lastAt: number
}
const metaFiles = new Map<string, MetaFile>()
let metaBases: string[] | undefined
const sessionTree = async ($: EngineInterface) => {
  const out = new Map<string, MetaFile>()
  const sessions: MetaFile[] = []
  try {
    const dirsIn = async (dir: string) => {
      try {
        return (await $.fs.list(dir)).filter(f => f.kind === 'dir').map(f => `${dir}/${f.name}`)
      } catch {
        return []
      }
    }
    if (metaBases === undefined) {
      const local = String((await $.env.get('LOCALAPPDATA')) ?? '').replace(/\\/g, '/')
      metaBases = local ? (await dirsIn(`${local}/Claude-Data`)).map(d => `${d}/claude-code-sessions`) : []
    }
    const seen = new Set<string>()
    for (const account of (await Promise.all(metaBases.map(dirsIn))).flat()) {
      for (const org of await dirsIn(account)) {
        let entries: Awaited<ReturnType<EngineInterface['fs']['list']>> = []
        try {
          entries = await $.fs.list(org)
        } catch {
          continue
        }
        for (const f of entries) {
          if (f.kind !== 'file' || !f.name.startsWith('local_') || !f.name.endsWith('.json')) continue
          const path = `${org}/${f.name}`
          seen.add(path)
          let m = metaFiles.get(path)
          if (!m || m.size !== f.size || m.mtimeMs !== f.mtimeMs) {
            try {
              const j = JSON.parse(await $.fs.read(path)) as Record<string, any>
              const prior: unknown[] = Array.isArray(j.priorCliSessionIds) ? j.priorCliSessionIds : []
              m = {
                size: f.size,
                mtimeMs: f.mtimeMs,
                sid: typeof j.sessionId === 'string' ? j.sessionId : '',
                up: j.lineageDetached !== true && typeof j.spawnedFrom?.sessionId === 'string' ? j.spawnedFrom.sessionId : '',
                clis: [j.cliSessionId, j.lastAssistantCliSessionId, ...prior].filter(
                  (c): c is string => typeof c === 'string' && c !== '',
                ),
                title: typeof j.title === 'string' ? j.title : '',
                cwd: typeof j.cwd === 'string' ? j.cwd : '',
                isArchived: j.isArchived === true,
                lastAt: isNum(j.lastActivityAt) ? j.lastActivityAt : 0,
              }
            } catch {
              continue // 正在被桌面版改写、半截的：下一轮再读
            }
            metaFiles.set(path, m)
          }
          if (!m.sid) continue
          sessions.push(m)
          for (const c of m.clis) if (!out.has(c)) out.set(c, m)
        }
      }
    }
    for (const p of [...metaFiles.keys()]) if (!seen.has(p)) metaFiles.delete(p)
  } catch {
    // 读不到就没有层级
  }
  return { byCli: out, sessions }
}
const COMPACT_TTL = 5 * 60_000
const compactWindowOf = async ($: EngineInterface, window: number): Promise<number | null> => {
  const t = await $.clock.now()
  if (compactWin && compactWin.window === window && t - compactWin.at < COMPACT_TTL) return compactWin.value
  let value: number | null = null
  try {
    const raw = (await $.session.usage({ breakdown: 'summary', columns: 40 })).context?.breakdown?.rawMaxTokens
    value = isNum(raw) && raw > 0 ? raw : null
  } catch {
    // 拿不到就按模型窗口算
  }
  compactWin = { window, value, at: t }
  return value
}
// 项目目录会越攒越多：平时只列最近活跃的那些，隔一阵（或用户要求时）才全部列一遍
const SWEEP_MS = 10 * 60 * 1000
let sweptAt = 0
let isSweepWanted = true
let knownDirs = new Set<string>()
// 这个对话里面板当前的样子：'' 表示还没同步过
let paneMode = ''
// 用户点了 ✕ 但“全局关闭”还没写进存档
let isOffPending = false
// 上次从存档应用过来的设置（JSON）：没变就不用再写状态
let appliedPrefs = ''
// 面板里的按钮一个一个处理：上一下还没写完存档，下一下先等着
let viewQueue: Promise<unknown> = Promise.resolve()
// 引擎上次报给这个对话的限额读数，和已经显示出来的那份（JSON）
let ownLimits: Limit[] = []
let ownLimitsSeen = ''
let shownLimits = ''
// 从账号用量接口问来的完整限额，和上次去问的时间
let planLimits: Limit[] = []
let planTriedAt = 0
let hasCleanedDebug = false
// 用量走势的记录：上次看到的各窗口读数、什么时候、存档读过没有、已显示的那份
let histSig = ''
let histSeenAt = 0
let histLoaded = false
let shownHistory = ''

// 把一个记录文件从上次读到的地方接着读完。直接改 dg 和 file：调用方传进来的是副本，读失败就整份丢掉。
async function readInto(
  $: EngineInterface,
  path: string,
  size: number,
  dg: Digest,
  file: FileState,
  isMain: boolean,
  fallbackTs: number,
) {
  const CHUNK = 3 * 1024 * 1024
  let offset = file.offset
  let carry = ''
  while (offset < size) {
    const length = Math.min(CHUNK, size - offset)
    const text = await $.fs.read(path, { offset, length })
    if (typeof text !== 'string') throw new Error('fs.read 没有返回文本')
    offset += length
    const buf = carry + text
    const nl = buf.lastIndexOf('\n')
    if (nl < 0) {
      carry = buf
      continue
    }
    carry = buf.slice(nl + 1)
    for (const line of buf.slice(0, nl).split('\n')) if (line) parseLine(line, dg, file, isMain, fallbackTs)
  }
  // 末尾不完整的一行留到下次再读。被截断的多字节字符会让这里多算几个字节，
  // 下次就从稍早一点的位置读起，多读到的只是上一行的尾巴，解析不了、自然跳过。
  file.offset = Math.max(0, size - utf8Len(carry))
  file.size = size
}

// 列出一个对话的子代理记录。工作流的子代理在更深一层：subagents/workflows/<运行>/agent-*.jsonl
async function listSubs($: EngineInterface, base: string) {
  const out: { rel: string; path: string; size: number; mtimeMs: number }[] = []
  const stack: [string, string, number][] = [[base, '', 0]]
  let dirs = 0
  while (stack.length > 0) {
    const [dir, rel, depth] = stack.pop()!
    let entries
    try {
      entries = await $.fs.list(dir)
    } catch {
      continue // 没有这个目录
    }
    for (const f of entries) {
      if (f.kind === 'file') {
        if (f.name.startsWith('agent-') && f.name.endsWith('.jsonl')) {
          out.push({ rel: rel + f.name, path: `${dir}/${f.name}`, size: f.size, mtimeMs: f.mtimeMs })
        }
      } else if (f.kind === 'dir' && depth < 3 && dirs < 500) {
        dirs += 1
        stack.push([`${dir}/${f.name}`, `${rel}${f.name}/`, depth + 1])
      }
    }
  }
  return out
}

// 12-10 调试时留在共享存档里的几个键：每个进程顺手删一次（软件开发管理定：随正常发版带上，不单独部署）
let isDebugKeysCleared = false
async function scan($: EngineInterface) {
  if (!isDebugKeysCleared) {
    isDebugKeysCleared = true
    for (const k of ['treeProbe', 'treeDiag', 'helloProbe']) {
      try {
        await $.store.delete(k)
      } catch {
        // 删不掉就留着，不影响什么
      }
    }
  }
  // 上一轮还没完就先记一笔，等它完了再补一轮；超过 5 分钟没有任何进展的那一轮不再等，由这一轮顶替
  if (isScanning && knownNow - scanBeatAt < 300_000) {
    isRescanWanted = true
    return
  }
  isScanning = true
  scanBeatAt = knownNow
  isRescanWanted = false
  // 这一轮自己就会接着读，之前约好的那次不用了
  rerun?.cancel()
  rerun = undefined
  const gen = ++scanGen
  // 被顶替掉的旧一轮手里的目录清单是过时的：每次等完引擎都先看一眼，发现被顶替就收手，什么都不再改
  const isStale = () => gen !== scanGen
  let isBacklogLeft = false
  try {
    const now = await $.clock.now()
    knownNow = now
    scanBeatAt = now
    let liveUsd: number | undefined
    let liveStart = 0
    try {
      const usage = await $.session.usage()
      liveUsd = usage.cost?.usd
      liveStart = isNum(usage.startedAt) ? usage.startedAt : 0
    } catch {
      // 拿不到实时费用就只用记录里的
    }
    let transcript = ''
    try {
      transcript = String((await $.session.info()).transcriptPath ?? '')
    } catch {
      // 不知道自己的记录在哪：这一轮只用已有的摘要
    }
    scannedTranscript = transcript
    const located = locateTranscript(transcript)
    const selfDir = located?.[1]
    const root = located?.[2]
    const selfId = located?.[3] ?? ''

    // 只保留这个时间点以后动过的对话：默认 RETAIN_DAYS 天；存档放不下时会被收紧（见下面存盘处）
    let retainFrom = now - RETAIN_DAYS * DAY
    // 别的对话可能已经读过更多：谁读得远用谁的；我读得更远的，这一轮要写回去
    let isDirty = false
    let stored: unknown
    try {
      stored = await $.store.get('digests')
      const tightened = await $.store.get('retainFrom')
      if (typeof tightened === 'number' && tightened > retainFrom && tightened <= now) retainFrom = tightened
    } catch {
      // 读不到存档就当它是空的
    }
    if (isStale()) return
    scanBeatAt = knownNow
    const storedMap = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>
    for (const id of Object.keys(storedMap)) {
      const d = storedMap[id]
      if (!isDigest(d) || d.id !== id) continue
      upgrade(d)
      const mine = digests.get(id)
      if (!mine || progress(d) > progress(mine)) digests.set(id, d)
    }
    for (const [id, mine] of digests) {
      const d = own(storedMap, id)
      if (!isDigest(d) || progress(mine) > progress(d)) isDirty = true
    }

    // 列出磁盘上现有的主记录。全量：每个项目目录都列；平时：只列新出现的目录、
    // 最近一天有对话动过的目录和本对话所在的目录（别的目录里的对话当作没变）
    type Found = { id: string; dir: string; size: number; mtimeMs: number; hasDir: boolean }
    const found = new Map<string, Found>()
    const isFullSweep = isSweepWanted || now - sweptAt >= SWEEP_MS
    const hot = new Set<string>(selfDir ? [selfDir] : [])
    for (const dg of digests.values()) if (!dg.gone && now - lastActive(dg) < DAY) hot.add(dg.dir)
    let isListingWhole = root !== undefined
    if (root !== undefined) {
      let projects: Awaited<ReturnType<EngineInterface['fs']['list']>> = []
      try {
        projects = await $.fs.list(root)
      } catch {
        isListingWhole = false
      }
      const seen = new Set<string>()
      for (const proj of projects) {
        if (proj.kind !== 'dir') continue
        const dir = `${root}/${proj.name}`
        seen.add(dir)
        if (!isFullSweep && knownDirs.has(dir) && !hot.has(dir)) continue
        try {
          const entries = await $.fs.list(dir)
          const dirNames = new Set(entries.filter(f => f.kind === 'dir').map(f => f.name))
          for (const f of entries) {
            if (f.kind !== 'file' || !f.name.endsWith('.jsonl')) continue
            const id = f.name.slice(0, -6)
            // 同一个对话在两个目录里都有（搬家留了旧的一份）：认最近改过的那份
            const prev = found.get(id)
            if (prev && prev.mtimeMs >= f.mtimeMs) continue
            found.set(id, { id, dir, size: f.size, mtimeMs: f.mtimeMs, hasDir: dirNames.has(id) })
          }
        } catch {
          isListingWhole = false
        }
      }
      if (isStale()) return
      scanBeatAt = knownNow
      if (isListingWhole) {
        knownDirs = seen
        if (isFullSweep) {
          sweptAt = now
          isSweepWanted = false
        }
      }
    }
    // 只有全量又没出错的那一轮，才敢说“没列到的对话是被删了”
    const canTellGone = isFullSweep && isListingWhole

    // 找出有变化、需要接着读的文件
    type Job = { id: string; dir: string; rel: string; path: string; size: number; mtimeMs: number }
    const jobs: Job[] = []
    // 这一轮列过子代理目录的对话：还剩几个子代理文件没读
    const subsUnread = new Map<string, number>()
    for (const f of found.values()) {
      if (f.mtimeMs < retainFrom) continue // 太久没动的不读，也不留摘要
      let dg = digests.get(f.id)
      // 平时只列了一部分目录：这份比读过的短、又不在原来的目录里，多半是搬家留下的旧副本，
      // 新的那份所在的目录这一轮没列到。等全部列一遍时再判断，不能拿旧副本把读好的摘要冲掉
      if (dg && !canTellGone && dg.dir !== f.dir && f.size < dg.main.offset) continue
      if (dg && (f.size < dg.main.offset || dg.v !== DIGEST_V)) {
        // 文件比读过的还短（被重写过），或者摘要是旧算法留下的而文件又回来了：整份重来
        digests.delete(f.id)
        dg = undefined
        isDirty = true
      }
      if (dg && (dg.dir !== f.dir || dg.gone)) {
        // 搬了目录或者又出现了：内容没变，改个地址就行
        dg.dir = f.dir
        dg.gone = 0
        isDirty = true
      }
      const isMainChanged = !dg || dg.main.size !== f.size
      if (isMainChanged) {
        jobs.push({ id: f.id, dir: f.dir, rel: '', path: `${f.dir}/${f.id}.jsonl`, size: f.size, mtimeMs: f.mtimeMs })
      }
      // 子代理记录只在对话最近活跃时才去翻目录：它们写完就不再变。
      // 例外是上次列出来却没读完的（一轮读不完被截断了）：记在摘要里，读完之前每轮都再列
      const isSubsOwed = (dg?.subsLeft ?? 0) > 0
      if (!f.hasDir || !(isMainChanged || isSubsOwed || f.id === selfId || now - f.mtimeMs < ACTIVE_MS)) continue
      const subs = await listSubs($, `${f.dir}/${f.id}/subagents`)
      if (isStale()) return
      scanBeatAt = knownNow
      if (dg && subs.some(s => (own(dg!.subs, s.rel)?.offset ?? 0) > s.size)) {
        // 某个子代理记录变短了：它算进去的部分没法单独减掉，整份重来
        digests.delete(f.id)
        dg = undefined
        isDirty = true
        if (!isMainChanged) {
          jobs.push({ id: f.id, dir: f.dir, rel: '', path: `${f.dir}/${f.id}.jsonl`, size: f.size, mtimeMs: f.mtimeMs })
        }
      }
      let unread = 0
      for (const s of subs) {
        const known = dg ? own(dg.subs, s.rel) : undefined
        if (known?.size !== s.size) {
          jobs.push({ id: f.id, dir: f.dir, rel: s.rel, path: s.path, size: s.size, mtimeMs: s.mtimeMs })
          unread += 1
        }
      }
      subsUnread.set(f.id, unread)
    }

    // 一轮读不完的留到下一轮。先读当前对话，其余按对话最近动过的时间排；
    // 同一个对话的文件挨在一起、主记录排最前：标题和总账先到，子代理的用量才知道该归到哪一段
    const newest = new Map<string, number>()
    for (const j of jobs) newest.set(j.id, Math.max(newest.get(j.id) ?? 0, j.mtimeMs))
    jobs.sort((a, b) => {
      if (a.id !== b.id) {
        if (a.id === selfId || b.id === selfId) return a.id === selfId ? -1 : 1
        return (newest.get(b.id) ?? 0) - (newest.get(a.id) ?? 0) || (a.id < b.id ? -1 : 1)
      }
      if (a.rel === '' || b.rel === '') return a.rel === b.rel ? 0 : a.rel === '' ? -1 : 1
      return b.mtimeMs - a.mtimeMs || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)
    })
    let readFiles = 0
    let readBytes = 0
    let skipped = 0
    for (const [i, job] of jobs.entries()) {
      if (readFiles >= SCAN_FILES || readBytes >= SCAN_BYTES) {
        skipped = jobs.length - i
        break
      }
      // 主记录这一轮没读成（排在它前面、却还没有摘要）：它的子代理记录先不读。
      // 只有子代理没有主记录的半份摘要没有标题、算不了总账，还可能因为“太久没动”被清掉又重读
      if (job.rel !== '' && !digests.has(job.id)) continue
      // 在副本上读，读成了才换上去：读到一半失败不会留下半截数字
      const work = clone(digests.get(job.id) ?? newDigest(job.id, job.dir))
      const file = job.rel === '' ? work.main : slot(work.subs, job.rel, newFileState)
      const from = file.offset
      // 清单是这一轮开头列的：别的一轮已经读得比它还远的话，照着清单读只会把进度往回拨
      if (job.size < from) continue
      try {
        await readInto($, job.path, job.size, work, file, job.rel === '', job.mtimeMs)
        if (isStale()) return
        scanBeatAt = knownNow
        file.mtimeMs = job.mtimeMs
        work.dir = job.dir
        work.gone = 0
        digests.set(job.id, work)
        isDirty = true
        readFiles += 1
        readBytes += Math.max(0, job.size - from)
        if (job.rel !== '') subsUnread.set(job.id, Math.max(0, (subsUnread.get(job.id) ?? 0) - 1))
      } catch {
        if (isStale()) return
        // 读不了的文件这轮跳过，下一轮再试
      }
    }
    for (const [id, left] of subsUnread) {
      const dg = digests.get(id)
      if (dg && dg.subsLeft !== left) {
        dg.subsLeft = left
        isDirty = true
      }
    }
    const pending = Math.max(0, jobs.length - readFiles)
    // 因为一轮的上限而没轮到的、这一轮又确实读动了：不等 2 分钟，稍后接着读。
    // 接着读的那一轮要把所有目录都列一遍：没读完的文件可能在平时不列的目录里。
    // 读失败的文件不算：它们按平时的节奏重试，不然一个永远读不了的文件会让扫描 2 秒一轮转个不停
    isBacklogLeft = skipped > 0 && readFiles > 0
    if (isBacklogLeft) isSweepWanted = true

    // 文件不在了：标记为已删除，摘要留着；太久没动的摘要清掉
    for (const [id, dg] of digests) {
      if (!found.has(id) && canTellGone && !dg.gone) {
        dg.gone = now
        isDirty = true
      }
      if (lastActive(dg) < retainFrom) {
        digests.delete(id)
        isDirty = true
      }
    }
    let tightenedTo = retainFrom > now - RETAIN_DAYS * DAY ? retainFrom : 0
    if (isDirty) {
      // 写完就不再变的子代理记录，去重用的 id 不用留着占地方
      for (const dg of digests.values()) {
        for (const s of subsOf(dg)) if (s.recent.length > 0 && now - s.mtimeMs > ACTIVE_MS) s.recent = []
      }
      // 存档快放不下时，从最久没动的对话开始丢，并把保留期限收紧到留下来的最老的那个，
      // 这样被丢掉的对话下一轮不会又被读回来。期限记在存档里，所有对话共用。
      if (JSON.stringify(Object.fromEntries(digests)).length > STORE_BUDGET) {
        const byAge = [...digests.values()].sort((a, b) => lastActive(a) - lastActive(b))
        while (byAge.length > 1 && JSON.stringify(Object.fromEntries(digests)).length > STORE_BUDGET) {
          for (const dg of byAge.splice(0, Math.max(1, Math.floor(byAge.length / 10)))) digests.delete(dg.id)
        }
        tightenedTo = lastActive(byAge[0]!)
        try {
          await $.store.set('retainFrom', tightenedTo)
        } catch {
          // 记不下来的话下一轮会再收紧一次
        }
      }
      try {
        await $.store.set('digests', Object.fromEntries(digests))
      } catch (err) {
        if (!hasStoreWarned) $.ui.log(`usage-bar: 摘要没能存下来，下次启动会重新读取: ${String(err)}`)
        hasStoreWarned = true
      }
    }
    if (isStale()) return

    // 摘要 → 每个对话一行
    const today = dayKey(now)
    const weekFrom = dayBefore(now, 6)
    const monthFrom = dayBefore(now, 29)
    // 本周期：每周额度这一轮从上次重置开始（重置时刻往前推 7 天），和走势图的「周期」是同一个。
    // 摘要按本地日期记账，所以从开始那天起整天算（开始那天重置之前的几个小时也算进去）
    const cycleFrom = cycleStartOf(await read($, limitsA), now)
    const cycleDay = cycleFrom > 0 ? dayKey(cycleFrom) : ''
    const add = (a: Amounts, day: string, v: number) => {
      a.all += v
      if (day >= monthFrom) a.month += v
      if (day >= weekFrom) a.week += v
      if (day === today) a.today += v
      if (cycleDay && day >= cycleDay) a.cycle += v
    }
    const sum: Summary = { usd: zero(), tok: zero(), pending, since: tightenedTo, failed: false, scannedAt: now, base: 0, days: {}, cycleFrom }
    // 每天的合计只留最近 9 天：一轮限额最长 7 天，够估算换算比例
    const daysFrom = dayBefore(now, 8)
    const addDay = (day: string, v: number) => {
      if (day >= daysFrom) sum.days[day] = (sum.days[day] ?? 0) + v
    }
    const me = digests.get(selfId)
    if (me && me.snaps.length === 0 && num(me.inherit?.[0]) > 0 && liveStart === me.inherit[0] && num(liveUsd) >= num(me.inherit[1])) {
      sum.base = num(me.inherit[1])
    }
    type Draft = { dg: Digest; row: Row; shares: Map<string, number>; bg: number; ids: string[] }
    const drafts = new Map<string, Draft>()
    for (const dg of digests.values()) {
      const isSelf = dg.id === selfId
      const subs = subsOf(dg)
      const usd = zero()
      const tok = zero()
      const shares = new Map<string, number>()
      let input = 0
      let cacheRead = 0
      let output = 0
      for (const day of Object.keys(dg.days)) {
        const keys = dg.days[day]!
        for (const key of Object.keys(keys)) {
          // 存档里的数字也过一遍：坏掉的（比如被写成 null）按 0 算
          const b = keys[key]!
          const cost = num(b.usd)
          input += num(b.input)
          cacheRead += num(b.cacheRead)
          output += num(b.output)
          shares.set(key, (shares.get(key) ?? 0) + cost)
          add(usd, day, cost)
          addDay(day, cost)
          add(tok, day, num(b.input) + num(b.cacheRead) + num(b.output))
        }
      }
      if (input + cacheRead + output === 0) continue

      // 后台请求：引擎总账里有、对话记录里没有的那部分（自动模式的安全检查、联网搜索等）。
      // 一本账从它的起始时间记起，进程正常退出时写下一笔总账；之后每次恢复都接着同一本账记（累计），
      // 起始时间不变。只有还没写过总账就被强杀的对话，重开时才另起一本。
      // 每笔总账只和它自己那一段（上一笔退出之后、这一笔退出之前）里列出的用量比，多出来的就是后台请求。
      // 被强杀的那一段没有总账，后台部分无从得知，算 0；而且它列出的用量会算进下一段、
      // 把下一段的后台部分抵掉一些：宁可少算，不多算。
      const subsIn = (from: number, to: number) =>
        dg.subMarks.reduce((n, m) => n + (num(m?.[0]) >= from && num(m?.[0]) <= to ? num(m?.[1]) : 0), 0)
      let bg = 0
      let prevLedger = 0
      let prevListed = 0
      let prevAt = 0
      let prevStart = 0
      const inheritedStart = num(dg.inherit?.[0])
      const inherited = num(dg.inherit?.[1])
      const settle = (ledger: number, listed: number, at: number, start: number, since: number, day: string) => {
        let grown: number
        let listedGrown: number
        if (start > 0 && prevAt > 0 && (start === prevStart || start <= prevAt)) {
          // 起始时间和上一笔一样（或早于上一笔的退出时间）：还是同一本账，看增量
          grown = ledger - prevLedger
          listedGrown = listed - prevListed
        } else if (prevAt === 0 && inheritedStart > 0 && start === inheritedStart && ledger >= inherited) {
          // 分叉出来的对话的第一笔：接着父对话那本账记的，父对话已经记到的部分不是它花的
          grown = ledger - inherited
          listedGrown = listed
        } else if (start > 0 && since >= 0) {
          // 新开的一本账：它只管 start 之后的用量
          grown = ledger
          listedGrown = since + subsIn(start, at)
        } else {
          // 不知道这本账从哪记起：保守估计，宁可少算
          grown = ledger >= prevLedger ? ledger - prevLedger : ledger
          listedGrown = listed - prevListed
        }
        prevLedger = ledger
        prevListed = listed
        prevAt = at
        prevStart = start
        const extra = grown - Math.max(0, listedGrown)
        if (!(extra >= 0.0005)) return
        bg += extra
        add(usd, day, extra)
        addDay(day, extra)
      }
      // 后台部分记在哪一天：这一段里最后一条主回复那天；这一段里一条主回复都没有，就记在这一段结束的时候
      for (const snap of dg.snaps) {
        const [ts, ledger, mainSum, start, since] = snap
        const at = exitOf(snap) || dg.main.mtimeMs
        const from = Math.max(prevAt, start === prevStart ? 0 : start)
        settle(ledger, mainSum + subsIn(0, at), at, start, since, dayKey(ts > from ? ts : at))
      }
      // 本对话还在跑，没退出过的这一段用引擎的实时数字。记在哪一天的规矩和上面一样（这一段还没结束，就是今天），
      // 这样窗口开着过夜时，昨天花的后台部分不会跟着日历跑到今天，进程退出后也不会再换一天
      if (isSelf && isNum(liveUsd)) {
        const from = Math.max(prevAt, liveStart === prevStart ? 0 : liveStart)
        const day = dg.main.lastTs > from ? dayKey(Math.min(now, dg.main.lastTs)) : today
        settle(liveUsd, dg.main.sumUsd + subsIn(0, Infinity), Infinity, liveStart, listedSince(dg, liveStart), day)
      }

      for (const k of AMOUNT_KEYS) {
        sum.usd[k] += usd[k]
        sum.tok[k] += tok[k]
      }
      drafts.set(dg.id, {
        dg,
        shares,
        bg,
        ids: [dg.id],
        row: {
          id: dg.id,
          title: dg.title || dg.aiTitle || dg.prompt || dg.id.slice(0, 8),
          folder: folderOf(dg.cwd),
          lastAt: subs.reduce((n, s) => Math.max(n, s.lastTs), dg.main.lastTs) || dg.main.mtimeMs,
          isSelf,
          isGone: dg.gone > 0,
          input,
          cacheRead,
          output,
          usd,
          parts: [],
          sides: 0,
          forks: 0,
          startAt: dg.firstTs || dg.main.lastTs || dg.main.mtimeMs,
          sid: '',
          up: '',
          isArchived: false,
        },
      })
    }

    // 旁支提问（Side chat）在 app 的边栏里不是单独的对话：把它并进它派生自的那个对话。
    // 当前就在旁支里、或者那个对话已经不在统计里了，才单列一行。
    // 把 from 那一行的金额、token、份额、后台请求加到 into 那一行上，from 不再单列
    const mergeInto = (into: Draft, from: Draft) => {
      for (const k of AMOUNT_KEYS) into.row.usd[k] += from.row.usd[k]
      into.row.input += from.row.input
      into.row.cacheRead += from.row.cacheRead
      into.row.output += from.row.output
      into.row.lastAt = Math.max(into.row.lastAt, from.row.lastAt)
      into.bg += from.bg
      for (const [key, v] of from.shares) into.shares.set(key, (into.shares.get(key) ?? 0) + v)
      into.ids.push(...from.ids)
      drafts.delete(from.dg.id)
    }
    const homeOf = (d: Draft) => {
      let home = d
      for (let hops = 0; hops < 4 && home.dg.isSide && !home.row.isSelf; hops++) {
        const up = drafts.get(home.dg.parent)
        if (!up || up === home) break
        home = up
      }
      return home
    }
    // 先把每个旁支该并到哪算好再动手：旁支里再开的旁支要顺着找到最上面那个对话，中途不能有人先被并掉
    const homeMap = new Map([...drafts.values()].map(d => [d, homeOf(d)] as const))
    for (const [d, near] of homeMap) {
      if (near === d) continue
      let home = near
      for (let hops = 0; hops < 64; hops++) {
        const up = homeMap.get(home)
        if (!up || up === home) break
        home = up
      }
      mergeInto(home, d)
      home.row.sides += 1
    }

    // 从同一个对话分叉出来、标题没改的新会话（app 里接着同一件事开的分叉），在用户眼里还是那个对话：
    // 顺着分叉关系找到最早那个同名的，整串并成一行。当前对话在这串里时，并到当前对话那一行（它要能展开、标强调色）
    const nameOf = (d: Draft) => d.dg.title || d.dg.aiTitle
    const chainRoot = (d: Draft) => {
      let top = d
      for (let hops = 0; hops < 16 && nameOf(d); hops++) {
        const up = drafts.get(top.dg.parent)
        if (!up || up === top || up.dg.isSide || nameOf(up) !== nameOf(d)) break
        top = up
      }
      return top
    }
    const chains = new Map<Draft, Draft[]>()
    for (const d of drafts.values()) {
      if (d.dg.isSide) continue
      const top = chainRoot(d)
      chains.set(top, [...(chains.get(top) ?? []), d])
    }
    for (const [top, members] of chains) {
      if (members.length < 2) continue
      const into = members.find(m => m.row.isSelf) ?? top
      for (const m of members) {
        if (m === into) continue
        mergeInto(into, m)
        into.row.sides += m.row.sides
        into.row.forks += 1 + m.row.forks
        into.row.startAt = Math.min(into.row.startAt, m.row.startAt)
      }
    }

    // 桌面版侧栏：每一行认出它是侧栏里的哪个会话、嵌在谁下面（列表按这个缩进）。
    // 同一个侧栏会话用过的几个记录文件（/clear 以后、接着开的）也并成一行：侧栏里它只有一项
    const tree = await sessionTree($)
    if (isStale()) return
    const bySid = new Map<string, Draft>()
    for (const d of [...drafts.values()]) {
      if (!drafts.has(d.dg.id)) continue
      const hit = d.ids.map(id => tree.byCli.get(id)).find(h => h !== undefined)
      if (!hit) continue
      d.row.sid = hit.sid
      d.row.up = hit.up
      d.row.isArchived = hit.isArchived
      // 文件夹按侧栏会话自己的工作目录，不跟着最近一条回复走（在子文件夹里干活时会变）
      if (hit.cwd) d.row.folder = folderOf(hit.cwd)
      const other = bySid.get(hit.sid)
      if (!other) {
        bySid.set(hit.sid, d)
        continue
      }
      const into = d.row.isSelf ? d : other
      const from = into === d ? other : d
      mergeInto(into, from)
      into.row.sides += from.row.sides
      into.row.forks += from.row.forks
      into.row.startAt = Math.min(into.row.startAt, from.row.startAt)
      bySid.set(hit.sid, into)
    }

    const rows: Row[] = []
    for (const d of drafts.values()) {
      let parts: Share[] = [...d.shares].map(([label, v]) => ({ label, usd: v })).sort((a, b) => b.usd - a.usd)
      if (parts.length > 4) {
        const rest = parts.slice(4).reduce((n, s) => n + s.usd, 0)
        parts = [...parts.slice(0, 4), { label: '其他', usd: rest }]
      }
      if (d.bg >= 0.005) parts.push({ label: BG, usd: d.bg })
      d.row.parts = parts
      // 单列出来的旁支：标题是当时问的那句话，前面标明它是旁支
      if (d.dg.isSide) d.row.title = `旁支：${d.row.title.replace(/^btw:\s*/i, '')}`
      rows.push(d.row)
    }
    // 侧栏里有、却一条记录都读不到的下属（还没回复过，或者太久以前的）：补一行空的，主管列出来时它也要跟着列
    for (const m of tree.sessions) {
      if (!m.up || m.isArchived || bySid.has(m.sid)) continue
      rows.push({
        id: m.sid,
        title: m.title || m.sid.slice(6, 14),
        folder: folderOf(m.cwd),
        lastAt: m.lastAt,
        isSelf: false,
        isGone: false,
        input: 0,
        cacheRead: 0,
        output: 0,
        usd: zero(),
        parts: [],
        sides: 0,
        forks: 0,
        startAt: m.lastAt,
        sid: m.sid,
        up: m.up,
        isArchived: false,
      })
    }
    rows.sort((a, b) => b.lastAt - a.lastAt)
    const kept = rows.slice(0, ROWS_MAX)
    // 当前对话再旧也要留在列表里；侧栏里没归档的下属也留着（主管列出来时要跟着列）
    const mine = rows.find(r => r.isSelf)
    if (mine && !kept.includes(mine)) kept.push(mine)
    for (const r of rows.slice(ROWS_MAX)) if (r.up && !r.isArchived && r !== mine) kept.push(r)
    await update($, rowsA, () => kept)
    await update($, summaryA, () => sum)
    scannedDay = today
    scannedLive = isNum(liveUsd) ? liveUsd : -1
  } catch (err) {
    // 被顶替掉的旧一轮出的错不作数：新一轮自己会报
    if (isStale()) return
    // 只在对话里提一次，之后的记到调试日志；面板上会一直显示出错了
    $.ui.log(`usage-bar: 扫描对话记录失败: ${String(err)}`, hasScanWarned ? { to: 'debug' } : undefined)
    hasScanWarned = true
    try {
      await update($, summaryA, s => ({ ...s, failed: true }))
    } catch {
      // 连状态都写不了就算了
    }
  } finally {
    // 被顶替掉的旧一轮不碰这些：锁在新一轮手里
    if (!isStale()) {
      isScanning = false
      if (isRescanWanted) void scan($)
      else if (isBacklogLeft) rerun = $.clock.after(2_000, () => void scan($))
    }
  }
}

// 面板开关是全局的（存在 $.store 里）：每个对话定时对一下，开着的就都开着
async function syncPane($: EngineInterface) {
  try {
    // 用户点了 ✕ 但那次没写进存档：先补写，写不成就先别把面板开回来
    if (isOffPending) {
      await $.store.set('pane', 'off')
      isOffPending = false
    }
    if ((await $.session.surfaces()).length === 0) return
    const want = await $.store.get('pane')
    const mode = want === 'full' || want === 'mini' ? want : 'off'
    const isOpen = (await $.ui.panes()).some(pane => pane.id === PANE)
    if (mode === 'off') {
      paneMode = 'off'
      if (isOpen) await $.ui.close({ id: PANE })
      return
    }
    if (isOpen && (paneMode === mode || paneMode === '')) {
      paneMode = mode
      return
    }
    if (isOpen) await $.ui.close({ id: PANE })
    paneMode = mode
    const opened = await $.ui.open(
      mode === 'mini' ? { id: PANE, title: '对话用量', placement: 'widget' } : { id: PANE, title: '对话用量' },
    )
    // 界面太窄等原因没给安置：面板挂着等，记一笔到调试日志方便排查
    if (!opened.isPlaced && !hasOpenWarned) {
      hasOpenWarned = true
      $.ui.log(`usage-bar: 面板没有被安置: ${opened.reason}`, { to: 'debug' })
    }
  } catch {
    // 界面没接上或开关被拒绝：下一次定时再试
  }
}

// 存档里的范围、排序、分组：只留认得的值
type Prefs = Pick<View, 'range' | 'sort' | 'isGrouped'>
const prefsOf = (p: unknown): Partial<Prefs> => {
  if (!p || typeof p !== 'object') return {}
  const { range, sort, isGrouped } = p as Record<string, unknown>
  const found = RANGES.find(r => r[0] === range)
  return {
    ...(found ? { range: found[0] } : {}),
    ...(sort === 'cost' || sort === 'recent' ? { sort } : {}),
    ...(typeof isGrouped === 'boolean' ? { isGrouped } : {}),
  }
}

// 范围、排序、分组也是全局的：在一个对话里改了，其他对话几秒内跟上。
// 展开了哪个对话、翻到第几页仍然各管各的。
async function syncPrefs($: EngineInterface) {
  try {
    const p = await $.store.get('prefs')
    if (!p || typeof p !== 'object') return
    // 和上次应用的一样就什么都不做，免得每 5 秒白写一次状态
    const json = JSON.stringify(p)
    if (json === appliedPrefs) return
    const want = prefsOf(p)
    await update($, viewA, v => {
      const next = { range: want.range ?? v.range, sort: want.sort ?? v.sort, isGrouped: want.isGrouped ?? v.isGrouped }
      if (next.range === v.range && next.sort === v.sort && next.isGrouped === v.isGrouped) return v
      return { ...v, ...next, folder: null, limit: PAGE }
    })
    appliedPrefs = json
  } catch {
    // 读不到就下一次再试
  }
}

// 限额是整个账号的，但引擎给每个对话的只是它自己上一次请求时的读数：
// 闲着的对话会一直拿着旧数字。所以大家把读数汇到 $.store 里，每个对话都显示汇总后最新的那一份。
const cleanLimits = (list: unknown): Limit[] =>
  (Array.isArray(list) ? list : [])
    .filter(l => l && typeof l.kind === 'string' && isNum(l.percentUsed))
    .slice(0, 8)
    .map(l => ({
      kind: clean(String(l.kind).slice(0, 40)),
      percentUsed: l.percentUsed,
      ...(typeof l.resetsAt === 'string' && !Number.isNaN(Date.parse(l.resetsAt)) ? { resetsAt: l.resetsAt } : {}),
    }))

// 两份读数哪份更新？不看谁后写的（闲着的对话重载后也会把旧读数再报一遍），看读数本身：
// 同一个窗口里用量只增不减，百分比高的更新；重置时间更晚的是新一轮窗口，以它为准。
// 这只对带着重置时间的读数成立。没带重置时间的分不出新旧，不参与汇总、也不进存档（见 shareLimits）。
const limitRank = (kind: string) => (kind.startsWith('five_hour') ? 0 : kind.startsWith('seven_day') ? 1 : 2)
const byLimitOrder = (x: Limit, y: Limit) =>
  limitRank(x.kind) - limitRank(y.kind) || (x.kind < y.kind ? -1 : x.kind > y.kind ? 1 : 0)
const resetsOf = (l: Limit) => (l.resetsAt ? Date.parse(l.resetsAt) : NaN)
// 本周期从哪一刻开始：还在走的每周窗口的重置时刻往前推 7 天；没有这样的读数就是 0
const cycleStartOf = (limits: Limit[], now: number) => {
  const l = limits.find(x => x.kind === 'seven_day' && resetsOf(x) > now)
  return l ? resetsOf(l) - 7 * DAY : 0
}
const mergeLimits = (a: Limit[], b: Limit[], now: number): Limit[] => {
  const out = new Map<string, Limit>()
  for (const l of [...a, ...b]) {
    const resets = resetsOf(l)
    // 没带重置时间的不要；过期一周以上的窗口也不再留着（比如套餐换了、这种窗口不再有）
    if (!(resets >= now - 7 * DAY)) continue
    const cur = out.get(l.kind)
    if (!cur) {
      out.set(l.kind, l)
      continue
    }
    const curResets = resetsOf(cur)
    // 重置时间相差不到 5 分钟算同一个窗口
    const isSameWindow = Math.abs(resets - curResets) < 300_000
    if (isSameWindow ? l.percentUsed > cur.percentUsed : resets > curResets) out.set(l.kind, l)
  }
  return [...out.values()].sort(byLimitOrder)
}

// 把这个对话手里的读数和存档里的汇总一下：汇总结果比存档新就写回去，然后显示汇总结果
async function shareLimits($: EngineInterface) {
  try {
    const now = await $.clock.now()
    const stored = await $.store.get('limits')
    const shared = cleanLimits(stored && typeof stored === 'object' ? (stored as { list?: unknown }).list : [])
    const mine = [...ownLimits, ...planLimits]
    const merged = mergeLimits(shared, mine, now)
    if (merged.length > 0 && JSON.stringify(merged) !== JSON.stringify(shared)) {
      await $.store.set('limits', { at: now, list: merged })
    }
    try {
      await recordHistory($, merged, now)
    } catch {
      // 走势记不上不影响限额显示，下一次再记
    }
    // 没带重置时间的读数只在这个对话里顶一下：某种窗口没有还在走的带时间读数时，显示自己手里最近的那份。
    // 它会跟着来源随时更新（能降下去），不会像汇总那样只升不降地卡住
    const shown = [...merged]
    for (const l of mine) {
      if (l.resetsAt) continue
      const at = shown.findIndex(x => x.kind === l.kind)
      if (at < 0) shown.push(l)
      else if (!(resetsOf(shown[at]!) > now)) shown[at] = l
    }
    shown.sort(byLimitOrder)
    const json = JSON.stringify(shown)
    // 什么都没有时保留现有显示；和已显示的一样时不白写状态
    if (shown.length === 0 || json === shownLimits) return
    shownLimits = json
    await update($, limitsA, () => shown)
  } catch {
    // 读写不了就下一次再试
  }
}

// 引擎只把“全部模型”的窗口报给 mod，按模型的每周窗口（比如你最常用的那个模型）它不给。
// app 用量页的数据来自 Anthropic 自己的一个接口，这里用引擎代持的登录凭证去问同一个接口：
// 凭证本身 mod 看不到，引擎只肯把它发给 Anthropic 自家的域名。
// 所有对话合起来最多每 3 分钟问一次，结果汇进共享的限额读数。
const PLAN_URL = 'https://api.anthropic.com/api/oauth/usage'
const PLAN_EVERY_MS = 3 * 60 * 1000
async function fetchPlan($: EngineInterface) {
  try {
    const now = await $.clock.now()
    if (now - planTriedAt < PLAN_EVERY_MS) return
    const last = await $.store.get('planAt')
    if (isNum(last) && last <= now && now - last < PLAN_EVERY_MS) {
      planTriedAt = last
      return
    }
    planTriedAt = now
    // 先占位，别的对话这 3 分钟里就不会再去问
    await $.store.set('planAt', now)
    const auth = await $.session.authorize()
    if (!auth?.handle) {
      await notePlanFetch($, null, '没有登录凭证')
      return
    }
    let res: Awaited<ReturnType<typeof $.http.fetch>>
    try {
      res = await $.http.fetch(PLAN_URL, { auth: auth.handle, headers: { 'anthropic-beta': 'oauth-2025-04-20' } })
    } catch {
      await notePlanFetch($, null, '问不到用量接口（断网或超时）')
      return
    }
    if (!res.ok) {
      await notePlanFetch($, null, `用量接口回了 ${res.status}`)
      return
    }
    let body: unknown = null
    try {
      body = JSON.parse(res.text)
    } catch {
      body = null
    }
    if (!body || typeof body !== 'object') {
      await notePlanFetch($, null, '用量接口回的内容读不懂')
      return
    }
    const list: unknown[] = []
    for (const kind of Object.keys(body)) {
      const w = (body as Record<string, any>)[kind]
      if (!kind.startsWith('five_hour') && !kind.startsWith('seven_day')) continue
      if (!w || typeof w !== 'object' || !isNum(w.utilization)) continue
      list.push({ kind, percentUsed: Math.round(w.utilization * 10) / 10, resetsAt: w.resets_at })
    }
    // 按模型（或按用途）的窗口在 limits 列表里：
    // { kind: 'weekly_scoped', group: 'weekly', percent, resets_at, scope: { model: { display_name } } }
    const items = (body as { limits?: unknown }).limits
    for (const it of Array.isArray(items) ? items : []) {
      if (!it || typeof it !== 'object' || !isNum(it.percent)) continue
      const base = it.group === 'weekly' ? 'seven_day' : it.group === 'session' || it.group === 'five_hour' ? 'five_hour' : ''
      if (!base) continue
      const scope = it.scope && typeof it.scope === 'object' ? it.scope : null
      const name = typeof scope?.model?.display_name === 'string' ? scope.model.display_name : typeof scope?.surface === 'string' ? scope.surface : ''
      // 没有范围的那个就是“全部模型”的窗口；有范围的在种类后面带上名字
      list.push({ kind: name ? `${base}_${name}` : base, percentUsed: it.percent, resetsAt: it.resets_at })
    }
    // 之前排查用的临时记录，清掉
    if (!hasCleanedDebug) {
      hasCleanedDebug = true
      await $.store.delete('planDebug')
      await $.store.delete('planShape')
    }
    planLimits = cleanLimits(list)
    if (planLimits.length > 0) await shareLimits($)
    await notePlanFetch($, now, null)
  } catch {
    // 问不到就用引擎报的那一个窗口，下次再试
  }
}

// 用量接口问得怎么样：问到了记时间、清掉原因；没问到只记原因，时间留着上一次问到的。
// 存在全局存档里，几个对话谁问的都算；面板每分钟读一次（见 claudeFetchOf）
async function notePlanFetch($: EngineInterface, okAt: number | null, error: string | null) {
  try {
    if (okAt !== null) await $.store.set('planOkAt', okAt)
    await $.store.set('planError', error)
  } catch {
    // 存不了就下次再记
  }
}
async function claudeFetchOf($: EngineInterface) {
  const okAt = await $.store.get('planOkAt')
  const error = await $.store.get('planError')
  return { okAt: isNum(okAt) ? okAt : 0, error: typeof error === 'string' && error ? error : null }
}

// Fable、本周圆环靠用量接口：读数超过 15 分钟没更新，写一行「Claude 限额读数 N 分钟前：原因」，黄色；
// 问到了自动消失（总管理 12-19 定，和外部工具那行同一种写法）。从没问到过的（比如没有登录凭证）不提
const CLAUDE_STALE = 15 * 60_000
const claudeNote = (fetch: { okAt: number; error: string | null }, now: number) =>
  fetch.okAt > 0 && now - fetch.okAt > CLAUDE_STALE
    ? [{ key: 'claude-note', text: `Claude 限额读数 ${fmtAgo(now - fetch.okAt)}：${fetch.error ?? '还没问到新的'}`, isWarn: true }]
    : []

// 引擎报来一份读数：和上次报的不一样才需要重新汇总
async function noteLimits($: EngineInterface, list: unknown) {
  const mine = cleanLimits(list)
  const json = JSON.stringify(mine)
  if (json === ownLimitsSeen) return
  ownLimitsSeen = json
  ownLimits = mine
  await shareLimits($)
}

// 只保留面板要用的读数，错误详情不进状态
// est：usage-bar-estimates.json 的内容；没有这个文件时只有带 lagging 的 OpenAI 算估算
const externalItems = (data: any, est: any = null): ExternalItem[] => {
  const isEst = (key: string, fallback = false) => (typeof est?.[key] === 'boolean' ? (est[key] as boolean) : fallback)
  const items: ExternalItem[] = []
  const numberOf = (v: unknown) => isNum(v) ? v : null
  const timeOf = (v: unknown) => typeof v === 'string' ? numberOf(Date.parse(v)) : null
  // 只写了日期的到期日（2026-12-31）算到那天本地时间结束，不按零点少算一天
  // 起点（periodStart）取那天 0 点：offset 传 0；到期日传 1（次日 0 点）
  const dateOnly = (v: unknown, offset = 1) => {
    const m = typeof v === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + offset).getTime() : null
  }
  // 读失败的原因：写文件的程序给的大白话，太长的截断
  const errorOf = (value: any) => {
    const text = typeof value?.error === 'string' ? value.error.trim() : ''
    return text ? (text.length > 40 ? text.slice(0, 39) + '…' : text) : null
  }
  // 读失败、又没有上一次的数可显示：整格写「读不到」；有旧数的照常显示，原因放进 error
  const failed = (name: string, value: any, hasNumbers: boolean) => {
    if (typeof value?.error !== 'string' || hasNumbers) return false
    items.push({ kind: 'error', name, readAt: timeOf(value.readAt), estimate: false, error: errorOf(value) })
    return true
  }

  // 排列顺序（12-17 用户：OpenAI 跟 Cursor 调位置；AG 两组调过又调回来，Gemini 在前）：OpenAI、AG Gemini、AG 第三方、Cursor
  const o = data?.openai
  if (!failed('OpenAI', o, isNum(o?.spentUsd)) && isNum(o?.spentUsd)) {
    items.push({
      kind: 'openai', name: 'OpenAI', readAt: timeOf(o.readAt), estimate: isEst('openai', o.lagging === true), error: errorOf(o), spent: o.spentUsd,
      grant: isNum(o.grantUsd) && o.grantUsd > 0 ? o.grantUsd : null,
      start: dateOnly(o.periodStart, 0) ?? timeOf(o.periodStart),
      expires: dateOnly(o.grantExpires) ?? timeOf(o.grantExpires), lagging: o.lagging === true,
    })
  }

  const a = data?.antigravity
  if (!failed('Antigravity', a, Array.isArray(a?.buckets)) && Array.isArray(a?.buckets)) {
    // 两种窗口在文件里不一定挨着，也不一定谁在前
    const groups = new Map<string, { used?: number; reset?: number | null; short?: number }>()
    for (const b of a.buckets) {
      const match = typeof b?.id === 'string' && /^([^-]+)-(weekly|5h)$/.exec(b.id)
      if (!match || !isNum(b.remainingFraction) || b.remainingFraction < 0 || b.remainingFraction > 1) continue
      const group = match[1]!
      const entry = groups.get(group) ?? {}
      const used = (1 - b.remainingFraction) * 100
      if (match[2] === 'weekly') {
        entry.used = used
        entry.reset = timeOf(b.resetAt)
      } else entry.short = used
      groups.set(group, entry)
    }
    const names = [...groups.keys()].sort((x, y) => Number(y === 'gemini') - Number(x === 'gemini'))
    for (const group of names) {
      const entry = groups.get(group)!
      if (entry.used === undefined) continue
      const label = group === 'gemini' ? 'Gemini' : group === '3p' ? '第三方' : group
      items.push({
        kind: 'antigravity', name: `Antigravity ${label}`, readAt: timeOf(a.readAt), estimate: isEst('antigravity'), error: errorOf(a),
        used: entry.used, reset: entry.reset ?? null, short: entry.short ?? null,
      })
    }
  }

  const c = data?.cursor
  if (!failed('Cursor', c, isNum(c?.usedPercent)) && isNum(c?.usedPercent)) {
    items.push({
      kind: 'cursor', name: 'Cursor', readAt: timeOf(c.readAt), estimate: isEst('cursor'), error: errorOf(c), used: c.usedPercent, reset: timeOf(c.resetsAt),
      cents: numberOf(c.payAsYouGo?.usedCents), limit: numberOf(c.payAsYouGo?.limitCents),
      // 按量计费已关（mode 为 disabled）：不能把 $0.00 写成看着像开着没花钱
      payOff: c.payAsYouGo?.mode === 'disabled',
    })
  }
  return items
}

// 读数文件里整份取不到的原因（fetchError）
const fetchErrorOf = (data: any) => {
  const text = typeof data?.fetchError === 'string' ? data.fetchError.trim() : ''
  return text ? (text.length > 60 ? text.slice(0, 59) + '…' : text) : null
}

// 面板开着时把外部读数取回来：命令写在 ~/.claude/usage-bar-external-refresh.json 的 argv 里（没有这个文件就不取）。
// 不另挂定时器：借每分钟读一次文件的这一轮看要不要取——这个进程里头一次、文件里的 fetchedAt 超过 1 小时、
// 或者某个窗口的重置时间已经过了（台式那边重置后会马上补读）。同一个进程 10 分钟内最多取一次；
// 几个对话同时开着时，谁先取到，别的看到 fetchedAt 是新的就不取了。在后台跑，不卡界面。
let exportTriedAt = 0
let isExporting = false
async function maybeExport($: EngineInterface, home: string, data: any, now: number) {
  if (isExporting || paneMode === '' || paneMode === 'off') return
  if (exportTriedAt > 0 && now - exportTriedAt < 10 * 60_000) return
  const fetched = typeof data?.fetchedAt === 'string' ? Date.parse(data.fetchedAt) : NaN
  const resets = [data?.cursor?.resetsAt, ...(Array.isArray(data?.antigravity?.buckets) ? data.antigravity.buckets.map((b: any) => b?.resetAt) : [])]
    .map(v => (typeof v === 'string' ? Date.parse(v) : NaN))
  const isResetPassed = resets.some(t => t <= now)
  const age = isNum(fetched) ? now - fetched : Infinity
  // 文件 10 分钟内刚取过（可能是别的对话取的）就不取
  if (age <= 10 * 60_000 || !(isResetPassed || age > 60 * 60_000 || exportTriedAt === 0)) return
  let argv: string[] | null = null
  try {
    const cmd = JSON.parse(await $.fs.read(home + '/usage-bar-external-refresh.json'))
    if (Array.isArray(cmd?.argv) && cmd.argv.length > 0 && cmd.argv.every((a: unknown) => typeof a === 'string')) argv = cmd.argv
  } catch {
    argv = null
  }
  if (!argv) return
  exportTriedAt = now
  isExporting = true
  void (async () => {
    try {
      await $.process.run(argv, { timeoutMs: 60_000 })
    } catch {
      // 取不到：脚本自己会在文件里写 fetchError；脚本起不来就等下一轮
    } finally {
      isExporting = false
    }
    try {
      await refreshExternal($)
    } catch {
      // 下一轮再读
    }
  })()
}

async function refreshExternal($: EngineInterface) {
  let items: ExternalItem[] = []
  let est: any = null
  let fetchError: string | null = null
  try {
    // 首轮刷新早于扫描，切换对话也可能换目录
    const root = locateTranscript(String((await $.session.info()).transcriptPath ?? ''))?.[2]
    if (root && root.includes('/')) {
      const home = root.slice(0, root.lastIndexOf('/'))
      // 哪些数算估算：Token 管理按校准结果写的小文件，没有就按默认
      try {
        est = JSON.parse(await $.fs.read(home + '/usage-bar-estimates.json'))
      } catch {
        est = null
      }
      let data: any = null
      try {
        data = JSON.parse(await $.fs.read(home + '/usage-bar-external.json'))
      } catch {
        data = null
      }
      await maybeExport($, home, data, await $.clock.now())
      if (data === null) throw new Error('no external file')
      items = externalItems(data, est)
      fetchError = fetchErrorOf(data)
    }
  } catch {
    // 文件可能刚好在重写，先撤掉旧读数
  }
  if (JSON.stringify(items) !== JSON.stringify(await read($, externalA))) await update($, externalA, () => items)
  if ((await read($, externalFetchA)) !== fetchError) await update($, externalFetchA, () => fetchError)
  const claudeEst = est?.['claude-limits'] === true
  if ((await read($, claudeEstA)) !== claudeEst) await update($, claudeEstA, () => claudeEst)
}

// ───────── 画图用的小零件 ─────────
// 细线进度条：前 filled 格着色，其余变暗
// 按模型（或按用途）的窗口（seven_day_Fable 之类）不放进输入框那一行，在面板的「本周期进度」里看
const isScoped = (kind: string) => kind.startsWith('seven_day_') || kind.startsWith('five_hour_')
const WEEK = 7 * DAY

/**
 * 一个每周窗口走到哪了：已用多少、时间过了多少、按现在的速度到重置时会到多少。
 * 窗口开头那一天数据太少，不做预测（projected 为 null）
 */
const paceOf = (l: Limit, now: number) => {
  const resets = l.resetsAt ? Date.parse(l.resetsAt) : NaN
  // 没报重置时间（窗口还没开始走）：只有已用多少，没有时间进度
  if (!l.resetsAt) return { used: Math.max(0, l.percentUsed), elapsed: -1, projected: null as number | null, fullAt: 0 }
  if (!(resets > now)) return null
  return windowPace(l.percentUsed, resets - WEEK, resets, now)
}

const windowPace = (percent: number, start: number, resets: number, now: number) => {
  const elapsed = Math.min(1, Math.max(0, (now - start) / (resets - start)))
  const used = Math.max(0, percent)
  if (elapsed < 1 / 7 || used <= 0) return { used, elapsed, projected: null as number | null, fullAt: 0 }
  const projected = used / elapsed
  // 按这个速度什么时候用满
  const fullAt = projected >= 100 ? start + ((now - start) * 100) / used : 0
  return { used, elapsed, projected, fullAt }
}
// 已用比时间进度快多少算“偏快”：快出 10 个百分点以上变黄；预测会用满变红
const paceColor = (used: number, elapsed: number, projected: number | null) =>
  projected !== null && projected >= 100 ? 'error' : used > elapsed * 100 + 10 ? 'warning' : 'success'

// 带时间刻度的进度条：已用的部分着色，时间走到的那一格画一道竖线
const paceMeter = (Text: any, used: number, elapsed: number, color: string, cells: number) => {
  const filled = Math.max(used >= 1 ? 1 : 0, Math.min(cells, Math.round((used / 100) * cells)))
  const mark = Math.min(cells - 1, Math.max(0, Math.round(elapsed * cells) - 1))
  const parts: any[] = []
  for (let i = 0; i < cells; i++) {
    if (elapsed >= 0 && i === mark) parts.push(<Text key={`m${i}`} color="claude">┃</Text>)
    else parts.push(<Text key={`c${i}`} color={i < filled ? color : undefined} dimColor={i >= filled}>━</Text>)
  }
  return <Text mono>{parts}</Text>
}

// ───────── 用量走势：每个每周窗口的实测百分比，变了才记一个点 ─────────
// 存档里每个窗口每一轮一条：r 是这一轮的重置时间，seen 是最后一次看到这一轮读数的时间，
// p 是 [离这一轮开始的分钟数, 百分比] 依次排开。百分比取整，只升不降，所以一轮最多一百来个点。
const HIST_KEEP = 400 * DAY // 记录保留多久
const HIST_SEEN_MS = 30 * 60 * 1000 // 百分比没变时，多久更新一次“最后看到”
const isWeekly = (kind: string) => kind === 'seven_day' || kind.startsWith('seven_day_')
const cleanHistory = (raw: unknown): HistCycle[] =>
  (Array.isArray(raw) ? raw : [])
    .filter(
      (c): c is HistCycle =>
        !!c &&
        typeof c.kind === 'string' &&
        isWeekly(c.kind) &&
        isNum(c.r) &&
        isNum(c.seen) &&
        Array.isArray(c.p) &&
        c.p.length >= 2 &&
        c.p.length % 2 === 0 &&
        c.p.every(isNum),
    )
    .map(c => ({ kind: clean(c.kind.slice(0, 40)), r: c.r, seen: c.seen, p: c.p.slice(-600) }))
    .slice(-300)

async function recordHistory($: EngineInterface, merged: Limit[], now: number) {
  // 只记还在走的窗口
  const live = merged.filter(l => isWeekly(l.kind) && resetsOf(l) > now && resetsOf(l) - WEEK <= now)
  const sig = live.map(l => `${l.kind}|${resetsOf(l)}|${Math.round(l.percentUsed)}`).join(';')
  if (histLoaded && sig === histSig && now - histSeenAt < HIST_SEEN_MS) return
  const list = cleanHistory(await $.store.get('history'))
  let isChanged = false
  for (const l of live) {
    const r = resetsOf(l)
    const pct = Math.max(0, Math.round(l.percentUsed))
    const off = Math.max(0, Math.round((now - (r - WEEK)) / 60000))
    const c = list.find(x => x.kind === l.kind && Math.abs(x.r - r) < 300_000)
    if (!c) {
      list.push({ kind: l.kind, r, seen: now, p: [off, pct] })
      isChanged = true
    } else if (c.p[c.p.length - 1] !== pct) {
      c.p.push(Math.max(off, c.p[c.p.length - 2] ?? 0), pct)
      c.seen = Math.max(c.seen, now)
      isChanged = true
    } else if (now - c.seen >= HIST_SEEN_MS) {
      c.seen = now
      isChanged = true
    }
  }
  const kept = list.filter(c => c.r > now - HIST_KEEP)
  if (isChanged || kept.length !== list.length) await $.store.set('history', kept)
  histLoaded = true
  histSig = sig
  histSeenAt = now
  const json = JSON.stringify(kept)
  if (json === shownHistory) return
  shownHistory = json
  await update($, historyA, () => kept)
}

// 一轮里的点换成 [时间, 百分比]；最后补一个点把线拉到“现在”（还在走的一轮）或最后看到的时候
const cyclePoints = (c: HistCycle, now: number) => {
  const start = c.r - WEEK
  const pts: [number, number][] = []
  for (let i = 0; i + 1 < c.p.length; i += 2) pts.push([start + c.p[i]! * 60000, c.p[i + 1]!])
  const last = pts[pts.length - 1]
  const end = c.r > now ? now : Math.min(c.r, c.seen)
  if (last && end > last[0]) pts.push([end, last[1]])
  return pts
}

// 「本周（全部模型）」是中性的浅灰；按模型的窗口和份额条同一套模型颜色
const trendColor = (kind: string, i: number) => (kind === 'seven_day' ? '#D0D0D0' : familyColor(kind.slice(10), 'high', i))
const trendName = (kind: string) => (kind === 'seven_day' ? '本周' : limitLabel(kind).replace(/^本周·/, ''))
const WEEKDAYS = '日一二三四五六'
const hm = (t: number) => {
  const d = new Date(t)
  return `${d.getMonth() + 1}/${d.getDate()} 周${WEEKDAYS[d.getDay()]} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const f1 = (n: number) => String(Math.round(n * 10) / 10)

type TrendSeries = { kind: string; color: string; parts: [number, number][][] }
type TrendSpec = {
  t0: number
  t1: number
  now: number
  series: TrendSeries[]
  ticks: { t: number; label: string; isLabelCentered: boolean }[]
  /** 周期视图：从这一轮开头 0% 到结尾 100% 的均匀线 */
  isPaceLine: boolean
  /** 还在走的一轮：从现在到重置按当前速度的预测 */
  projection: { from: [number, number]; to: [number, number] } | null
  /** 月视图：重置的时刻，和那一轮最后的百分比 */
  resets: { t: number; peak: number | null }[]
}

// 画成 SVG：坐标、网格、各窗口的折线、悬停时看每个点的时间和百分比
const trendSvg = (s: TrendSpec) => {
  const W = 320
  const H = 196
  const L = 44
  const R = W - 8
  const T = 32
  const B = H - 28
  const top = Math.max(100, ...s.series.flatMap(x => x.parts.flat().map(p => Math.ceil(p[1] / 10) * 10)))
  const x = (t: number) => L + ((t - s.t0) / (s.t1 - s.t0)) * (R - L)
  const y = (p: number) => B - (p / top) * (B - T)
  const out: string[] = []
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W * 3}" height="${H * 3}" font-family="system-ui, sans-serif" font-size="14">`,
    `<defs><clipPath id="plot"><rect x="${L}" y="${T - 2}" width="${R - L}" height="${B - T + 4}"/></clipPath></defs>`,
  )
  // 横线和刻度：0、50%、100%（超过 100 时到最高那条）
  for (const p of [0, 50, 100, top].filter((v, i, a) => a.indexOf(v) === i && v <= top)) {
    out.push(`<line x1="${L}" y1="${f1(y(p))}" x2="${R}" y2="${f1(y(p))}" stroke="#888" stroke-opacity="${p === 0 ? 0.5 : 0.22}" stroke-width="0.6"/>`)
    out.push(`<text x="${L - 4}" y="${f1(y(p) + 4)}" text-anchor="end" fill="#888">${p === 0 ? '0' : `${p}%`}</text>`)
  }
  for (const k of s.ticks) {
    out.push(`<line x1="${f1(x(k.t))}" y1="${T}" x2="${f1(x(k.t))}" y2="${B}" stroke="#888" stroke-opacity="0.12" stroke-width="0.6"/>`)
    const at = k.isLabelCentered ? x(k.t + DAY / 2) : x(k.t)
    if (at <= R + 1) out.push(`<text x="${f1(at)}" y="${H - 8}" text-anchor="middle" fill="#888">${esc(k.label)}</text>`)
  }
  out.push(`<g clip-path="url(#plot)">`)
  if (s.isPaceLine) {
    out.push(`<line x1="${L}" y1="${f1(y(0))}" x2="${R}" y2="${f1(y(100))}" stroke="#888" stroke-opacity="0.6" stroke-width="1" stroke-dasharray="3 3"/>`)
  }
  for (const r of s.resets) {
    out.push(`<line x1="${f1(x(r.t))}" y1="${T}" x2="${f1(x(r.t))}" y2="${B}" stroke="#999" stroke-opacity="0.6" stroke-width="0.8" stroke-dasharray="2 2"/>`)
  }
  if (s.now > s.t0 && s.now < s.t1) {
    out.push(`<line x1="${f1(x(s.now))}" y1="${T}" x2="${f1(x(s.now))}" y2="${B}" stroke="#999" stroke-opacity="0.45" stroke-width="1.2"/>`)
  }
  for (const se of s.series) {
    for (const part of se.parts) {
      if (part.length === 0) continue
      const d = part.map(([t, p], i) => `${i === 0 ? 'M' : 'L'}${f1(x(t))} ${f1(y(p))}`).join(' ')
      if (part.length > 1) out.push(`<path d="${d}" fill="none" stroke="${se.color}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>`)
      else out.push(`<circle cx="${f1(x(part[0]![0]))}" cy="${f1(y(part[0]![1]))}" r="4" fill="${se.color}"/>`)
    }
  }
  if (s.projection) {
    const { from, to } = s.projection
    const main = s.series.find(se => se.kind === 'seven_day') ?? s.series[0]
    out.push(
      `<path d="M${f1(x(from[0]))} ${f1(y(from[1]))} L${f1(x(to[0]))} ${f1(y(to[1]))}" fill="none" stroke="${main?.color ?? '#888'}" stroke-width="2" stroke-dasharray="1 4" stroke-linecap="round"/>`,
    )
  }
  out.push(`</g>`)
  // 月视图：每一轮重置前最后的百分比
  for (const r of s.resets) {
    if (r.peak === null) continue
    out.push(`<text x="${f1(Math.min(R - 10, Math.max(L + 10, x(r.t))))}" y="${f1(Math.max(T + 8, y(r.peak) - 5))}" text-anchor="middle" fill="#999">${r.peak}%</text>`)
  }
  // 悬停：每个记下的点一个透明圆，带时间和百分比
  for (const se of s.series) {
    for (const part of se.parts) {
      for (const [t, p] of part) {
        if (t < s.t0 || t > s.t1) continue
        out.push(`<circle cx="${f1(x(t))}" cy="${f1(y(p))}" r="5" fill="transparent"><title>${esc(`${hm(t)} · ${trendName(se.kind)} ${p}%`)}</title></circle>`)
      }
    }
  }
  // 图例：各窗口在这一段里最后的百分比
  let lx = L
  for (const se of s.series) {
    const inside = se.parts.flat().filter(p => p[0] <= s.t1)
    const last = inside[inside.length - 1]
    const label = `${trendName(se.kind)}${last ? ` ${last[1]}%` : ''}`
    out.push(`<circle cx="${lx + 5}" cy="13" r="4.5" fill="${se.color}"/>`)
    out.push(`<text x="${lx + 14}" y="18" fill="#999">${esc(label)}</text>`)
    lx += 28 + [...label].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e7f ? 14 : 8), 0)
  }
  out.push(`</svg>`)
  return out.join('')
}

// 终端里没有矢量图：每个窗口一行方块字走势
const SPARKS = '▁▂▃▄▅▆▇█'
const sparkLine = (parts: [number, number][][], t0: number, t1: number, cells: number) => {
  const pts = parts.flat().sort((a, b) => a[0] - b[0])
  let out = ''
  for (let i = 0; i < cells; i++) {
    const end = t0 + ((i + 1) / cells) * (t1 - t0)
    const begin = t0 + (i / cells) * (t1 - t0)
    const inCell = pts.filter(p => p[0] <= end)
    const last = inCell[inCell.length - 1]
    // 这一格之前和之内都没有点，或者已经过了最后一个点：空着
    if (!last || pts[pts.length - 1]![0] < begin) {
      out += ' '
      continue
    }
    out += SPARKS[Math.min(SPARKS.length - 1, Math.max(0, Math.round((last[1] / 100) * (SPARKS.length - 1))))]
  }
  return out
}

// 选中的那一段（某一轮或某个月）要画什么
const trendSpecOf = (history: HistCycle[], mode: 'cycle' | 'month', back: number, now: number, limits: Limit[]) => {
  const kinds = [...new Set(history.map(c => c.kind))].sort((a, b) => byLimitOrder({ kind: a } as Limit, { kind: b } as Limit))
  const colorOf = (kind: string) => trendColor(kind, Math.max(0, kinds.filter(k => k !== 'seven_day').indexOf(kind)))
  if (mode === 'cycle') {
    // 以“本周”的轮次为准；没有就用记过的所有轮次
    const main = history.filter(c => c.kind === 'seven_day')
    const base = (main.length > 0 ? main : history).map(c => c.r).sort((a, b) => b - a)
    const rounds = base.filter((r, i) => i === 0 || Math.abs(base[i - 1]! - r) >= 300_000)
    if (rounds.length === 0) return null
    const at = Math.min(Math.max(0, back), rounds.length - 1)
    const r = rounds[at]!
    const t0 = r - WEEK
    const series: TrendSeries[] = []
    for (const kind of kinds) {
      const c = history.filter(x => x.kind === kind).find(x => Math.abs(x.r - r) < 3.5 * DAY)
      if (c) series.push({ kind, color: colorOf(kind), parts: [cyclePoints(c, now)] })
    }
    const ticks = Array.from({ length: 7 }, (_, k) => ({ t: t0 + k * DAY, label: WEEKDAYS[new Date(t0 + k * DAY + DAY / 2).getDay()]!, isLabelCentered: true }))
    let projection: TrendSpec['projection'] = null
    const live = limits.find(l => l.kind === 'seven_day' && Math.abs(resetsOf(l) - r) < 300_000)
    const pace = live && r > now ? paceOf(live, now) : null
    if (pace && pace.projected !== null) projection = { from: [now, pace.used], to: [r, pace.projected] }
    const fmt = (t: number) => `${new Date(t).getMonth() + 1}/${new Date(t).getDate()}`
    return {
      label: `${fmt(t0)}–${fmt(r)}`,
      hasOlder: at < rounds.length - 1,
      hasNewer: at > 0,
      spec: { t0, t1: r, now, series, ticks, isPaceLine: true, projection, resets: [] } as TrendSpec,
    }
  }
  // 月视图：这个月里每一轮各画一段，重置的地方画竖线、标出那一轮最后到了多少
  if (history.length === 0) return null
  const d = new Date(now)
  const t0 = new Date(d.getFullYear(), d.getMonth() - back, 1).getTime()
  const t1 = new Date(d.getFullYear(), d.getMonth() - back + 1, 1).getTime()
  const oldest = Math.min(...history.map(c => c.r - WEEK))
  const series: TrendSeries[] = []
  for (const kind of kinds) {
    const parts = history
      .filter(c => c.kind === kind && c.r > t0 && c.r - WEEK < t1)
      .sort((a, b) => a.r - b.r)
      .map(c => cyclePoints(c, now))
    if (parts.length > 0) series.push({ kind, color: colorOf(kind), parts })
  }
  const mainCycles = history.filter(c => c.kind === (kinds.includes('seven_day') ? 'seven_day' : kinds[0])).sort((a, b) => a.r - b.r)
  const resets = mainCycles
    .filter(c => c.r > t0 && c.r < t1 && c.r <= now)
    .map(c => ({ t: c.r, peak: c.p[c.p.length - 1] ?? null }))
  const days = Math.round((t1 - t0) / DAY)
  const ticks = [1, 8, 15, 22, 29]
    .filter(n => n <= days)
    .map(n => ({ t: new Date(d.getFullYear(), d.getMonth() - back, n).getTime(), label: String(n), isLabelCentered: false }))
  const md = new Date(t0)
  return {
    label: `${md.getFullYear()}年${md.getMonth() + 1}月`,
    hasOlder: oldest < t0,
    hasNewer: back > 0,
    spec: { t0, t1, now, series, ticks, isPaceLine: false, projection: null, resets } as TrendSpec,
  }
}

// ───────── 桌面端的细条：矢量画、圆角，宽度跟着面板走 ─────────
// 图本身宽 1000，面板比它窄时按比例缩到面板宽，高度跟着缩：面板 350 像素宽时条高大约 6 像素
const TONES: Record<string, string> = { success: '#57AB5A', warning: '#E0A030', error: '#E5534B' }
const BAR_W = 1000
const barSvg = (body: string, h: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${BAR_W} ${h}" width="${BAR_W}" height="${h}">${body}</svg>`

// 板块之间的灰线：高 4、缩到面板宽时大约 1.5 像素
const ruleSvg = () => barSvg(`<rect x="0" y="0" width="${BAR_W}" height="4" fill="#808080"/>`, 4)

// 本周期进度：底槽、已用的部分、时间走到哪的一道竖线
const paceSvg = (used: number, elapsed: number, tone: string) => {
  const H = 32
  const fill = Math.max(used > 0 ? 24 : 0, Math.min(BAR_W, (used / 100) * BAR_W))
  const mark = Math.min(BAR_W - 4, Math.max(4, elapsed * BAR_W))
  return barSvg(
    `<rect x="0" y="10" width="${BAR_W}" height="12" rx="6" fill="#888" fill-opacity="0.22"/>` +
      (fill > 0 ? `<rect x="0" y="10" width="${f1(fill)}" height="12" rx="6" fill="${TONES[tone] ?? tone}"/>` : '') +
      (elapsed < 0 ? '' : `<rect x="${f1(mark - 4)}" y="1" width="8" height="30" rx="4" fill="#BBB"/>`),
    H,
  )
}

// 上月没有同一天时取月末，避免 3 月 31 日倒推后还在 3 月
const previousMonth = (reset: number) => {
  const d = new Date(reset)
  const day = d.getUTCDate()
  d.setUTCDate(0)
  d.setUTCDate(Math.min(day, d.getUTCDate()))
  return d.getTime()
}

// 圆环：底圈、还剩的一段弧（从正上方往左、逆时针）、时间还剩多少的一道短刻度，百分比写在圈里。
// 用掉的从右边开始扣（用户 12-17：「我觉得应该从右边开始扣」）：弧和刻度照顺时针算好，整组左右翻过来
// 弧比刻度短，就是额度比时间先用完（用户 12-17：「全部都改为还剩多少，而不是用多少」）
const RING = 100
const ringSvg = (left: number, timeLeft: number, tone: string, label: string, tip = '') => {
  const c = RING / 2
  const r = 40
  const color = TONES[tone] ?? tone
  const at = (f: number): [number, number] => {
    const a = f * 2 * Math.PI - Math.PI / 2
    return [c + r * Math.cos(a), c + r * Math.sin(a)]
  }
  const f = Math.min(1, Math.max(0, left / 100))
  let arc = ''
  if (f >= 0.999) arc = `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${color}" stroke-width="10"/>`
  else if (f > 0) {
    const [x, y] = at(Math.max(f, 0.02))
    arc = `<path d="M ${c} ${c - r} A ${r} ${r} 0 ${f > 0.5 ? 1 : 0} 1 ${f1(x)} ${f1(y)}" fill="none" stroke="${color}" stroke-width="10" stroke-linecap="round"/>`
  }
  let tick = ''
  if (timeLeft >= 0) {
    const a = timeLeft * 2 * Math.PI - Math.PI / 2
    const [x1, y1] = [c + (r - 9) * Math.cos(a), c + (r - 9) * Math.sin(a)]
    const [x2, y2] = [c + (r + 9) * Math.cos(a), c + (r + 9) * Math.sin(a)]
    tick = `<line x1="${f1(x1)}" y1="${f1(y1)}" x2="${f1(x2)}" y2="${f1(y2)}" stroke="#BBB" stroke-width="4" stroke-linecap="round"/>`
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${RING} ${RING}" width="${RING}" height="${RING}">` +
    (tip ? `<title>${esc(tip)}</title>` : '') +
    `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="#888" stroke-opacity="0.22" stroke-width="10"/>` +
    `<g transform="translate(${RING} 0) scale(-1 1)">` +
    arc +
    tick +
    '</g>' +
    `<text x="${c}" y="${c}" text-anchor="middle" dominant-baseline="central" font-family="system-ui, sans-serif" font-size="${label.length > 4 ? 22 : 28}" font-weight="600" fill="${color}">${esc(label)}</text>` +
    '</svg>'
  )
}

type NotePart = { text: string; bold?: boolean; color?: string }
const boldPart = (text: string, color?: string): NotePart => ({ text, bold: true, color })
// 时间只取最大的单位：21天、22小时、45分钟（圆环下面地方小）
const leftShort = (ms: number) => {
  const m = Math.max(0, Math.floor(ms / 60000))
  return m >= 1440 ? `${Math.floor(m / 1440)}天` : m >= 60 ? `${Math.floor(m / 60)}小时` : `${m}分钟`
}
const noteText = (Text: any, parts: NotePart[], key: string) => (
  <Text key={key} size="footnote">
    {parts.map((p, j) =>
      p.bold ? (
        <Text key={`n${j}`} weight="semibold" color={p.color}>
          {p.text}
        </Text>
      ) : (
        <Text key={`d${j}`} dimColor>
          {p.text}
        </Text>
      ),
    )}
  </Text>
)

// 外部工具的一项：百分比、颜色、时间进度，和长短两种说明
// （notes 给终端的横排和悬停提示用，几段用「·」连；short 给圆环下面用，只留最要紧的）
const externalFacts = (item: ExternalItem, now: number) => {
  let used: number | null = null
  let elapsed = -1
  let color = 'success'
  const notes: NotePart[][] = []
  const short: NotePart[][] = []
  if (item.kind === 'openai') {
    if (item.grant === null) {
      notes.push([{ text: '已花 ' }, boldPart(fmtUsd(item.spent))])
      // 圆环下只写整美元：剩的往下取、花的往上取，宁可显得紧一点
      short.push([{ text: '已花 ' }, boldPart(`$${Math.ceil(item.spent)}`)])
    } else {
      const pct = (item.spent / item.grant) * 100
      // 有起点和到期日就和别的窗口一样看节奏、做预测；缺一样保持按绝对值上色、不预测
      const pace = isNum(pct) && item.start !== null && item.expires !== null && item.start < item.expires
        ? windowPace(pct, item.start, item.expires, now) : null
      if (isNum(pct)) {
        used = pct
        if (pace) elapsed = pace.elapsed
        color = pace ? paceColor(used, elapsed, pace.projected) : limitColor(used)
      }
      const left = Math.max(0, item.grant - item.spent)
      notes.push([{ text: item.estimate ? '剩约 ' : '剩 ' }, boldPart(fmtUsd(left))])
      // 算估算时带 ≈
      short.push([{ text: '剩 ' }, boldPart(`${item.estimate ? '≈' : ''}$${Math.floor(left)}`)])
      // 照现在的速度赠额到期前会花完：写多久用满（圆环下不留空格，和别的格一样）
      if (pace && pace.fullAt > 0) {
        notes.push([{ text: '约 ' }, boldPart(fmtLeftZh(pace.fullAt - now)), { text: ' 用满' }])
        short.push([boldPart(leftShort(pace.fullAt - now)), { text: '用满' }])
      }
      if (item.expires !== null) {
        notes.push([boldPart(fmtLeftZh(item.expires - now)), { text: ' 后到期' }])
        // 三天内到期才在圆环下另起一行提醒
        if (item.expires - now < 3 * DAY) short.push([boldPart(leftShort(item.expires - now), 'warning'), { text: ' 到期' }])
      }
    }
  } else if (item.kind !== 'error') {
    used = item.used
    if (item.reset !== null && item.reset <= now) {
      // 重置时间已经过了、新读数还没到：不写「↻ 0分钟」，写已重置（百分比还是重置前的）
      color = limitColor(used)
      notes.push([{ text: '已重置，等下次读数' }])
      short.push([{ text: '已重置' }])
    } else if (item.reset !== null) {
      const start = item.kind === 'cursor' ? previousMonth(item.reset) : item.reset - WEEK
      const pace = windowPace(used, start, item.reset, now)
      elapsed = pace.elapsed
      color = paceColor(used, elapsed, pace.projected)
      notes.push([boldPart(fmtLeftZh(item.reset - now)), { text: ' 后重置' }])
      // 和输入框上方那一行一样，用 ↻ 表示多久后重置
      short.push([{ text: '↻ ' }, boldPart(leftShort(item.reset - now))])
      // 按现在的速度会在重置前用完的，和本周、Fable 一样多写一行多久用满（圆环下不留空格：最窄 9 格放得下「14小时用满」）
      if (pace.fullAt > 0) {
        notes.push([{ text: '约 ' }, boldPart(fmtLeftZh(pace.fullAt - now)), { text: ' 用满' }])
        short.push([boldPart(leftShort(pace.fullAt - now)), { text: '用满' }])
      }
    } else color = limitColor(used)
    if (item.kind === 'cursor' && item.cents !== null) {
      const pay = [{ text: '按量 ' }, boldPart(fmtUsd(item.cents / 100), item.cents > 0 ? 'warning' : undefined)]
      // 已关：没花过只写「已关」；关之前花过的写金额加（已关），不再带上限
      if (item.payOff) notes.push(item.cents > 0 ? [...pay, { text: '（已关）' }] : [{ text: '按量 已关' }])
      else notes.push(item.cents > 0 && item.limit !== null ? [...pay, { text: ` / ${fmtUsd(item.limit / 100)}` }] : pay)
      // 圆环下只在开始花钱时写
      if (item.cents > 0) short.push([{ text: '按量 ' }, boldPart(`$${Math.ceil(item.cents / 100)}`, 'warning')])
    }
    if (item.kind === 'antigravity' && item.short !== null) {
      notes.push([{ text: '5小时 剩 ' }, boldPart(`${fmtPct(leftOf(item.short))}%`, limitColor(item.short))])
      // 圆环下只在 5 小时窗口用过一半时写
      if (item.short >= LIMIT_WARN) short.push([{ text: '5h 剩 ' }, boldPart(`${fmtPct(leftOf(item.short))}%`, limitColor(item.short))])
    }
  } else short.push([{ text: '读不到' }])
  return { used, elapsed, color, notes, short }
}

// 外部工具的读数有多旧：取各项里最早的那次
const externalAge = (items: ExternalItem[], now: number) => {
  let oldest: number | null = null
  for (const { readAt } of items) {
    if (readAt !== null && (oldest === null || readAt < oldest)) oldest = readAt
  }
  return oldest === null ? null : now - oldest
}

// 外部读数超过 2 小时没更新：网格下面写为什么旧（分流中心 12-19 要的，不再只写「1 天前」）。
// 先看整份取不到的原因（fetchError），再看各家自己的读失败原因（error），都没有才写读数多旧。
// 有原因、或者旧过一天的用 warning 色，其余暗色
const EXTERNAL_STALE = 2 * 3600_000
const shortFamily = (item: ExternalItem) => (item.kind === 'antigravity' || item.name === 'Antigravity' ? 'AG' : item.kind === 'cursor' ? 'Cursor' : item.kind === 'openai' ? 'OpenAI' : item.name)
const externalNotes = (items: ExternalItem[], fetchError: string | null, now: number) => {
  // 整格读不到的算旧；有数字但没写读数时间的不知道多旧，不算
  const stale = items.filter(i => (i.readAt === null ? i.kind === 'error' : now - i.readAt > EXTERNAL_STALE))
  if (stale.length === 0) return [] as { key: string; text: string; isWarn: boolean }[]
  const age = externalAge(stale, now)
  const isOld = age !== null && age > DAY
  if (fetchError !== null) {
    return [{ key: 'external-note-fetch', text: `外部工具${age === null ? '' : `读数 ${fmtAgo(age)}`}：${fetchError}`, isWarn: true }]
  }
  if (stale.length === items.length && stale.every(i => i.error === null)) {
    return age === null ? [] : [{ key: 'external-note-all', text: `外部工具读数 ${fmtAgo(age)}`, isWarn: isOld }]
  }
  // 一家一行（AG 两组算一家）
  const seen = new Set<string>()
  const out: { key: string; text: string; isWarn: boolean }[] = []
  for (const item of stale) {
    const family = shortFamily(item)
    if (seen.has(family)) continue
    seen.add(family)
    const ago = item.readAt === null ? null : now - item.readAt
    const when = ago === null ? '' : `读数 ${fmtAgo(ago)}`
    const text = item.error !== null ? `${family}${when ? ` ${when}` : ''}：${item.error}` : `${family} ${when || '读不到'}`
    out.push({ key: `external-note-${family}`, text, isWarn: item.error !== null || (ago !== null && ago > DAY) })
  }
  return out
}
const externalNoteTexts = (Text: any, notes: { key: string; text: string; isWarn: boolean }[]) =>
  notes.map(n => (
    <Text key={n.key} size="footnote" color={n.isWarn ? 'warning' : undefined} dimColor={!n.isWarn}>
      {n.text}
    </Text>
  ))

// 终端（没有矢量图）的外部工具：标题行，每项名字 + 百分比、字符进度条、说明
const externalPanel = (Box: any, Text: any, items: ExternalItem[], now: number, body: number, fetchError: string | null = null) => {
  const age = externalAge(items, now)
  const stale = age !== null && age > DAY
  const cellsOf = (s: string) => widthOf(s, true)
  const row = (item: ExternalItem, index: number) => {
    const key = `external-${index}`
    const { used, elapsed, color, notes } = externalFacts(item, now)
    // 窄面板先在分隔点换行，时间和金额各自读完整
    const lines: NotePart[][] = []
    const fits = (parts: NotePart[]) => cellsOf(parts.map(p => p.text).join('')) <= body
    for (const note of notes) {
      const prev = lines[lines.length - 1]
      const sep = { text: ' · ' }
      if (prev && fits([...prev, sep, ...note])) prev.push(sep, ...note)
      else if (!fits(note) && note.length === 3) lines.push(note.slice(0, 2), note.slice(2))
      else lines.push(note)
    }
    const right = item.kind === 'error' ? '读不到' : used === null ? '' : pctText(leftOf(used), item.estimate)
    const room = body - 1 - cellsOf(right)
    return (
      <Box key={key} flexDirection="column" gap="xs">
        <Box key={`${key}-head`} flexDirection="row" justifyContent="space-between" gap={1}>
          <Text weight="semibold">{clip(item.name, room, true)}</Text>
          {item.kind === 'error' ? (
            <Text dimColor>读不到</Text>
          ) : used === null ? null : (
            <Text tabular weight="semibold" color={color}>
              {right}
            </Text>
          )}
        </Box>
        {used === null ? null : paceMeter(Text, leftOf(used), elapsed < 0 ? -1 : 1 - elapsed, color, Math.min(64, body))}
        {lines.map((parts, i) => noteText(Text, parts, `${key}-note-${i}`))}
      </Box>
    )
  }
  return (
    <Box key="external" flexDirection="column" gap="sm">
      <Box key="external-title" flexDirection="row" justifyContent="space-between" gap={1}>
        <Text size="footnote" dimColor>
          外部工具
        </Text>
        {age === null ? null : stale ? (
          <Text size="footnote" color="warning">
            {fmtAgo(age)}
          </Text>
        ) : (
          <Text size="footnote" dimColor>
            {fmtAgo(age)}
          </Text>
        )}
      </Box>
      {items.map(row)}
      {externalNoteTexts(Text, externalNotes(items, fetchError, now))}
    </Box>
  )
}

// 桌面的圆环：一项一个，百分比写在圈里，下面是短名和一两行最要紧的；完整的说明在悬停提示里
type RingSpec = {
  key: string
  name: string
  used: number | null
  elapsed: number
  color: string
  lines: NotePart[][]
  tip: string
  estimate: boolean
}

// 每周窗口（本周、Fable）的圆环：圈下写多久重置，按现在的速度会用满时再写多久用满
const weeklyRing = (l: Limit, pace: ReturnType<typeof paceOf>, now: number, estimate = false): RingSpec => {
  const name = trendName(l.kind)
  if (!pace) return { key: `pace-${l.kind}`, name, used: null, elapsed: -1, color: 'success', lines: [[{ text: '已重置' }]], tip: `${name}，已重置`, estimate }
  const color = paceColor(pace.used, pace.elapsed, pace.projected)
  const reset = l.resetsAt ? Date.parse(l.resetsAt) - now : NaN
  const lines: NotePart[][] = []
  const tip = [name, `还剩 ${pctText(leftOf(pace.used), estimate)}`]
  if (isNum(reset)) {
    lines.push([{ text: '↻ ' }, boldPart(leftShort(reset))])
    tip.push(`${fmtLeftZh(reset)} 后重置`)
  }
  if (pace.fullAt > 0) {
    lines.push([boldPart(leftShort(pace.fullAt - now)), { text: '用满' }])
    tip.push(`约 ${fmtLeftZh(pace.fullAt - now)} 用满`)
  } else if (pace.projected !== null) tip.push(`按此速度重置时约 ${Math.round(pace.projected)}%`)
  return { key: `pace-${l.kind}`, name, used: pace.used, elapsed: pace.elapsed, color, lines, tip: tip.join('，'), estimate }
}

const externalRing = (item: ExternalItem, index: number, now: number): RingSpec => {
  const { used, elapsed, color, notes, short } = externalFacts(item, now)
  const isEmpty = item.kind === 'error' || used === null
  const tip = [item.name, isEmpty ? '' : `还剩 ${pctText(leftOf(used)!, item.estimate)}`, ...notes.map(n => n.map(p => p.text).join(''))]
  return {
    key: `external-${index}`,
    // 短名：Antigravity 的两组写成 AG
    name: item.name.replace(/^Antigravity(?= )/, 'AG'),
    used: isEmpty ? null : used,
    elapsed,
    color,
    lines: short,
    tip: tip.filter(Boolean).join('，'),
    estimate: item.estimate,
  }
}

// 一行排几个：每个至少 9 格，面板约 29 格起一行 3 个；排不满时几行尽量一样多（4 个放得下 3 个时排成 2 + 2）
const RING_CELL = 9
const ringLayout = (count: number, body: number) => {
  const fit = Math.max(1, Math.floor((body + 1) / (RING_CELL + 1)))
  const perRow = Math.ceil(count / Math.ceil(count / fit))
  return { perRow, cell: Math.floor((body - (perRow - 1)) / perRow) }
}

const ringGrid = (Box: any, Text: any, Svg: any, specs: RingSpec[], body: number) => {
  const { perRow, cell } = ringLayout(specs.length, body)
  const rows: RingSpec[][] = []
  for (let i = 0; i < specs.length; i += perRow) rows.push(specs.slice(i, i + perRow))
  return rows.map((list, r) => (
    <Box key={`ring-row-${r}`} flexDirection="row" columnGap={1}>
      {list.map(s => (
        <Box key={s.key} width={cell} flexDirection="column" alignItems="center">
          <Svg
            source={
              s.used === null
                ? ringSvg(0, -1, '#888', '', s.tip)
                : ringSvg(leftOf(s.used), s.elapsed < 0 ? -1 : 1 - s.elapsed, s.color, pctText(leftOf(s.used), s.estimate), s.tip)
            }
            alt={s.tip}
            width={40}
            height={40}
            isInteractive
          />
          <Text size="footnote" weight="semibold">
            {clip(s.name, cell / 0.86, true)}
          </Text>
          {s.lines.map((parts, i) => noteText(Text, parts, `${s.key}-note-${i}`))}
        </Box>
      ))}
    </Box>
  ))
}

// 份额条：各段之间留一道缝，每段两头圆
const shareSvg = (parts: Share[], total: number) => {
  const H = 16
  const GAP = 10
  const shown = parts.filter(p => p.usd > 0)
  const room = BAR_W - GAP * Math.max(0, shown.length - 1)
  let x = 0
  let body = ''
  shown.forEach(p => {
    const w = Math.max(12, (p.usd / total) * room)
    body += `<rect x="${f1(x)}" y="2" width="${f1(Math.min(w, BAR_W - x))}" height="12" rx="6" fill="${segColor(p.label, parts.indexOf(p))}"/>`
    x += w + GAP
  })
  return barSvg(body, H)
}

// 每 1% 周额度大约值多少美元：这一轮（重置时间往前 7 天起）已经花的钱 ÷ 这一轮已用的百分比。
// 一轮开头那天按这一天里落在这一轮的时间比例折算。用量太少（不到 2% 或不到 $5）时估不准，不估
const usdPerPct = (limits: Limit[], days: Record<string, number>, now: number): number | null => {
  const l = limits.find(x => x.kind === 'seven_day' && resetsOf(x) > now)
  if (!l || !(l.percentUsed >= 2)) return null
  const start = resetsOf(l) - WEEK
  let usd = 0
  for (const [day, v] of Object.entries(days ?? {})) {
    const [y, m, d] = day.split('-').map(Number)
    if (!y || !m || !d || !isNum(v)) continue
    const d0 = new Date(y, m - 1, d).getTime()
    const d1 = Math.min(new Date(y, m - 1, d + 1).getTime(), now)
    const overlap = d1 - Math.max(d0, start)
    if (overlap > 0 && d1 > d0) usd += (v * overlap) / (d1 - d0)
  }
  return usd >= 5 ? usd / l.percentUsed : null
}

// 输入框上方那一行的限额颜色：每周窗口按节奏（已用对比时间过了多少，和面板的本周期进度一样），
// 5 小时等其他窗口按绝对值
const bandLimitColor = (l: Limit, now: number) => {
  if (l.kind.startsWith('seven_day')) {
    const pace = paceOf(l, now)
    if (pace && pace.elapsed >= 0) return paceColor(pace.used, pace.elapsed, pace.projected)
  }
  return limitColor(l.percentUsed)
}

const lineMeter = (Text: any, percent: number, color: string, cells: number) => {
  const p = Number.isFinite(percent) ? percent : 0
  const filled = Math.max(p >= 1 ? 1 : 0, Math.min(cells, Math.round((p / 100) * cells)))
  return (
    <Text mono>
      <Text color={color}>{'━'.repeat(filled)}</Text>
      <Text dimColor>{'━'.repeat(cells - filled)}</Text>
    </Text>
  )
}

// 份额条：一条线按各部分费用占比分段着色。
// 先各取整数格，剩下的格子给小数部分最大的几段；有金额的段至少占一格（从最宽的那段匀）
const shareCells = (parts: Share[], total: number, cells: number) => {
  const raw = parts.map(p => (Math.max(0, p.usd) / total) * cells)
  const w = raw.map(x => Math.floor(x))
  let left = cells - w.reduce((n, x) => n + x, 0)
  const byRemainder = raw.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0])
  for (const [, i] of byRemainder) {
    if (left <= 0) break
    w[i] = (w[i] ?? 0) + 1
    left -= 1
  }
  for (let i = 0; i < w.length; i++) {
    if (w[i] !== 0 || !((parts[i]?.usd ?? 0) > 0)) continue
    const widest = w.indexOf(Math.max(...w))
    if ((w[widest] ?? 0) <= 1) break
    w[widest] = (w[widest] ?? 0) - 1
    w[i] = 1
  }
  return w
}
const shareBar = (Text: any, parts: Share[], total: number, cells: number) => {
  const w = shareCells(parts, total, cells)
  return (
    <Text mono>
      {parts.map((p, i) => (
        <Text key={`bar-${i}`} color={segColor(p.label, i)}>
          {'━'.repeat(w[i] ?? 0)}
        </Text>
      ))}
    </Text>
  )
}

// 顶部的合计格：金额靠字号突出，不套用单个对话的红黄绿阈值（合计几乎总会超过阈值）；
// 下面一行写这段时间里有几个对话在花钱，比一个巨大的 token 数有用
// 详情里的一列 token：上面是名字，下面是数
// 卡片里排第三层的信息：名字用最小号字，数也是暗的
const statTile = (Box: any, Text: any, key: string, label: string, usd: number, count: number) => (
  <Box key={key} flexDirection="column" flexGrow={1} borderStyle="round" borderDimColor paddingX={1} paddingY={0}>
    <Text dimColor size="footnote">
      {label}
    </Text>
    <Text size="heading" weight="semibold" tabular>
      ≈{fmtUsd(usd)}
    </Text>
    <Text dimColor size="footnote">
      {count} 个对话
    </Text>
  </Box>
)

const tokenCol = (Box: any, Text: any, label: string, n: number) => (
  <Box key={label} flexDirection="column" flexGrow={1}>
    <Text dimColor size="caption">
      {label}
    </Text>
    <Text dimColor size="footnote" tabular>
      {fmtTok(n)}
    </Text>
  </Box>
)

// 桌面端小号字估宽：按正文的多少倍算（宁可估宽一点，多省掉占比，也不要折成两行）
const SMALL_W = 0.92

// 展开后的详情：这个面板的重心是钱，第一行右边就是醒目的整场累计，
// 下面才是所在文件夹、token 和各“模型 · effort”份额。每行都控制在窄面板一行以内
const sessionDetail = (Box: any, Text: any, Svg: any, r: Row, now: number, cells: number, isTerminal: boolean, perPct: number | null) => {
  const parts = r.parts ?? []
  const total = parts.reduce((n, p) => n + p.usd, 0) || 1
  const border = r.isSelf ? { borderColor: 'claude' } : { borderDimColor: true }
  const age = r.isGone ? '已删除' : fmtAgo(now - r.lastAt)
  const quota = perPct ? `周额度 ${fmtPct(r.usd.all / perPct)}%` : ''
  const quotaColor = perPct ? spendColor(r.usd.all, perPct) : undefined
  const amount = `≈${fmtUsd(r.usd.all)}`
  // 第一行右边“累计金额”是小号字（整个会话从头到现在，和行上当前范围的金额区分开）；文件夹放不下 4 格就不写
  const folderRoom = cells - 1 - widthOf(`累计${amount}`, isTerminal) * (isTerminal ? 1 : SMALL_W)
  // 份额那几行是小号字。终端里一个字符就是一格，量得准；桌面端按正文的 SMALL_W 倍估，再多留一格：
  // 以前估得偏乐观（0.86 倍、还放宽 12%），「Sonnet 5.5 · medium」那种行实际放不下、被挤成两行（12-10 真实截图）
  const small = (s: string) => widthOf(s, isTerminal) * (isTerminal ? 1 : SMALL_W)
  const partRoom = cells - small('● ') - (isTerminal ? 1 : 2)
  const partRow = (p: Share) => {
    const usd = fmtUsd(p.usd)
    const full = `${fmtPct((p.usd / total) * 100)}% · ${usd}`
    // 放不下时先省掉占比（上面的份额条已经画出来了），金额留着；还放不下才截短名字
    const figure = small(p.label) + small(full) <= partRoom ? full : usd
    const room = partRoom - small(figure)
    const label = small(p.label) <= room ? p.label : clip(p.label, Math.max(4, room / (isTerminal ? 1 : SMALL_W)), isTerminal)
    return { label, figure }
  }
  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1} paddingY="sm" {...border}>
      {/* 第一行：左边文件夹（加粗），右边小字“累计 金额”，金额和周额度同一套颜色 */}
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
        <Text weight="semibold">{folderRoom >= 4 ? clip(r.folder, folderRoom, isTerminal) : ''}</Text>
        {/* “累计金额”是一段字，紧挨着，颜色一起跟着周额度变 */}
        {quotaColor ? (
          <Text size="caption" weight="semibold" color={quotaColor} tabular>
            {`累计${amount}`}
          </Text>
        ) : (
          <Text dimColor size="caption" weight="semibold" tabular>
            {`累计${amount}`}
          </Text>
        )}
      </Box>
      {/* 第二行：左边多久以前，右边相当于多少周额度，和金额同一套四档颜色 */}
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Text size="caption">{age}</Text>
        {quota ? (
          quotaColor ? (
            <Text size="caption" color={quotaColor}>
              {quota}
            </Text>
          ) : (
            <Text dimColor size="caption">
              {quota}
            </Text>
          )
        ) : null}
      </Box>
      <Box flexDirection="row" gap={1} marginTop="xs">
        {tokenCol(Box, Text, '输出', r.output)}
        {tokenCol(Box, Text, '输入', r.input)}
        {tokenCol(Box, Text, '缓存读', r.cacheRead)}
      </Box>
      {r.sides > 0 || r.forks > 0 ? (
        <Text dimColor size="footnote">
          含 {[r.forks > 0 ? `${r.forks} 个分叉` : '', r.sides > 0 ? `${r.sides} 个旁支提问` : ''].filter(Boolean).join('、')}
        </Text>
      ) : null}
      {parts.length > 0 ? (
        Svg ? (
          <Box key="share-gap" marginTop="sm" marginBottom="xs">
          <Svg
            key="share"
            source={shareSvg(parts, total)}
            alt={parts.map(p => `${p.label} ${fmtPct((p.usd / total) * 100)}%`).join('，')}
          />
          </Box>
        ) : (
          shareBar(Text, parts, total, cells)
        )
      ) : null}
      {/* 份额：占一成以上的是主角，名字和金额正常亮度、占比白色加粗；零碎的几项整行变暗 */}
      {parts.map((p, i) => {
        const { label, figure } = partRow(p)
        const isMinor = p.usd / total < 0.1
        const cut = figure.indexOf(' · ')
        const pct = cut >= 0 ? figure.slice(0, cut + 3) : ''
        const usd = cut >= 0 ? figure.slice(cut + 3) : figure
        return (
          <Box key={`part-${i}`} flexDirection="row" justifyContent="space-between" gap={1}>
            <Text size="footnote" dimColor={isMinor}>
              <Text color={segColor(p.label, i)}>● </Text>
              {label}
            </Text>
            <Text size="footnote" tabular>
              {/* 主角行的占比白色加粗；零碎项的占比和整行一样暗 */}
              {pct ? (
                isMinor ? (
                  <Text dimColor>{pct}</Text>
                ) : (
                  [
                    <Text key="p" weight="semibold">
                      {pct.slice(0, -3)}
                    </Text>,
                    <Text key="s" dimColor>
                      {' · '}
                    </Text>,
                  ]
                )
              ) : null}
              <Text dimColor={isMinor}>{usd}</Text>
            </Text>
          </Box>
        )
      })}
    </Box>
  )
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // 定时器里的活都自己兜住错误：一次失败不该让定时器停掉
    const tick = async () => {
      try {
        const t = await $.clock.now()
        knownNow = t
        await update($, nowA, () => t)
        // 过了零点，“今日”就该换一天
        if (scannedDay !== '' && dayKey(t) !== scannedDay) void scan($)
      } catch {
        // 下一次再试
      }
    }
    const refresh = async () => {
      try {
        await refreshExternal($)
      } catch {
        // 外部读数的状态不可用时，照常刷新本对话
      }
      try {
        const u = await $.session.usage()
        const usd = u.cost?.usd ?? null
        if ((await read($, costA)) !== usd) await update($, costA, () => usd)
        await noteLimits($, u.rateLimits)
        await noteContext($, u.context)
        await fetchPlan($)
        const fetch = await claudeFetchOf($)
        if (JSON.stringify(fetch) !== JSON.stringify(await read($, claudeFetchA))) await update($, claudeFetchA, () => fetch)
        // 本对话的费用动了（长回合进行中）：让面板和这一行跟上
        if (usd !== null && scannedLive >= 0 && Math.abs(usd - scannedLive) >= 0.01) void scan($)
      } catch {
        // 下一次再试
      }
    }
    // 每 5 秒和全局设置对一次：面板开关、别的对话发布的限额读数、面板开着时的范围/排序/分组
    const sync = async () => {
      try {
        // /clear 和进程内的 /resume 会换一个对话（可能还清空 $.state），却不重新触发 session.start：
        // 发现状态被清空了、或者记录文件换了，就重新填一遍
        const transcript = String((await $.session.info()).transcriptPath ?? '')
        const isSwitched = scannedTranscript !== null && transcript !== scannedTranscript
        if (isSwitched || (await read($, nowA)) === 0) {
          appliedPrefs = ''
          ownLimitsSeen = ''
          shownLimits = ''
          if (isSwitched) {
            await update($, tokensA, () => ({ input: 0, output: 0 }))
            await update($, contextA, () => null)
            compactWin = null
          }
          await tick()
          await refresh()
          void scan($)
        }
      } catch {
        // 下一次再试
      }
      await syncPane($)
      await shareLimits($)
      if (paneMode === 'full' || paneMode === 'mini') await syncPrefs($)
    }

    await tick()
    await refresh()
    // 每 30 秒刷新倒计时，每 60 秒重新读取用量
    $.clock.every(30_000, () => void tick())
    $.clock.every(60_000, () => void refresh())

    try {
      await $.command.register({
        name: 'usage-all',
        description: '打开或关闭各对话用量面板，对所有对话生效（加 mini 以小组件形式打开）',
        argumentHint: '[mini]',
      })
    } catch {
      // 命令没注册上不影响其余部分
    }
    void sync()
    $.clock.every(5_000, () => void sync())
    // 各对话统计启动时扫一次，之后每 2 分钟增量刷新
    void scan($)
    $.clock.every(120_000, () => void scan($))
    return next(e)
  })

  // 界面刚接上时马上对一次面板开关
  on('session.attach', ($, e, next) => {
    void syncPane($)
    return next(e)
  })

  // 用 ✕ 关掉面板等于全局关闭，否则它 5 秒后又会被打开。
  // 这个钩子只是旁听，不拦任何关闭：自己出了错也照常放行
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') {
      paneMode = 'off'
      // 这次没写成的话，定时同步会补写，补写成功之前不会把面板开回来
      isOffPending = true
      try {
        await $.store.set('pane', 'off')
        isOffPending = false
      } catch {
        // 留给定时同步
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // 引擎推送：每回合结束、或限额变化 ≥1 个百分点时
  on('session.measure', async ($, e, next) => {
    try {
      const usd = e.cost?.usd
      if (typeof usd === 'number') await update($, costA, () => usd)
      await noteLimits($, e.rateLimits)
      await noteContext($, e.context)
      const t = await $.clock.now()
      await update($, nowA, () => t)
    } catch {
      // 显示晚一步更新而已
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    try {
      // 兜底用的累计：磁盘记录还没读到本对话时显示它
      const u = e.usage
      if (u) {
        await update($, tokensA, t => ({
          input: t.input + u.input_tokens + u.cache_creation_input_tokens,
          output: t.output + u.output_tokens,
        }))
      }
    } catch {
      // 兜底数字而已
    }
    // 主对话每回合结束后刷新统计
    if (!e.agentId) void scan($)
    return next(e)
  })

  // 输入框上方那一行
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Text } = $.ui.resolve(e)

    const limits = (await read($, limitsA)).filter(l => !isScoped(l.kind))
    const claudeEst = await read($, claudeEstA)
    const counted = await read($, tokensA)
    const liveUsd = await read($, costA)
    const context = await read($, contextA)
    const self = (await read($, rowsA)).find(r => r.isSelf)
    const sum = await read($, summaryA)
    const now = (await read($, nowA)) || (await $.clock.now())
    // 分叉出来的对话接着父对话的账本记：还没扫到自己那一行时，实时数字里要扣掉父对话已经记到的部分
    const usd = self ? self.usd.all : liveUsd === null ? null : Math.max(0, liveUsd - (sum.base || 0))

    // 还没有任何限额读数：对话一次请求都没发过时才说“在等”；已经有用量了还是没有，
    // 那就是这种登录方式（API 密钥、网关）根本没有限额窗口，不用一直挂着这句话
    const isWaiting =
      limits.length === 0 && !self && !((liveUsd ?? 0) > 0) && counted.input + counted.output === 0

    // 各段之间的空白一样宽：限额窗口、本对话的金额、上下文之间都是 3 格
    return (
      <Box flexDirection="row" flexWrap="wrap" columnGap={3}>
        {isWaiting ? <Text dimColor>限额：等待首次响应…</Text> : null}
        {limits.map((l, i) =>
          // 过了重置时间的窗口：旧百分比已经不作数，等下一次请求带回新读数
          l.resetsAt && Date.parse(l.resetsAt) <= now ? (
            <Text key={`${l.kind}-${i}`}>
              <Text dimColor>{limitLabel(l.kind)} </Text>
              {lineMeter(Text, 100, 'inactive', 8)}
              <Text dimColor> 已重置</Text>
            </Text>
          ) : (
            <Text key={`${l.kind}-${i}`}>
              <Text dimColor>{limitLabel(l.kind)} </Text>
              {lineMeter(Text, leftOf(l.percentUsed), bandLimitColor(l, now), 8)}
              <Text color={bandLimitColor(l, now)} weight="semibold" tabular>
                {' '}
                {pctText(leftOf(l.percentUsed), claudeEst)}
              </Text>
              {l.resetsAt ? <Text dimColor> ↻ {fmtLeftZh(Date.parse(l.resetsAt) - now)}</Text> : null}
            </Text>
          ),
        )}
        {/* 限额之后是本对话：一共花了多少（加粗、按金额上色），上下文用了窗口的多少（和 5 小时窗口同一套颜色）。
            输出、输入、缓存读在面板的详情卡里 */}
        <Text>
          <Text dimColor>本对话 </Text>
          {usd !== null ? (
            <Text weight="semibold" tabular color={spendColor(usd, usdPerPct(limits, sum.days, now))}>
              ≈{fmtUsd(usd)}
            </Text>
          ) : null}
        </Text>
        {context ? (
          <Text>
            <Text dimColor>上下文 </Text>
            <Text weight="semibold" tabular color={limitColor(context.percent)}>
              {context.percent}%
            </Text>
          </Text>
        ) : null}
      </Box>
    )
  })

  on('command.run', { command: 'usage-all' }, async ($, e) => {
    const isMini = e.args.trim() === 'mini'
    const current = await $.store.get('pane')
    const mode = isMini ? (current === 'mini' ? 'off' : 'mini') : current === 'full' ? 'off' : 'full'
    isOffPending = false
    await $.store.set('pane', mode)
    await syncPane($)
    if (mode !== 'off') await syncPrefs($)
    // 用户主动来看：这一轮把所有项目目录都列一遍
    isSweepWanted = true
    void scan($)

    return {
      // 这句回执只给人看，不要进模型的上下文
      isTextDisplayOnly: true,
      text:
        mode === 'off'
          ? '已关闭对话用量面板，其他对话几秒内同步关闭。'
          : mode === 'mini'
            ? '已以小组件形式打开，其他对话几秒内同步。'
            : '已打开对话用量面板，其他对话几秒内同步；再输入一次 /usage-all 关闭。',
    }
  })

  // 各对话用量面板
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Text, Button } = els
    // 终端里没有矢量图
    const Svg = e.surface !== 'terminal' && 'Svg' in els ? (els as { Svg: any }).Svg : null
    const rows = await read($, rowsA)
    const sum = await read($, summaryA)
    const view = await read($, viewA)
    const now = (await read($, nowA)) || (await $.clock.now())
    const isTerminal = e.surface === 'terminal'
    const weekly = (await read($, limitsA))
      .filter(l => l.kind === 'seven_day' || l.kind.startsWith('seven_day_'))
      .map(l => ({ l, pace: paceOf(l, now) }))
    const trend = trendSpecOf(await read($, historyA), view.chart, view.chartBack, now, await read($, limitsA))
    const perPct = usdPerPct(await read($, limitsA), sum.days, now)
    // 按钮按下时才算：change 拿到的是当下的视图，不是这一帧画出来时的那份，
    // 所以连按两下“其余”会多出两页，而不是一页
    const applyView = async (change: (v: View) => Partial<View>) => {
      const patch = change(await read($, viewA))
      if (!('range' in patch || 'sort' in patch || 'isGrouped' in patch)) {
        await update($, viewA, v => ({ ...v, ...change(v) }))
        return
      }
      // 范围、排序、分组是全局的。以存档里现有的为底、只改这次按的那一项：
      // 这边画面上的另外两项可能是旧的，不能拿它们去盖别的对话刚改的
      let shared: Partial<View> = {}
      let storedJson: string | undefined
      try {
        const raw = await $.store.get('prefs')
        storedJson = JSON.stringify(raw)
        const stored = prefsOf(raw)
        const cur = await read($, viewA)
        const prefs = {
          range: patch.range ?? stored.range ?? cur.range,
          sort: patch.sort ?? stored.sort ?? cur.sort,
          isGrouped: patch.isGrouped ?? stored.isGrouped ?? cur.isGrouped,
        }
        // 先记下“这份设置我已经应用了”再去写，定时同步读到它时才不会把文件夹和页数重置
        appliedPrefs = JSON.stringify(prefs)
        await $.store.set('prefs', prefs)
        shared = prefs
      } catch {
        // 存不进去就只改这一个对话的显示。存档里还是原来那份：把记号改回去，
        // 定时同步才不会把它当成别的对话新改的设置、5 秒后又把这次按的盖回去
        if (storedJson !== undefined) appliedPrefs = storedJson
      }
      await update($, viewA, v => {
        const n = { ...v, ...patch, ...shared }
        // 分组方式不是这次按的、却跟着存档变了（别的对话刚改的）：点进去的文件夹和页数也要跟着清掉
        return n.isGrouped === v.isGrouped || 'isGrouped' in patch ? n : { ...n, folder: null, limit: PAGE }
      })
    }
    // 一下一下排着队处理：上一下的存档还没写完时再按，后一下拿到的才是前一下改过的结果
    // （连按两下排序要切换两次；紧接着按排序和分组，两个都要生效）
    const setView = (change: (v: View) => Partial<View>) => {
      const run = viewQueue.then(() => applyView(change))
      viewQueue = run.catch(() => {})
      return run
    }

    // 小组件：只画一眼能看完的内容
    if (e.props.placement === 'widget') {
      const top = rows.filter(r => r.usd.today >= 0.005).sort((a, b) => b.usd.today - a.usd.today)
      const topSuffix = dupSuffixes(top.slice(0, 4))
      return (
        <Box flexDirection="column">
          <Text>
            <Text dimColor>今日 </Text>
            <Text weight="semibold">
              ≈{fmtUsd(sum.usd.today)}
            </Text>
          </Text>
          {top.slice(0, 4).map(r => (
            <Text key={r.id}>
              <Text dimColor={!r.isSelf}>{titleWith(r, 14, topSuffix, isTerminal)} </Text>
              <Text color={spendColor(r.usd.today, perPct)}>≈{fmtUsd(r.usd.today)}</Text>
            </Text>
          ))}
          {top.length > 4 ? <Text dimColor>… 另有 {top.length - 4} 个</Text> : null}
        </Box>
      )
    }

    const external = await read($, externalA)
    const claudeEst = await read($, claudeEstA)
    // 圆环里按模型的窗口（Fable）排在本周前面（12-17 用户：「调换下这个 Fable 和本周的位置」）；终端横条照旧本周在前
    const ringWeekly = [...weekly.filter(({ l }) => l.kind !== 'seven_day'), ...weekly.filter(({ l }) => l.kind === 'seven_day')]
    const rings = [...ringWeekly.map(({ l, pace }) => weeklyRing(l, pace, now, claudeEst)), ...external.map((item, i) => externalRing(item, i, now))]
    const externalFetchError = await read($, externalFetchA)
    const externalNoteList = externalNotes(external, externalFetchError, now)
    const claudeNoteList = weekly.length > 0 ? claudeNote(await read($, claudeFetchA), now) : []
    // 面板正文有多少格宽；窄面板大约 30 格。卡片内部要扣掉边框和内边距 4 格
    const body = Math.max(20, e.props.bodyColumns ?? 30)
    const cells = Math.max(12, Math.min(60, body - 4))
    // 一行 = 标题按钮 + 至少 1 格间距 + 右边的金额。标题能占多宽，按这一行实际的金额和标记来算
    const roomFor = (amount: string, around: string) =>
      body - 1.5 - amountWidth(amount, isTerminal) - widthOf(around, isTerminal)
    // 标题万一还是估宽了：让标题那一格可以被压缩、超出的部分裁掉，金额那一格不许被挤走
    const squeezable = { flexShrink: 1, minWidth: 0, overflow: 'hidden' } as const
    const range = view.range
    const rangeLabel = RANGES.find(r => r[0] === range)?.[1] ?? ''
    // 这个时间范围里有用量的对话；当前对话总是列出
    const spent = rows.filter(r => isSpent(r, range))

    // 按文件夹汇总
    const folderMap = new Map<string, { count: number; usd: number; lastAt: number }>()
    for (const r of spent) {
      const f = folderMap.get(r.folder) ?? { count: 0, usd: 0, lastAt: 0 }
      f.count += 1
      f.usd += r.usd[range]
      f.lastAt = Math.max(f.lastAt, r.lastAt)
      folderMap.set(r.folder, f)
    }
    const folders = [...folderMap]
      .map(([name, f]) => ({ name, ...f }))
      .sort((a, b) => (view.sort === 'cost' ? b.usd - a.usd : b.lastAt - a.lastAt))

    // 点进去的文件夹只在分组视图里作数：不分组时不管状态里留着什么，都列全部对话
    const folder = view.isGrouped ? view.folder : null
    const isFolderList = view.isGrouped && folder === null
    const { groups, list, shown, rest, depthOf, fitCount } = listLayout(rows, view, folder, Boolean(trend))
    const listSuffix = dupSuffixes(list)
    const restUsd = rest.reduce((n, r) => n + r.usd[range], 0)
    // 每层缩进一格半（终端两格），最多缩三层，窄面板里名字不会被挤没
    const indentOf = (r: Row) => Math.min(depthOf.get(r) ?? 0, 3) * (isTerminal ? 2 : 1.5)
    // 超出列表上限、只计入合计的更早对话；点进某个文件夹时不显示这一行
    const unlisted = folder === null ? sum.usd[range] - rows.reduce((n, r) => n + r.usd[range], 0) : 0

    // 板块之间的分隔线：桌面端是一道灰线（左右伸出内容一格），终端里是一行暗色横线
    const rule = (key: string) =>
      isTerminal ? (
        <Text key={key} dimColor>
          {'─'.repeat(Math.max(1, cells))}
        </Text>
      ) : (
        // 往左右各伸出一格，比上下的内容长一点；上下各收回半格，离上下的板块近一点
        <Box key={key} marginX={-1} marginY={-0.5}>
          <Svg source={ruleSvg()} alt="" />
        </Box>
      )

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1}>
          {statTile(Box, Text, 'today', '今日', sum.usd.today, rows.filter(r => r.usd.today >= 0.005).length)}
          {/* 右边那格：有每周额度时写本周期（和下面的圆环、走势图同一轮），没有时退回近 7 天 */}
          {sum.cycleFrom > 0
            ? statTile(Box, Text, 'week', '本周期', sum.usd.cycle, rows.filter(r => r.usd.cycle >= 0.005).length)
            : statTile(Box, Text, 'week', '近 7 天', sum.usd.week, rows.filter(r => r.usd.week >= 0.005).length)}
        </Box>
        {rule('rule-tiles')}

        {/* 桌面：每周窗口和外部工具都画成圆环，排在一个网格里；Claude 限额读数旧过 15 分钟、外部工具旧过 2 小时，在下面写为什么 */}
        {Svg && rings.length > 0 ? (
          <Box key="rings" flexDirection="column" gap="sm">
            {ringGrid(Box, Text, Svg, rings, body)}
            {externalNoteTexts(Text, claudeNoteList)}
            {externalNoteTexts(Text, externalNoteList)}
          </Box>
        ) : null}
        {Svg && rings.length > 0 ? rule('rule-rings') : null}

        {/* 本周期进度：每个每周窗口已用多少、时间过了多少，按现在的速度到重置时大约会到多少 */}
        {!Svg && weekly.length > 0 ? (
          <Box key="pace" flexDirection="column" gap="sm">
            {weekly.map(({ l, pace }) => (
              <Box key={`pace-${l.kind}`} flexDirection="column" gap="xs">
                <Box flexDirection="row" justifyContent="space-between" gap={1}>
                  {/* 按模型的窗口只写模型名（Fable），和走势图的图例一致 */}
                  <Text weight="semibold">{trendName(l.kind)}</Text>
                  {/* 时间过了多少看进度条上的竖线，这里只写已用的百分比 */}
                  {pace ? (
                    <Text tabular weight="semibold" color={paceColor(pace.used, pace.elapsed, pace.projected)}>
                      {pctText(leftOf(pace.used), claudeEst)}
                    </Text>
                  ) : (
                    <Text dimColor>已重置</Text>
                  )}
                </Box>
                {pace && pace.elapsed >= 0 ? (
                  Svg ? (
                    <Svg
                      key={`meter-${l.kind}`}
                      source={paceSvg(pace.used, pace.elapsed, paceColor(pace.used, pace.elapsed, pace.projected))}
                      alt={`已用 ${fmtPct(pace.used)}%，时间过了 ${Math.round(pace.elapsed * 100)}%`}
                    />
                  ) : (
                    paceMeter(Text, leftOf(pace.used), pace.elapsed < 0 ? -1 : 1 - pace.elapsed, paceColor(pace.used, pace.elapsed, pace.projected), cells + 4)
                  )
                ) : null}
                {pace && pace.projected !== null ? (
                  // 说明文字暗、里面的时间和百分比白色加粗，一眼先看到数
                  <Text size="footnote">
                    {pace.fullAt > 0
                      ? [
                          <Text key="a" dimColor>
                            约{' '}
                          </Text>,
                          <Text key="t1" weight="semibold">
                            {fmtLeftZh(pace.fullAt - now)}
                          </Text>,
                          <Text key="b" dimColor>
                            {' 用满 · '}
                          </Text>,
                          <Text key="t2" weight="semibold">
                            {fmtLeftZh(Date.parse(l.resetsAt ?? '') - now || 0)}
                          </Text>,
                          <Text key="c" dimColor>
                            {' 后重置'}
                          </Text>,
                        ]
                      : [
                          <Text key="a" dimColor>
                            {'按此速度重置时约 '}
                          </Text>,
                          <Text key="p" weight="semibold">
                            {`${Math.round(pace.projected)}%`}
                          </Text>,
                        ]}
                  </Text>
                ) : null}
              </Box>
            ))}
            {externalNoteTexts(Text, claudeNoteList)}
          </Box>
        ) : null}
        {!Svg && weekly.length > 0 ? rule('rule-pace') : null}

        {!Svg && external.length > 0 ? externalPanel(Box, Text, external, now, body, externalFetchError) : null}
        {!Svg && external.length > 0 ? rule('rule-external') : null}

        {/* 控制区：四个范围、排序、分组排在一行。桌面端的按钮自带内边距，用小一号的字才放得下；
            面板窄到还放不下时排序和分组另起一行 */}
        <Box flexDirection="row" justifyContent="space-between" columnGap={1} flexWrap="wrap">
          <Box flexDirection="row" gap="xs">
            {RANGES.map(([key]) => (
              <Button key={`range-${key}`} plain onPress={() => setView(() => ({ range: key, limit: PAGE }))}>
                {range === key ? (
                  <Text size="footnote" weight="semibold" underline>
                    {RANGE_TABS[key]}
                  </Text>
                ) : (
                  <Text size="footnote" dimColor>
                    {RANGE_TABS[key]}
                  </Text>
                )}
              </Button>
            ))}
          </Box>
          <Box flexDirection="row" gap="xs">
            <Button key="sort" plain onPress={() => setView(v => ({ sort: v.sort === 'cost' ? 'recent' : 'cost' }))}>
              <Text size="footnote" dimColor>
                {view.sort === 'cost' ? '费用' : '最近'}
              </Text>
            </Button>
            {/* 分组开着时和选中的范围一样用强调色 */}
            <Button key="group" plain onPress={() => setView(v => ({ isGrouped: !v.isGrouped, folder: null, limit: PAGE }))}>
              {view.isGrouped ? (
                <Text size="footnote" weight="semibold" underline>
                  分组
                </Text>
              ) : (
                <Text size="footnote" dimColor>
                  分组
                </Text>
              )}
            </Button>
          </Box>
        </Box>

        {/* 今日和 7 天的合计上面两格已经有了，只有更长的范围才另起一行 */}
        {range === 'month' || range === 'all' ? (
          <Box flexDirection="row" justifyContent="space-between" gap={1}>
            <Text dimColor size="footnote">
              {rangeLabel}
            </Text>
            <Text weight="semibold" tabular>
              ≈{fmtUsd(sum.usd[range])}
            </Text>
          </Box>
        ) : null}

        {/* 一轮扫完、没有排队的文件了还是空的，那就是真的没有，不是还在读 */}
        {rows.length === 0 && !sum.failed ? (
          <Text dimColor>{sum.scannedAt > 0 && sum.pending === 0 ? '暂无用量记录' : '正在读取对话记录…'}</Text>
        ) : null}
        {sum.failed ? <Text color="warning">读取对话记录出错，稍后会自动重试</Text> : null}

        {isFolderList
          ? folders.map(f => (
              <Box key={`folder-${f.name}`} flexDirection="row" justifyContent="space-between" gap={1}>
                <Box {...squeezable}>
                  <Button
                    key={`open-${f.name}`}
                    plain
                    label={`▸ ${clip(f.name, roomFor(`≈${fmtUsd(f.usd)}`, `▸  · ${f.count} 个`), isTerminal)} · ${f.count} 个`}
                    onPress={() => setView(() => ({ folder: f.name, limit: PAGE }))}
                  />
                </Box>
                <Box flexShrink={0}>
                  <Text weight="semibold" tabular color={spendColor(f.usd, perPct)}>
                    ≈{fmtUsd(f.usd)}
                  </Text>
                </Box>
              </Box>
            ))
          : null}

        {!isFolderList && folder !== null ? (
          <Box flexDirection="row" justifyContent="space-between" gap={1}>
            <Button key="back" plain label="← 全部文件夹" onPress={() => setView(() => ({ folder: null, limit: PAGE }))} />
            <Text dimColor>{clip(folder, body - 14, isTerminal)}</Text>
          </Box>
        ) : null}

        {!isFolderList
          ? shown.map(r => {
              const isOpen = view.expanded === r.id || (view.expanded === 'self' && r.isSelf)
              const tag = r.isGone ? ' · 已删除' : ''
              const arrow = isOpen ? '▾ ' : '▸ '
              const indent = indentOf(r)
              // 这个范围里没花钱、只因为主管列出来才跟着列的下属：整行暗色，金额写 —
              const isIdle = !isSpent(r, range)
              const amount = isIdle ? '—' : `≈${fmtUsd(r.usd[range])}`
              const name = titleWith(r, roomFor(amount, `▸ ${tag}`) - indent, listSuffix, isTerminal) + tag
              return (
                <Box key={`row-${r.id}`} flexDirection="column" gap="xs" paddingLeft={indent}>
                  <Box flexDirection="row" justifyContent="space-between" gap={1}>
                    <Box {...squeezable}>
                      {/* 当前对话不另写“当前”两个字（窄面板里太占地方），箭头用强调色标出来 */}
                      <Button
                        key={`toggle-${r.id}`}
                        plain
                        dimColor={isIdle}
                        onPress={() =>
                          setView(v => ({
                            expanded: v.expanded === r.id || (v.expanded === 'self' && r.isSelf) ? null : r.id,
                          }))
                        }
                      >
                        {r.isSelf ? <Text color="claude">{arrow}</Text> : arrow}
                        {name}
                      </Button>
                    </Box>
                    <Box flexShrink={0}>
                      {isIdle ? (
                        <Text dimColor tabular>
                          {amount}
                        </Text>
                      ) : (
                        <Text weight="semibold" tabular color={spendColor(r.usd[range], perPct)}>
                          {amount}
                        </Text>
                      )}
                    </Box>
                  </Box>
                  {isOpen
                    ? // 缩进的行，卡片跟着往右缩：可用的宽度要扣掉缩进，不然份额那几行会被挤成两行
                      sessionDetail(Box, Text, Svg, r, now, Math.max(12, cells - Math.ceil(indent)), isTerminal, perPct)
                    : null}
                </Box>
              )
            })
          : null}

        {!isFolderList && rest.length > 0 ? (
          // 金额和上面每一行的金额一样靠最右；往上收半格，贴近上面的列表
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1} marginTop={isTerminal ? 0 : -0.5}>
            <Button key="more" plain dimColor label={`＋ 其余 ${rest.length} 个`} onPress={() => setView(() => ({ limit: ROWS_MAX }))} />
            <Text dimColor tabular>
              ≈{fmtUsd(restUsd)}
            </Text>
          </Box>
        ) : null}
        {/* 全部列出以后可以再收起来，回到默认的 LIST_FOLDED 个 */}
        {!isFolderList && rest.length === 0 && view.limit > 0 && groups.length > fitCount ? (
          <Button key="less" plain dimColor label="－ 收起" onPress={() => setView(() => ({ limit: PAGE }))} />
        ) : null}

        {unlisted >= 0.01 ? (
          <Box flexDirection="row" justifyContent="space-between" gap={1}>
            <Text dimColor size="footnote">
              未列出的更早对话
            </Text>
            <Text dimColor size="footnote" tabular>
              ≈{fmtUsd(unlisted)}
            </Text>
          </Box>
        ) : null}
        {sum.since > 0 ? (
          <Text dimColor size="footnote">
            存档已满，只统计 {dayKey(sum.since)} 之后的对话
          </Text>
        ) : null}
        {sum.pending > 0 ? (
          <Text dimColor size="footnote">
            还有 {sum.pending} 个记录文件在排队读取
          </Text>
        ) : null}

        {/* 用量走势：每个每周窗口的实测百分比，看一轮或一个月，可以往前翻 */}
        {trend ? rule('rule-trend') : null}
        {trend ? (
          <Box key="trend" flexDirection="column" gap="xs">
            <Box flexDirection="row" justifyContent="space-between" gap={1}>
              {/* 不另加间距：桌面端的按钮自带边距，再加就隔得太开 */}
              <Box flexDirection="row">
                {(
                  [
                    ['cycle', '周期'],
                    ['month', '月'],
                  ] as const
                ).map(([m, label]) =>
                  view.chart === m ? (
                    <Button key={`chart-${m}`} plain onPress={() => setView(() => ({ chart: m, chartBack: 0 }))}>
                      <Text weight="semibold" underline>
                        {label}
                      </Text>
                    </Button>
                  ) : (
                    <Button key={`chart-${m}`} plain dimColor label={label} onPress={() => setView(() => ({ chart: m, chartBack: 0 }))} />
                  ),
                )}
              </Box>
              <Box flexDirection="row" gap={1}>
                {trend.hasOlder ? (
                  <Button key="trend-older" plain dimColor label="‹" onPress={() => setView(v => ({ chartBack: v.chartBack + 1 }))} />
                ) : (
                  <Text dimColor> </Text>
                )}
                <Text key="trend-label" weight="semibold" tabular>
                  {trend.label}
                </Text>
                {trend.hasNewer ? (
                  <Button key="trend-newer" plain dimColor label="›" onPress={() => setView(v => ({ chartBack: Math.max(0, v.chartBack - 1) }))} />
                ) : (
                  <Text dimColor> </Text>
                )}
              </Box>
            </Box>
            {Svg ? (
              <Svg
                key="trend-chart"
                source={trendSvg(trend.spec)}
                alt={`${trend.label} ${trend.spec.series
                  .map(se => {
                    const part = se.parts[se.parts.length - 1]
                    return `${trendName(se.kind)} ${part?.[part.length - 1]?.[1] ?? 0}%`
                  })
                  .join('，')}`}
                isInteractive
              />
            ) : (
              trend.spec.series.map(se => {
                const part = se.parts[se.parts.length - 1]
                const last = part?.[part.length - 1]
                return (
                  <Box key={`spark-${se.kind}`} flexDirection="column">
                    <Box flexDirection="row" justifyContent="space-between" gap={1}>
                      <Text dimColor>{trendName(se.kind)}</Text>
                      <Text tabular>{last ? `${last[1]}%` : ''}</Text>
                    </Box>
                    <Text mono>{sparkLine(se.parts, trend.spec.t0, trend.spec.t1, cells + 4)}</Text>
                  </Box>
                )
              })
            )}
          </Box>
        ) : null}
      </Box>
    )
  })
}
