# usage-bar

**English** · [简体中文](README.zh-CN.md)

A [Claude Code](https://claude.com/claude-code) mod that keeps your usage in view while you work:

- **A one-line band above the prompt** — the 5-hour and weekly rate-limit windows of your account with a meter, percentage and reset countdown, plus the estimated cost of the current conversation.
- **A "Conversation usage" pane** (`/usage-all`) — what each conversation has cost today, in the last 7 or 30 days, or in total, with a per-model / per-effort breakdown, plus how far through each weekly window you are (including per-model windows such as *Fable*), where you will end up at the current pace, and a line chart of each window over a reset cycle or a month.

Everything is computed locally from the transcripts Claude Code already writes. Nothing leaves your machine except one request to Anthropic's own usage endpoint (see [Privacy](#privacy)).

## What it shows

### Band above the prompt

```
5 小时 ━━━━━━━━ 12% ↻ 2h05m    本周 ━━━━━━━━ 27% ↻ 6d1h    本对话 ≈$4.20 · 输出 85k    今日 ≈$31.50
```

| Item | Meaning |
| --- | --- |
| `5 小时` / `本周` | 5-hour window and weekly window (all models). Per-model windows are in the pane. The 5-hour window is green below 50 %, yellow from 50 %, red from 80 %; the weekly window is colored by pace, as in the pane. `↻` is the time until reset. |
| `本对话` | Estimated cost of this conversation and its output tokens. Bold; colored by how much of your weekly limit it amounts to: plain below 1 %, green from 1 %, yellow from 5 %, red from 15 % (about a day's worth). The rate is this cycle's spend divided by this cycle's percentage, so it calibrates itself. Without a weekly limit (API billing): plain below $1, green from $1, yellow from $10, red from $50. |
| `今日` | Estimated cost of all conversations today (dimmed, for reference). |

> The UI text is in Chinese. The thresholds, list length and retention period are constants at the top of `hooks/register.tsx`.

### Conversation usage pane

Open or close it with `/usage-all` (`/usage-all mini` opens a small widget instead). The toggle applies to every open conversation.

- Tiles for **today** and **last 7 days**.
- **This week's pace** — for each weekly window (all models and per-model): the percentage used, on a bar whose marker shows how much of the week has elapsed (the even-pace point). Green while on pace, yellow when more than 10 points ahead, red when the current pace would use it up before the reset. From the second day on it also shows a projection, e.g. `按此速度重置时约 63%` (≈ 63 % at reset) or `约 21小时 用满 · 3天12小时 后重置` (used up in 21 h, resets in 3 days 12 h).
- Amounts in the list follow the same rule as `本对话`. An expanded row shows its whole total and its share of a week's limit (`周额度 22%`); both are colored by that share, with the same four tiers. The share bar and the trend chart color by model: Fable blue, Opus purple, Sonnet / Haiku green, darker for higher effort; background requests grey. The accent color marks only the current conversation.
- The list shows 6 conversations by default (the current one always among them) so the trend chart at the bottom stays in view; `＋ 其余 N 个` lists the rest and `－ 收起` folds them back.
- Range tabs (`日` today, `周` 7 days, `月` 30 days, `全部` all); sort by cost or by most recent; optionally group by folder (the same folders as the app's sidebar).
- Each row is one conversation; expand it to see its folder, **whole total**, last activity, share of the weekly limit, input / output / cache-read tokens, and a share bar by *model · effort*, including **background requests** (see below).
- Side chats (`/btw`) are folded into the conversation they came from.
- **Usage trend** at the bottom — a line chart of each weekly window's measured percentage. `周期` shows one reset cycle (with the even-pace diagonal and, for the current cycle, a dotted line to where the current pace ends), `月` shows a month with each reset marked and the peak it reached; `‹ ›` steps back and forward. Hover a point to see its time and value. Only real readings are drawn: the mod stores a point whenever a window's whole percentage changes, so the chart starts empty and fills in from the day you install it (kept for 400 days). In a terminal it is a row of block characters per window.
- Laid out for the narrowest pane width (about 30 columns).

## Install

Requirements: a Claude Code version that supports mods (hooks modules); developed and tested on engine 2.1.330–2.1.334, on Windows 11 with the desktop app.

1. Get the code:

   ```sh
   git clone https://github.com/weifanzh98/usage-bar.git
   ```

2. Load it.

   - **Every session, including the desktop app** — add the folder to `~/.claude/settings.json` (on Windows `C:\Users\<you>\.claude\settings.json`):

     ```json
     {
       "env": {
         "CLAUDE_CODE_PLUGIN_DIRS": "C:/path/to/usage-bar",
         "CLAUDE_CODE_PLUGIN_DIR_WATCH": "1"
       }
     }
     ```

     `CLAUDE_CODE_PLUGIN_DIR_WATCH` is optional: it reloads the mod in every session when a file in the folder changes. Restart open sessions once after adding this.

   - **One terminal session** — `claude --plugin-dir /path/to/usage-bar`.

3. Send any message. The band appears above the prompt after the first response; type `/usage-all` to open the pane.

To uninstall, remove the folder from the setting and restart.

## How the numbers are made

- **Listed usage.** Every API response recorded in `~/.claude/projects/` — main transcripts, subagents and workflow agents — is counted once, for the conversation that made it, on the local calendar day it happened.
- **Cost is an estimate** at API list prices (table at the top of `hooks/register.tsx`; Opus 5.5, Fable 5.2 and Haiku 5.5 were checked to the cent against the engine's own ledger). It is not a bill: usage on a subscription plan is not charged in dollars.
- **Background requests** are what the engine's own cost ledger contains but the transcript does not (for example auto-mode safety checks). The engine writes a ledger entry each time it exits cleanly; each entry is compared only with the usage listed in its own time span, and the difference is shown as `后台请求`. When in doubt the mod under-counts rather than over-counts:
  - other conversations are settled only when they exit; only the current conversation uses the live figure;
  - a span whose process was killed has no ledger entry, so its background share counts as 0;
  - a side chat continues its parent's ledger, and the parent's part is not charged to it.
- **Rate-limit percentages** are your account's real figures. The engine reports the all-models windows; per-model weekly windows come from the same Anthropic endpoint the app's usage page uses. A newer reading in any conversation is shared with all of them.
- **Not counted:** the Chat tab, cloud sessions, and conversations untouched for more than 90 days.

## Privacy

- Transcripts are read for usage metadata only (model, token counts, timestamps, titles); the mod never reads message text beyond the first prompt, which it uses as a fallback title.
- Per-conversation summaries and the rate-limit readings for the trend chart are kept in the mod's own store file in `~/.claude/plugins/store/`.
- The only network request is `GET https://api.anthropic.com/api/oauth/usage`, made through the engine's credential handle: the mod never sees your token, and the engine only sends it to Anthropic's domain. All sessions together make at most one request every 3 minutes.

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

- `python tools/reconcile_live.py` — compares the summaries the running mod has stored with an independent recomputation from the transcripts (per conversation, day and *model · effort*, subagent usage, ledger entries).
- `python tools/make_real_fixture.py <copy>/tests` — turns your real transcripts into a content-free fixture plus a test, so `plugin test` on the copy also checks background requests. Do not commit the two generated files (they are in `.gitignore`).

## License

[MIT](LICENSE)
