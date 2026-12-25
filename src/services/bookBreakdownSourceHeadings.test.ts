import { describe, expect, it } from 'vitest'
import { makeBreakdownSource, manuscriptBreakdownSource, quoteContext, scanBookHeadings } from './bookBreakdownSource'

describe('scanBookHeadings', () => {
  it('识别卷章标题并保留原始标题行的 UTF-16 区间', () => {
    const lines = ['😀 前言', '  第 3 卷 风起  ', '第 12 章 夜渡', '第十二章', 'Chapter 3', '## 第一章']
    const text = lines.join('\r\n')
    const headings = scanBookHeadings(text)
    expect(headings.map(({ title, kind, volume }) => [title, kind, volume])).toEqual([
      ['第 3 卷 风起', 'volume', '第 3 卷 风起'],
      ['第 12 章 夜渡', 'chapter', '第 3 卷 风起'],
      ['第十二章', 'chapter', '第 3 卷 风起'],
      ['Chapter 3', 'chapter', '第 3 卷 风起'],
      ['第一章', 'chapter', '第 3 卷 风起'],
    ])
    let lineStart = lines[0].length + 2
    headings.forEach((heading, index) => {
      const line = lines[index + 1]
      expect(heading).toMatchObject({ lineStart, lineEnd: lineStart + line.length })
      lineStart += line.length + 2
    })
  })

  it('拆书仍以卷首标记卷标题下的正文', () => {
    const text = '第一卷 风起\n卷首正文\n## 夜渡\n章节正文'
    const source = makeBreakdownSource('旧稿', text, { kind: 'file' })
    expect(source.sections.map(section => [section.volume, section.title, section.blocks.map(block => text.slice(block.start, block.end))])).toEqual([
      ['第一卷 风起', '卷首', ['卷首正文']],
      ['第一卷 风起', '夜渡', ['章节正文']],
    ])
  })
})

describe('quoteContext', () => {
  const locate = (source: ReturnType<typeof makeBreakdownSource>, quote: string) => {
    const start = source.text.indexOf(quote), end = start + quote.length
    return { start, end, sectionKey: source.sections.find(item => item.blocks.some(block => block.start <= start && block.end >= end))!.key }
  }

  it('前后文停在本章，不带出相邻章的正文和章名', () => {
    const source = makeBreakdownSource('盐井灯', '第一章 欠条\n灯灭了。\n第二章 过秤\n天亮了。葛三爷过了秤。沈砚没说话。\n第三章 假印\n印是假的。', { kind: 'file' })
    expect(quoteContext(source, locate(source, '葛三爷过了秤。'), 180)).toEqual({ before: '天亮了。', after: '沈砚没说话。' })
    expect(quoteContext(source, locate(source, '葛三爷过了秤。'), 2)).toEqual({ before: '了。', after: '沈砚' })
    expect(quoteContext(source, locate(source, '天亮了。'), 180).before).toBe('')
  })

  it('书稿按章取，没有章节的原文照常跨段', () => {
    const novel = { id: 'n', title: '书', volumes: [], chapters: [{ id: 'c1', chapterIndex: 0, title: '一', content: '上一章。' },
      { id: 'c2', chapterIndex: 1, title: '二', content: '开头。结尾。' }] } as unknown as Parameters<typeof manuscriptBreakdownSource>[0]
    const book = manuscriptBreakdownSource(novel)
    expect(quoteContext(book, locate(book, '开头。'), 180)).toEqual({ before: '', after: '结尾。' })
    const plain = makeBreakdownSource('随笔', Array.from({ length: 8 }, (_, index) => `第${index}段${'字'.repeat(900)}。`).join('\n'), { kind: 'file' })
    expect(plain.sections.length).toBeGreaterThan(1)
    const start = plain.sections[1].blocks[0].start
    expect(quoteContext(plain, { start, end: start + 3, sectionKey: plain.sections[1].key }, 50).before).toHaveLength(50)
  })
})
