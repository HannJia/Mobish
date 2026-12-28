import { describe, expect, it, vi } from 'vitest'
import { callAI } from './ai'
import { fillOutlineGaps, previewQuickOutline } from './quickOutline'
import { contractFieldsFromOutline, scanOutline } from './outlineLabels'
import { modelTimeouts } from './modelTimeouts'

vi.mock('./ai', () => ({ callAI: vi.fn() }))
const model = { id: 'test', name: 'test', baseUrl: 'https://example.test', apiKey: '', modelName: 'test', maxTokens: 4096, temperature: 0, topP: 1 }

describe('按原纲快速创书', () => {
  it('空标签收多行，行内标签只续读紧邻的列表，遇到未知标签或标题就停', () => {
    const text = '书名：夜渡\n小说简介：\n起雾。\n停航。\n备注：删去\n主角：\n陈江\n修表师\n## 旧案\n不计入主角\n'
      + '世界规则：非夜不渡；凭票登船\n- 船票实名\n1. 过期作废\n①不得改签;②不得转让\n补充：另议\n主角目标：找人\n无关段落'
    expect(scanOutline(text).fields.premise).toBe('起雾。\n停航。')
    expect(contractFieldsFromOutline(text)).toEqual({ protagonistPremise: '陈江\n修表师', protagonistGoal: '找人',
      worldRules: ['非夜不渡', '凭票登船', '船票实名', '过期作废', '不得改签', '不得转让'] })
    expect(contractFieldsFromOutline('世界规则：' + '禁行；'.repeat(21)).worldRules).toHaveLength(20)
    expect(scanOutline('主角：' + '甲'.repeat(1201)).fields.protagonistPremise).toHaveLength(1200)
  })
  it('逐步创建接受重复章号，快速预览仍核对章号', () => {
    const text = '第一章 开始\n第一章 归来'
    expect(scanOutline(text).chapters.map(item => item.title)).toEqual(['开始', '归来'])
    expect(() => previewQuickOutline(text)).toThrow('章号重复')
  })
  it('reads Markdown and plain sections, keeping the author title and chapter text', () => {
    const text = '## 推荐书名\n《候选》\n【题材】悬疑\n## 小说简介\n黑猫失踪\n**主角**：顾言\n主线冲突：追捕黑猫\n## 第一章 失踪\n寻找黑猫\n第二章 归来：黑猫回家\n结局：找到黑猫'
    const preview = previewQuickOutline(text, '原名')
    expect(preview.fields).toMatchObject({ title: '原名', genre: '悬疑', protagonistPremise: '顾言', premise: '黑猫失踪', endingDirection: '找到黑猫' })
    expect(preview.chapters).toMatchObject([{ title: '失踪', objective: '寻找黑猫' }, { title: '归来', objective: '黑猫回家' }])
    expect(preview.volumes).toMatchObject([{ title: '正文', estimatedChapters: 2 }])
    expect(preview.source).toBe(text)
  })
  it('retains gaps and provides one visible opening plan if no chapters are supplied', () => {
    expect(previewQuickOutline('第一章 A\n第三章 C').chapters.map(item => item.index)).toEqual([0, 2])
    expect(previewQuickOutline('渡口失踪案')).toMatchObject({ defaultVolume: true, defaultChapter: true, fields: { premise: '渡口失踪案' } })
    expect(() => previewQuickOutline('第一章 A\n第一章 B')).toThrow('章号重复')
  })
  it('快速创书按章号保留空档，不用列出的章数估算篇幅', () => {
    const text = '第一卷 出发\n第一章 离岸\n第三章 靠岸'
    expect(scanOutline(text).volumes[0]).toMatchObject({ estimatedChapters: 0, estimatedWordCount: 0 })
    expect(previewQuickOutline(text).volumes[0]).toMatchObject({ estimatedChapters: 3, estimatedWordCount: 0 })
  })
  it('keeps an earlier volume without chapter headings separate from a restarted volume', () => {
    const input = previewQuickOutline('第一卷 旧事\n预估章节数：3章\n第二卷 重逢\n第一章 回家')
    expect(input.chapters).toMatchObject([{ index: 0, volume: 0 }, { index: 3, volume: 1 }])
    expect(input.defaultChapter).toBe(true)
  })
  it('only accepts known missing fields, never changes source, rejects stale and oversized requests', async () => {
    const input = previewQuickOutline('书名：原名\n结局：团聚\n第一章 渡口')
    const controller = new AbortController()
    vi.mocked(callAI).mockResolvedValue({ content: '{"genre":"冒险","title":"另外一本","endingDirection":"诀别","approval":"approved","worldRules":[]}', finishReason: 'stop' })
    expect(await fillOutlineGaps(input, model, controller.signal)).toEqual({ genre: '冒险' })
    expect(vi.mocked(callAI).mock.calls[0][0].messages[1].content).toContain('第一章 渡口')
    expect(input.fields.genre).toBe('')
    await expect(fillOutlineGaps(input, { ...model, contextWindow: 1000 }, controller.signal)).rejects.toThrow('上下文窗口')
    expect(callAI).toHaveBeenCalledTimes(1)
    const late = fillOutlineGaps(input, model, controller.signal, true)
    controller.abort()
    await expect(late).rejects.toMatchObject({ name: 'AbortError' })
  })
  it('falls back independently for invalid local timeout preferences', () => {
    expect(modelTimeouts({ first: 0, idle: Infinity, total: 999 })).toEqual({ first: 300, idle: 180, total: 999 })
  })
})
