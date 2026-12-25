import { expect, it } from 'vitest'
import { draftStopReason } from './qualityControl'
import { parseReviewFindings } from './reconstructionFindings'

it('留下正常短段，拦截占位符、长段重复与模型循环', () => {
  expect(draftStopReason('等等。\n等等。')).toBe('')
  expect(draftStopReason('门开了。\n【待补充】')).toContain('占位')
  expect(draftStopReason(('我'.repeat(90) + '\n').repeat(2))).toContain('长段')
  expect(draftStopReason('潮水从桥洞下面缓慢地退了出去。'.repeat(8))).toContain('循环')
})

it('没有原文引文时，即使替换语句在本章出现也不能当作证据', () => {
  for (const detail of ['替换正文：「明天有雨」', '修改建议：\n可改成「明天有雨」', '原文证据：无\n替换正文：「明天有雨」']) {
    const [finding] = parseReviewFindings({ chapterId: 'c', sourceVersionId: 'v', content: '明天有雨。',
      report: '## 必改问题\n1. [天气] 有误\n' + detail })
    expect(finding.evidence).toEqual([])
    expect(finding.quotedText).toBeUndefined()
    expect(finding.replacementText).toBeUndefined()
  }
})
