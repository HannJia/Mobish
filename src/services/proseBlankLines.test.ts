import { describe, expect, it } from 'vitest'
import { mobilePublishText, tidyBlankLines, tidyGeneratedFragment, tidyPastedText } from './proseBlankLines'

describe('prose blank lines', () => {
  it('drops single blank lines between paragraphs and keeps one for longer runs as a scene break', () => {
    expect(tidyBlankLines('第一段。\n\n第二段。\n\n\n\n第三段。\n第四段。')).toEqual({
      text: '第一段。\n第二段。\n\n第三段。\n第四段。', removed: 3,
    })
  })

  it('treats whitespace-only lines as blank, trims the ends and normalizes Windows newlines', () => {
    expect(tidyBlankLines('\r\n　　\r\n雨夜。\r\n \t\r\n　　她没有回头。\r\n\r\n')).toEqual({ text: '雨夜。\n　　她没有回头。', removed: 5 })
  })

  it('reports nothing to remove for clean text', () => {
    expect(tidyBlankLines('一。\n二。')).toEqual({ text: '一。\n二。', removed: 0 })
  })

  it('keeps one newline at the edges of a generated fragment so it still starts or ends a paragraph', () => {
    expect(tidyGeneratedFragment('\n\n她推开门。\n\n门外是雨。\n\n')).toBe('\n她推开门。\n门外是雨。\n')
    expect(tidyGeneratedFragment('推开门，\n\n门外是雨。')).toBe('推开门，\n门外是雨。')
  })

  it('手机发布格式：段首两个全角空格、段间空一行，原有缩进不重复，场景分隔多空一行', () => {
    expect(mobilePublishText('雨夜。\n　　她没有回头。\n  门开了。\n\n\n第二天。\n')).toBe(
      '　　雨夜。\n\n　　她没有回头。\n\n　　门开了。\n\n\n　　第二天。')
  })

  it('粘进来的文字：大多数段落隔着空行时去掉空行，两端各留一个换行', () => {
    expect(tidyPastedText('他推开门。\n\n“谁？”\n\n没人应声。')).toBe('他推开门。\n“谁？”\n没人应声。')
    expect(tidyPastedText('\n\n　　他推开门。\r\n　\r\n　　没人应声。\r\n')).toBe('\n　　他推开门。\n　　没人应声。\n')
    expect(tidyPastedText('一。\n\n二。\n\n\n三。')).toBe('一。\n二。\n\n三。')
  })

  it('只有少数地方有空行的，是场景分隔，原样保留', () => {
    for (const text of ['一。\n二。\n\n三。\n四。', '一。\n二。', '一句话', '']) expect(tidyPastedText(text)).toBe(text)
  })
})
