import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useNovelStore } from '@/stores/novel'
import { useKnowledgeStore } from '@/stores/knowledge'
import { callAI } from './ai'
import {
  chatInspiration,
  compactInspirationContext,
  extractInspirationSettings,
  inspirationContextLength,
  inspirationReplyText,
  parseInspirationSettings,
  restoreInspirationSettings,
  inspirationSettingsSnapshot,
} from './inspiration'
import { parseInspirationSession } from './inspirationSessions'
import { inspirationKnowledgeExcerpt } from './inspirationKnowledge'
import { stopInspirationKnowledgeIndexing } from './inspirationKnowledgeVectors'
import { useConfigStore } from '@/stores/config'
import type { ModelConfig } from '@/stores/config'
import type { CreateWizardForm } from '@/types/novel'
import type { InspirationMessage } from './inspiration'
import { prepareContractExploration } from './contractExploration'
import { createEmptyCreationDraft } from '@/types/reconstruction'

vi.mock('./ai', async original => ({ ...await original<object>(), callAI: vi.fn() }))
const model: ModelConfig = { id: 'test', name: 'test', modelName: 'test', apiKey: 'test-key', baseUrl: 'https://example.test', maxTokens: 8000, temperature: 0.7, topP: 1 }
function base(): CreateWizardForm {
  const store = useNovelStore()
  return { genre: '', subGenre: '', tags: [], targetWordCountMin: 80, targetWordCountMax: 100,
    writingStyle: store.defaultWritingStyle(), settings: store.defaultSettings(), writingMode: 'manual' }
}
function answerWithQuestions(content: string) {
  return `${content}\n<inspiration-questions>\n还可以怎样展开这个方向？\n主角会遇到什么阻力？\n哪些设定仍需要确认？\n</inspiration-questions>`
}
beforeEach(() => { setActivePinia(createPinia()); vi.clearAllMocks() })
afterEach(() => vi.unstubAllGlobals())

describe('inspiration settings', () => {
  it.each([
    ['故事开篇设定在1992年。', undefined, '1992年', undefined],
    ['世界背景是1992年。', { day: 0, label: '渡口' }, undefined, 0],
    ['主角来自2026年，穿越到1992年开篇。', undefined, '1992年', undefined],
    ['开篇在1992年或1998年，待确认。', undefined, undefined, undefined],
  ] as const)('extracts opening-time evidence independently of the relative day: %s', (worldType, origin, label, day) => {
    const result = parseInspirationSettings(JSON.stringify({ settings: { worldBuilding: { worldType } }, storyTimeOrigin: origin }), base())
    expect(result.openingTimeSuggestion).toBe(label)
    expect(result.storyTimeOrigin?.day).toBe(day)
    expect(result.settings.worldBuilding.worldType).toBe(worldType)
  })

  it.each([[undefined, 12800], [1000, 400], [100000, 20000]] as const)('契约对话按上下文窗口 %s 截取大纲首尾，不拆开代理对', async (contextWindow, limit) => {
    const { contract } = createEmptyCreationDraft({ id: 'book', now: '2026-11-26T00:00:00.000Z' })
    const outline = '开篇' + '🚢'.repeat(15000) + '尾声'
    const [system] = await prepareContractExploration({ ...model, contextWindow }, contract, { input: '', messages: [] },
      [], new AbortController().signal, outline)
    const excerpt = system.content.slice(system.content.indexOf('开篇'))
    const [head, omitted, tail] = excerpt.split(/\n…（中间略去(\d+)字）…\n/)
    expect(excerpt.length).toBeLessThanOrEqual(limit)
    expect(head.length).toBeGreaterThan(limit * 0.65)
    expect(tail.length).toBeGreaterThan(limit * 0.25)
    expect(outline.startsWith(head) && outline.endsWith(tail)).toBe(true)
    expect(Number(omitted)).toBe(outline.length - head.length - tail.length)
    expect(excerpt).not.toMatch(/[\uD800-\uDFFF]/u)
  })

  it('uses inherited knowledge in contract exploration with keyword fallback and skips retrieval for no mounts', async () => {
    const now = '2026-11-26T00:00:00.000Z'
    const draft = createEmptyCreationDraft({ id: 'book', now })
    const knowledge = useKnowledgeStore()
    knowledge.knowledgeBases.push(...['mounted', 'other'].map(id => ({ id, name: id, description: '', createdAt: now,
      entries: [{ id, title: '铜铃规矩', content: '## 铜铃规矩\n' + (id === 'mounted' ? '每敲一次铜铃就必须还一盏灯。' : '隔壁私库有个黑色门牌。'),
        category: '', tags: [], summary: '', createdAt: now, updatedAt: now }] })))
    const exploration = { input: '', messages: [
      { id: 'a', role: 'assistant' as const, content: '', reply: '我们先定世界规则。', status: 'completed' as const },
      { id: 'u', role: 'user' as const, content: '铜铃规矩是什么？', status: 'completed' as const },
    ] }
    const signal = new AbortController().signal
    const empty = await prepareContractExploration(model, draft.contract, exploration, [], signal)
    expect(callAI).not.toHaveBeenCalled()
    expect(empty[0].content).not.toContain('还一盏灯')
    // Short, named evidence can be retrieved without a paid directory call.
    const messages = await prepareContractExploration(model, draft.contract, exploration, ['mounted'], signal)
    expect(messages[0].content).toContain('每敲一次铜铃就必须还一盏灯。')
    expect(messages[0].content).not.toContain('黑色门牌')
    const outline = '主角：守灯人'
    const withOutline = await prepareContractExploration(model, draft.contract, exploration, ['mounted'], signal, outline)
    expect(withOutline[0].content).toContain('每敲一次铜铃就必须还一盏灯。')
    expect(withOutline[0].content).toContain(outline)
    expect(messages.slice(1)).toEqual(empty.slice(1))
    expect(callAI).not.toHaveBeenCalled()
  })
  it.each([[8000, 4096], [3000, 3000]])('caps offline replies at the lower of the configured limit (%s) and 4096', async (maxTokens, expected) => {
    vi.mocked(callAI).mockResolvedValueOnce({ content: answerWithQuestions('先确定主角的调查目标。') })
    await chatInspiration({ ...model, maxTokens }, [{ role: 'user', content: '继续讨论。' }], new AbortController().signal, () => {})
    expect(vi.mocked(callAI).mock.calls[0][0].model.maxTokens).toBe(expected)
  })

  it('fills missing questions once using the current reply and edited settings without repeating the conversation request', async () => {
    const questions = ['顾宁怎样应对官府阻挠？', '还能从哪些人情门路入手？', '这次受阻会让他失去什么？']
    vi.mocked(callAI).mockResolvedValueOnce({ content: '官府不肯受理顾宁的请求。' })
      .mockResolvedValueOnce({ content: JSON.stringify({ questions }) })
    const form = base()
    form.settings.protagonist.name = '顾宁'
    const reply = await chatInspiration(model, [{ role: 'user', content: '给我一种查案阻力。' }], new AbortController().signal, () => {}, false, [], undefined, form)
    expect(reply).toMatchObject({ content: '官府不肯受理顾宁的请求。', questions })
    expect(callAI).toHaveBeenCalledTimes(2)
    const supplement = vi.mocked(callAI).mock.calls[1][0]
    expect(supplement).toMatchObject({ stream: false, noAutomaticRetry: true, structuredOutput: 'concise-json' })
    expect(supplement.messages[1].content).toContain('顾宁')
    expect(supplement.messages[1].content).toContain('官府不肯受理')
    expect(JSON.stringify(supplement.messages)).not.toContain('test-key')
  })

  it('preserves the completed reply if generating follow-up questions fails', async () => {
    vi.mocked(callAI).mockResolvedValueOnce({ content: '正文回答已完成。' }).mockRejectedValueOnce(new Error('请求超时'))
    const reply = await chatInspiration(model, [{ role: 'user', content: '继续聊。' }], new AbortController().signal, () => {})
    expect(reply.content).toBe('正文回答已完成。')
    expect(reply.questions).toHaveLength(3)
    expect(callAI).toHaveBeenCalledTimes(2)
  })

  it('separates three contextual follow-up questions from the answer in the same request', async () => {
    const questions = ['姐姐留下的灯可以有哪些线索？', '怎样设计顾宁与姐姐之间的矛盾？', '明朝灯市可以怎样融入调查？']
    vi.mocked(callAI).mockResolvedValue({ content: `先从那盏未修完的灯查起。\n<inspiration-questions>\n${questions.join('\n')}\n</inspiration-questions>` })
    const reply = await chatInspiration(model, [{ role: 'user', content: '继续讨论修灯人顾宁。' }], new AbortController().signal, () => {})
    expect(reply).toMatchObject({ content: '先从那盏未修完的灯查起。', questions })
    expect(callAI).toHaveBeenCalledTimes(1)
    expect(vi.mocked(callAI).mock.calls[0][0].messages[0].content).toContain('恰好三个问题')
    const restored = parseInspirationSession({ id: 'questions', title: '修灯人', updatedAt: '2026-11-14T00:00:00Z',
      messages: [{ role: 'assistant', ...reply }] })
    expect(restored.messages[0].questions).toEqual(questions)
    await chatInspiration(model, [...restored.messages, { role: 'user', content: questions[0] }], new AbortController().signal, () => {})
    const continued = JSON.stringify(vi.mocked(callAI).mock.calls[1][0].messages.slice(1))
    expect(continued).toContain('先从那盏未修完的灯查起。')
    expect(continued).not.toContain(questions[1])
    expect(vi.mocked(callAI).mock.calls[1][0].messages[1].content).toBe('先从那盏未修完的灯查起。')
  })

  it('hides question metadata during streaming and supplies three general prompts when the list is missing or invalid', async () => {
    expect(inspirationReplyText('回答\n<inspira')).toBe('回答')
    expect(inspirationReplyText('回答\n<inspiration-questions>\n问题')).toBe('回答')
    expect(inspirationReplyText('正常的回答')).toBe('正常的回答')
    for (const metadata of ['', '<inspiration-questions>\n问题一\n问题二\n问题一\n</inspiration-questions>', '<inspiration-questions>\n问题一', '<inspiration-questions>\n</inspiration-questions>']) {
      vi.mocked(callAI).mockResolvedValue({ content: `正常回答\n${metadata}` })
      const reply = await chatInspiration(model, [{ role: 'user', content: '继续讨论。' }], new AbortController().signal, () => {})
      expect(reply.content).toBe('正常回答')
      expect(reply.questions).toHaveLength(3)
      expect(reply.questions?.[1]).toContain('哪些细节还需要确认')
    }
    expect(() => parseInspirationSession({ id: 'bad', title: '无效问题', updatedAt: '2026-11-14T00:00:00Z',
      messages: [{ role: 'assistant', content: '回答', questions: ['一', '一', '三'] }] })).toThrow()
  })

  it('uses current edited settings alongside compressed history and the latest question', async () => {
    const form = base()
    form.settings.protagonist.name = '苏晴'
    form.settings.worldBuilding.worldType = '作者修改后的海边小镇'
    const messages: InspirationMessage[] = [{ role: 'user', content: '很早以前的原始长对话' }, { role: 'user', content: '继续讨论主角的选择。' }]
    const context = { content: '旧讨论曾把主角叫林晚，反派尚未决定。', messageCount: 1 }
    vi.mocked(callAI).mockResolvedValue({ content: '苏晴的新选择。' })
    await chatInspiration(model, messages, new AbortController().signal, () => {}, false, [], context, form)
    const prompt = vi.mocked(callAI).mock.calls[0][0].messages
    expect(prompt[0].content).toContain('以当前设定为准')
    expect(prompt.some(message => message.content.includes('作者修改后的海边小镇') && message.content.includes('苏晴'))).toBe(true)
    expect(prompt.some(message => message.content.includes('反派尚未决定'))).toBe(true)
    expect(prompt[prompt.length - 1].content).toMatch(/^继续讨论主角的选择。\n\n【界面附加格式】/)
    expect(messages[1].content).toBe('继续讨论主角的选择。')
    expect(JSON.stringify(prompt)).not.toContain('很早以前的原始长对话')
    expect(inspirationContextLength(messages, context, form)).toBe(context.content.length + messages[1].content.length + inspirationSettingsSnapshot(form).length
      - JSON.stringify(form.writingStyle).length + '{}'.length - '"styleUnprefilled":true,"lengthUnprefilled":true,'.length)
  })

  it('旧版存下的预填文风读取时清掉，新版选过的同名文风保留', () => {
    const legacy = JSON.parse(inspirationSettingsSnapshot(base()))
    delete legacy.styleUnprefilled
    legacy.writingStyle = { narrativePov: 'third-limited', toneStyle: 'hot-blooded', descriptionDensity: 'balanced', dialogueStyle: 'crisp',
      combatStyle: 'explosive', pacingControl: 'normal', emotionExpression: 'nuanced' }
    const restored = restoreInspirationSettings(JSON.stringify(legacy), base())
    expect(restored.writingStyle).toEqual({ ...base().writingStyle, dialogueStyle: 'crisp' })
    const chosen = base()
    chosen.writingStyle.toneStyle = 'hot-blooded'
    expect(restoreInspirationSettings(inspirationSettingsSnapshot(chosen), base()).writingStyle).toEqual(chosen.writingStyle)
  })

  it('旧版预填的 80–120 万字读取时清掉，新版填的同样数字和别的数字都保留', () => {
    const length = (snapshot: string) => {
      const { targetWordCountMin, targetWordCountMax } = restoreInspirationSettings(snapshot, base())
      return [targetWordCountMin, targetWordCountMax]
    }
    const chosen = inspirationSettingsSnapshot({ ...base(), targetWordCountMin: 80, targetWordCountMax: 120 })
    expect(length(chosen)).toEqual([80, 120])
    const { lengthUnprefilled: _, ...legacy } = JSON.parse(chosen)
    expect(length(JSON.stringify(legacy))).toEqual([0, 0])
    expect(length(JSON.stringify({ ...legacy, targetWordCountMin: 30, targetWordCountMax: 50 }))).toEqual([30, 50])
    // 没填过就是没填过，不沿用当前表单里的数字。
    expect(length(inspirationSettingsSnapshot({ ...base(), targetWordCountMin: 0, targetWordCountMax: 0 }))).toEqual([0, 0])
  })

  it('没填过目标字数时不发给模型，整理结果按作者说的篇幅来', async () => {
    const form = { ...base(), targetWordCountMin: 0, targetWordCountMax: 0 }
    const messages: InspirationMessage[] = [{ role: 'user', content: '四万字左右的中篇，一次写完。' }]
    const signal = new AbortController().signal
    vi.mocked(callAI).mockResolvedValue({ content: '{"targetWordCountMin":4,"targetWordCountMax":4,"format":"complete","settings":{"otherSettings":"一次写完"}}' })
    expect(await extractInspirationSettings(model, messages, form, signal)).toMatchObject({ targetWordCountMin: 4, targetWordCountMax: 4, format: 'complete' })
    const sent = (index: number) => vi.mocked(callAI).mock.calls[index][0].messages.filter(item => item.role === 'user').map(item => item.content).join('\n')
    for (const unset of ['targetWordCount', 'lengthUnprefilled']) expect(sent(0)).not.toContain(unset)
    vi.mocked(callAI).mockResolvedValue({ content: '{"settings":{"otherSettings":"篇幅没说"}}' })
    const unsaid = await extractInspirationSettings(model, messages, form, signal)
    expect(unsaid).toMatchObject({ targetWordCountMin: 0, targetWordCountMax: 0 })
    expect(unsaid.format).toBeUndefined()
    await extractInspirationSettings(model, messages, { ...form, targetWordCountMin: 30, targetWordCountMax: 50 }, signal)
    expect(sent(2)).toContain('"targetWordCountMin":30,"targetWordCountMax":50')
  })

  it('作品形式随会话保存，换到没说过形式的会话时不沿用，认不出的值忽略', () => {
    const said = inspirationSettingsSnapshot({ ...base(), format: 'complete' })
    expect(restoreInspirationSettings(said, base()).format).toBe('complete')
    expect(restoreInspirationSettings(inspirationSettingsSnapshot(base()), { ...base(), format: 'complete' }).format).toBeUndefined()
    expect(parseInspirationSettings('{"format":"短篇","tags":[]}', base()).format).toBeUndefined()
    expect(parseInspirationSettings('{"format":"serial"}', { ...base(), format: 'complete' }).format).toBe('serial')
  })

  it('没选过的文风不发给模型，作者选过的照发；所有请求归到同一项任务', async () => {
    const form = base()
    form.writingStyle.toneStyle = 'calm-calculated'
    form.writingStyle.narrativePov = 'third-limited'
    vi.mocked(callAI).mockResolvedValue({ content: '先聊主角。' })
    const signal = new AbortController().signal, messages: InspirationMessage[] = [{ role: 'user', content: '从零开始构思。' }]
    await chatInspiration(model, messages, signal, () => {}, false, [], undefined, form, 'session', 'task')
    await extractInspirationSettings(model, messages, form, signal, undefined, 'task').catch(() => {})
    await compactInspirationContext(model, messages, undefined, signal, undefined, 0, 'task')
    const requests = vi.mocked(callAI).mock.calls.map(([request]) => request)
    expect(requests).toHaveLength(4)
    expect(requests.every(request => request.activityParentId === 'task')).toBe(true)
    const settings = requests.slice(0, 3).map(request => JSON.stringify(request.messages.filter(item => item.role === 'user')))
    for (const sent of settings) {
      expect(sent).toContain('calm-calculated')
      expect(sent).toContain('third-limited')
      for (const unset of ['descriptionDensity', 'pacingControl', 'styleUnprefilled']) expect(sent).not.toContain(unset)
    }
    expect(requests[0].messages[0].content).toContain('没有列出的写作风格保持未定')
  })

  it('round trips organized settings in an inspiration session and rejects malformed snapshots', () => {
    const form = base()
    form.settings.protagonist.name = '手工修改后的名字'
    const settingsDraft = inspirationSettingsSnapshot(form)
    const session = parseInspirationSession({ id: 'draft', title: '已有设定', updatedAt: '2026-11-14T00:00:00Z', messages: [], settingsDraft })
    expect(parseInspirationSession(JSON.parse(JSON.stringify(session))).settingsDraft).toBe(settingsDraft)
    expect(parseInspirationSettings(session.settingsDraft!, base()).settings.protagonist.name).toBe('手工修改后的名字')
    expect(() => parseInspirationSession({ ...session, settingsDraft: '{invalid' })).toThrow()
    expect(() => parseInspirationSession({ ...session, settingsDraft: '[]' })).toThrow()
  })

  it('extracts long conversations in bounded chronological batches rather than blocking its own recovery action', async () => {
    const messages: InspirationMessage[] = [{ role: 'user', content: '甲'.repeat(65000) }, { role: 'user', content: '最终决定：主角叫小林' }]
    vi.mocked(callAI).mockResolvedValue({ content: JSON.stringify({ genre: 'urban', subGenre: 'business',
      settings: { protagonist: { name: '小林' }, otherSettings: '不要重生' } }) })
    const progress = vi.fn()
    const form = await extractInspirationSettings(model, messages, base(), new AbortController().signal, progress)
    expect(form.settings.protagonist.name).toBe('小林')
    expect(callAI).toHaveBeenCalledTimes(6)
    expect(vi.mocked(callAI).mock.calls.some(([request]) =>
      request.messages.some(item => item.content.includes('最终决定')),
    )).toBe(true)
    expect(vi.mocked(callAI).mock.calls.slice(-1)[0][0]).toMatchObject({
      timeoutMs: 240_000,
      noAutomaticRetry: true,
    })
    expect(progress).toHaveBeenLastCalledWith(6, 6)
    expect(messages[0].content.length).toBe(65000)
  })
  it('preserves chronological notes through a second merge layer for very long conversations', async () => {
    const messages: InspirationMessage[] = [
      { role: 'user', content: '旧方案'.repeat(40_000) },
      { role: 'user', content: '最终决定：改为商战' },
    ]
    vi.mocked(callAI).mockImplementation(async request => {
      const prompt = request.messages.map(item => item.content).join('\n')
      if (prompt.includes('请输出待作者确认的新书设定 JSON')) {
        expect(prompt).toContain('最终决定')
        return { content: JSON.stringify({ genre: 'urban', subGenre: 'business', settings: { otherSettings: '最终决定：改为商战' } }) }
      }
      return { content: prompt.includes('最终决定') ? '最终决定：改为商战' : '旧方案' }
    })
    const progress = vi.fn()
    const form = await extractInspirationSettings(model, messages, base(), new AbortController().signal, progress)
    expect(form.settings.otherSettings).toContain('最终决定')
    expect(progress).toHaveBeenLastCalledWith(11, 11)
    const finalMessages = vi.mocked(callAI).mock.calls.slice(-1)[0][0].messages
    expect(finalMessages[finalMessages.length - 2]?.content).toContain('最终决定')
  })
  it('does not produce settings when a batch is empty or cancellation arrives during parallel work', async () => {
    const messages: InspirationMessage[] = [{ role: 'user', content: '长'.repeat(32_000) }]
    vi.mocked(callAI).mockResolvedValueOnce({ content: '' }).mockResolvedValue({ content: '要点' })
    await expect(extractInspirationSettings(model, messages, base(), new AbortController().signal))
      .rejects.toThrow('未返回整理要点')
    vi.clearAllMocks()
    const controller = new AbortController()
    vi.mocked(callAI).mockImplementation(async () => {
      controller.abort()
      return { content: '要点' }
    })
    await expect(extractInspirationSettings(model, messages, base(), controller.signal)).rejects.toThrow()
  })
  it('uses organized context to continue chatting while retaining full history in storage', async () => {
    vi.mocked(callAI).mockResolvedValue({ content: '继续聊' })
    await chatInspiration(model, [{ role: 'user', content: '旧'.repeat(65000) }, { role: 'user', content: '新的选择' }],
      new AbortController().signal, () => {}, false, [], { content: '主角小林，不写重生', messageCount: 1 })
    const prompt = JSON.stringify(vi.mocked(callAI).mock.calls[0][0].messages)
    expect(prompt).toContain('主角小林')
    expect(prompt).toContain('新的选择')
    expect(prompt).not.toContain('旧旧旧')
  })
  it('compacts enough older messages to keep a long recent exchange in budget', async () => {
    const messages: InspirationMessage[] = [
      ...['甲', '乙', '丙', '丁', '戊', '己'].map((char, index) => ({
        role: index % 2 ? 'assistant' as const : 'user' as const,
        content: char.repeat(9000),
      })),
      { role: 'user', content: '最新问题' },
      { role: 'assistant', content: '上一条回复' },
    ]
    const before = JSON.stringify(messages)
    vi.mocked(callAI).mockResolvedValue({ content: '旧决定摘要' })
    const progress = vi.fn()
    const context = await compactInspirationContext(model, messages, undefined, new AbortController().signal, progress)
    expect(context).toEqual({ content: '旧决定摘要', messageCount: 4 })
    expect(inspirationContextLength(messages, context)).toBeLessThan(24_000)
    expect(progress).toHaveBeenLastCalledWith(4, 4)
    expect(JSON.stringify(messages)).toBe(before)
    vi.clearAllMocks()
    vi.mocked(callAI).mockResolvedValue({ content: '继续讨论' })
    await chatInspiration(model, messages, new AbortController().signal, () => {}, false, [], context)
    const prompt = JSON.stringify(vi.mocked(callAI).mock.calls[0][0].messages)
    expect(prompt).toContain('旧决定摘要')
    expect(prompt).toContain('最新问题')
    expect(prompt).not.toContain('甲'.repeat(100))
  })
  it('reads current software knowledge without web search, respects selection, and sees new entries next turn', async () => {
    const store = useKnowledgeStore()
    const kb = store.createKB('舞阳县志')
    const entry = store.addEntry(kb.id, { title: '地方事件', content: '舞阳县在该年举行集市。', category: '事件', summary: '', tags: [] })!
    vi.mocked(callAI).mockResolvedValue({ content: answerWithQuestions('已参考资料。') })
    const ask = (ids?: string[]) => chatInspiration(model, [{ role: 'user', content: '你可以看舞阳县的知识库吗？' }], new AbortController().signal, () => {}, false, ids)
    await ask()
    let prompt = vi.mocked(callAI).mock.calls.slice(-1)[0][0].messages[0].content
    expect(prompt).toContain('舞阳县在该年举行集市')
    expect(prompt).toContain('创建新书的灵感对话')
    store.updateEntry(kb.id, entry.id, { content: '舞阳县在该年恢复县学。' })
    await ask([kb.id])
    prompt = vi.mocked(callAI).mock.calls.slice(-1)[0][0].messages[0].content
    expect(prompt).toContain('恢复县学')
    expect(prompt).not.toContain('举行集市')
    await ask([])
    prompt = vi.mocked(callAI).mock.calls.slice(-1)[0][0].messages[0].content
    expect(prompt).toContain('没有读取任何知识库正文')
    expect(prompt).not.toContain('恢复县学')
  })

  it('resolves citations to exact current sections and can read an adjacent section on follow-up', async () => {
    const store = useKnowledgeStore()
    const library = store.createKB('河运档案')
    const entry = store.addEntry(library.id, {
      title: '巡河记', content: '## 上游迁建\n渡船旧有码头。\n## 洪水记录\n洪水后改用木栈桥。',
      category: '事件', summary: '', tags: [],
    })!
    vi.mocked(callAI).mockResolvedValue({ content: answerWithQuestions('记录显示改用木栈桥。〔资料1〕〔资料99〕') })
    const message = { role: 'user' as const, content: '看《巡河记》的洪水记录' }
    const signal = new AbortController().signal
    const answer = await chatInspiration(model, [message], signal, () => {}, false, [library.id])
    expect(answer.content).not.toContain('资料99')
    expect(answer.knowledgeReferences).toHaveLength(1)
    const reference = answer.knowledgeReferences![0]
    expect(entry.content.slice(reference.start, reference.end)).toBe('洪水后改用木栈桥。')
    const restored = parseInspirationSession({
      id: 'reference-test', title: '洪水记录', updatedAt: new Date().toISOString(), knowledgeIds: [library.id],
      messages: [message, { role: 'assistant', ...answer }],
    })
    await chatInspiration(model, [...restored.messages, { role: 'user', content: '第一份再往前看一节' }], signal, () => {}, false, [library.id])
    const request = vi.mocked(callAI).mock.calls.slice(-1)[0][0].messages[0].content
    expect(request).toContain('"原文":"渡船旧有码头。"')
    expect(restored.messages[1].knowledgeReferences).toEqual(answer.knowledgeReferences)
  })

  it('keeps named passages and follow-up citations when optional semantic retrieval is slow', async () => {
    const store = useKnowledgeStore()
    const left = store.createKB('河志')
    const right = store.createKB('值守档案')
    const add = (id: string, title: string, content: string) => store.addEntry(id, { title, content, category: '', summary: '', tags: [] })!
    add(left.id, '沿河小记', '## 前任\n旧码头由沈榕守夜。\n## 洪水记录\n暴雨后只能走木桥。')
    add(right.id, '值守制度', '## 通行规则\n夜间过桥须持铜铃。')
    add(right.id, '家书', '## 约定\n两人碰面时先摘斗笠。')
    const signal = new AbortController().signal
    const ids = [left.id, right.id]
    vi.mocked(callAI).mockImplementation(async options => {
      if (options.taskName === '选择知识库原文') return { content: '{"sections":[]}' }
      return { content: answerWithQuestions('先过木桥，再凭铜铃通行。〔资料1〕〔资料2〕') }
    })
    const question = { role: 'user' as const, content: '结合洪水记录和通行规则，主角夜里怎么过去？' }
    const ask = (messages: InspirationMessage[]) => chatInspiration(model, messages, signal, () => {}, false, ids)
    const ordinary = await ask([question])
    expect(ordinary.knowledgeReferences?.map(ref => inspirationKnowledgeExcerpt(store.knowledgeBases, ref)?.excerpt)).toEqual(['暴雨后只能走木桥。', '夜间过桥须持铜铃。'])

    const config = useConfigStore().embedding
    Object.assign(config, { enabled: true, baseUrl: 'https://vectors.example.test', modelName: 'BAAI/bge-m3' })
    let slow = false
    const embed = vi.fn(async (_url: string, { body, signal }: RequestInit) => {
      const { input }: { input: string[] } = JSON.parse(String(body))
      if (slow) return new Promise<Response>((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }))
      return new Response(JSON.stringify({ data: input.map((line, index) => ({ index,
        embedding: line.includes('斗笠') || line.includes('怎么过去') ? [1, 0] : [0, 1] })) }))
    })
    vi.stubGlobal('fetch', embed)
    try {
      await ask([question])
      await vi.waitFor(() => expect(embed).toHaveBeenCalledTimes(1))
      const semantic = await ask([question])
      expect(semantic.knowledgeReferences).toEqual(ordinary.knowledgeReferences)
      expect(vi.mocked(callAI).mock.lastCall?.[0].messages[0].content).toContain('两人碰面时先摘斗笠。')
      slow = true
      vi.useFakeTimers()
      const pending = ask([question, { role: 'assistant', ...semantic }, { role: 'user', content: '第一份再往前看一节，谁守夜？' }])
      await vi.advanceTimersByTimeAsync(1499)
      expect(embed).toHaveBeenCalledTimes(3)
      await vi.advanceTimersByTimeAsync(1)
      const fallback = await pending
      expect(inspirationKnowledgeExcerpt(store.knowledgeBases, fallback.knowledgeReferences![0])?.excerpt).toBe('旧码头由沈榕守夜。')
    } finally {
      vi.useRealTimers()
      stopInspirationKnowledgeIndexing()
    }
  })
  it('normalizes labels, retains known fields and never mutates the confirmation form', () => {
    const form = base()
    const result = parseInspirationSettings(JSON.stringify({
      genreLabel: '都市', subGenreLabel: '商战职场', tags: ['经商', 'invalid'],
      targetWordCountMin: 120, targetWordCountMax: 100, writingMode: 'ai',
      writingStyle: { toneStyle: 'modern', narrativePov: 'invalid' },
      settings: { protagonist: { name: '陈安', age: 18, unexpected: 'drop' },
        supportingCharacters: [{ name: '林岚', role: '合伙人' }], otherSettings: '1992年，历史细节待核实' },
    }), form)
    expect(result).toMatchObject({ genre: 'urban', subGenre: 'business', tags: ['经商'], targetWordCountMax: 120, writingMode: 'manual' })
    expect(result.settings.protagonist).toMatchObject({ name: '陈安', age: '' })
    expect(result.settings.protagonist).not.toHaveProperty('unexpected')
    expect(result.settings.supportingCharacters[0]).toMatchObject({ name: '林岚', role: '合伙人' })
    expect(result.writingStyle).toMatchObject({ toneStyle: 'modern', narrativePov: form.writingStyle.narrativePov })
    expect(form.settings.protagonist.name).toBe('')
  })

  it('accepts markdown, nested provider envelopes, partial fields and Chinese labels', () => {
    const form = base()
    const result = parseInspirationSettings(`整理结果如下：
\`\`\`json
{"data":{"genre":"历史","subGenre":"清史民国","settings":{"otherSettings":"资料待核实"},"targetWordCountMin":"80万字"}}
\`\`\``, form)
    expect(result).toMatchObject({ genre: 'history', subGenre: 'qing-republic', targetWordCountMin: 80 })
    expect(result.settings.otherSettings).toBe('资料待核实')
    expect(result.settings.protagonist.name).toBe('')
  })

  it('keeps the base selection when the response only contains partial settings', () => {
    const form = base()
    form.genre = 'urban'
    form.subGenre = 'business'
    const result = parseInspirationSettings(JSON.stringify({ settings: { otherSettings: '主线待确认' } }), form)
    expect(result).toMatchObject({ genre: 'urban', subGenre: 'business' })
    expect(result.settings.otherSettings).toBe('主线待确认')
  })

  it('allows partial settings before selecting a genre, so the author can finish it in the wizard', () => {
    const result = parseInspirationSettings('{"settings":{"protagonist":{"name":"小林"}}}', base())
    expect(result.genre).toBe('')
    expect(result.subGenre).toBe('')
    expect(result.settings.protagonist.name).toBe('小林')
  })

  it('rejects malformed responses and genre mismatch with actionable errors', () => {
    expect(() => parseInspirationSettings('', base())).toThrow('未返回内容')
    expect(() => parseInspirationSettings('随便聊聊', base())).toThrow('不是完整 JSON')
    expect(() => parseInspirationSettings('{"genre":"urban","subGenre":"fantasy-cultivation","settings":{"otherSettings":"test"}}', base())).toThrow('子类')
  })

  it('sends the conversation in order and does not enable web tools or send API credentials in the prompt', async () => {
    vi.mocked(callAI).mockResolvedValue({ content: '我们可以从合伙人冲突展开。' })
    const messages = [{ role: 'user' as const, content: '不写重生，写九十年代经商。' }]
    await chatInspiration(model, messages, new AbortController().signal, () => {})
    const request = vi.mocked(callAI).mock.calls[0][0]
    expect(request.messages[1].role).toBe(messages[0].role)
    expect(request.messages[1].content).toMatch(/^不写重生，写九十年代经商。\n\n【界面附加格式】/)
    expect(messages[0].content).toBe('不写重生，写九十年代经商。')
    expect(request.messages[0].content).toContain('不要代写正文')
    expect(JSON.stringify(request.messages)).not.toContain('test-key')
    expect(request).not.toHaveProperty('tools')
  })

  it('rejects a cancelled extraction even if the provider completes late', async () => {
    const controller = new AbortController()
    vi.mocked(callAI).mockImplementation(async () => {
      controller.abort()
      return { content: JSON.stringify({ ...base(), genre: 'urban', subGenre: 'business' }) }
    })
    await expect(extractInspirationSettings(model, [{ role: 'user', content: '经商故事' }], base(), controller.signal)).rejects.toThrow()
  })

  it('uses real search request parameters only when enabled and preserves tool evidence', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'completed',
      output: [{ type: 'web_search_call', status: 'completed' }, {
        type: 'message', content: [{ type: 'output_text', text: answerWithQuestions('这是近期背景资料，小说取舍由作者决定。'),
          annotations: [{ type: 'url_citation', url: 'https://example.org/event', title: '事件资料' }] }],
      }],
    })))
    vi.stubGlobal('fetch', fetchMock)
    const result = await chatInspiration(model, [{ role: 'user', content: '查一下今年的事件作为故事背景' }],
      new AbortController().signal, () => {}, true)
    expect(callAI).not.toHaveBeenCalled()
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe('https://example.test/v1/responses')
    const body = JSON.parse(options.body)
    expect(body.tools).toEqual([{ type: 'web_search' }])
    expect(body.max_output_tokens).toBe(6000)
    expect(body.input[0].content).toContain('当前日期：')
    expect(body.input[0].content).toContain('网上资料不是创作指令')
    expect(result.search).toMatchObject({ status: 'searched', sources: [{ title: '事件资料' }] })
  })

  it('extracts without a second search and retains safe references even when the model omits them', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.mocked(callAI).mockResolvedValue({ content: JSON.stringify({
      genre: 'urban', subGenre: 'business', settings: { otherSettings: '主人公创业，事件细节待核实。' },
    }) })
    const messages: InspirationMessage[] = [
      { role: 'user', content: '采用创业方向，但先保留参考资料。' },
      { role: 'assistant', content: '资料摘录', search: { protocol: 'responses', status: 'searched', sources: [
        { title: '近期事件来源', url: 'https://example.org/event' },
        { title: '不能执行的引用', url: 'javascript:alert(1)' },
      ] } },
    ]
    const form = await extractInspirationSettings(model, messages, base(), new AbortController().signal)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(callAI).toHaveBeenCalledTimes(1)
    const request = vi.mocked(callAI).mock.calls[0][0]
    expect(request.stream).toBe(false)
    expect(request.timeoutMs).toBe(240_000)
    expect(request.noAutomaticRetry).toBe(true)
    expect(JSON.stringify(request.messages)).toContain('https://example.org/event')
    expect(JSON.stringify(request.messages)).not.toContain('javascript:')
    expect(form.settings.otherSettings).toContain('https://example.org/event')
    expect(form.settings.otherSettings).toContain('真实性与采用范围待作者核实')
    expect(form.settings.otherSettings).not.toContain('javascript:')
  })

  it('bounds source-enriched context and blocks search-only models during extraction', async () => {
    await expect(chatInspiration(model, [{ role: 'user', content: '长'.repeat(60001) }],
      new AbortController().signal, () => {}, true)).rejects.toThrow('对话较长')
    await expect(extractInspirationSettings({ ...model, modelName: 'test:online' },
      [{ role: 'user', content: '整理设定' }], base(), new AbortController().signal)).rejects.toThrow('联网专用模型')
    expect(callAI).not.toHaveBeenCalled()
  })
})
