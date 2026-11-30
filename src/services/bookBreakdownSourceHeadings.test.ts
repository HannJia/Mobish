import { describe, expect, it } from 'vitest'
import { makeBreakdownSource, scanBookHeadings } from './bookBreakdownSource'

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
