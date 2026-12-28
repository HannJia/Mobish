import { describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import * as ai from '@/services/ai'
import type { ModelConfig } from '@/stores/config'
import type { Chapter, ChapterOutline, ChapterPlan, Character, Novel, Volume } from '@/types/novel'
import {
  formatChapterPlanContext, generateChapterOutline, generateChapterOutlines, generateChapterPlanDrafts, generateVolumeChapterPlanDrafts, normalizeChapterPlanDrafts, normalizeStoryArcDrafts, normalizeStoryPromiseDrafts, normalizeStoryStateProposalDrafts,
} from '@/services/storyPlanning'

function createNovel(): Novel {
  const now = '2026-01-01T00:00:00.000Z'
  return {
    id: 'novel-1', title: '测试小说', genre: '科幻', subGenre: '星际', genreLabel: '科幻', subGenreLabel: '星际',
    tags: [], targetWordCountMin: 80, targetWordCountMax: 120, currentWordCount: 0,
    writingStyle: { narrativePov: '', toneStyle: '', descriptionDensity: '', dialogueStyle: '', combatStyle: '', pacingControl: '', emotionExpression: '' },
    settings: {
      protagonist: { name: '', gender: '', age: '', background: '', personality: [], initialPower: '', cheatDescription: '', romanceTendency: '' },
      supportingCharacters: [], worldBuilding: { worldType: '', worldScale: '', socialStructure: '', techLevel: '', specialRules: '' },
      powerSystem: { systemName: '', levelHierarchy: '', combatStyleDesc: '', auxiliarySystems: '' },
      coreConflict: { mainConflict: '', mainVillain: '', factionConflicts: '', coreSuspense: '' },
      romance: { romanceType: '', developmentPace: '', toneChanges: '', emotionalConflict: '' },
      payoff: { faceSlapFrequency: '', levelUpPace: '', patterns: [] }, structure: { foreshadowingDensity: '' }, otherSettings: '',
    },
    outline: '总纲', synopsis: '', volumes: [], characters: [], chatHistory: [], knowledgeBaseIds: [], dataPanels: [], dataPanelChanges: [],
    chapters: [{ id: 'chapter-1', volumeIndex: 0, chapterIndex: 0, title: '第一章', content: '', summary: '', wordCount: 0, status: 'completed', createdAt: now, updatedAt: now }],
    eventLog: [{ id: 'event-1', chapterIndex: 0, title: '失踪案', description: '', characters: [], type: '主线', status: 'developing', targetChapter: 4, timestamp: now }],
    storyArcs: [{ id: 'arc-1', title: '追查失踪案', description: '', type: 'main', importance: 5, status: 'active', reactivateAt: '', characterIds: [], nodes: [{ id: 'node-1', title: '发现线索', description: '', targetChapter: 2, status: 'pending', createdAt: now, updatedAt: now }], createdAt: now, updatedAt: now }],
    chapterPlans: [], storyStateProposals: [], status: 'writing', createdAt: now, updatedAt: now,
  }
}

describe('chapter planning', () => {
  it('only returns unique single-chapter plans inside the requested batch and volume', async () => {
    setActivePinia(createPinia())
    const novel = createNovel()
    const volume = { id: 'first', volumeIndex: 0, title: '码头', theme: '追查', summary: '寻找凭证', keyTurningPoints: '账簿被调换', characterChanges: '', estimatedChapters: 40, estimatedWordCount: 10 }
    const next = { ...volume, id: 'second', volumeIndex: 1, title: '灯塔', estimatedChapters: 10 }
    novel.volumes = [volume, next]
    const plan = (start: number, end = start) => ({
      horizon: 'next', title: `章纲 ${start}`, objective: '找到来源', beats: ['收到信号'],
      targetChapterStart: start, targetChapterEnd: end,
    })
    let omitChapter = 0
    const request = vi.spyOn(ai, 'callAI').mockImplementation(async ({ messages }) => {
      const prompt = messages[1].content
      const batch = /本批必须逐章生成：([\d、]+)/.exec(String(prompt))![1].split('、').map(Number)
      const rows = [plan(500), plan(batch[0], batch[0] + 1), ...batch.map(index => plan(index)), plan(batch[0])]
      return { content: JSON.stringify({ plans: rows.filter(row => row.targetChapterStart !== omitChapter) }), finishReason: 'stop' }
    })
    try {
      const model = { maxTokens: 4096 } as ModelConfig
      const batches: number[][] = []
      const first = await generateVolumeChapterPlanDrafts(novel, volume, model, [], (_completed, _total, drafts) => {
        batches.push(drafts.map(draft => draft.targetChapterStart + 1))
      })
      expect(first.missing).toBe(0)
      expect(first.drafts.map(draft => draft.targetChapterStart + 1)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1))
      expect(first.drafts.every(draft => draft.targetChapterEnd === draft.targetChapterStart)).toBe(true)
      expect(batches[0]).toEqual([])
      expect(batches.slice(1).every(batch => batch.length > 0)).toBe(true)
      expect(request).toHaveBeenCalledTimes(10)
      const firstPrompt = String(request.mock.calls[0][0].messages[1].content)
      expect(firstPrompt).toContain('转折：账簿被调换')
      expect(firstPrompt).toContain('本批必须逐章生成：1、2、3、4。')
      expect(firstPrompt).toContain('150–300 字、能照着直接起草的剧情')
      expect(firstPrompt).toContain('只学写法，不要沿用其中的人物和情节')
      omitChapter = 45
      const second = await generateVolumeChapterPlanDrafts(novel, next, model)
      expect(second.missing).toBe(1)
      expect(second.drafts.map(draft => draft.targetChapterStart + 1)).toEqual([41, 42, 43, 44, 46, 47, 48, 49, 50])
      expect(request.mock.calls[10][0].messages[1].content).toContain('本卷范围：第 41–50 章')
      novel.chapterPlans = [...first.drafts, ...second.drafts].map((draft, index) => ({ ...draft,
        id: `plan-${index}`, createdAt: novel.createdAt, updatedAt: novel.updatedAt }))
      omitChapter = 0
      const filled = await generateVolumeChapterPlanDrafts(novel, next, model)
      expect(filled.missing).toBe(0)
      expect(filled.drafts.map(draft => draft.targetChapterStart + 1)).toEqual([45])
      expect(request.mock.lastCall?.[0].messages[1].content).toContain('本批必须逐章生成：45。')
    } finally { request.mockRestore() }
  })

  it.each([8192, 800])('uses the configured output budget of %i and rejects incomplete plans', async maxTokens => {
    setActivePinia(createPinia())
    const request = vi.spyOn(ai, 'callAI').mockResolvedValueOnce({ content: '{"plans":[]}', finishReason: 'length' })
    try {
      await expect(generateChapterPlanDrafts(createNovel(), { maxTokens } as ModelConfig)).rejects.toThrow('未完整返回')
      expect(request).toHaveBeenCalledWith(expect.objectContaining({ maxTokens }))
      const prompt = String(request.mock.calls[0][0].messages[1].content)
      expect(prompt).toContain('不得为了凑层数扩展结局后的章节')
      expect(prompt).toContain('next：1 条，只覆盖下一章，summary 按【单章细纲写法】写成场景段落')
    } finally { request.mockRestore() }
  })
  it('normalizes AI story arc drafts and clamps milestone chapter numbers', () => {
    const arcs = normalizeStoryArcDrafts([{
      title: '主线追查', description: '调查异常来源', type: 'main', importance: 8,
      characterNames: ['林岚'],
      nodes: [
        { title: '发现线索', description: '首次定位', targetChapter: 0 },
        { title: '真相揭露', description: '完成调查', targetChapter: 18 },
      ],
    }, {
      title: '', nodes: [],
    }])

    expect(arcs).toHaveLength(1)
    expect(arcs[0].type).toBe('main')
    expect(arcs[0].importance).toBe(5)
    expect(arcs[0].nodes.map(node => node.targetChapter)).toEqual([1, 18])
  })

  it('normalizes AI plans to zero-based chapters and known relations', () => {
    const novel = createNovel()
    const plans = normalizeChapterPlanDrafts(novel, [{
      horizon: 'next', title: '追踪航标', objective: '找到来源', summary: '推进调查', beats: ['收到信号'],
      targetChapterStart: 5, targetChapterEnd: 7, relatedArcIds: ['arc-1', 'fake'], relatedEventIds: ['event-1'],
    }])
    expect(plans).toHaveLength(1)
    expect(plans[0].targetChapterStart).toBe(1)
    expect(plans[0].targetChapterEnd).toBe(1)
    expect(plans[0].relatedArcIds).toEqual(['arc-1'])
    expect(plans[0].source).toBe('ai')
  })

  it('validates state targets and converts proposed chapter numbers', () => {
    const novel = createNovel()
    const chapter = novel.chapters[0] as Chapter
    chapter.content = '正文已发现线索，追查需要后移。'
    const proposals = normalizeStoryStateProposalDrafts(novel, chapter, [
      { targetType: 'arc_node', targetId: 'node-1', parentId: 'arc-1', field: 'status', newValue: 'completed', evidence: '正文已发现线索' },
      { targetType: 'event', targetId: 'event-1', field: 'targetChapter', newValue: 8, reason: '需要后移', evidence: '追查需要后移' },
      { targetType: 'event', targetId: 'missing', field: 'status', newValue: 'resolved' },
    ])
    expect(proposals).toHaveLength(2)
    expect(proposals[0].oldValue).toBe('pending')
    expect(proposals[1].newValue).toBe('7')
    expect(normalizeStoryStateProposalDrafts(novel, chapter, [
      { targetType: 'event', targetId: 'event-1', field: 'status', newValue: 'resolved', evidence: '凭空解决了失踪案' },
    ])).toHaveLength(0)
  })

  it('does not normalize proposals for closed targets or targets omitted from the model allowlist', () => {
    const novel = createNovel(), chapter = novel.chapters[0]
    chapter.content = '林澈已经发现了新的线索。'
    novel.eventLog[0].status = 'resolved'
    novel.storyArcs![0].status = 'completed'
    expect(normalizeStoryStateProposalDrafts(novel, chapter, [
      { targetType: 'event', targetId: 'event-1', field: 'status', newValue: 'developing', evidence: chapter.content },
      { targetType: 'story_arc', targetId: 'arc-1', field: 'status', newValue: 'active', evidence: chapter.content },
      { targetType: 'arc_node', targetId: 'node-1', field: 'status', newValue: 'completed', evidence: chapter.content },
    ])).toHaveLength(0)
    novel.eventLog = Array.from({ length: 51 }, (_, index) => ({ ...novel.eventLog[0], id: 'listed-' + index, title: '事件' + index, status: 'planted' }))
    expect(normalizeStoryStateProposalDrafts(novel, chapter, [
      { targetType: 'event', targetId: 'listed-0', field: 'status', newValue: 'resolved', evidence: chapter.content },
      { targetType: 'event', targetId: 'listed-50', field: 'status', newValue: 'resolved', evidence: chapter.content },
    ]).map(item => item.targetId)).toEqual(['listed-0'])
  })

  it('only proposes new promises backed by chapter text and known arcs', () => {
    const novel = createNovel()
    const chapter = novel.chapters[0]
    chapter.content = '她留下了一封封存十年的密信。'
    const drafts = normalizeStoryPromiseDrafts(novel, chapter, [{
      title: '十年密信', description: '未来揭开密信', evidence: '封存十年的密信',
      relatedArcIds: ['arc-1', 'unknown'], targetChapter: 12,
    }, {
      title: '虚构密信', description: '无根据', evidence: '另一封神秘的密信',
    }])
    expect(drafts).toHaveLength(1)
    expect(drafts[0].field).toBe('create')
    expect(drafts[0].eventDraft?.relatedArcIds).toEqual(['arc-1'])
    expect(drafts[0].eventDraft?.targetChapter).toBe(11)
    novel.storyStateProposals = [{
      ...drafts[0], id: 'pending-promise', status: 'pending', createdAt: novel.createdAt, updatedAt: novel.updatedAt,
    }]
    expect(normalizeStoryPromiseDrafts(novel, chapter, [{
      title: '十年密信', description: '重复', evidence: '封存十年的密信',
    }])).toHaveLength(0)
  })

  it('formats next, near and far plans for the writing fact card', () => {
    const novel = createNovel()
    const now = novel.createdAt
    novel.chapterPlans = [
      { id: 'p1', horizon: 'next', title: '下一章', objective: '找到信号源', summary: '进入残骸', beats: ['解码'], targetChapterStart: 1, targetChapterEnd: 1, relatedArcIds: [], relatedEventIds: [], status: 'planned', source: 'user', createdAt: now, updatedAt: now },
      { id: 'p2', horizon: 'near', title: '近期', objective: '确认阴谋', summary: '连续调查', beats: [], targetChapterStart: 2, targetChapterEnd: 5, relatedArcIds: [], relatedEventIds: [], status: 'planned', source: 'ai', createdAt: now, updatedAt: now },
      { id: 'p3', horizon: 'far', title: '远期', objective: '阻止协议', summary: '最终收束', beats: [], targetChapterStart: 20, targetChapterEnd: 30, relatedArcIds: [], relatedEventIds: [], status: 'planned', source: 'ai', createdAt: now, updatedAt: now },
    ]
    const text = formatChapterPlanContext(novel, 1)
    expect(text).toContain('[下一章 / 第2章]')
    expect(text).toContain('[近期 / 第3-6章]')
    expect(text).toContain('[远期 / 第21-31章]')
    novel.chapterPlans[0].status = 'awaiting_review'
    expect(formatChapterPlanContext(novel, 1)).not.toContain('找到信号源')
  })
})

describe('single chapter outlines', () => {
  const model = { maxTokens: 4096 } as ModelConfig
  const generated = {
    title: '渡口来信', summary: '林岚到了渡口，收下一封信。', endingState: '林岚还没拆信。',
    beats: ['抵达渡口', '收下来信'], viewpoint: '', cast: [],
  }
  const response = (overrides: Record<string, unknown> = {}) => ({ content: JSON.stringify({ ...generated, ...overrides }), finishReason: 'stop' })
  const outline: ChapterOutline = {
    plot: '在车站等回信。', endingState: '火车开走了。', keyEvents: ['等回信'],
    castCharacterIds: [], mustHappen: ['拿到信封'],
    withheldReveals: [{ content: '寄信人的身份', untilChapterNumber: 4 }],
  }
  function singlePlan(novel: Novel, number: number, details: ChapterOutline): ChapterPlan {
    return {
      id: `plan-${number}`, title: `章纲${number}`, horizon: 'near', objective: '', summary: details.plot, beats: details.keyEvents,
      targetChapterStart: number - 1, targetChapterEnd: number - 1, outline: details,
      relatedArcIds: [], relatedEventIds: [], status: 'planned', source: 'user',
      createdAt: novel.createdAt, updatedAt: novel.updatedAt,
    }
  }
  function character(id: string, name: string, aliases: string[] = []): Character {
    return {
      id, name, aliases, identity: '船员', personality: '', powerLevel: '', faction: '', status: '活跃',
      firstAppearChapter: 0, description: '', relationships: [], events: [], avatarColor: '',
    }
  }

  it('carries generated plots and endings through three chapters without changing the novel', async () => {
    setActivePinia(createPinia())
    const novel = createNovel()
    const legacy = singlePlan(novel, 2, outline)
    delete legacy.outline
    novel.chapterPlans = [legacy]
    const before = structuredClone(novel)
    const first = { summary: '林岚在渡口收信，转身去找船员。', endingState: '林岚站在码头等船员。' }
    const second = { title: '登船', summary: '船员将林岚带上货船。', endingState: '货船刚刚离岸。' }
    const request = vi.spyOn(ai, 'callAI')
      .mockResolvedValueOnce(response(first))
      .mockResolvedValueOnce(response(second))
      .mockResolvedValueOnce(response({ summary: '林岚在船上拆开来信。', endingState: '她认出了信上的笔迹。' }))
    try {
      const chapters: number[] = []
      for await (const row of generateChapterOutlines(novel, [1, 2, 3], model)) {
        chapters.push(row.chapterNumber)
      }
      expect(chapters).toEqual([1, 2, 3])
      const secondPrompt = String(request.mock.calls[1][0].messages[1].content)
      expect(secondPrompt).toContain(`【上一章章末落点】\n${first.endingState}`)
      expect(secondPrompt).toContain(`【前面几章】\n第1章：${first.summary}`)
      const thirdPrompt = String(request.mock.calls[2][0].messages[1].content)
      expect(thirdPrompt).toContain(`【上一章章末落点】\n${second.endingState}`)
      expect(thirdPrompt).toContain(`【前面几章】\n第1章：${first.summary}\n第2章 登船：${second.summary}`)
      expect(novel).toEqual(before)
    } finally { request.mockRestore() }
  })

  it('uses a supplied draft as the previous chapter outline', async () => {
    setActivePinia(createPinia())
    const novel = createNovel()
    const drafts = [{ chapterNumber: 1, title: '草稿', outline }]
    const request = vi.spyOn(ai, 'callAI').mockResolvedValue(response())
    try {
      const result = await generateChapterOutlines(novel, [2], model, [], undefined, drafts).next()
      expect(result.value).toMatchObject({ chapterNumber: 2 })
      const prompt = String(request.mock.calls[0][0].messages[1].content)
      expect(prompt).toContain(`【上一章章末落点】\n${outline.endingState}`)
    } finally { request.mockRestore() }
  })

  it('organizes written text even when a confirmed outline exists', async () => {
    setActivePinia(createPinia())
    const novel = createNovel()
    novel.chapters[0].content = '林岚走到渡口，接过了船员递来的信。'
    novel.chapterPlans = [singlePlan(novel, 1, outline)]
    const request = vi.spyOn(ai, 'callAI').mockResolvedValue(response({ mustHappen: ['改掉作者约束'], withheldReveals: [] }))
    try {
      const result = await generateChapterOutline(novel, 1, model)
      const prompt = String(request.mock.calls[0][0].messages[1].content)
      expect(prompt).toContain('第 1 章整理本章细纲')
      expect(prompt).toContain(novel.chapters[0].content)
      expect(prompt).toContain('不得改写、不得补编')
      expect(prompt).not.toContain('【总纲】')
      expect(prompt).not.toContain('【本章要推进的线索】')
      expect(prompt).not.toContain('本章不得揭露')
      expect(result.outline.mustHappen).toEqual(outline.mustHappen)
      expect(result.outline.withheldReveals).toEqual(outline.withheldReveals)
    } finally { request.mockRestore() }
  })

  it('organizes only the displayed beginning and ending of a long chapter', async () => {
    setActivePinia(createPinia())
    const novel = createNovel()
    novel.chapters[0].content = '前段标记'.padEnd(7000, '甲') + '中段标记'.padEnd(1000, '乙') + '后段标记'.padEnd(5000, '丙')
    const request = vi.spyOn(ai, 'callAI').mockResolvedValue(response())
    try {
      await generateChapterOutline(novel, 1, model)
      const prompt = String(request.mock.calls[0][0].messages[1].content)
      expect(prompt).toContain('前段标记')
      expect(prompt).toContain('后段标记')
      expect(prompt).toContain('中段已省略')
      expect(prompt).not.toContain('中段标记')
    } finally { request.mockRestore() }
  })

  it('rewrites an unwritten chapter while keeping author constraints', async () => {
    setActivePinia(createPinia())
    const novel = createNovel()
    novel.characters = [character('old', '顾遥'), character('new', '林岚')]
    novel.chapterPlans = [singlePlan(novel, 1, { ...outline, viewpointCharacterId: 'old', castCharacterIds: ['old'] })]
    const request = vi.spyOn(ai, 'callAI').mockResolvedValue(response({ viewpoint: '林岚', cast: ['林岚'] }))
    try {
      const result = await generateChapterOutline(novel, 1, model)
      const prompt = String(request.mock.calls[0][0].messages[1].content)
      expect(prompt).toContain('重写')
      expect(prompt).toContain('【本章现有细纲】')
      expect(prompt).toContain(outline.plot)
      expect(prompt).toContain('必须发生：拿到信封')
      expect(result.outline).toMatchObject({
        endingState: generated.endingState, viewpointCharacterId: 'new', castCharacterIds: ['new'],
        mustHappen: outline.mustHappen, withheldReveals: outline.withheldReveals,
      })
    } finally { request.mockRestore() }
  })

  it('writes a stage ending with adjacent chapters and active threads in global chapter numbers', async () => {
    setActivePinia(createPinia())
    const novel = createNovel()
    const volume: Volume = {
      id: 'first', volumeIndex: 0, title: '起航', estimatedChapters: 3, estimatedWordCount: 1,
      theme: '', summary: '', keyTurningPoints: '', characterChanges: '',
    }
    novel.volumes = [
      volume,
      { ...volume, id: 'second', volumeIndex: 1, title: '渡口', estimatedChapters: 5,
        stages: [{ id: 's1', title: '查信', targetChapterStart: 3, targetChapterEnd: 4, endChange: '拿到旧地图' }] },
    ]
    novel.chapters.push({ ...novel.chapters[0], id: 'chapter-4', chapterIndex: 3, volumeIndex: 1,
      content: '林岚把船停在渡口。' })
    novel.chapterPlans = [
      singlePlan(novel, 4, { ...outline, endingState: '林岚决定下船寻人。' }),
      singlePlan(novel, 6, { ...outline, plot: '林岚沿着旧地图走进盐仓。' }),
    ]
    novel.storyArcs![0].nodes[0].targetChapter = 4
    const event = novel.eventLog[0]
    novel.eventLog = [
      { ...event, id: 'due', type: '伏笔', title: '船票上的记号', targetChapter: 4 },
      { ...event, id: 'late', type: '伏笔', title: '缺页的账簿', targetChapter: 3 },
      { ...event, id: 'resolved', type: '伏笔', title: '已经解开的谜题', targetChapter: 4, status: 'resolved' },
    ]
    const request = vi.spyOn(ai, 'callAI').mockResolvedValue(response())
    try {
      await generateChapterOutline(novel, 5, model)
      const prompt = String(request.mock.calls[0][0].messages[1].content)
      expect(prompt).toContain('为《测试小说》第 5 章写本章细纲。')
      expect(prompt).toContain('第 2 卷《渡口》（第 4–8 章）')
      expect(prompt).toContain('本章是阶段「查信」的最后一章，章末要落到：拿到旧地图')
      expect(prompt).toContain('【上一章章末落点】\n林岚决定下船寻人。')
      expect(prompt).toContain('【上一章正文结尾】\n林岚把船停在渡口。')
      expect(prompt).toContain('【下一章细纲】\n林岚沿着旧地图走进盐仓。')
      expect(prompt).toContain('本章章末要接得上下一章的开场。')
      expect(prompt).toContain('本章要完成的情节线节点：追查失踪案 → 发现线索')
      expect(prompt).toContain('本章要推进或回收的伏笔：船票上的记号')
      expect(prompt).toContain('已超期、尽快推进的伏笔：缺页的账簿（原计划第 4 章')
      expect(prompt).not.toContain('已经解开的谜题')
    } finally { request.mockRestore() }
  })

  it('normalizes characters and beats and rejects missing or truncated output', async () => {
    setActivePinia(createPinia())
    const novel = createNovel()
    novel.characters = [
      character('view', '林岚'), character('by-id', '顾遥'), character('by-name', '陈青'),
      character('by-alias', '苏禾', ['小禾']),
      character('duplicate-a', '同名', ['同别名']), character('duplicate-b', '同名', ['同别名']),
    ]
    const request = vi.spyOn(ai, 'callAI')
      .mockResolvedValueOnce(response({
        viewpoint: '林岚',
        cast: ['by-id', '陈青', '小禾', '同名', '同别名', '陌生人', '顾遥', '陈青'],
        beats: ['长'.repeat(70), '第二件事', '第三件事', '第四件事', '第五件事', '第六件事', '第七件事'],
      }))
      .mockResolvedValueOnce(response({ endingState: undefined }))
      .mockResolvedValueOnce({ ...response(), finishReason: 'length' })
    try {
      const { outline: normalized } = await generateChapterOutline(novel, 1, model)
      expect(normalized.viewpointCharacterId).toBe('view')
      expect(normalized.castCharacterIds).toEqual(['view', 'by-id', 'by-name', 'by-alias'])
      expect(normalized.keyEvents).toEqual(['长'.repeat(60), '第二件事', '第三件事', '第四件事', '第五件事', '第六件事'])
      await expect(generateChapterOutline(novel, 1, model)).rejects.toThrow('章末落点')
      await expect(generateChapterOutline(novel, 1, model)).rejects.toThrow('未正常完成')
    } finally { request.mockRestore() }
  })
})
