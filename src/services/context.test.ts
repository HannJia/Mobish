import { describe, expect, it } from 'vitest'
import { buildChapterFactCard, buildReviewContext, buildWritingContext, selectRelevantCharacters } from './context'
import { createChapterSourceBinding } from './derivedSources'
import { createStoryMemoryBinding } from './storyMemory'
import type { StoryMemoryRecord } from '@/types/storyMemory'
import { buildSemanticRecords } from './semanticIndex'
import type { Chapter, Novel } from '@/types/novel'
import { buildLongformFixture } from '@/test/longformEvalFixture'

function createNovel(characterNames: string[]): Novel {
  return {
    id: 'novel-1',
    title: '测试小说',
    genre: 'fantasy',
    subGenre: 'xianxia',
    genreLabel: '玄幻',
    subGenreLabel: '仙侠',
    tags: [],
    targetWordCountMin: 100,
    targetWordCountMax: 200,
    currentWordCount: 0,
    writingStyle: {
      narrativePov: '',
      toneStyle: '',
      descriptionDensity: '',
      dialogueStyle: '',
      combatStyle: '',
      pacingControl: '',
      emotionExpression: '',
    },
    settings: {
      protagonist: {
        name: '林青',
        gender: '',
        age: '',
        background: '',
        personality: [],
        initialPower: '',
        cheatDescription: '',
        romanceTendency: '',
      },
      supportingCharacters: [],
      worldBuilding: { worldType: '', worldScale: '', socialStructure: '', techLevel: '', specialRules: '' },
      powerSystem: { systemName: '', levelHierarchy: '', combatStyleDesc: '', auxiliarySystems: '' },
      coreConflict: { mainConflict: '', mainVillain: '', factionConflicts: '', coreSuspense: '' },
      romance: { romanceType: '', developmentPace: '', toneChanges: '', emotionalConflict: '' },
      payoff: { faceSlapFrequency: '', levelUpPace: '', patterns: [] },
      structure: { foreshadowingDensity: '' },
      otherSettings: '',
    },
    outline: '总大纲'.repeat(1000),
    synopsis: '',
    volumes: [
      {
        id: 'volume-1',
        volumeIndex: 0,
        title: '秘境卷',
        theme: '探索秘境',
        summary: '林青将在秘境卷中找到失落传承。',
        keyTurningPoints: '',
        characterChanges: '',
        estimatedChapters: 20,
        estimatedWordCount: 5,
      },
    ],
    chapters: [
      {
        id: 'chapter-1',
        volumeIndex: 0,
        chapterIndex: 0,
        title: '第一章',
        content: '',
        summary: '',
        wordCount: 0,
        status: 'draft',
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    ],
    characters: characterNames.map((name, index) => ({
      id: `char-${index}`,
      name,
      aliases: [],
      identity: '修士',
      personality: '',
      powerLevel: '',
      faction: '',
      status: '活跃',
      firstAppearChapter: index,
      description: '',
      relationships: [],
      events: [],
      avatarColor: '#fff',
    })),
    chatHistory: [],
    knowledgeBaseIds: [],
    eventLog: [],
    dataPanels: [],
    dataPanelChanges: [],
    chapterPlans: [{
      id: 'plan-1',
      horizon: 'next',
      title: '进入秘境',
      objective: '林青与苏瑶进入秘境',
      summary: '二人穿过入口并确认首个目标。',
      beats: ['进入秘境'],
      targetChapterStart: 0,
      targetChapterEnd: 0,
      relatedArcIds: [],
      relatedEventIds: [],
      status: 'planned',
      source: 'user',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    }],
    status: 'writing',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  }
}

describe('写作上下文', () => {
  it('preserves confirmed memory and causality in a late chapter with many unknown times', () => {
    const fixture = buildLongformFixture('large')
    fixture.novel.outline = '早期总纲与风格背景。'.repeat(1000)
    const chapter = fixture.novel.chapters[fixture.novel.chapters.length - 1]
    const context = buildWritingContext(fixture.novel, chapter, 8000, undefined, fixture.records, [], [])
    for (const fact of ['白鹭转交的父亲亲笔信', '明确不知情', '镇海司', '信任', '南城盐仓失火', '渔户围堵府衙']) {
      expect(context.outlineContext).toContain(fact)
    }
    expect(context.outlineContext.length).toBeLessThanOrEqual(8000 + 2 + context.worldSettings!.length)
    expect(context.outlineContext.match(/时间来源未知/g)?.length || 0).toBeLessThanOrEqual(4)
    expect(context.outlineContext).toContain('不得从全局最新时钟补值')
  }, 30_000) // 构造 200 章样例并拼接写作资料，单跑约 1.3 秒，并行时可能超过 5 秒。
  it('事实卡和检索记忆区分基础值与装备后的生效值', () => {
    const novel = createNovel(['林青'])
    novel.dataPanels = [
      { id: 'hero', name: '林青', category: '角色', fields: [{ id: 'attack', name: '攻击力', value: '20', unit: '', note: '' }],
        relatedKeywords: ['林青'], createdAt: novel.createdAt, updatedAt: novel.updatedAt },
      { id: 'sword', name: '铁剑', category: '装备', ownerItemId: 'hero', equipmentState: 'equipped',
        fields: [{ id: 'bonus', name: '攻击加成', value: '10', unit: '', note: '', modifier: { attribute: '攻击力', operation: 'flat' } }],
        relatedKeywords: [], createdAt: novel.createdAt, updatedAt: novel.updatedAt },
    ]
    expect(buildChapterFactCard(novel, novel.chapters[0])).toContain('生效值 30')
    expect(buildSemanticRecords(novel).find(record => record.sourceId === 'hero')?.content).toContain('基础 20')
    expect(buildSemanticRecords(novel).find(record => record.sourceId === 'hero')?.content).toContain('生效值 30')
    novel.dataPanels[1].equipmentState = 'stored'
    expect(buildChapterFactCard(novel, novel.chapters[0])).not.toContain('生效值 30')
  })

  it('相关角色筛选保留主角和本章命中角色', () => {
    const novel = createNovel(['林青', '苏瑶', '赵甲', '赵乙', '赵丙', '赵丁'])
    const chars = selectRelevantCharacters(novel, '苏瑶在秘境中遇险', 2)
    expect(chars.map(c => c.name)).toContain('林青')
    expect(chars.map(c => c.name)).toContain('苏瑶')
  })

  it('资料栏：隐藏的栏不发给 AI，自定义栏按「栏名：内容」带上，栏目设置本身不进审校', () => {
    const novel = createNovel(['林青'])
    Object.assign(novel.characters[0], { gender: 'male', personality: '沉稳', powerLevel: '筑基初期', faction: '天衍宗', customFields: { job: '旧吏\n守夜人' } })
    const line = () => buildWritingContext(novel, novel.chapters[0], 8000).outlineContext.split('\n').find(row => row.startsWith('• 林青'))
    // 没设置过资料栏：和以前逐字相同，自定义内容没有栏也不发
    expect(line()).toBe('• 林青（男，修士），性格：沉稳，阵营：天衍宗，实力：筑基初期')
    novel.settings.characterFields = { order: ['aliases', 'identity', 'personality', 'powerLevel', 'faction', 'status', 'description'],
      hidden: ['powerLevel', 'identity'], custom: [{ id: 'job', label: '职业', multiline: true }] }
    expect(line()).toBe('• 林青（男），性格：沉稳，阵营：天衍宗，职业：旧吏 守夜人')
    expect(novel.characters[0].powerLevel).toBe('筑基初期')
    const review = buildReviewContext(novel, novel.chapters[0], '林青入秘境。')
    expect(review.characters).toContain('职业：旧吏 守夜人')
    expect(review.characters).not.toContain('筑基初期')
    expect(review.settings).not.toContain('characterFields')
    novel.settings.characterFields.hidden = []
    expect(line()).toBe('• 林青（男，修士），性格：沉稳，阵营：天衍宗，实力：筑基初期，职业：旧吏 守夜人')
  })

  it('检索索引里的人物记录同样不含隐藏的栏，带上自定义栏', () => {
    const novel = createNovel(['林青'])
    Object.assign(novel.characters[0], { powerLevel: '筑基初期', customFields: { job: '旧吏' } })
    const record = () => buildSemanticRecords(novel).find(item => item.sourceType === 'character')!.content
    expect(record()).toContain('筑基初期')
    expect(record()).not.toContain('旧吏')
    novel.settings.characterFields = { order: ['aliases', 'identity', 'personality', 'powerLevel', 'faction', 'status', 'description'],
      hidden: ['powerLevel'], custom: [{ id: 'job', label: '职业', multiline: false }] }
    expect(record()).not.toContain('筑基初期')
    expect(record()).toContain('职业：旧吏')
  })

  it('构建上下文时按预算截断总大纲', () => {
    const novel = createNovel(['林青'])
    const ctx = buildWritingContext(novel, novel.chapters[0], 2000)
    expect(ctx.outlineContext.length).toBeLessThan(2000)
    expect(ctx.chapterGuidance).toContain('林青与苏瑶进入秘境')
  })

  it('写作在结构化状态之后、故事时间和总纲之前带上背景，审校的资料原样保留', () => {
    const novel = createNovel([])
    novel.settings.worldBuilding.specialRules = '夜里禁行'
    const context = (rawTitle = false) => buildWritingContext(novel, novel.chapters[0], 8000, undefined, [], [], [], rawTitle)
    const before = context(true)
    expect(context().outlineContext).not.toContain('【世界设定')
    Object.assign(novel.settings.worldBuilding, { worldType: '港城', worldScale: '三岛', socialStructure: '船帮自治', techLevel: '蒸汽' })
    novel.settings.coreConflict.factionConflicts = '船帮与盐商'
    novel.settings.powerSystem = { systemName: '潮术', levelHierarchy: '三境', combatStyleDesc: '借水势', auxiliarySystems: '阵法' }
    novel.settings.otherSettings = '以贝为钱'
    const writing = context()
    expect(writing.worldSettings).toContain('世界类型：港城\n世界规模：三岛\n社会结构：船帮自治\n科技水平：蒸汽\n势力对立：船帮与盐商')
    expect(writing.worldSettings).toContain('体系名称：潮术\n等级划分：三境\n战斗风格：借水势\n辅助体系：阵法\n其他设定：以贝为钱')
    expect(writing.worldSettings).not.toContain('夜里禁行')
    expect(writing.outlineContext).toContain(writing.structuredState + '\n\n' + writing.worldSettings + '\n\n【按章故事时间')
    expect(writing.outlineContext).toContain('【世界设定')
    expect(writing.outlineContext.indexOf('【世界设定')).toBeLessThan(writing.outlineContext.indexOf('总大纲'))
    expect(context(true)).toStrictEqual(before)
    novel.settings.worldBuilding.worldType = '山城'
    expect(context().outlineContext).toContain('世界类型：山城')
    expect(context().outlineContext).not.toContain('世界类型：港城')
  })

  it('长项平分篇幅，保留后面的短项和原来能放下的知识库、语义召回', () => {
    const novel = createNovel([])
    novel.knowledgeBaseIds = ['港口']
    const knowledge = [{ id: '港口', name: '港口', description: '', createdAt: novel.createdAt, entries: [
      { id: '灯塔', category: '地点', title: '灯塔', content: '秘境入口在灯塔下', summary: '', tags: [],
        createdAt: novel.createdAt, updatedAt: novel.updatedAt },
    ] }]
    const context = (size: number) => buildWritingContext(novel, novel.chapters[0], size, undefined, [], [], knowledge)
    const before = context(1000).outlineContext
    expect(before).toContain('【知识库')
    expect(before).toContain('秘境入口在灯塔下')
    novel.settings.worldBuilding.worldType = '海'.repeat(3000)
    novel.settings.powerSystem.systemName = '潮术'
    novel.settings.otherSettings = '以贝为钱'
    const writing = context(1000)
    expect(writing.worldSettings).toHaveLength(800)
    expect(writing.worldSettings).toContain('海…\n体系名称：潮术\n其他设定：以贝为钱')
    expect(writing.outlineContext.replace('\n\n' + writing.worldSettings, '')).toBe(before)
    novel.settings.worldBuilding.socialStructure = '船'.repeat(3000)
    for (const [size, limit] of [[10000, 1000], [32000, 1500]]) {
      const block = context(size).worldSettings!
      expect(block.length).toBeLessThanOrEqual(limit)
      expect(block).toContain('海'.repeat(400) + '…')
      expect(block).toContain('船'.repeat(400) + '…\n体系名称：潮术')
    }
  })

  it('角色内容变化但数量不变时缓存会失效', () => {
    const novel = createNovel(['林青'])
    let ctx = buildWritingContext(novel, novel.chapters[0], 8000)
    expect(ctx.outlineContext).toContain('修士')
    novel.characters[0].identity = '剑修'
    ctx = buildWritingContext(novel, novel.chapters[0], 8000)
    expect(ctx.outlineContext).toContain('剑修')
  })

  it('写作上下文将卷大纲明确标为预期规划', () => {
    const novel = createNovel(['林青'])
    const ctx = buildWritingContext(novel, novel.chapters[0], 8000)
    expect(ctx.outlineContext).toContain('当前卷规划（预期走向，不能作为已发生事实）')
    expect(ctx.outlineContext).toContain('失落传承')
    expect(ctx.structuredState).toContain('硬规则')
    expect(ctx.outlineContext).toContain('V3 结构化故事状态')
  })

  it('写作上下文注入活跃弧线和临近时间线', () => {
    const novel = createNovel(['林青'])
    novel.storyArcs = [{
      id: 'arc-1',
      title: '赤月复仇线',
      description: '查明赤月城旧案真相',
      type: 'main',
      importance: 5,
      status: 'active',
      reactivateAt: '',
      characterIds: ['char-0'],
      nodes: [{
        id: 'node-1',
        title: '找到城主密信',
        description: '密信指向幕后主使',
        targetChapter: 2,
        status: 'pending',
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      }],
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    }]
    novel.eventLog = [{
      id: 'event-1',
      chapterIndex: -1,
      title: '收到匿名信',
      description: '匿名信约林青三日后在赤月城见面',
      characters: ['林青'],
      type: '伏笔',
      scope: 'global',
      status: 'planted',
      hintCount: 1,
      targetChapter: 2,
      importance: 4,
      timestamp: '2026-01-01',
    }, {
      id: 'event-2',
      chapterIndex: 0,
      title: '进入赤月城',
      description: '林青抵达赤月城并开始调查旧案',
      characters: ['林青'],
      type: '主线',
      status: 'developing',
      targetChapter: 1,
      importance: 4,
      timestamp: '2026-01-01',
    }]

    const ctx = buildWritingContext(novel, novel.chapters[0], 8000)
    expect(ctx.outlineContext).toContain('当前故事弧线')
    expect(ctx.outlineContext).toContain('找到城主密信')
    expect(ctx.outlineContext).toContain('故事时间线')
    expect(ctx.outlineContext).toContain('进入赤月城')
    expect(ctx.outlineContext).toContain('【全书规划')
    expect(ctx.outlineContext).toContain('收到匿名信')
    const timelineSection = ctx.outlineContext.split('【故事时间线')[1]?.split('【相关角色库')[0] || ''
    expect(timelineSection).not.toContain('收到匿名信')
  })

  it('写作上下文去掉标题里重复的章号，审校上下文原样保留（审校签名不能变）', () => {
    const novel = createNovel(['林青'])
    const summary = '林青在山门外收到师父的信。'
    const first = { ...novel.chapters[0], title: '第1章 山门', content: '林青站在山门外。' }
    first.summary = summary
    first.summarySource = createChapterSourceBinding(first, summary, 'ai', '2026-01-01')
    novel.chapters = [first, { ...novel.chapters[0], id: 'chapter-2', chapterIndex: 1, title: '第2章 秘境', content: '' }]
    novel.chapterPlans = [{ ...novel.chapterPlans![0], title: '第 2 章：进入秘境', targetChapterStart: 1, targetChapterEnd: 1 }]

    const writing = buildWritingContext(novel, novel.chapters[1])
    expect(writing.previousSummary).toContain('【第1章 山门】' + summary)
    expect(writing.chapterGuidance).toContain('/ 第2章] 进入秘境')
    expect(writing.outlineContext).toContain('第1章「山门」')

    const review = buildReviewContext(novel, novel.chapters[1], '正文')
    expect(review.previousSummary).toContain('【第1章 第1章 山门】')
    expect(review.chapterGuidance).toContain('章节：第2章 第2章 秘境')
    expect(review.chapterGuidance).toContain('/ 第2章] 第 2 章：进入秘境')
  })

  it('审查上下文保留提供的完整正文，由审核服务分段并记录覆盖范围', () => {
    const novel = createNovel(['林青', '苏瑶'])
    const reviewCtx = buildReviewContext(novel, novel.chapters[0], '正文'.repeat(3000), 2000)
    expect(reviewCtx.chapterContent).toBe('正文'.repeat(3000))
    expect(reviewCtx.characters).toContain('林青')
  })

  it('长书上下文保留最近阶段而不是最早阶段，并提示未兑现期待', () => {
    const novel = createNovel(['林青'])
    const first = novel.chapters[0]
    novel.chapters = Array.from({ length: 160 }, (_, index) => {
      const content = `第${index + 1}章正文：林青记录阶段${index + 1}的线索。`
      const summary = `阶段${index + 1}的经历`
      const chapter = {
        ...first, id: `chapter-${index}`, chapterIndex: index,
        title: `第${index + 1}章`, content, summary, wordCount: content.length,
      }
      return { ...chapter, summarySource: createChapterSourceBinding(chapter, summary, 'ai', novel.createdAt) }
    })
    novel.eventLog = [{
      id: 'promise', chapterIndex: 70, title: '密信之谜', description: '找到密信的主人',
      characters: [], type: '伏笔', status: 'planted', timestamp: novel.createdAt,
    }]
    const scope = { kind: 'book' as const, throughChapterId: novel.chapters[129].id }
    const summary = '阶段130的经历'
    const memory: StoryMemoryRecord = { id: 'earlier-memory', novelId: novel.id, title: '较早阶段回顾', scope, summary,
      source: createStoryMemoryBinding(novel, scope, summary, 'author', '2026-10-28T00:00:00.000Z'), history: [] }
    const context = buildWritingContext(novel, novel.chapters[159], 8000, undefined, [], [memory])
    expect(context.previousSummary).toContain('阶段130的经历')
    expect(context.previousSummary).not.toContain('阶段1的经历')
    expect(context.previousSummary).toContain('阶段159的经历')
    expect(context.outlineContext).toContain('尚未兑现的读者期待')
    expect(context.outlineContext).toContain('密信之谜')
  })

  it('伏笔真相只在作者允许的章节起发给 AI，不进语义索引', () => {
    const novel = createNovel(['林青'])
    const first = novel.chapters[0]
    novel.chapters = Array.from({ length: 10 }, (_, index) => {
      const content = `第${index + 1}章正文：林青追查密信。`
      const summary = `第${index + 1}章经历`
      const chapter = { ...first, id: `chapter-${index}`, chapterIndex: index, title: `第${index + 1}章`, content, summary, wordCount: content.length }
      return { ...chapter, summarySource: createChapterSourceBinding(chapter, summary, 'ai', novel.createdAt) }
    })
    novel.eventLog = [{
      id: 'promise', chapterIndex: 1, title: '密信之谜', description: '找到密信的主人', characters: [], type: '伏笔', status: 'planted',
      timestamp: novel.createdAt, truth: { content: '密信是师父亲笔', visibility: { mode: 'from-chapter', chapter: 6 } },
    }, {
      id: 'plan', chapterIndex: -1, title: '古灯', description: '古灯一直没亮', characters: [], type: '伏笔', status: 'planted',
      timestamp: novel.createdAt, truth: { content: '古灯属于凶手', visibility: { mode: 'never' } },
    }]
    const early = buildWritingContext(novel, novel.chapters[4], 8000)
    expect(early.outlineContext).toContain('密信之谜')
    expect(early.outlineContext).toContain('古灯')
    expect(JSON.stringify(early)).not.toContain('密信是师父亲笔')
    expect(buildChapterFactCard(novel, novel.chapters[4], early)).not.toContain('密信是师父亲笔')
    const late = buildWritingContext(novel, novel.chapters[5], 8000)
    expect(late.outlineContext).toContain('作者设定的真相：密信是师父亲笔')
    expect(buildChapterFactCard(novel, novel.chapters[5], late)).toContain('作者设定的真相：密信是师父亲笔')
    expect(JSON.stringify([late, buildChapterFactCard(novel, novel.chapters[9], late)])).not.toContain('古灯属于凶手')
    expect(JSON.stringify(buildSemanticRecords(novel, []))).not.toContain('密信是师父亲笔')
  })

  it('保密设定只在作者允许的章节起进入写作和审校，「不告诉」的永远不发，也不进作品设定和语义索引', () => {
    const novel = createNovel(['林青'])
    const first = novel.chapters[0]
    novel.chapters = Array.from({ length: 8 }, (_, index) => ({ ...first, id: `chapter-${index}`, chapterIndex: index, title: `第${index + 1}章`,
      content: `第${index + 1}章正文。`, wordCount: 6 }))
    novel.secretSettings = [
      { id: 'teacher', content: '师父就是灭门案主谋', visibility: { mode: 'from-chapter', chapter: 4 }, updatedAt: novel.createdAt },
      { id: 'world', content: '天幕之外\n另有一界', visibility: { mode: 'never' }, updatedAt: novel.createdAt },
    ]
    const early = buildWritingContext(novel, novel.chapters[2], 8000)
    expect(JSON.stringify(early)).not.toContain('师父就是灭门案主谋')
    expect(JSON.stringify(buildReviewContext(novel, novel.chapters[2], '正文'))).not.toContain('师父就是灭门案主谋')
    const late = buildWritingContext(novel, novel.chapters[3], 8000)
    expect(late.outlineContext).toContain('【作者保密设定')
    expect(late.outlineContext).toContain('师父就是灭门案主谋')
    const review = buildReviewContext(novel, novel.chapters[3], '正文')
    expect(review.settings).toContain('师父就是灭门案主谋')
    expect(JSON.stringify([late, review, buildWritingContext(novel, novel.chapters[7], 8000)])).not.toContain('另有一界')
    expect(JSON.stringify(novel.settings)).not.toContain('师父')
    expect(JSON.stringify(buildSemanticRecords(novel, []))).not.toContain('师父就是灭门案主谋')
  })

  it('上下文排除过期和未确认摘要，重新确认后恢复', () => {
    const novel = createNovel(['林青'])
    novel.id = 'summary-validation-context'
    const base = novel.chapters[0]
    const oldContent = '林青在旧钟楼找到铜盒。'
    const stale = {
      ...base,
      id: 'chapter-stale',
      chapterIndex: 0,
      title: '过期来源',
      content: '林青在药铺找到铜盒。',
      summary: '过期摘要只应在重新确认后出现',
      summarySource: createChapterSourceBinding({ id: 'chapter-stale', content: oldContent }, '过期摘要只应在重新确认后出现', 'ai', novel.createdAt),
    }
    const unverified: Chapter = {
      ...base,
      id: 'chapter-unverified',
      chapterIndex: 1,
      title: '未确认来源',
      content: '林青在南门听见铜盒的回声。',
      summary: '未确认摘要只应在重新确认后出现',
      summarySource: undefined,
    }
    const current = { ...base, id: 'chapter-current', chapterIndex: 2, title: '当前章节', content: '', summary: '', summarySource: undefined }
    novel.chapters = [stale, unverified, current]

    const rejected = buildWritingContext(novel, current, 8000)
    expect(rejected.previousSummary).not.toContain('过期摘要只应在重新确认后出现')
    expect(rejected.previousSummary).not.toContain('未确认摘要只应在重新确认后出现')

    stale.summarySource = createChapterSourceBinding(stale, stale.summary, 'author', novel.createdAt)
    unverified.summarySource = createChapterSourceBinding(unverified, unverified.summary, 'author', novel.createdAt)
    const confirmed = buildWritingContext(novel, current, 8000)
    expect(confirmed.previousSummary).toContain('过期摘要只应在重新确认后出现')
    expect(confirmed.previousSummary).toContain('未确认摘要只应在重新确认后出现')
  })
})


describe('当前写作上下文缓存', () => {
  function cachedBook(id: string) {
    const novel = createNovel(['林青'])
    novel.id = id
    novel.outline = '铜盒线索追查'
    novel.chapters[0].content = '林青把铜盒藏进旧钟楼。'
    novel.chapters.push({ ...novel.chapters[0], id: id + '-current', chapterIndex: 1, title: '林青追查铜盒', content: '', summary: '' })
    return { novel, chapter: novel.chapters[1] }
  }

  it('invalidates equal-length outline edits without relying on updatedAt', () => {
    const { novel, chapter } = cachedBook('cache-outline-content')
    novel.outline = '铜盒藏在东岸'
    const before = buildWritingContext(novel, chapter, 32000)
    expect(before.outlineContext).toContain('铜盒藏在东岸')
    expect(buildWritingContext(novel, chapter, 32000)).toBe(before)
    novel.outline = '铜盒藏在西岸'
    const after = buildWritingContext(novel, chapter, 32000)
    expect(after.outlineContext).toContain('铜盒藏在西岸')
    expect(after.outlineContext).not.toContain('铜盒藏在东岸')
  })

  it('invalidates character descriptions and relationship text with unchanged counts', () => {
    const { novel, chapter } = cachedBook('cache-character-content')
    const hero = novel.characters[0]
    novel.characters.push({ ...hero, id: 'guard', name: '守卫', relationships: [] })
    hero.relationships = [{ targetId: 'guard', targetName: '守卫', relation: '结义兄弟' }]
    hero.description = '铜盒上刻着旧纹章'
    const before = buildWritingContext(novel, chapter, 32000)
    expect(before.outlineContext).toContain('结义兄弟')
    hero.relationships[0].relation = '杀父仇人'
    hero.description = '铜盒上刻着新纹章'
    const after = buildWritingContext(novel, chapter, 32000)
    expect(after.outlineContext).toContain('杀父仇人')
    expect(after.outlineContext).not.toContain('结义兄弟')
    expect(after.semanticEvidence).not.toContain('旧纹章')
    expect(after.semanticEvidence).toContain('新纹章')
  })

  it('invalidates event descriptions and current planning without timestamp changes', () => {
    const { novel, chapter } = cachedBook('cache-event-content')
    novel.eventLog = [{ id: 'cache-event', chapterIndex: 0, title: '铜盒证词', description: '旧证词提到南门', characters: ['林青'], type: '主线', status: 'resolved', timestamp: 'same' }]
    novel.chapterPlans![0].targetChapterStart = 1
    novel.chapterPlans![0].targetChapterEnd = 1
    novel.chapterPlans![0].objective = '去南门查访'
    const before = buildWritingContext(novel, chapter, 32000)
    expect(before.outlineContext).toContain('旧证词提到南门')
    expect(before.chapterGuidance).toContain('去南门查访')
    novel.eventLog[0].description = '新证词提到北门'
    novel.chapterPlans![0].objective = '去北门查访'
    const after = buildWritingContext(novel, chapter, 32000)
    expect(after.outlineContext).toContain('新证词提到北门')
    expect(after.outlineContext).not.toContain('旧证词提到南门')
    expect(after.chapterGuidance).toContain('去北门查访')
    expect(after.chapterGuidance).not.toContain('去南门查访')
  })

  it('replaces prior-chapter excerpts and invalidates world rules and clock changes', () => {
    const { novel, chapter } = cachedBook('cache-source-content')
    novel.settings.worldBuilding.specialRules = '城内禁用火术'
    const before = buildWritingContext(novel, chapter, 32000)
    expect(before.structuredState).toContain('城内禁用火术')
    novel.chapters[0].content = '林青把铜盒藏进新钟楼。'
    novel.settings.worldBuilding.specialRules = '城内禁用水术'
    const after = buildWritingContext(novel, chapter, 32000)
    expect(after.lastParagraph).toContain('新钟楼')
    expect(after.semanticEvidence).not.toContain('旧钟楼')
    expect(after.structuredState).toContain('城内禁用水术')
    expect(after.structuredState).not.toContain('城内禁用火术')
  })
})
