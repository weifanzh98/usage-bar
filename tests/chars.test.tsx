// 对话记录里的文字不可信：带控制字符的标题不该让整个面板画不出来。
import { expect, test } from 'claude-code/testing'

import { PANE, asst, line, start, title, world } from './kit'

const NOW = Date.parse('2026-12-02T12:00:00.000Z')
const SELF = 'aaaaaaaa-0000-0000-0000-000000000001'
const OTHER = 'bbbbbbbb-0000-0000-0000-000000000002'
const HOUR = 3600_000
const chr = (code: number) => String.fromCharCode(code)
const hasControl = (s: string) => [...s].some(ch => ch.charCodeAt(0) < 0x20 || (ch.charCodeAt(0) >= 0x7f && ch.charCodeAt(0) <= 0x9f))

test('标题、文件夹、模型名里的控制字符不会让整个面板画不出来', async ($, on) => {
  const w = world(on, { now: NOW, self: SELF })
  w.put(
    'proj-a',
    `${SELF}.jsonl`,
    line(title(SELF, `${chr(27)}[31m红色${chr(0)}标题${chr(0x9b)}`)) +
      line(asst(SELF, 'm0', NOW - HOUR, { output: 50_000 }, { cwd: `C:/x/文件${chr(7)}夹`, effort: `hi${chr(27)}gh` })),
  )
  // 没有标题、第一句话里带控制字符
  w.put(
    'proj-a',
    `${OTHER}.jsonl`,
    line({ type: 'user', message: { content: `${chr(27)}[1mls -la${chr(127)} 输出` }, sessionId: OTHER }) +
      line(asst(OTHER, 'm1', NOW - HOUR, { output: 50_000 })),
  )
  await start($, w)

  for (const surface of ['desktop', 'terminal'] as const) {
    for (const placement of ['dock', 'widget'] as const) {
      const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, placement } })
      const text = ((await ui.findAll({}))[0]?.text ?? '') as string
      await ui.unmount()
      expect(text).toContain('红色 标题')
      expect(text).toContain('ls -la')
      expect(hasControl(text)).toBe(false)
    }
  }
  // 展开的详情里有文件夹名和“模型 · effort”
  const ui = await $.ui.mount(PANE)
  const text = ((await ui.findAll({}))[0]?.text ?? '') as string
  await ui.unmount()
  expect(text).toContain('文件 夹')
  expect(text).toContain('hi gh')
  expect(w.logs).toEqual([])
})
