import { describe, expect, it } from 'vitest'
import { parseTitleSuggestions, splitOutlineTitleSection, titleSuggestionMessages } from './titleSuggestions'
import type { StoryContract } from '@/types/reconstruction'

describe('title suggestions', () => {
  it('parses JSON candidates, strips book marks and duplicates', () => {
    const titles = parseTitleSuggestions('```json\n{"titles":[{"title":"《雾港旧案》","reason":"悬疑意象"},{"title":"雾港旧案","reason":"重复"},{"title":"码头","reason":"x"},{"title":"一","reason":"太短"}]}\n```')
    expect(titles).toEqual([{ title: '雾港旧案', reason: '悬疑意象' }, { title: '码头', reason: 'x' }])
  })

  it('falls back to a numbered list', () => {
    expect(parseTitleSuggestions('1. 《长夜驿》— 驿站意象\n2. 风起青萍').map(item => item.title)).toEqual(['长夜驿', '风起青萍'])
  })

  it('书名和说明里不露出加粗符号', () => {
    const outline = '## 推荐书名\n1. 《明日停业》：**首选书名。** 点出倒计时\n* **《旧账》**：`悬念`来自账本\n## 小说简介\n**正文**保留'
    const { body, suggestions } = splitOutlineTitleSection(outline)
    expect(suggestions).toEqual([{ title: '明日停业', reason: '首选书名。 点出倒计时' }, { title: '旧账', reason: '悬念来自账本' }])
    expect(body).toContain('**正文**保留')
    expect(parseTitleSuggestions('{"titles":[{"title":"**长街证人**","reason":"__场景__与悬念"}]}')).toEqual([{ title: '长街证人', reason: '场景与悬念' }])
  })

  it('builds a prompt from filled contract fields and avoids earlier titles', () => {
    const contract = { title: '', genre: '悬疑', coreTheme: '真相与代价', protagonistPremise: '暂不确定', worldRules: ['雾夜不出港'] } as unknown as StoryContract
    const prompt = titleSuggestionMessages(contract, ['雾港旧案'])[1].content
    expect(prompt).toContain('类型：悬疑')
    expect(prompt).toContain('主题：真相与代价')
    expect(prompt).not.toContain('主角：暂不确定')
    expect(prompt).toContain('雾夜不出港')
    expect(prompt).toContain('不要重复这些已经给过的书名：雾港旧案')
  })
})
