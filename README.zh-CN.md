# usage-bar

[English](README.md) · **简体中文**

一个 [Claude Code](https://claude.com/claude-code) mod，干活时随时看到自己的用量：

- **输入框上方一行**：账号的 5 小时和每周限额窗口，带进度条、百分比和重置倒计时；外加本对话的估算费用。
- **「对话用量」面板**（`/usage-all`）：每个对话今天、近 7 天、近 30 天或累计花了多少，按「模型 · effort」拆开；还有每个每周窗口（含「本周·Fable」这类按模型的窗口）走到了哪、按当前速度到重置时会用到多少。

全部在本机根据 Claude Code 自己写的对话记录计算。唯一的联网是向 Anthropic 自家的用量接口问一次限额（见[隐私](#隐私)）。

## 显示什么

### 输入框上方那一行

```
5 小时 ━━━━━━━━ 12% ↻ 2h05m    本周 ━━━━━━━━ 27% ↻ 6d1h    本对话 ≈$4.20 · 输出 85k    今日 ≈$31.50
```

| 项目 | 含义 |
| --- | --- |
| `5 小时` / `本周` | 5 小时窗口、每周窗口（全部模型）。按模型的窗口在面板里看。低于 50% 绿，50% 起黄，80% 起红；`↻` 后面是距离重置的时间。 |
| `本对话` | 本对话的估算费用（加粗；$5 起黄，$20 起红）和输出 token。 |
| `今日` | 今天所有对话的估算费用合计（暗色，仅供参考）。 |

阈值、每页条数、保留天数都是 `hooks/register.tsx` 开头的常量，可以自己改。

### 对话用量面板

输入 `/usage-all` 打开或关闭（`/usage-all mini` 以小组件形式打开），对所有打开的对话同时生效。

- 顶部两格：**今日**、**近 7 天**。
- **本周期进度**：每个每周窗口（全部模型和按模型的）已用多少、这一周时间过了多少；进度条上的竖线是"平均该用到哪"。没超过时间进度为绿，超出 10 个点以上为黄，按当前速度会在重置前用满为红。从第二天起多一行预测，比如「按此速度，重置时约 63%」或「按此速度 21h00m 后用满」。
- 范围：今日 / 7 天 / 30 天 / 全部；按费用或按最近排序；可按文件夹分组（和 app 左侧边栏的分组一致）。
- 每行一个对话，点开看**整场合计**、所在文件夹、最后活动时间、输入 / 输出 / 缓存读 token，以及按「模型 · effort」的份额条，其中包括**后台请求**（见下文）。
- 旁支提问（`/btw`）并进它所属的对话，不单列。
- 按最窄的面板宽度（约 30 格）排版。

## 安装

要求：支持 mod（hooks 模块）的 Claude Code。开发和测试环境是 Windows 11 桌面版、引擎 2.1.330–2.1.334。

1. 下载代码：

   ```sh
   git clone https://github.com/weifanzh98/usage-bar.git
   ```

2. 加载。

   - **所有会话（含桌面版）**：在 `~/.claude/settings.json`（Windows 上是 `C:\Users\<你>\.claude\settings.json`）里加上这个文件夹：

     ```json
     {
       "env": {
         "CLAUDE_CODE_PLUGIN_DIRS": "C:/path/to/usage-bar",
         "CLAUDE_CODE_PLUGIN_DIR_WATCH": "1"
       }
     }
     ```

     `CLAUDE_CODE_PLUGIN_DIR_WATCH` 可选：文件夹里的文件一改，所有会话自动重新加载。加完后把已经打开的会话重启一次。

   - **只在一个终端会话里用**：`claude --plugin-dir /path/to/usage-bar`。

3. 随便发一条消息。第一次回复后输入框上方就会出现那一行；输入 `/usage-all` 打开面板。

卸载：把设置里的这个文件夹删掉，重启即可。

## 数字怎么来的

- **列出的用量**：`~/.claude/projects/` 里记录的每一条 API 回复（主对话、子代理、工作流子代理）只算一次，记到发起它的对话、它发生的本地日期。
- **费用是估算**，按 API 标价算（价格表在 `hooks/register.tsx` 开头；Opus 5.5、Fable 5.2、Haiku 5.5 已和引擎自己的账本逐项核对，分毫不差）。不是账单：订阅套餐内的用量本来就不按美元收费。
- **后台请求**是引擎自己的总账里有、对话记录里没有的部分（例如自动模式的安全检查）。引擎每次正常退出时写下一笔总账，每笔只和它那一段时间里列出的用量比，多出来的显示为「后台请求」。拿不准时宁可少算：
  - 别的对话要等它退出时才结算，正在跑的只有本对话用实时数字；
  - 进程被强杀的那一段没有总账，它的后台部分算 0；
  - 旁支提问接着父对话的账本记，父对话已经记到的部分不算在旁支头上。
- **限额百分比**是账号的真实数字：「全部模型」的窗口来自引擎，按模型的每周窗口来自 app 用量页用的同一个 Anthropic 接口。哪个对话拿到新读数就共享给所有对话。
- **统计不到的**：Chat 标签页、云端会话、90 天以上没动过的对话。

## 隐私

- 对话记录只读用量信息（模型、token 数、时间、标题）；除了第一句提问（没有标题时拿来当标题），不读对话内容。
- 每个对话的统计摘要存在 mod 自己的存档文件里（`~/.claude/plugins/store/`）。
- 唯一的网络请求是 `GET https://api.anthropic.com/api/oauth/usage`，通过引擎代持的登录凭证发出：mod 看不到凭证本身，引擎也只肯把它发给 Anthropic 的域名。所有会话合起来最多每 3 分钟一次。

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
