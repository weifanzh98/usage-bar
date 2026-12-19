# usage-bar

[English](README.md) · **简体中文**

一个 [Claude Code](https://claude.com/claude-code) mod，干活时随时看到自己的用量。它加了两样东西：

- **输入框上方一行**：账号的 5 小时和每周限额窗口，各带进度条、百分比和重置倒计时；后面是本对话的估算费用和上下文用了多少。
- **「对话用量」面板**，用 `/usage-all` 打开：每个对话今天、近 7 天、近 30 天或累计花了多少，按「模型 · effort」拆开；每个每周窗口（含「Fable」这类按模型的窗口）走到了哪、按当前速度到重置时会怎样；还有走势图。

费用在你自己的电脑上，根据 Claude Code 本来就会写的对话记录算出来。唯一的联网是向 Anthropic 自家的用量接口问限额（见[隐私和联网](#隐私和联网)）。

## 长什么样

输入框上方那一行：

```
5 小时 ━━━━━━━━ 12% ↻ 2小时05分   本周 ━━━━━━━━ 27% ↻ 6天1小时   本对话 ≈$4.20   上下文 42%
```

面板（示意；实际是细线进度条和折线图）：

```
 今日 ≈$12.40            近 7 天 ≈$86.10
────────────────────────────────────────
 本周期进度
 全部模型 ━━━━━━━━│━━━━━━━━━━━━━━   27%
 Fable    ━━━━━│━━━━━━━━━━━━━━━━━   18%
 约 1天22小时 用满 · 5天20小时 后重置
────────────────────────────────────────
 日 周 月 全部      费用/最近   分组
 ▾ my-project                    ≈$4.20
   （文件夹、整场合计、周额度占比、
     token、按「模型 · effort」的份额条）
 ▸ another-project               ≈$1.05
 ＋ 其余 12 个                    ≈$3.30
────────────────────────────────────────
 用量走势 11/30 – 12/6
 （每个每周窗口的折线）
```

## 要求

- 支持 mod（hooks 模块）的 Claude Code。测试过的引擎版本是 2.1.330 到 2.1.334，用 `claude --version` 查自己的版本。
- 桌面版和终端都能用。开发和日常使用都在 Windows 11 桌面版上；macOS、Linux 用的是同一个设置文件，但还没测过。
- 限额窗口只有用 Claude 订阅登录时才有。用 API 密钥或网关时，这一行只显示本对话的费用。

## 安装

1. 下载代码，放在项目文件夹以外的任意位置：

   ```sh
   git clone https://github.com/weifanzh98/usage-bar.git
   ```

2. 让 Claude Code 加载这个文件夹。打开用户设置文件，加一个 `env` 块；文件里已经有 `env` 的话，把这两行加进去。

   - macOS / Linux：`~/.claude/settings.json`

     ```json
     {
       "env": {
         "CLAUDE_CODE_PLUGIN_DIRS": "/Users/<你>/code/usage-bar",
         "CLAUDE_CODE_PLUGIN_DIR_WATCH": "1"
       }
     }
     ```

   - Windows：`C:\Users\<你>\.claude\settings.json`，路径用正斜杠写。

     ```json
     {
       "env": {
         "CLAUDE_CODE_PLUGIN_DIRS": "C:/Users/<你>/code/usage-bar",
         "CLAUDE_CODE_PLUGIN_DIR_WATCH": "1"
       }
     }
     ```

   `CLAUDE_CODE_PLUGIN_DIRS` 填你 clone 下来的文件夹。`CLAUDE_CODE_PLUGIN_DIR_WATCH` 可选：开着时，这个文件夹里的文件一改，所有打开的会话立刻重新加载（`git pull` 之后很方便）。

3. 新开一个会话。已经开着的会话沿用启动时的环境，要重启一次。

   不想改设置、只在一个终端会话里试：`claude --plugin-dir /path/to/usage-bar`。

## 确认加载成功

- 新会话第一次回复之后，输入框上方出现那一行。第一次回复之前显示「限额：等待首次响应…」。
- 输入 `/`，命令列表里有 `usage-all`。
- 什么都没有时：确认会话是在改完设置之后才启动的，并且路径指向的是含有 `.claude-plugin/plugin.json` 的那个文件夹。`claude plugin validate /path/to/usage-bar` 会说明文件夹为什么被拒绝加载。

## 使用

- **输入框上方那一行**一直显示。5 小时窗口低于 50% 绿，50% 起黄，80% 起红；每周窗口按节奏上色，和面板里一样。「上下文」是本对话占模型上下文窗口的比例，颜色和 5 小时窗口一样；第一次回复之前、刚压缩完到下一次回复之前不显示。输出、输入、缓存读在面板的详情卡里。
- **金额颜色**：所有金额（那一行的「本对话」、面板列表）按它相当于多少周额度上色：不到 1% 不上色，1% 起绿，5% 起黄，15%（大约一天的额度）起红。换算比例是这一轮已花的钱 ÷ 这一轮已用的百分比，会自己校准。没有每周限额时按 $1 / $10 / $50 分档。
- **面板**：`/usage-all` 在所有打开的对话里同时打开或关闭；`/usage-all mini` 以小组件形式打开。
  - 顶部两格：今日、近 7 天。
  - **本周期进度**：每个每周窗口（全部模型和按模型的）已用多少。进度条上的竖线是这一周时间过了多少。没超过时间进度为绿，超出 10 个点以上为黄，按当前速度会在重置前用满为红。从第二天起多一行预测。
  - **对话列表**：默认列 6 个，当前对话一定在其中（用强调色标出并默认展开）。点开一行看所在文件夹、整场合计、最后活动时间、周额度占比、token，以及按「模型 · effort」的份额条（含后台请求）。旁支提问（`/btw`）并进它所属的对话。可切换范围（日 / 周 / 月 / 全部）、按费用或最近排序、按文件夹分组（和 app 左侧边栏一致）。「＋ 其余 N 个」全部列出，「－ 收起」收回。
  - **用量走势**：每个每周窗口实测百分比的折线图，看一轮或一个月，`‹ ›` 往前往后翻。按模型定色：Fable 蓝、Opus 紫、Sonnet / Haiku 绿，effort 越高越深；后台请求灰。
- 按最窄的面板宽度（约 30 格）排版。终端里进度条和走势图用方块字代替。
- 阈值、列表长度、保留天数都是 `hooks/register.tsx` 开头的常量，可以自己改。

## 卸载

1. 从 `settings.json` 里删掉那两行 `CLAUDE_CODE_PLUGIN_DIR...`，重启会话。
2. 可选：删掉 mod 的存档 `~/.claude/plugins/store/usage-bar_inline-*.json` 和 clone 下来的文件夹。

## 数字怎么来的

- **列出的用量**：`~/.claude/projects/` 里记录的每一条 API 回复（主对话、子代理、工作流子代理）只算一次，记到发起它的对话、它发生的本地日期。
- **费用是估算**，按 API 标价算（价格表在 `hooks/register.tsx` 开头；Opus 5.5、Fable 5.2、Haiku 5.5 已和引擎自己的账本逐项核对，分毫不差）。不是账单：订阅套餐内的用量本来就不按美元收费。
- **后台请求**是引擎自己的总账里有、对话记录里没有的部分（例如自动模式的安全检查）。引擎每次正常退出时写下一笔总账，每笔只和它那一段时间里列出的用量比，多出来的显示为「后台请求」。拿不准时宁可少算：
  - 别的对话要等它退出时才结算，正在跑的只有本对话用实时数字；
  - 进程被强杀的那一段没有总账，它的后台部分算 0；
  - 旁支提问接着父对话的账本记，父对话已经记到的部分不算在旁支头上。
- **上下文**是引擎自己的读数，和它的状态栏同一个数：最近一次回复的输入侧（未缓存、写缓存、读缓存合计）÷ 模型的上下文窗口。压缩后会变小。
- **限额百分比**是账号的真实数字：「全部模型」的窗口来自引擎，按模型的每周窗口来自 app 用量页用的那个接口。哪个对话拿到新读数就共享给所有对话。

## 外部工具（可选）

`~/.claude/usage-bar-external.json` 存在时，面板在「本周期进度」下面多一块「外部工具」，显示别的服务的用量：Cursor（本月已用、按量付费）、Antigravity（每组每周和 5 小时窗口）、OpenAI（赠额已用、剩余、到期）。这个文件要你自己用别的程序写，mod 每分钟读一次，只读不写；文件不存在或读不懂时这一块不出现。格式：

```json
{
  "cursor": { "readAt": "2026-12-17T16:00:00Z", "usedPercent": 40, "resetsAt": "2027-01-08T00:00:00Z",
              "payAsYouGo": { "usedCents": 0, "limitCents": 20000 } },
  "antigravity": { "readAt": "…", "buckets": [ { "id": "gemini-weekly", "remainingFraction": 0.09, "resetAt": "…" },
                                               { "id": "gemini-5h", "remainingFraction": 1, "resetAt": "…" } ] },
  "openai": { "readAt": "…", "spentUsd": 12.5, "grantUsd": 100, "grantExpires": "2026-12-31", "lagging": true }
}
```

每一样都可以缺。某一样带 `error`（一句大白话的原因）时：还有数字的照常显示，没有数字的显示「读不到」。顶层可以有 `fetchedAt`（这份文件取回的时间）和 `fetchError`（整份取不到的原因）。哪一样的 `readAt` 超过 2 小时，网格下面写一行为什么旧：先写 `fetchError`，没有就写那一样的 `error`，都没有就写读数多久前。重置时间已经过了、新读数还没到的窗口，圈下写「已重置」。`lagging` 为真表示花费数可能滞后，剩余写成「剩约」。只写日期的到期日算到那天本地时间结束。

另有一个可选文件 `~/.claude/usage-bar-estimates.json`，标明哪些数算估算，比如 `{"claude-limits": false, "cursor": false, "antigravity": false, "openai": true}`。为 true 的那几项，百分比和金额前面带 ≈。没有这个文件时，只有带 `lagging` 的 OpenAI 算估算。按标价算出来的 Claude 美元费用本来就一律带 ≈。

想让面板自己把这个文件取回来，可以再放一个 `~/.claude/usage-bar-external-refresh.json`：`{"argv": ["程序", "参数", …]}`。面板开着时，`fetchedAt` 超过 1 小时、或者有窗口已经过了重置时间，mod 就在后台跑一次这条命令（同一个进程 10 分钟内最多一次，不卡界面），跑完重读文件。没有这个文件就不跑。

## 隐私和联网

- 对话记录只读用量信息：模型、token 数、时间、工作文件夹、标题。读到的对话内容只有第一句提问的开头：对话没有标题时，保留最多 40 个字当标题。
- 每个对话的统计摘要、设置、走势图用的读数，都存在 mod 自己的存档文件里（`~/.claude/plugins/store/`），不写别的文件。
- 另外只读两个可选文件 `~/.claude/usage-bar-external.json`、`usage-bar-estimates.json`（见「外部工具」），不读里面没用到的字段。放了 `usage-bar-external-refresh.json` 的，会按上面说的时机跑里面写的那条命令；这是 mod 唯一会起的程序。
- **只有一个网络请求**：`GET https://api.anthropic.com/api/oauth/usage`，用来拿按模型的每周窗口。它通过引擎代持的登录凭证发出：mod 看不到凭证本身，引擎也只肯把它发给 Anthropic 的域名。所有打开的会话合起来最多每 3 分钟一次。没有别的请求，不上报任何数据。

## 局限

- 界面只有中文。
- 费用是按标价的估算，不是实际账单。
- 费用只统计这台电脑上的对话。限额百分比是整个账号的，所以在别的电脑、Chat 标签页、云端会话里的用量会体现在百分比上，但不会出现在费用列表里。
- 90 天以上没动过的对话不再计入。
- 按模型的每周窗口来自一个非公开接口，Anthropic 一改，这几行就不再更新；「全部模型」的窗口不受影响。
- 走势图只画实测读数，装上那天起才开始有线（读数保留 400 天）。
- 目前只在 Windows 上测过。

## 开发

```
hooks/register.tsx   全部逻辑
types/index.d.ts     状态的类型契约
tests/               引擎测试工具上跑的测试（kit.ts 是测试用的假世界）
tools/               用本机真实记录做的核对（Python 3）
```

桌面版的引擎不在 `PATH` 里。Windows 上在仓库文件夹里用 PowerShell 运行：

```powershell
& (Get-ChildItem "$env:LOCALAPPDATA\Claude-Data\*\claude-code\*\*\claude.exe" | Select-Object -Last 1) plugin validate .
```

```powershell
& (Get-ChildItem "$env:LOCALAPPDATA\Claude-Data\*\claude-code\*\*\claude.exe" | Select-Object -Last 1) plugin test .
```

`validate` 检查加载规则和类型，`test` 跑 `tests/` 里的全部测试。命令行版的 `claude` 在 `PATH` 里时，直接用 `claude plugin validate .` 和 `claude plugin test .`。

开着 `CLAUDE_CODE_PLUGIN_DIR_WATCH` 时，每次保存都会让所有会话重新加载，所以请复制一份去改，校验和测试都过了再整份拷回来。

用真实数据核对（两者都只读用量数字）：

- `python tools/reconcile_live.py`：拿正在运行的 mod 存下的摘要，和从记录文件独立算出的结果逐项比（每个对话、每天、每个「模型 · effort」、子代理用量、每笔总账）。
- `python tools/make_real_fixture.py <副本>/tests`：把本机真实记录做成不含对话内容的测试数据和一条测试，对副本跑 `plugin test` 时连后台请求一起核对。生成的两个文件不要提交（已写进 `.gitignore`）。

## 许可证

[MIT](LICENSE)
