import { describe, expect, it } from 'vitest'
import { parseBreakdownCards } from './bookBreakdownAnalysis'

const card = { title: '雨夜递伞', observation: '他把伞往她那边偏。', interpretation: '动作先于台词交代关系。',
  application: '写初遇时先给动作。', evidence: [{ block: 'P1', quote: '把伞往她那边偏' }] }
const json = JSON.stringify({ cards: [card] })
const evidenceFor = (block: string, quote: string) =>
  block === 'P1' ? { start: 0, end: quote.length, paragraph: 1, quote, sectionKey: 's1' } : undefined

describe('拆书结果解析', () => {
  it.each([
    ['纯 JSON', json],
    ['代码块', '```json\n' + json + '\n```'],
    ['前后多话', '好的，以下是分析：\n' + json + '\n以上供参考。'],
    ['思考段', '<think>先看第一段……{"草稿": 1}</think>\n' + json],
  ])('%s都能读出卡片', (_name, content) => {
    const [parsed] = parseBreakdownCards(content, evidenceFor)
    expect(parsed).toMatchObject({ title: '雨夜递伞', evidence: [{ quote: '把伞往她那边偏' }], pendingEvidence: [] })
  })

  it('输出被截断时说明是到了长度上限', () => {
    const cut = json.slice(0, json.length - 20)
    expect(() => parseBreakdownCards(cut, evidenceFor, true)).toThrow('到达长度上限被截断')
    expect(() => parseBreakdownCards('抱歉，这段没有可分析的内容。', evidenceFor)).toThrow('没有按约定格式回复')
  })
})
