import { expect, it } from 'vitest'
import { styleMarks } from './marks'

it('将文风命中映射为保留原文偏移的稿纸标记', () => {
  expect(styleMarks([
    { id: 'a', ruleId: 'stock-phrases', start: 2, end: 4, severity: 'hint' },
    { id: 'b', ruleId: 'repeated-contrast', start: 8, end: 14, severity: 'suggestion' },
  ])).toEqual([
    { id: 'style:a', start: 2, end: 4, cls: 'mk-style' },
    { id: 'style:b', start: 8, end: 14, cls: 'mk-style mk-style-strong' },
  ])
})
