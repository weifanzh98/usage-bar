// 测试用的假世界：一棵内存里的对话记录目录、一个假的 $.store、假的引擎应答。
// 每个测试自己建一个，互不相干。
import { mock } from 'claude-code/testing'
import type { On } from 'claude-code'

export const ROOT = 'C:/Users/u/.claude/projects'
export const DAY = 86400000
export const META_HOME = 'C:/Users/u/AppData/Local'

const enc = new TextEncoder()
const dec = new TextDecoder()
const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')

export const line = (o: unknown) => JSON.stringify(o) + '\n'

export type Usage = {
  input?: number
  output?: number
  cacheRead?: number
  cache5m?: number
  cache1h?: number
  fast?: boolean
  webSearch?: number
}

/** 一行助手回复，字段和真实记录一致 */
export const asst = (
  sessionId: string,
  id: string,
  ts: number,
  u: Usage = {},
  extra: Record<string, unknown> = {},
) => ({
  type: 'assistant',
  message: {
    id,
    model: 'claude-opus-5-5',
    usage: {
      input_tokens: u.input ?? 0,
      output_tokens: u.output ?? 0,
      cache_read_input_tokens: u.cacheRead ?? 0,
      cache_creation_input_tokens: (u.cache5m ?? 0) + (u.cache1h ?? 0),
      cache_creation: { ephemeral_5m_input_tokens: u.cache5m ?? 0, ephemeral_1h_input_tokens: u.cache1h ?? 0 },
      server_tool_use: { web_search_requests: u.webSearch ?? 0, web_fetch_requests: 0 },
      speed: u.fast ? 'fast' : 'standard',
    },
  },
  sessionId,
  timestamp: new Date(ts).toISOString(),
  effort: 'medium',
  cwd: 'C:\\Users\\u\\proj',
  isSidechain: false,
  ...extra,
})

export const title = (sessionId: string, text: string) => ({ type: 'custom-title', customTitle: text, sessionId })
/** 引擎给分叉出来的对话写的“派生自” */
export const derived = (sessionId: string, parentId: string) => ({
  type: 'derived-from',
  v: 1,
  sessionId,
  sessions: [
    { type: 'claude_code_session', id: parentId, via: 'fork' },
    { type: 'claude_code_session', id: parentId, via: 'launch', started: sessionId },
  ],
})
/**
 * 引擎退出时写的总账；startTime 是这本账从什么时候记起，exitAt 是进程退出的时间
 * （真实记录里写的是 totalDuration = 退出时间 - startTime）
 */
export const ledger = (sessionId: string, totalCostUSD: number, startTime?: number, exitAt?: number) => ({
  type: 'cost-state',
  sessionId,
  totalCostUSD,
  ...(startTime === undefined ? {} : { startTime }),
  ...(startTime === undefined || exitAt === undefined ? {} : { totalDuration: exitAt - startTime }),
})
/** 对话搬到别的文件夹时引擎写的一行 */
export const relocated = (sessionId: string, cwd: string) => ({ type: 'relocated', relocatedCwd: cwd, sessionId })

/** Opus 5.5 标价下，一百万输出 token 是 $20：用它凑整数金额 */
export const OUT_PER_USD = 50_000

export type World = ReturnType<typeof world>

export const world = (on: On, opts: { now: number; self: string; selfDir?: string }) => {
  const files = new Map<string, Uint8Array>()
  const mtimes = new Map<string, number>()
  const store = new Map<string, unknown>()
  const logs: string[] = []
  const reads: { path: string; offset: number; length: number | undefined }[] = []
  const lists: string[] = []
  const externalReads = { count: 0 } // 外部文件被读了几次（只给外部工具的测试用）
  const failReads = new Map<string, Set<number>>() // 路径 → 第几次读要失败（从 1 数）
  const readCount = new Map<string, number>()
  const failLists = new Set<string>() // 列目录要失败的目录
  const slowReads = new Map<string, number>() // “路径#第几次读” → 这次读要等多少毫秒才回来
  const failSets = new Set<string>() // 写不进去的存档键
  const failGets = new Set<string>() // 读不出来的存档键
  let panes: { id: string; title: string; isShown: boolean; isFocused: boolean; isPlaced: boolean }[] = []
  const opened: unknown[] = []
  const state = {
    cost: undefined as number | undefined,
    rateLimits: [] as { kind: string; percentUsed: number; resetsAt?: string }[],
    surfaces: ['desktop'] as string[],
    selfPath: `${ROOT}/${opts.selfDir ?? 'proj-a'}/${opts.self}.jsonl`,
    isUsageBroken: false,
    startedAt: 0,
    /** 引擎报的上下文：没有 tokens 表示还没有回复（新对话或刚压缩完） */
    context: { window: 1_000_000 } as { tokens?: number; window: number; percent?: number },
    /** /context 那套的压缩窗口（rawMaxTokens）；不设就等于模型窗口（没设 autoCompactWindow） */
    compactWindow: undefined as number | undefined,
    /** 带 breakdown 问过几次（这一问要估整段对话，不能每次都问） */
    breakdownCalls: 0,
    /** %LOCALAPPDATA%（桌面版的会话元数据在它下面的 Claude-Data 里）；不设表示读不到元数据 */
    localAppData: undefined as string | undefined,
    /** 账号用量接口的应答；null 表示没有登录凭证 */
    plan: null as Record<string, unknown> | null,
    /** 账号用量接口：回什么状态码；'throw' 表示请求本身失败（断网） */
    planStatus: 200 as number | 'throw',
  }
  const fetches: { url: string; auth: unknown; headers: unknown }[] = []
  on('session.authorize', () => ({ value: (state.plan ? { handle: 'handle-1', kind: 'oauth' } : null) as never }))
  on('http.fetch', (_, e) => {
    fetches.push({ url: e.url, auth: e.init?.auth, headers: e.init?.headers })
    if (state.planStatus === 'throw') throw new Error('network down')
    return { value: { status: state.planStatus, ok: state.planStatus < 400, headers: {}, text: JSON.stringify(state.plan) } as never }
  })
  const clock = mock.clock(on, { now: opts.now })

  on('fs.list', (_, e) => {
    const dir = norm(e.path)
    lists.push(dir)
    if (failLists.has(dir)) throw new Error(`EACCES: ${dir}`)
    const out = new Map<string, { name: string; kind: 'file' | 'dir'; size: number; mtimeMs: number; isLink: boolean }>()
    for (const [p, b] of files) {
      if (!p.startsWith(dir + '/')) continue
      const rest = p.slice(dir.length + 1)
      const i = rest.indexOf('/')
      if (i < 0) out.set(rest, { name: rest, kind: 'file', size: b.length, mtimeMs: mtimes.get(p) ?? opts.now, isLink: false })
      else out.set(rest.slice(0, i), { name: rest.slice(0, i), kind: 'dir', size: 0, mtimeMs: 0, isLink: false })
    }
    if (out.size === 0 && dir !== ROOT) throw new Error(`ENOENT: ${dir}`)
    return { value: [...out.values()] }
  })
  on('fs.exists', (_, e) => ({ value: [...files.keys()].some(p => p === norm(e.path) || p.startsWith(norm(e.path) + '/')) }))
  on('fs.read', async (_, e) => {
    const p = norm(e.path)
    // 外部工具和估算标记两个文件（~/.claude/usage-bar-external.json、usage-bar-estimates.json）和对话记录的读取无关：不记进 reads，也不计入读取次数
    if (['usage-bar-external.json', 'usage-bar-estimates.json'].some(f => p === `${ROOT.slice(0, ROOT.lastIndexOf('/'))}/${f}`)) {
      if (p.endsWith('/usage-bar-external.json')) externalReads.count++
      const b = files.get(p)
      if (!b) throw new Error(`ENOENT: ${p}`)
      return { value: dec.decode(b) }
    }
    reads.push({ path: p, offset: e.offset ?? 0, length: e.length })
    const nth = (readCount.get(p) ?? 0) + 1
    readCount.set(p, nth)
    if (failReads.get(p)?.has(nth)) throw new Error(`EBUSY: ${p}`)
    const b = files.get(p)
    if (!b) throw new Error(`ENOENT: ${p}`)
    const from = e.offset ?? 0
    const value = dec.decode(b.subarray(from, e.length === undefined ? undefined : from + e.length))
    const wait = slowReads.get(`${p}#${nth}`)
    if (wait) await clock.sleep(wait)
    return { value }
  })
  on('store.get', (_, e) => {
    if (failGets.has(e.key)) throw new Error(`store.get failed: ${e.key}`)
    return { value: store.has(e.key) ? JSON.parse(JSON.stringify(store.get(e.key))) : undefined }
  })
  on('store.delete', (_, e) => {
    store.delete(e.key)
    return { value: undefined }
  })
  on('store.set', (_, e) => {
    if (failSets.has(e.key)) throw new Error(`store.set failed: ${e.key}`)
    store.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined }
  })
  on('env.get', (_, e: any) => ({ value: (e?.name === 'LOCALAPPDATA' ? state.localAppData : undefined) as never }))
  on('session.info', () => ({ value: { transcriptPath: state.selfPath } as never }))
  on('session.usage', (_, e: any) => {
    if (state.isUsageBroken) throw new Error('usage unavailable')
    if (e?.breakdown) state.breakdownCalls++
    const raw = state.compactWindow ?? state.context.window
    return {
      value: {
        startedAt: state.startedAt,
        context: e?.breakdown ? { ...state.context, breakdown: { rawMaxTokens: raw, maxTokens: raw } } : state.context,
        rateLimits: state.rateLimits,
        ...(state.cost === undefined ? {} : { cost: { usd: state.cost } }),
      } as never,
    }
  })
  on('session.surfaces', () => ({ value: state.surfaces as never }))
  on('ui.panes', () => ({ value: panes }))
  on('ui.open', (_, e) => {
    opened.push(e)
    panes = [...panes.filter(p => p.id !== e.id), { id: e.id, title: e.title ?? e.id, isShown: true, isFocused: false, isPlaced: true }]
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    panes = panes.filter(p => p.id !== e.id)
    return { value: undefined }
  })
  on('ui.log', (_, e) => {
    logs.push(JSON.stringify(e))
    return { value: undefined }
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  const path = (dir: string, name: string) => `${ROOT}/${dir}/${name}`
  return {
    clock,
    store,
    logs,
    reads,
    externalReads,
    lists,
    fetches,
    /** 让某个文件的第 nth 次读取失败 */
    failOn: (dir: string, name: string, nth: number) => {
      const p = `${ROOT}/${dir}/${name}`
      failReads.set(p, (failReads.get(p) ?? new Set()).add(nth))
    },
    failLists,
    /** `${路径}#${第几次读}` → 毫秒：那一次读要等这么久才回来（路径用 ROOT 开头的完整路径） */
    slowReads,
    /** 放进去的存档键写不进去 / 读不出来 */
    failSets,
    failGets,
    opened,
    state,
    panes: () => panes,
    putAbsolute: (path: string, text: string, mtime = opts.now - 1000) => {
      files.set(norm(path), enc.encode(text))
      mtimes.set(norm(path), mtime)
    },
    /** 写入（覆盖）一个文件 */
    put: (dir: string, name: string, text: string, mtime = opts.now - 1000) => {
      files.set(path(dir, name), enc.encode(text))
      mtimes.set(path(dir, name), mtime)
    },
    /** 往文件末尾追加 */
    append: (dir: string, name: string, text: string, mtime = clock.now()) => {
      const old = files.get(path(dir, name)) ?? new Uint8Array()
      const add = enc.encode(text)
      const b = new Uint8Array(old.length + add.length)
      b.set(old)
      b.set(add, old.length)
      files.set(path(dir, name), b)
      mtimes.set(path(dir, name), mtime)
    },
    remove: (dir: string, name: string) => {
      files.delete(path(dir, name))
      mtimes.delete(path(dir, name))
    },
    /** 把一个对话的全部文件搬到另一个项目目录 */
    move: (fromDir: string, toDir: string, id: string) => {
      for (const p of [...files.keys()]) {
        const head = `${ROOT}/${fromDir}/${id}`
        if (p !== `${head}.jsonl` && !p.startsWith(`${head}/`)) continue
        const to = `${ROOT}/${toDir}/${id}${p.slice(head.length)}`
        files.set(to, files.get(p)!)
        mtimes.set(to, mtimes.get(p)!)
        files.delete(p)
        mtimes.delete(p)
      }
    },
    /** 桌面版侧栏的一个会话：sid、它的记录文件、嵌在哪个会话下面（顺带设好 localAppData） */
    meta: (sid: string, clis: string[], up = '', extra: Record<string, unknown> = {}, mtime = opts.now - 1000) => {
      state.localAppData = META_HOME
      const p = `${META_HOME}/Claude-Data/claude_x/claude-code-sessions/acc/org/local_${sid}.json`
      const [cli, ...prior] = clis
      const body: Record<string, unknown> = { sessionId: `local_${sid}`, cliSessionId: cli, priorCliSessionIds: prior }
      if (up) body.spawnedFrom = { sessionId: `local_${up}`, sideSession: true }
      Object.assign(body, extra)
      files.set(p, enc.encode(JSON.stringify(body)))
      mtimes.set(p, mtime)
    },
    size: (dir: string, name: string) => files.get(path(dir, name))?.length ?? -1,
    digests: () => (store.get('digests') ?? {}) as Record<string, any>,
  }
}

export const PANE = {
  plugin: 'usage-bar',
  surface: 'desktop',
  component: 'Pane',
  requestId: 'usage-all',
  props: {
    title: '对话用量',
    isFocused: false,
    bodyColumns: 30,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

export const BAND = {
  plugin: 'usage-bar',
  surface: 'desktop',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 3,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 3 },
    view: {},
  },
} as const

/** 启动会话并等启动时那一轮扫描跑完 */
export const start = async ($: { session: { start: (e: never) => Promise<unknown> } }, w: World) => {
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true } as never)
  await w.clock.settle()
}

/** 文字里第一个 ≈$ 金额 */
export const amount = (text: string | undefined) => {
  const m = /≈\$([0-9]+\.[0-9]{2})/.exec(text ?? '')
  return m ? Number(m[1]) : NaN
}

/** 两个金额差不到一分钱的万分之一 */
export const near = (a: number, b: number) => Math.abs(a - b) < 1e-6

const flatText = (node: any): string => (typeof node === 'string' ? node : (node?.children ?? []).map(flatText).join(''))
/** 桌面端圆环网格里的每一格：每周窗口 `pace-<kind>`、外部工具 `external-N`。
 *  官方引擎的 findAll 只给 Box 留 key，Text 和 Svg 不带 key：按格子的 children 取（Svg、短名 Text、0–2 行说明 Text） */
export type RingCell = { key: string; name: string; pct: string | undefined; lines: string[]; alt: string | undefined; source: string; node: any }
export const ringCells = async (ui: any): Promise<RingCell[]> => {
  const all: any[] = await ui.findAll({})
  return all
    .filter(a => a.type === 'Box' && /^(pace-.+|external-\d+)$/.test(String(a.key)))
    .map(a => {
      const kids: any[] = a.children ?? []
      const svg = kids.find(c => c.type === 'Svg')
      const texts = kids.filter(c => c.type === 'Text')
      const source = String(svg?.props?.source ?? '')
      return {
        key: String(a.key),
        name: flatText(texts[0]),
        pct: /<text[^>]*>([^<]*)<\/text>/.exec(source)?.[1],
        lines: texts.slice(1).map(flatText),
        alt: svg?.props?.alt as string | undefined,
        source,
        node: a,
      }
    })
}
/** 每周窗口格（不含外部工具） */
export const paceCells = async (ui: any) => (await ringCells(ui)).filter(c => c.key.startsWith('pace-'))
