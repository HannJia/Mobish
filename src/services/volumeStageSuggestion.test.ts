import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import * as ai from '@/services/ai'
import type { ModelConfig } from '@/stores/config'
import type { Chapter, ChapterPlan, Novel, Volume } from '@/types/novel'
import { createChapterSourceBinding } from '@/services/derivedSources'
import { suggestVolumeStages } from '@/services/volumeStageSuggestion'

const now = '2026-01-01T00:00:00.000Z'
const model = { maxTokens: 4096 } as ModelConfig
const gap = { start: 5, end: 10 }

function createNovel(): Novel {
  const first: Volume = {
    id: 'first', volumeIndex: 0, title: '起航', theme: '', summary: '', keyTurningPoints: '', characterChanges: '',
    estimatedChapters: 5, estimatedWordCount: 1,
  }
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
    outline: '林岚去渡口寻找旧信。', synopsis: '',
    volumes: [first, {
      ...first, id: 'second', volumeIndex: 1, title: '渡口', estimatedChapters: 9,
      stages: [{ id: 's1', title: '夜访盐仓', targetChapterStart: 11, targetChapterEnd: 13, endChange: '盐仓的主人露面。' }],
    }],
    chapters: [], characters: [], chatHistory: [], knowledgeBaseIds: [], eventLog: [], dataPanels: [], dataPanelChanges: [],
    status: 'writing', createdAt: now, updatedAt: now,
  }
}

function chapter(number: number, title: string, content: string): Chapter {
  return {
    id: `chapter-${number}`, volumeIndex: number <= 5 ? 0 : 1, chapterIndex: number - 1,
    title, content, summary: '', wordCount: content.length, status: 'draft', createdAt: now, updatedAt: now,
  }
}

function stage(from: number, to: number) {
  return { title: '寻到旧信', from, to, endChange: '旧信落到林岚手里。', reason: '这一章确认了来信的去向。' }
}

function mockStages(stages: unknown) {
  return vi.spyOn(ai, 'callAI').mockResolvedValue({ content: JSON.stringify({ stages }), finishReason: 'stop' })
}

describe('volume stage suggestions', () => {
  beforeEach(() => { setActivePinia(createPinia()) })
  afterEach(() => { vi.restoreAllMocks() })

  it('converts global chapter numbers, sorts stages and trims and clips model text', async () => {
    mockStages([
      { ...stage(9, 11), title: `  ${'长'.repeat(40)}  `,
        endChange: `  ${'变'.repeat(310)}  `, reason: `  ${'因'.repeat(170)}  ` },
      stage(6, 8),
    ])

    const stages = await suggestVolumeStages(createNovel(), 'second', gap, model)
    expect(stages).toMatchObject([
      { targetChapterStart: 5, targetChapterEnd: 7 },
      { targetChapterStart: 8, targetChapterEnd: 10, title: '长'.repeat(30),
        endChange: '变'.repeat(300), reason: '因'.repeat(160) },
    ])
  })

  it('drops invalid stages and later overlaps while leaving gaps', async () => {
    mockStages([
      null, stage(5, 6), stage(11, 12), stage(8, 7), stage(6, 7.5),
      { ...stage(6, 6), title: ' ' },
      { ...stage(10, 10), endChange: ' ' },
      stage(8, 9),
      stage(7, 8),
      { ...stage(11, 11), title: '重登旧船', reason: 4 },
    ])

    const stages = await suggestVolumeStages(createNovel(), 'second', gap, model)
    expect(stages.map(stage => [stage.targetChapterStart, stage.targetChapterEnd])).toEqual([[7, 8], [10, 10]])
    expect(stages[1].reason).toBe('')
  })

  it.each([
    ['an empty array', []],
    ['only invalid stages', [stage(1, 3)]],
    ['a non-array stages value', {}],
  ])('rejects %s', async (_label, stages) => {
    mockStages(stages)
    await expect(suggestVolumeStages(createNovel(), 'second', gap, model)).rejects.toThrow('AI 没给出可用的阶段划分，请重试。')
  })

  it('rejects truncated output', async () => {
    vi.spyOn(ai, 'callAI').mockResolvedValue({ content: JSON.stringify({ stages: [stage(6, 11)] }), finishReason: 'length' })
    await expect(suggestVolumeStages(createNovel(), 'second', gap, model)).rejects.toThrow()
  })

  it('builds the prompt from prioritized chapter sources, nearby prose, stages and arc nodes', async () => {
    const novel = createNovel()
    const summarized = chapter(6, '旧信', '摘要优先于这段正文标记')
    summarized.summary = '林岚在渡口拿到了旧信。'
    summarized.summarySource = createChapterSourceBinding(summarized, summarized.summary, 'ai', now)
    novel.chapters = [
      chapter(4, '远处', '更早的正文标记'),
      chapter(5, '抵岸', `前章开头标记${'甲'.repeat(300)}前章结尾标记`),
      summarized,
      chapter(8, '', '计划优先于这段正文标记'),
      chapter(9, '第9章 登船', '林岚涉水上了货船。'),
      chapter(10, '第十章：等信', '  '),
      chapter(12, '访客', `后章开头标记${'乙'.repeat(300)}后章结尾标记`),
      chapter(13, '回港', '更晚的正文标记'),
    ]
    const plan: ChapterPlan = {
      id: 'p8', title: '寻船', horizon: 'near', objective: '', summary: '林岚找到一艘货船。', beats: [],
      targetChapterStart: 7, targetChapterEnd: 7,
      relatedArcIds: [], relatedEventIds: [], status: 'planned', source: 'user',
      createdAt: now, updatedAt: now,
    }
    novel.chapterPlans = [plan, {
      ...plan, id: 'p7', title: '找人', targetChapterStart: 6, targetChapterEnd: 6,
      outline: {
        plot: '林岚去盐仓寻找证人。', endingState: '她找到了证人。', keyEvents: ['找到证人'],
        castCharacterIds: [], mustHappen: [], withheldReveals: [],
      },
    }]
    novel.storyArcs = [{
      id: 'arc-1', title: '追查来信', description: '', type: 'main', importance: 5, status: 'active',
      reactivateAt: '', characterIds: [], createdAt: now, updatedAt: now,
      nodes: [{
        id: 'node-1', title: '找到证人', description: '', targetChapter: 6, status: 'pending',
        createdAt: now, updatedAt: now,
      }],
    }]
    const request = mockStages([stage(6, 11)])

    await suggestVolumeStages(novel, 'second', gap, model)
    const prompt = String(request.mock.calls[0][0].messages[1].content)
    expect(prompt).toContain('为《测试小说》第 2 卷《渡口》的第 6–11 章划分阶段。')
    expect(prompt).toContain('【本卷】第 2 卷《渡口》（第 6–14 章）')
    expect(prompt).toContain('「夜访盐仓」第 12–14 章；阶段结束时：盐仓的主人露面。')
    expect(prompt).toContain('【要划分的各章】\n' + [
      '第6章 旧信：（摘要）林岚在渡口拿到了旧信。',
      '第7章 找人：（细纲）林岚去盐仓寻找证人。',
      '第8章 寻船：（计划）林岚找到一艘货船。',
      '第9章 登船：（正文）林岚涉水上了货船。',
      '第10章 等信：还没写',
      '第11章：还没写',
    ].join('\n'))
    expect(prompt).toContain('【这些章计划要完成的情节线节点】\n第7章：追查来信 → 找到证人')
    expect(prompt).toContain(`【范围前一章结尾】\n${'甲'.repeat(294)}前章结尾标记`)
    expect(prompt).toContain(`【范围后一章开头】\n后章开头标记${'乙'.repeat(294)}`)
    expect(prompt).not.toMatch(/前章开头标记|后章结尾标记|更早的正文标记|更晚的正文标记|摘要优先于这段正文标记|计划优先于这段正文标记/)
  })

  it('passes the supplied model, token budget and signal to the planning request', async () => {
    const signal = new AbortController().signal
    const request = mockStages([stage(6, 11)])

    await suggestVolumeStages(createNovel(), 'second', gap, model, signal)
    const options = request.mock.calls[0][0]
    expect(options.model).toBe(model)
    expect(options.signal).toBe(signal)
    expect(options).toMatchObject({ skillTask: 'planning', maxTokens: model.maxTokens })
  })
})
