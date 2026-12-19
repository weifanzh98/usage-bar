export type Limit = { kind: string; percentUsed: number; resetsAt?: string }
/** estimate：这个数算估算，界面上带 ≈（哪些算，由 usage-bar-estimates.json 定） */
/** error：最近一次读失败的原因（写这个文件的程序给的大白话）；读失败时数字是上一次读成功的 */
export type ExternalItem = { name: string; readAt: number | null; estimate: boolean; error: string | null } & (
  | { kind: 'error' }
  | { kind: 'cursor'; used: number; reset: number | null; cents: number | null; limit: number | null; payOff: boolean }
  | { kind: 'antigravity'; used: number; reset: number | null; short: number | null }
  | { kind: 'openai'; spent: number; grant: number | null; start: number | null; expires: number | null; lagging: boolean }
)
export type Tokens = { input: number; output: number }
/** 本对话的上下文：最近一次回复的输入侧（未缓存 + 写缓存 + 读缓存）占模型上下文窗口多少，引擎给的 */
export type Context = { tokens: number; window: number; percent: number }
/** 一个对话里某个“模型 · effort”组合（或后台请求）占的估算费用 */
export type Share = { label: string; usd: number }
export type Range = 'today' | 'week' | 'month' | 'all'
/** 同一个量在四个时间范围里的值 */
export type Amounts = { today: number; week: number; month: number; all: number; cycle: number }
export type Row = {
  id: string
  title: string
  /** 对话所在文件夹的名字，和 app 左侧边栏的分组一致 */
  folder: string
  lastAt: number
  isSelf: boolean
  /** 对话记录文件已不在磁盘上（对话被删除），数字来自之前存下的摘要 */
  isGone: boolean
  /** 未命中缓存的输入 + 写入缓存的输入 */
  input: number
  /** 从缓存读取的输入（每次请求都会重读上下文，所以累计值很大） */
  cacheRead: number
  output: number
  usd: Amounts
  parts: Share[]
  /** 并进这一行的旁支提问有几个 */
  sides: number
  /** 并进这一行的同名分叉有几个（从同一个对话分叉出来、标题没改的新会话） */
  forks: number
  /** 对话第一条回复的时间；同名的几个对话靠它区分 */
  startAt: number
  /** 桌面版里的会话 id（侧栏的一项）；终端里开的、读不到桌面版元数据时是空的 */
  sid: string
  /** 侧栏里它嵌在哪个会话下面（那个会话的 sid）；顶层的是空的 */
  up: string
  /** 桌面版里已归档（侧栏不列）；读不到元数据时是 false */
  isArchived: boolean
}
export type Summary = {
  usd: Amounts
  tok: Amounts
  /** 还没读完、排在后面几轮扫描里的记录文件数 */
  pending: number
  /** 存档放不下时，只统计这个时间点以后动过的对话；0 表示没有收紧 */
  since: number
  /** 最近一轮扫描出错了 */
  failed: boolean
  /** 最近一轮扫描是什么时候完成的；0 表示这个对话里还没扫完过一轮 */
  scannedAt: number
  /** 本周期（每周额度这一轮）从哪一刻开始；没有每周限额读数时是 0，顶部那格退回「近 7 天」 */
  cycleFrom: number
  /** 本对话是分叉出来的、还没退出过时：实时总账里属于父对话的那部分金额；否则是 0 */
  base: number
  /** 最近 9 天每天的合计（本地日期 → 美元），用来估算每 1% 周额度值多少钱 */
  days: Record<string, number>
}
export type View = {
  range: Range
  sort: 'cost' | 'recent'
  isGrouped: boolean
  /** 分组视图里点进去的文件夹；null 表示没点进去 */
  folder: string | null
  /** 展开详情的对话 id；'self' 表示当前对话；null 表示都收起 */
  expanded: string | null
  limit: number
  /** 用量走势看一轮（周期）还是一个月 */
  chart: 'cycle' | 'month'
  /** 往前翻了几轮（或几个月）；0 是现在这一轮（这个月） */
  chartBack: number
}
/** 某个每周窗口某一轮的实测百分比：r 重置时间，seen 最后看到的时间，p 依次是 [离这一轮开始的分钟数, 百分比] */
export type HistCycle = { kind: string; r: number; seen: number; p: number[] }

declare module 'claude-code' {
  interface PluginState {
    'usage-bar': {
      limits: Limit[]
      tokens: Tokens
      context: Context | null
      costUsd: number | null
      now: number
      // 这三个的 atom 带 shape 标签，契约里要包一层 Shaped
      rows: Shaped<Row[]>
      summary: Shaped<Summary>
      view: Shaped<View>
      external: Shaped<ExternalItem[]>
      claudeEstimate: boolean
      /** 外部读数文件整份取不到的原因（fetchError），没有就是 null */
      externalFetchError: string | null
      /** 账号用量接口（Fable、本周圆环的来源）最后一次问到的时间（0 表示从没问到过）和最近一次没问到的原因 */
      claudeFetch: { okAt: number; error: string | null }
      history: Shaped<HistCycle[]>
    }
  }
}
