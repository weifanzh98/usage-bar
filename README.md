# usage-bar

**English** · [简体中文](README.zh-CN.md)

A [Claude Code](https://claude.com/claude-code) mod that keeps your usage in view while you work. It adds two things:

- **A one-line band above the prompt.** It shows your account's 5-hour and weekly rate-limit windows, each with a meter, a percentage and a reset countdown, plus the estimated cost of the current conversation and how full its context window is.
- **A "Conversation usage" pane**, opened with `/usage-all`. It lists what each conversation cost (today, last 7 days, last 30 days or all time), broken down by *model · effort*. It also shows how far through each weekly window you are, including per-model windows such as *Fable*, a projection of where the current pace ends, and a trend chart.

Costs are worked out on your computer from the transcripts Claude Code already writes. The only network request goes to Anthropic's own usage endpoint (see [Privacy and network](#privacy-and-network)).

> **The UI text is in Chinese.** The labels below are translated in the tables.

## What it looks like

The band above the prompt:

```
5 小时 ━━━━━━━━ 12% ↻ 2小时05分   本周 ━━━━━━━━ 27% ↻ 6天1小时   本对话 ≈$4.20   上下文 42%
```

The pane (rough sketch; the real one draws thin bars and a line chart):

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
   (folder, total, share of weekly limit,
    tokens, share bar by model · effort)
 ▸ another-project               ≈$1.05
 ＋ 其余 12 个                    ≈$3.30
────────────────────────────────────────
 用量走势 11/30 – 12/6
 (line chart of each weekly window)
```

| Label | Meaning |
| --- | --- |
| `5 小时` / `本周` | 5-hour window / weekly window (all models) |
| `↻ 6天1小时` | time until that window resets (6 days 1 hour) |
| `本对话` | this conversation's estimated cost |
| `上下文` | how much of the model's context window this conversation fills |
| `输出` / `输入` / `缓存读` | output / input / cache-read tokens (in the pane) |
| `今日` / `近 7 天` | today / last 7 days |
| `本周期进度` | this cycle's pace; `用满` used up, `后重置` until reset |
| `日 周 月 全部` | range: today, 7 days, 30 days, all |
| `费用/最近` / `分组` | sort by cost or most recent / group by folder |
| `其余 N 个` / `收起` | show the other N / fold them back |
| `用量走势` | usage trend |

## Requirements

- Claude Code with mod support (hooks modules). Tested on engine versions 2.1.330 to 2.1.334. To see your version, run `claude --version`.
- Works in the desktop app and in the terminal. It has been developed and used on Windows 11 with the desktop app. macOS and Linux use the same settings file, but they have not been tested.
- The rate-limit windows only exist when you sign in with a Claude subscription. With an API key or a gateway, the band shows only the conversation cost.

## Install

1. Get the code. Put it anywhere outside your projects:

   ```sh
   git clone https://github.com/weifanzh98/usage-bar.git
   ```

2. Tell Claude Code to load the folder. Open your user settings file and add an `env` block. If the file already has an `env` block, add these two lines to it.

   - macOS / Linux: `~/.claude/settings.json`

     ```json
     {
       "env": {
         "CLAUDE_CODE_PLUGIN_DIRS": "/Users/<you>/code/usage-bar",
         "CLAUDE_CODE_PLUGIN_DIR_WATCH": "1"
       }
     }
     ```

   - Windows: `C:\Users\<you>\.claude\settings.json`. Write the path with forward slashes.

     ```json
     {
       "env": {
         "CLAUDE_CODE_PLUGIN_DIRS": "C:/Users/<you>/code/usage-bar",
         "CLAUDE_CODE_PLUGIN_DIR_WATCH": "1"
       }
     }
     ```

   `CLAUDE_CODE_PLUGIN_DIRS` is the folder you cloned. `CLAUDE_CODE_PLUGIN_DIR_WATCH` is optional: with it, every open session reloads the mod as soon as a file in that folder changes (handy after `git pull`).

3. Start a new session. Sessions that were already open keep the environment they started with, so restart them once.

   To try it in a single terminal session without touching the settings: `claude --plugin-dir /path/to/usage-bar`.

## Check that it loaded

- After the first reply in a new session, the band appears above the prompt. Until the first response arrives it reads `限额：等待首次响应…` ("limits: waiting for the first response").
- Type `/`: the command list includes `usage-all`.
- If nothing appears, check that the session was started after you edited the settings, and that the path points at the folder that contains `.claude-plugin/plugin.json`. `claude plugin validate /path/to/usage-bar` reports why a folder is refused.

## Use

- **Band.** It is always on. The 5-hour window is green below 50 %, yellow from 50 % and red from 80 %. The weekly window is colored by pace, as in the pane. `上下文` (context) uses the same colors as the 5-hour window; it is hidden until the first reply and again right after a compaction, until the next reply.
- **Cost color.** Every amount (the band's `本对话`, the list in the pane) is colored by how much of your weekly limit it amounts to: no color below 1 %, green from 1 %, yellow from 5 %, red from 15 % (about one day's worth). The rate is this cycle's spend divided by this cycle's percentage, so it calibrates itself. Without a weekly limit the tiers are $1, $10 and $50.
- **Pane.** `/usage-all` opens or closes it in every open conversation; `/usage-all mini` opens a small widget instead.
  - Tiles for today and the last 7 days.
  - **This cycle's pace:** each weekly window (all models and per model) with the percentage used. The marker on the bar is how much of the week has passed. The color is green while on pace, yellow when more than 10 points ahead, and red when the current pace would use it up before the reset. From the second day on there is a projection.
  - **Conversation list:** 6 rows by default, always including the current conversation (highlighted in the accent color and expanded). Expand a row for its folder, whole total, last activity, share of the weekly limit, tokens and a share bar by *model · effort*, including background requests. Side chats (`/btw`) are folded into the conversation they came from. Range tabs, sort by cost or recent, and group by folder (the same folders as the app's sidebar).
  - **Usage trend:** a line chart of each weekly window's measured percentage over one reset cycle or a month, with `‹ ›` to step back and forward. Colors by model: Fable blue, Opus purple, Sonnet / Haiku green, darker for higher effort; background requests grey.
- It is laid out for the narrowest pane (about 30 columns). In a terminal, bars and charts fall back to block characters.
- Thresholds, list length and retention are constants at the top of `hooks/register.tsx`.

## Uninstall

1. Remove the two `CLAUDE_CODE_PLUGIN_DIR...` lines from `settings.json` and restart your sessions.
2. Optional: delete the mod's saved data, `~/.claude/plugins/store/usage-bar_inline-*.json`, and the cloned folder.

## Where the numbers come from

- **Listed usage.** Every API response recorded in `~/.claude/projects/` (main transcripts, subagents and workflow agents) is counted once, for the conversation that made it, on the local calendar day it happened.
- **Cost is an estimate** at API list prices (the table is at the top of `hooks/register.tsx`; Opus 5.5, Fable 5.2 and Haiku 5.5 were checked to the cent against the engine's own ledger). It is not a bill: usage on a subscription plan is not charged in dollars.
- **Background requests** are what the engine's own cost ledger contains but the transcript does not, for example auto-mode safety checks. The engine writes a ledger entry each time it exits cleanly. Each entry is compared only with the usage listed in its own time span, and the difference is shown as `后台请求`. When in doubt the mod counts less, not more:
  - other conversations are settled only when they exit; only the current conversation uses the live figure;
  - a span whose process was killed has no ledger entry, so its background share counts as 0;
  - a side chat continues its parent's ledger, and the parent's part is not charged to it.
- **Context** is the engine's own reading, the same figure as its status line: the last reply's input side (uncached, cache-written and cache-read tokens together) over the model's context window. It drops after a compaction.
- **Rate-limit percentages** are your account's real figures. The engine reports the all-models windows; per-model weekly windows come from the endpoint the app's usage page uses. A newer reading in any conversation is shared with all of them.

## External tools (optional)

If `~/.claude/usage-bar-external.json` exists, the panel shows an extra block below the weekly progress with usage from other services: Cursor (monthly usage, pay-as-you-go), Antigravity (weekly and 5-hour windows per group) and OpenAI (credit grant used, remaining, expiry). Something else has to write that file; the mod reads it once a minute and never writes it. If the file is missing or unreadable, the block is not shown. The format is described in the Chinese README; every service is optional; a service with an `error` keeps showing its last numbers (or shows as unavailable when it has none), and when a reading is over 2 hours old the line under the grid says why (`fetchError`, then the service's `error`, then just the age). An optional `~/.claude/usage-bar-external-refresh.json` (`{"argv": [...]}`) lets the panel run that command in the background to refresh the file while the panel is open: when `fetchedAt` is over an hour old or a window has passed its reset, at most once per 10 minutes per process.

An optional `~/.claude/usage-bar-estimates.json` says which readings are estimates, e.g. `{"claude-limits": false, "cursor": false, "antigravity": false, "openai": true}`; those percentages and amounts get a ≈ prefix. Without the file only an OpenAI reading marked `lagging` counts as an estimate. Claude dollar costs, computed at list prices, always carry ≈.

## Privacy and network

- Transcripts are read for usage metadata: model, token counts, timestamps, working folder and titles. The only message text it reads is the start of the first prompt, which it keeps (up to 40 characters) as a fallback title when a conversation has none.
- Per-conversation summaries, settings and the readings for the trend chart are saved in the mod's own file in `~/.claude/plugins/store/`. Nothing else is written.
- It also reads optional files `~/.claude/usage-bar-external.json` and `usage-bar-estimates.json` (see External tools); if `usage-bar-external-refresh.json` exists it runs the command named there, which is the only program the mod starts.
- **One network request:** `GET https://api.anthropic.com/api/oauth/usage`, for the per-model weekly windows. It is sent through the engine's credential handle: the mod never sees your token, and the engine only sends it to Anthropic's domain. All open sessions together make at most one request every 3 minutes. No other requests, no telemetry.

## Limitations

- The UI is Chinese only.
- Costs are estimates at list prices, not what you are billed.
- Costs only cover conversations on this computer. The rate-limit percentages are account-wide, so use on other computers, the Chat tab or cloud sessions shows up there but not in the cost list.
- Conversations untouched for more than 90 days drop out of the totals.
- The per-model weekly windows come from an endpoint that is not a public API. If Anthropic changes it, those rows stop updating; the all-models windows keep working.
- The trend chart only draws real readings. It starts empty and fills in from the day you install the mod (points are kept for 400 days).
- Tested on Windows only so far.

## Development

```
hooks/register.tsx   the whole mod
types/index.d.ts     state contract
tests/               tests for the engine's test kit (kit.ts is the fake world)
tools/               local checks against your real transcripts (Python 3)
```

The engine binary is not on `PATH` in the desktop app. On Windows (PowerShell, from the repository folder):

```powershell
& (Get-ChildItem "$env:LOCALAPPDATA\Claude-Data\*\claude-code\*\*\claude.exe" | Select-Object -Last 1) plugin validate .
```

```powershell
& (Get-ChildItem "$env:LOCALAPPDATA\Claude-Data\*\claude-code\*\*\claude.exe" | Select-Object -Last 1) plugin test .
```

`validate` checks the load rules and types; `test` runs everything in `tests/`. With the CLI on `PATH`, use `claude plugin validate .` and `claude plugin test .`.

With `CLAUDE_CODE_PLUGIN_DIR_WATCH` on, every save reloads the mod in all sessions, so edit a copy and copy it back once validation and tests pass.

Checks against real data (both read usage numbers only):

- `python tools/reconcile_live.py` compares the summaries the running mod has stored with an independent recomputation from the transcripts (per conversation, day and *model · effort*, subagent usage, ledger entries).
- `python tools/make_real_fixture.py <copy>/tests` turns your real transcripts into a content-free fixture plus a test, so `plugin test` on the copy also checks background requests. Do not commit the two generated files (they are in `.gitignore`).

## License

[MIT](LICENSE)
