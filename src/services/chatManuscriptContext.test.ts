import { describe, expect, it } from 'vitest'
import type { Chapter } from '@/types/novel'
import { buildChatManuscriptContext, CHAT_MANUSCRIPT_CONTEXT_LIMIT } from './chatManuscriptContext'

function chapter(chapterIndex: number, content: string): Chapter {
  return {
    id: String(chapterIndex), chapterIndex, volumeIndex: -1, title: '', content, summary: '',
    wordCount: content.length, status: 'draft', createdAt: '', updatedAt: '',
  }
}

describe('对话检索前文', () => {
  it('把相邻两段的问答一起选出，常见的人名和灵石不会挤掉鲛脂', () => {
    const filler = '沈砚收起灵石，又沿着河岸走了一程。\n'.repeat(180)
    const price = '鲛脂怎么卖？\n一两要十二块灵石。'
    const chapters = [chapter(0, filler + price + '\n' + filler), chapter(1, filler), chapter(2, filler)]
    const result = buildChatManuscriptContext(chapters, '鲛脂多少灵石一两')
    expect(result).toContain('第1章：')
    expect(result).toContain(price)
    expect(result).not.toContain('第2章')
    expect(result).not.toContain('第3章')
  })

  it('正文里有人问过一样的话时，别处的答案照样带上', () => {
    const filler = '沈砚收起灵石，又沿着河岸走了一程。\n'.repeat(60)
    const answer = '鲛脂是鬼市上的东西，一两要十二块灵石。'
    const chapters = [chapter(0, filler + answer + '\n' + filler), chapter(1, filler + '“鲛脂多少灵石一两？”他问，没有人答。\n' + filler)]
    const result = buildChatManuscriptContext(chapters, '鲛脂多少灵石一两')
    expect(result).toContain(answer)
    expect(result).toContain('没有人答')
  })

  it('切词切出的碎片碰巧出现一次，压不过真正问到的东西', () => {
    const filler = '他沿着河岸走了一程，天色慢慢暗了。\n'.repeat(60)
    const boats = '渡口不大，一条木码头，四条船。'
    const others = ['剩下那条船是阿蘅的。', '那条船漏水。', '他把一条船推下了水。'].join('\n' + filler)
    const content = '文书往门口一搁，人就走了。\n' + filler + boats + '\n' + filler + others
    expect(buildChatManuscriptContext([chapter(0, content)], '渡口一共几条船')).toContain(boats)
  })

  it('命中的那句前面有一句短话，一起带上', () => {
    const talk = '“这是什么？”阿蘅问。\n“鲛脂。”'
    expect(buildChatManuscriptContext([chapter(0, '甲'.repeat(390) + '。\n' + talk + '\n' + '乙'.repeat(390) + '。')], '鲛脂')).toContain('第1章：\n' + talk)
  })

  it('没有命中或只含问话用词时不返回标题', () => {
    const chapters = [chapter(0, ''), chapter(1, ' \r\n  '), chapter(2, '帮我看一下怎么样？')]
    expect(buildChatManuscriptContext(chapters, '琉璃盏')).toBe('')
    expect(buildChatManuscriptContext(chapters, '帮我看一下怎么样')).toBe('')
  })

  it('同分优先近章，按原文顺序给出互不重叠的片段，章名也计入总长', () => {
    const content = Array.from({ length: 12 }, (_, i) => '第' + i + '批鲛脂，' + '甲'.repeat(180) + '。').join('\n')
    const chapters = Array.from({ length: 30 }, (_, i) => chapter(i, content))
    const result = buildChatManuscriptContext(chapters, '鲛脂')
    const rows = result.split('\n\n').slice(1).map(row => row.split('：\n'))
    expect(rows.map(([label]) => label)).toEqual(['第29章', '第29章', '第29章', '第30章', '第30章', '第30章'])
    let end = 0
    rows.forEach(([label, text], i) => {
      if (i && label !== rows[i - 1][0]) end = 0
      const original = text.replace(/^…|…$/g, '')
      const start = content.indexOf(original)
      expect(start).toBeGreaterThanOrEqual(end)
      end = start + original.length
    })
    const titled = chapters.map(item => ({ ...item, title: '市集'.repeat(80) }))
    const limited = buildChatManuscriptContext(titled, '鲛脂')
    expect(limited.length).toBeLessThanOrEqual(CHAT_MANUSCRIPT_CONTEXT_LIMIT)
    expect(limited.split('\n\n').slice(1)).toHaveLength(5)
  })

  it('长段取命中集中的完整句子，两端标明省略', () => {
    const filler = '海浪打湿了石阶。'.repeat(300)
    const price = '鲛脂怎么卖？一两要十二块灵石。'
    const content = '鲛脂卖光了。' + filler + price + filler
    const result = buildChatManuscriptContext([chapter(0, content)], '鲛脂多少灵石一两')
    const excerpt = result.split('\n\n').map(row => row.split('：\n')[1]).find(text => text?.includes(price))
    expect(excerpt).toBeDefined()
    expect(excerpt).toMatch(/^…(?:海浪打湿了石阶。)*鲛脂怎么卖？一两要十二块灵石。(?:海浪打湿了石阶。)*…$/)
    expect(content).toContain(excerpt!.slice(1, -1))
  })

  it('一大段没有句末标点时也能取到命中的部分', () => {
    const filler = '海浪打湿了石阶，'.repeat(200)
    const result = buildChatManuscriptContext([chapter(0, filler + '鲛脂要十二块灵石，' + filler)], '鲛脂')
    expect(result).toContain('鲛脂要十二块灵石')
    expect(result.length).toBeLessThan(600)
  })

  it('忽略英文大小写，保留原文位置、缩进和 CRLF 换行', () => {
    const original = '　“Coral 在哪？”\r\n\r\n　“东湾。”'
    const content = 'İ'.repeat(500) + '\r\n' + original
    const result = buildChatManuscriptContext([chapter(0, content)], 'CORAL')
    expect(result).toContain('第1章：\n' + original)
  })

  it('不改动传入的章节和顺序', () => {
    const chapters = [chapter(1, '鲛脂售罄。'), chapter(0, '鲛脂到货。')]
    const before = chapters.map(item => ({ ...item }))
    buildChatManuscriptContext(chapters, '鲛脂')
    expect(chapters).toEqual(before)
  })
})
