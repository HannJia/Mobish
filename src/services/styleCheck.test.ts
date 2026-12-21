import { describe, expect, it } from 'vitest'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { analyzeProseMetrics, checkChapterStyle, splitStyleParagraphs } from './styleCheck'

describe('checkChapterStyle', () => {
  it('空文本和极短文本返回完整的零值统计', () => {
    const report = checkChapterStyle('empty', '')
    expect(report.metrics).toMatchObject({ charCount: 0, paragraphCount: 0, sentenceCount: 0, dialogueRatio: 0, abstractPerThousand: 0, connectorPerThousand: 0 })
    expect(Object.values(report.metrics).some(value => typeof value === 'number' && !Number.isFinite(value))).toBe(false)
    expect(analyzeProseMetrics('。').sentenceCount).toBe(0)
  })

  it('统计纯对白的对白占比和段落句子长度', () => {
    const metrics = analyzeProseMetrics('“你来了。”\n“我来了。”')
    expect(metrics.paragraphCount).toBe(2)
    expect(metrics.sentenceCount).toBe(2)
    expect(metrics.dialogueRatio).toBeGreaterThan(80)
  })

  it('能识别句式节奏、抽象词和连接词密度', () => {
    const content = Array.from({ length: 30 }, () => '因此感觉一切都很复杂。').join('')
    const metrics = analyzeProseMetrics(content)
    expect(metrics.sentenceLengthStdDev).toBe(0)
    expect(metrics.abstractPerThousand).toBeGreaterThan(0)
    expect(metrics.connectorPerThousand).toBeGreaterThan(0)
    expect(metrics.observations.some(item => item.includes('抽象'))).toBe(true)
  })

  it.each([
    ['套话', '她不由得低头，不禁笑了。', '她低头笑了。', 2],
    ['重复句式', '来的不是哥哥，而是送信人。\n他停在门口。\n那不是雨声，而是马蹄。', '来的不是哥哥，而是送信人。', 2],
    ['段尾总结', '门没关。她终于明白了。', '她终于明白了。门没关。', 1],
    ['修饰堆叠', '她轻轻、缓缓地关上沉重的门。', '她轻轻推门。她缓缓走近沉重的桌子。', 3],
    ['比喻密集', '他好像在笑，仿佛没看见她，声音宛如叹气。', '他好像在笑，仿佛没看见她。\n声音宛如叹气。', 3],
  ] as const)('检查%s的命中条件', (category, positive, negative, count) => {
    expect(checkChapterStyle('c1', positive).counts[category]).toBe(count)
    expect(checkChapterStyle('c1', negative).hits.some(hit => hit.category === category)).toBe(false)
  })

  it('只在相邻三段内归并同一种句式', () => {
    const content = '他仿佛没有听见一般。\n她与其说在等人，不如说在躲雨。\n他仿佛没有看见一样。\n她转身。\n她关门。\n他仿佛没有睡醒一般。'
    const { hits } = checkChapterStyle('c1', content)
    expect(hits.map(hit => hit.quote)).toEqual(['仿佛没有听见一般', '仿佛没有看见一样'])
  })

  it('保留 CRLF 和 emoji 前后的 UTF-16 偏移，按段判定对白', () => {
    const content = '😀“他不禁回头。”不由得笑了。\r\n「🙂她不禁开口\r\n他不由得停住。」'
    const report = checkChapterStyle('c1', content)
    expect(report.hits.map(hit => hit.inDialogue)).toEqual([true, false, true, false])
    expect(report.hits.map(hit => hit.start)).toEqual([4, content.indexOf('不由得'), content.lastIndexOf('不禁'), content.lastIndexOf('不由得')])
    expect(splitStyleParagraphs(content).map(paragraph => paragraph.start)).toEqual([0, content.indexOf('「'), content.indexOf('他不由得停住')])
    for (const hit of report.hits) expect(content.slice(hit.start, hit.end)).toBe(hit.quote)
    expect(report.sourceVersionId).toBe(buildAnalysisSourceVersionId(content))
  })

  it('忽略指定原文并提示每处个人替换', () => {
    const report = checkChapterStyle('c1', '她不禁低头。他不禁低头。', { ignoredTerms: ['不禁'], replacements: [{ from: '低头', to: '垂下眼' }] })
    expect(report.hits.map(hit => hit.quote)).toEqual(['低头', '低头'])
    expect(report.counts).toEqual({ 个人替换: 2 })
    expect(report.hits[0]).toMatchObject({
      ruleId: 'personal-replacement', severity: 'hint',
      reason: '你通常把「低头」改成「垂下眼」',
    })
  })

  it('统计常用词并排除停用词和数字', () => {
    const report = checkChapterStyle('c1', '我们 月亮 我们 月亮 12345')
    expect(report.frequentWords).toEqual([{ word: '月亮', count: 2, perThousand: 153.85 }])
    expect(report.chapterId).toBe('c1')
  })
})
