// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, ref } from 'vue'
import { useAssistantChat } from './useAssistantChat'
import { useNovelStore } from '@/stores/novel'
import { useConfigStore } from '@/stores/config'
import { useKnowledgeStore } from '@/stores/knowledge'
import { chatWithOptionalSearch } from '@/services/chatSearch'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { createStoryMemoryBinding } from '@/services/storyMemory'
import { captureDataPanelReferenceItem, recordDataPanelReference } from '@/services/dataPanelReference'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'

vi.mock('@/services/chatSearch', () => ({ chatWithOptionalSearch: vi.fn() }))
beforeEach(() => { setActivePinia(createPinia()); vi.mocked(chatWithOptionalSearch).mockReset() })

function setup() {
  const store = useNovelStore()
  const config = useConfigStore()
  config.models = [{ id: 'model', name: 'model', modelName: 'model', apiKey: 'test-only', baseUrl: 'https://example.test', maxTokens: 100, temperature: 0.7, topP: 0.9 }]
  const form = { genre: '', subGenre: '', tags: [], targetWordCountMin: 10, targetWordCountMax: 20, writingStyle: store.defaultWritingStyle(), settings: store.defaultSettings() }
  const first = store.addNovel(form)
  const second = store.addNovel(form)
  const id = ref(first.id)
  const scope = effectScope()
  const chat = scope.run(() => useAssistantChat(() => id.value))!
  return { chat, id, first, second, scope, store, config }
}

describe('对话中的前文原文', () => {
  const price = '鲛脂怎么卖？\n一两要十二块灵石。'

  async function ask(contents: string[], current: number | null) {
    const { first, store, scope } = setup()
    const chapters = contents.map(content => store.addChapter(first.id, { content })!)
    const chapterId = current === null ? '' : chapters[current].id
    const chat = scope.run(() => useAssistantChat(() => first.id, () => chapterId))!
    vi.mocked(chatWithOptionalSearch).mockResolvedValue({ content: '已回答' })
    chat.inputText.value = '鲛脂多少灵石一两'
    await chat.sendMessage()
    scope.stop()
    return vi.mocked(chatWithOptionalSearch).mock.calls[0][0].messages[0].content
  }

  it('在第三章问价格时，附上第一章的原句并要求注明章号', async () => {
    const prompt = await ask([price, '次日启程。', '船靠了岸。'], 2)
    expect(prompt).toContain('【主要角色】\n\n\n【最近章节摘要】')
    expect(prompt).not.toContain('【数据面板（')
    expect(prompt).not.toContain('先看数据面板')
    expect(prompt).toContain('第1章：\n' + price)
    expect(prompt).toContain('作者问到的细节先看原文，以原文为准，并说明在第几章。')
    expect(prompt).toContain('我手头的资料里没有')
    expect(prompt).not.toContain('没有原文')
  })

  it('在第二章问价格时不带第三章，保留原来的提示', async () => {
    const prompt = await ask(['启程。', '船靠了岸。', price], 1)
    expect(prompt).not.toContain('一两要十二块灵石。')
    expect(prompt).not.toContain('【前文原文片段】')
    expect(prompt).toContain('前面各章这里只有摘要和回顾，没有原文。')
    expect(prompt).toContain('没有原文。作者问到的细节在里面找不到时')
  })

  it('没有当前章时能找到最后一章的原句', async () => {
    const prompt = await ask(['启程。', '船靠了岸。', price], null)
    expect(prompt).toContain('第3章：\n' + price)
  })
})

describe('对话中的数据面板', () => {
  it('在第二章问时包含本章已确认的变化，离开章节后按全书回答', async () => {
    const { first, store, scope } = setup()
    const chapters = ['林舟开始修炼。', '他第一次突破。', '他再次突破。'].map(content => store.addChapter(first.id, { content })!)
    first.dataPanels = [{ id: 'hero', name: '林舟', category: '角色', relatedKeywords: [], createdAt: first.createdAt,
      updatedAt: first.createdAt, fields: [{ id: 'level', name: '境界', value: '炼气', unit: '', note: '' }] }]
    const item = first.dataPanels[0]
    for (const [chapter, value] of [[chapters[1], '筑基'], [chapters[2], '金丹']] as const) {
      const before = captureDataPanelReferenceItem(item)
      item.fields[0].value = value
      recordDataPanelReference(item, before, { kind: 'chapter', novelId: first.id, chapterId: chapter.id,
        chapterIndex: chapter.chapterIndex, sourceVersionId: buildAnalysisSourceVersionId(chapter.content),
        quote: chapter.content, referenceVersion: 'v1' }, first.createdAt, chapter.id)
    }

    const current = ref(chapters[1].id)
    const chat = scope.run(() => useAssistantChat(() => first.id, () => current.value))!
    vi.mocked(chatWithOptionalSearch).mockResolvedValue({ content: '已回答' })
    const ask = async () => {
      chat.inputText.value = '林舟现在什么境界？'
      await chat.sendMessage()
      const calls = vi.mocked(chatWithOptionalSearch).mock.calls
      return calls[calls.length - 1][0].messages[0].content
    }
    const second = await ask()
    expect(second).toContain('【主要角色】\n\n\n【数据面板（作者确认过的数值，截至第 2 章）】')
    expect(second).toContain('[角色] 林舟：境界=筑基')
    expect(second).not.toContain('金丹')
    expect(second).toContain('等级、物品、数量这类问题先看数据面板。作者问到的剧情细节先看原文')
    current.value = ''
    const whole = await ask()
    expect(whole).toContain('【数据面板（作者确认过的数值，全书）】')
    expect(whole).toContain('[角色] 林舟：境界=金丹')
    expect(whole).not.toContain('境界=筑基')
    scope.stop()
  })
})

describe('chat lifecycle and book isolation', () => {
  it('uses valid earlier manuscript memories and omits future or changed ones', async () => {
    const { first, scope, store } = setup()
    const chapters = ['开篇证词。', '正在编辑。', '终局真相。'].map(content => store.addChapter(first.id, { content })!)
    const memories = [0, 2].map((index, i) => {
      const memoryScope = { kind: 'book' as const, throughChapterId: chapters[index].id }
      const summary = i ? '未来回顾不可提前进入。' : '前文回顾可以使用。'
      return { id: 'memory-' + i, novelId: first.id, title: '回顾', scope: memoryScope, summary, history: [],
        source: createStoryMemoryBinding(first, memoryScope, summary, 'author', first.createdAt) }
    })
    useReconstructionWorkspaceStore().storyMemoriesByNovel[first.id] = memories
    const local = effectScope(), chat = local.run(() => useAssistantChat(() => first.id, () => chapters[1].id))!
    vi.mocked(chatWithOptionalSearch).mockResolvedValue({ content: '建议' })
    chat.inputText.value = '结合前文帮我想一想'; await chat.sendMessage()
    const prompt = vi.mocked(chatWithOptionalSearch).mock.calls[0][0].messages[0].content
    expect(prompt).toContain(memories[0].summary)
    expect(prompt).not.toContain(memories[1].summary)
    store.updateChapter(first.id, chapters[0].id, { content: '作者改写了开篇。' })
    chat.inputText.value = '再次检查'; await chat.sendMessage()
    expect(vi.mocked(chatWithOptionalSearch).mock.calls[1][0].messages[0].content).not.toContain(memories[0].summary)
    local.stop(); scope.stop()
  })

  it('reads the current chapter outline and its withheld reveals', async () => {
    const { first, scope, store } = setup()
    const chapters = ['第一章正文。', '第二章正文。'].map(content => store.addChapter(first.id, { content })!)
    await useReconstructionWorkspaceStore().saveChapterOutline(first.id, { chapterNumber: chapters[1].chapterIndex + 1, title: '夜访', outline: {
      plot: '三更后，沈砚翻进盐仓旧址，撞见持刀的白鹭。', keyEvents: ['夜探盐仓', '撞见白鹭'], endingState: '白鹭约他三天后在渡口见',
      castCharacterIds: [], mustHappen: [], withheldReveals: [{ content: '白鹭是遇难者的女儿', untilChapterNumber: 7 }] } })
    const local = effectScope(), chat = local.run(() => useAssistantChat(() => first.id, () => chapters[1].id))!
    vi.mocked(chatWithOptionalSearch).mockResolvedValue({ content: '建议' })
    chat.inputText.value = '这一章怎么写'; await chat.sendMessage()
    const prompt = vi.mocked(chatWithOptionalSearch).mock.calls[0][0].messages[0].content
    expect(prompt).toContain('【章纲：本章细纲与接下来的规划')
    expect(prompt).toContain('撞见持刀的白鹭')
    expect(prompt).toContain('白鹭约他三天后在渡口见')
    expect(prompt).toContain('本章不得揭露：白鹭是遇难者的女儿')
    const other = local.run(() => useAssistantChat(() => first.id, () => chapters[0].id))!
    other.inputText.value = '这一章怎么写'; await other.sendMessage()
    expect(vi.mocked(chatWithOptionalSearch).mock.calls[1][0].messages[0].content).not.toContain('本章不得揭露：')
    local.stop(); scope.stop()
  })

  it('sends a secret setting only from the chapter the author allowed, never one kept from the AI, and none without a chapter', async () => {
    const { first, scope, store } = setup()
    const chapters = ['第一章正文。', '第二章正文。'].map(content => store.addChapter(first.id, { content })!)
    store.getNovel(first.id)!.secretSettings = [
      { id: 'late', content: '白鹭是遇难者的女儿', visibility: { mode: 'from-chapter', chapter: 2 }, updatedAt: first.createdAt },
      { id: 'kept', content: '盐仓底下另有密室', visibility: { mode: 'never' }, updatedAt: first.createdAt },
    ]
    vi.mocked(chatWithOptionalSearch).mockResolvedValue({ content: '建议' })
    const local = effectScope()
    const prompts: string[] = []
    for (const chapterId of [chapters[0].id, chapters[1].id, '']) {
      const chat = local.run(() => useAssistantChat(() => first.id, () => chapterId))!
      chat.inputText.value = '这一章怎么写'; await chat.sendMessage()
      const calls = vi.mocked(chatWithOptionalSearch).mock.calls
      prompts.push(calls[calls.length - 1][0].messages[0].content)
    }
    expect(prompts[0]).not.toContain('白鹭是遇难者的女儿')
    expect(prompts[1]).toContain('【作者保密设定')
    expect(prompts[1]).toContain('白鹭是遇难者的女儿')
    expect(prompts[2]).not.toContain('白鹭是遇难者的女儿')
    expect(prompts.join('\n')).not.toContain('盐仓底下另有密室')
    local.stop(); scope.stop()
  })

  it('excludes unconfirmed or stale chapter summaries and uses them only after confirmation', async () => {
    const { chat, first, scope, store } = setup()
    const chapter = store.addChapter(first.id, { content: '作者正文。' })!
    store.updateChapter(first.id, chapter.id, { summary: '独特摘要：白塔钥匙归苏禾。', summarySource: undefined })
    vi.mocked(chatWithOptionalSearch).mockResolvedValue({ content: '已检查' })
    const ask = async () => {
      chat.inputText.value = '整理目前剧情'
      await chat.sendMessage()
      const calls = vi.mocked(chatWithOptionalSearch).mock.calls
      return calls[calls.length - 1][0].messages[0].content
    }
    expect(await ask()).not.toContain('白塔钥匙归苏禾')
    store.updateChapter(first.id, chapter.id, { summary: chapter.summary })
    const asked = await ask()
    expect(asked).toContain('白塔钥匙归苏禾')
    expect(asked).toContain('不要说正文没写过')
    store.updateChapter(first.id, chapter.id, { content: '作者修改了正文。' })
    expect(await ask()).not.toContain('白塔钥匙归苏禾')
    scope.stop()
  })
  it('knows software operations and reads only mounted book knowledge with updates visible next turn', async () => {
    const { chat, first, scope, store } = setup()
    const knowledge = useKnowledgeStore()
    const mounted = knowledge.createKB('本书历史资料')
    const other = knowledge.createKB('其他项目资料')
    knowledge.addEntry(mounted.id, { title: '县学', category: '事件', content: '县学于此年重建。', summary: '', tags: [] })
    knowledge.addEntry(other.id, { title: '无关秘密', category: '其他', content: '另一部小说的隐藏结局。', summary: '', tags: [] })
    store.bindKnowledgeBase(first.id, mounted.id)
    vi.mocked(chatWithOptionalSearch).mockResolvedValue({ content: '已读取本书资料。' })
    chat.inputText.value = '这个软件如何使用知识库？县学是什么情况？'
    await chat.sendMessage()
    const prompt = vi.mocked(chatWithOptionalSearch).mock.calls[0][0].messages[0].content
    expect(prompt).toContain('县学于此年重建')
    expect(prompt).toContain('正文编辑器 / 书内对话助手')
    expect(prompt).toContain('对话生成本身不写入数据库')
    expect(prompt).not.toContain('隐藏结局')
    expect(prompt).not.toContain('其他项目资料')
    knowledge.addEntry(mounted.id, { title: '县学补充', category: '事件', content: '县学后来扩建了藏书楼。', summary: '', tags: [] })
    chat.inputText.value = '县学后来如何？'
    await chat.sendMessage()
    expect(vi.mocked(chatWithOptionalSearch).mock.calls[1][0].messages[0].content).toContain('扩建了藏书楼')
    scope.stop()
  })
  it('reads the current chapter only, refreshes on chapter change, and bounds long manuscripts', async () => {
    const { first, store, scope } = setup()
    const firstChapter = store.addChapter(first.id, { title: '第一幕', content: `开场${'甲'.repeat(7000)}结尾` })!
    const secondChapter = store.addChapter(first.id, { title: '第二幕', content: '下一幕的未公开正文' })!
    const currentChapterId = ref(firstChapter.id)
    const chapterScope = effectScope()
    const chat = chapterScope.run(() => useAssistantChat(() => first.id, () => currentChapterId.value))!
    vi.mocked(chatWithOptionalSearch).mockResolvedValue({ content: '本章建议' })
    chat.inputText.value = '帮我看当前正文'
    await chat.sendMessage()
    const firstPrompt = vi.mocked(chatWithOptionalSearch).mock.calls[0][0].messages[0].content
    expect(firstPrompt).toContain('开场')
    expect(firstPrompt).toContain('结尾')
    expect(firstPrompt).toContain('中段省略')
    expect(firstPrompt).not.toContain('下一幕的未公开正文')
    expect(firstPrompt).not.toContain('甲'.repeat(6000))
    currentChapterId.value = secondChapter.id
    chat.inputText.value = '现在这一章呢？'
    await chat.sendMessage()
    const secondPrompt = vi.mocked(chatWithOptionalSearch).mock.calls[1][0].messages[0].content
    expect(secondPrompt).toContain('下一幕的未公开正文')
    expect(secondPrompt).not.toContain('第一幕')
    chapterScope.stop()
    scope.stop()
  })

  it('reads the latest unsaved draft for each turn, including quick follow-ups', async () => {
    const { first, store, scope } = setup()
    const savedContent = '已经保存的原文。'
    const chapter = store.addChapter(first.id, { content: savedContent })!
    const draftBeginning = `未保存的开头。${'甲'.repeat(4000)}`
    const draftEnding = `${'乙'.repeat(2000)}未保存的章末。`
    const draft = ref(`${draftBeginning}被略去的中段。${draftEnding}`)
    const chapterScope = effectScope()
    const chat = chapterScope.run(() => useAssistantChat(() => first.id, () => chapter.id, () => draft.value))!
    vi.mocked(chatWithOptionalSearch).mockResolvedValue({ content: '本章建议' })
    chat.inputText.value = '按当前章节想两个方向'
    await chat.sendMessage()
    const firstPrompt = vi.mocked(chatWithOptionalSearch).mock.calls[0][0].messages[0].content
    expect(firstPrompt).toContain(`${draftBeginning.slice(0, 4000)}\n（中段省略）\n${draftEnding.slice(-2000)}`)
    expect(firstPrompt).not.toContain('被略去的中段')
    expect(firstPrompt).not.toContain(savedContent)

    draft.value = '二次编辑加入了新的伏笔。'
    chat.quickAsk('沿第一个思路继续推演')
    await vi.waitFor(() => expect(chat.thinking.value).toBe(false))
    const followUpPrompt = vi.mocked(chatWithOptionalSearch).mock.calls[1][0].messages[0].content
    expect(followUpPrompt).toContain(draft.value)
    expect(followUpPrompt).not.toContain('未保存的章末')
    expect(chapter.content).toBe(savedContent)
    chapterScope.stop()
    scope.stop()
  })

  it('treats an empty live draft as empty and reads drafts only for chapters in the current book', async () => {
    const { first, second, store, scope } = setup()
    const savedContent = '作者已在编辑框清空的旧正文。'
    const chapter = store.addChapter(first.id, { content: savedContent })!
    const otherChapter = store.addChapter(second.id, { content: '另一部书的正文。' })!
    const currentChapterId = ref(chapter.id)
    const readDraft = vi.fn(() => '')
    const chapterScope = effectScope()
    const chat = chapterScope.run(() => useAssistantChat(() => first.id, () => currentChapterId.value, readDraft))!
    vi.mocked(chatWithOptionalSearch).mockResolvedValue({ content: '建议' })
    chat.inputText.value = '怎么开场？'
    await chat.sendMessage()
    const emptyPrompt = vi.mocked(chatWithOptionalSearch).mock.calls[0][0].messages[0].content
    expect(emptyPrompt).toContain('当前正文为空')
    expect(emptyPrompt).not.toContain(savedContent)

    currentChapterId.value = otherChapter.id
    chat.inputText.value = '再想一个方向'
    await chat.sendMessage()
    const unboundPrompt = vi.mocked(chatWithOptionalSearch).mock.calls[1][0].messages[0].content
    expect(unboundPrompt).toContain('当前未定位到具体编辑章节')
    expect(readDraft).toHaveBeenCalledTimes(1)
    chapterScope.stop()
    scope.stop()
  })

  it('does not show or resend raw inspiration but still uses confirmed settings', async () => {
    const { chat, first, store, scope } = setup()
    store.setInspirationHistory(first.id, [{
      id: 'idea-only', role: 'user', content: '讨论过但已否定的旧方案', timestamp: first.createdAt,
    }])
    first.settings.protagonist.background = '已确认的主角背景'
    expect(chat.messages.value).toHaveLength(0)
    vi.mocked(chatWithOptionalSearch).mockResolvedValue({ content: '本次建议' })
    chat.inputText.value = '现在该怎么写'
    await chat.sendMessage()
    const prompt = vi.mocked(chatWithOptionalSearch).mock.calls[0][0].messages
    expect(JSON.stringify(prompt)).not.toContain('已否定的旧方案')
    expect(JSON.stringify(prompt)).toContain('已确认的主角背景')
    chat.clear()
    expect(first.chatHistory).toHaveLength(0)
    expect(first.inspirationHistory).toHaveLength(1)
    scope.stop()
  })

  it('routes chat to outline by default and an explicit chat model with search either on or off', async () => {
    const { chat, config, scope } = setup()
    config.models.push({ ...config.models[0], id: 'outline' },
      { ...config.models[0], id: 'chat', chatSearchProtocol: 'responses' })
    config.assignments.outline = 'outline'
    config.assignments.writing = 'model'
    vi.mocked(chatWithOptionalSearch).mockResolvedValue({ content: '构思建议' })
    chat.inputText.value = '普通构思'
    await chat.sendMessage()
    expect(vi.mocked(chatWithOptionalSearch).mock.calls[0][0]).toMatchObject({ model: { id: 'outline' }, webSearch: false })
    config.assignments.chat = 'chat'
    chat.toggleSearch()
    chat.inputText.value = '查询背景'
    await chat.sendMessage()
    expect(vi.mocked(chatWithOptionalSearch).mock.calls[1][0]).toMatchObject({
      model: { id: 'chat', chatSearchProtocol: 'responses' }, webSearch: true,
    })
    chat.toggleSearch()
    chat.inputText.value = '不搜索继续构思'
    await chat.sendMessage()
    expect(vi.mocked(chatWithOptionalSearch).mock.calls[2][0]).toMatchObject({ model: { id: 'chat' }, webSearch: false })
    expect(config.getModelForTask('outline')?.id).toBe('outline')
    expect(config.getModelForTask('writing')?.id).toBe('model')
    scope.stop()
  })

  it('keeps the search switch per book, off by default', () => {
    const { chat, id, first, second, scope } = setup()
    expect(chat.webSearch.value).toBe(false)
    chat.toggleSearch()
    expect(first.chatWebSearchEnabled).toBe(true)
    id.value = second.id
    expect(chat.webSearch.value).toBe(false)
    scope.stop()
  })

  it.each(['switch-book', 'clear', 'stop', 'dispose'] as const)('rejects late responses after %s', async action => {
    const { chat, id, first, second, scope } = setup()
    let finish!: (value: { content: string }) => void
    vi.mocked(chatWithOptionalSearch).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    chat.toggleSearch()
    chat.inputText.value = '测试问题'
    const pending = chat.sendMessage()
    const signal = vi.mocked(chatWithOptionalSearch).mock.calls[0][0].signal
    if (action === 'switch-book') id.value = second.id
    else if (action === 'clear') chat.clear()
    else if (action === 'dispose') scope.stop()
    else chat.stop()
    expect(signal.aborted).toBe(true)
    finish({ content: '不应该写入的旧回复' })
    await pending
    expect(first.chatHistory.some(item => item.role === 'assistant')).toBe(false)
    expect(second.chatHistory).toHaveLength(0)
    scope.stop()
  })

  it('lets the current request finish when the next-message search preference changes', async () => {
    const { chat, first, scope } = setup()
    let finish!: (value: { content: string }) => void
    vi.mocked(chatWithOptionalSearch).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    chat.toggleSearch()
    chat.inputText.value = '正在联网的问题'
    const pending = chat.sendMessage()
    chat.toggleSearch()
    expect(chat.webSearch.value).toBe(false)
    expect(chat.thinking.value).toBe(true)
    expect(vi.mocked(chatWithOptionalSearch).mock.calls[0][0]).toMatchObject({ webSearch: true })
    expect(vi.mocked(chatWithOptionalSearch).mock.calls[0][0].signal.aborted).toBe(false)
    finish({ content: '后台执行完成' })
    await pending
    expect(first.chatHistory.slice(-1)[0]?.content).toBe('后台执行完成')
    scope.stop()
  })

  it('persists search evidence with the message, without changing manuscript', async () => {
    const { chat, first, scope } = setup()
    vi.mocked(chatWithOptionalSearch).mockResolvedValue({ content: '建议', search: { protocol: 'responses', status: 'searched', sources: [{ url: 'https://example.org', title: '来源' }] } })
    chat.toggleSearch()
    chat.inputText.value = '我的问题'
    await chat.sendMessage()
    expect(first.chatHistory[1].search?.sources).toHaveLength(1)
    expect(first.chapters).toHaveLength(0)
    scope.stop()
  })

  it('shows missing-key errors without dropping the unsent text', async () => {
    const { chat, config, scope } = setup()
    config.models[0].apiKey = ''
    chat.inputText.value = '保留这个问题'
    await chat.sendMessage()
    expect(chat.error.value).toContain('API 密钥')
    expect(chat.inputText.value).toBe('保留这个问题')
    expect(chatWithOptionalSearch).not.toHaveBeenCalled()
    scope.stop()
  })
})
