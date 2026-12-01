import { describe, expect, it } from 'vitest'
import type { Chapter, Novel } from '@/types/novel'
import type { ChatCompletionResult } from './ai'
import type { ImportThread } from './manuscriptFullImport'
import {
  applyDraftToNovel, buildImportCandidates, buildImportDrafts, parseExtract, parseMerge, parseOutline,
} from './manuscriptFullImportAnalysis'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'

const setupQuote = '陆青把绘有六角星的铜钥匙嵌进石门左侧的凹槽。'
const advanceQuote = '守门人发现铜钥匙上的六角星和石门背面的刻痕完全一致。'
const payoffQuote = '铜钥匙随最后一声钟响转动，封闭多年的石门终于打开了。'
const repeated = '墙上挂着一盏已经熄灭的灯，灯罩边缘留着暗红色的刻痕。'

function chapter(index: number, content: string): Chapter {
  return { id: `c${index}`, chapterIndex: index, content } as Chapter
}

function reply(value: object, finishReason = 'stop'): ChatCompletionResult {
  return { content: JSON.stringify(value), finishReason }
}

const character = { name: '陆青', aliases: ['阿青'], identity: '旅人', personality: '', description: '', status: '活跃' }

function thread(stage: keyof Pick<ImportThread, 'setup' | 'advance' | 'payoff'>, quote: string) {
  return { label: '封印', stage, quotes: [quote], note: '' }
}

describe('complete manuscript import analysis', () => {
  it('parses fenced JSON and binds a unique quote to UTF-16 offsets', () => {
    const prefix = '🗝\n楼下传来钟声。'
    const original = chapter(4, prefix + setupQuote)
    const result = reply({ characters: [{ ...character, quotes: [setupQuote, '不存在'] }], settings: false })
    const { facts, unverified } = parseExtract({ ...result, content: `\`\`\`json\n${result.content}\n\`\`\`` }, original, ['characters'], 'extract:c4:0')
    expect(unverified).toBe(0)
    expect(facts.evidence).toEqual([{
      id: 'extract:c4:0:e1', chapterId: 'c4', chapterNumber: 5,
      quote: setupQuote, sourceVersionId: buildAnalysisSourceVersionId(original.content),
      start: prefix.length, end: original.content.length,
    }])
    expect(facts.characters[0].evidenceIds).toEqual(['extract:c4:0:e1'])
  })

  it('drops ambiguous and missing quotes and counts off-list settings once', () => {
    const original = chapter(0, repeated + setupQuote + repeated)
    const { facts, unverified } = parseExtract(reply({
      characters: [{ ...character, quotes: [repeated] }, { ...character, quotes: ['不存在'] }],
      settings: [{ path: 'protagonist.name', value: '陆青', quotes: [setupQuote] }],
    }), original, ['characters', 'settings'], 'a')
    expect(unverified).toBe(3)
    expect(facts).toEqual({ evidence: [], characters: [], settings: [], threads: [] })
  })

  it('fails the unit on a truncated response, invalid JSON, or a malformed field', () => {
    const original = chapter(0, setupQuote)
    expect(() => parseExtract(reply({ characters: [] }, 'length'), original, ['characters'], 'a')).toThrow()
    expect(() => parseExtract({ content: '半句', finishReason: 'stop' }, original, ['characters'], 'a')).toThrow()
    expect(() => parseExtract(reply({ characters: [{ ...character, quotes: [2] }] }), original, ['characters'], 'a')).toThrow()
  })

  it('接受真实模型常见的写法：空说明写成 []、特点写成数组、缺少推进字段', () => {
    // 2026-12-01 真实模型实测：合并回复把 identity、personality 写成 []，曾让整步合并失败。
    const original = chapter(0, setupQuote)
    const { facts } = parseExtract(reply({ characters: [{ ...character, quotes: [setupQuote] }] }), original, ['characters'], 'extract:c0:0')
    const merged = parseMerge(reply({
      characters: [{ name: '陆青', aliases: null, identity: [], personality: ['沉稳', '寡言'], description: null, status: '活跃', evidenceIds: ['extract:c0:0:e1'] }],
      threads: [{ label: '封印', setup: ['extract:c0:0:e1'], payoff: [], note: null }],
    }), [facts], ['characters', 'foreshadowing'])
    expect(merged.characters).toEqual([{ name: '陆青', aliases: [], identity: '', personality: '沉稳、寡言', description: '', status: '活跃', evidenceIds: ['extract:c0:0:e1'] }])
    expect(merged.threads).toEqual([{ label: '封印', setup: ['extract:c0:0:e1'], advance: [], payoff: [], note: '' }])
  })

  it('filters invented IDs and publishes one character at the earliest evidence chapter', () => {
    const early = chapter(0, setupQuote)
    const late = chapter(1, payoffQuote)
    const one = parseExtract(reply({ characters: [{ ...character, quotes: [setupQuote] }], threads: [thread('setup', setupQuote)] }), early, ['characters', 'foreshadowing'], 'early').facts
    const two = parseExtract(reply({ characters: [{ ...character, quotes: [payoffQuote] }], threads: [thread('payoff', payoffQuote)] }), late, ['characters', 'foreshadowing'], 'late').facts
    const merged = parseMerge(reply({
      characters: [
        { ...character, evidenceIds: ['late:e1', 'forged', 'early:e1'] },
        { ...character, name: '虚构角色', evidenceIds: ['forged'] },
      ],
      threads: [{ label: '封印', setup: ['early:e1'], advance: ['forged'], payoff: ['late:e1'], note: '' }],
    }), [one, two], ['characters', 'foreshadowing'])
    expect(merged.characters).toHaveLength(1)
    expect(merged.characters[0].evidenceIds).toEqual(['late:e1', 'early:e1'])
    expect(merged.threads[0].advance).toEqual([])
    const candidates = buildImportCandidates({ id: 'novel', chapters: [late, early] } as Novel, 'job', merged, ['characters', 'foreshadowing'], 17)
    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({
      id: 'import:job:character:陆青', chapterId: 'c0', type: 'fact', source: 'import', status: 'proposed',
      evidence: [{ sourceId: 'c0', quote: setupQuote, startOffset: 0, endOffset: setupQuote.length }],
    })
    expect(JSON.parse(candidates[0].proposedValue)).toMatchObject({ kind: 'character', name: '陆青', aliases: ['阿青'] })
  })

  it('anchors open threads on valid setup evidence and uses the supplied cutoff', () => {
    const early = chapter(0, advanceQuote)
    const setup = chapter(1, setupQuote)
    const gone = chapter(2, payoffQuote)
    const parts = [
      parseExtract(reply({ threads: [thread('advance', advanceQuote)] }), early, ['foreshadowing'], 'early').facts,
      parseExtract(reply({ threads: [thread('setup', setupQuote)] }), setup, ['foreshadowing'], 'setup').facts,
      parseExtract(reply({ threads: [thread('setup', payoffQuote)] }), gone, ['foreshadowing'], 'gone').facts,
    ]
    const facts = parseMerge(reply({ threads: [{
      label: '封印', setup: ['setup:e1', 'gone:e1'], advance: ['early:e1'], payoff: [], note: '门仍关着',
    }] }), parts, ['foreshadowing'])
    const edited = { ...early, content: early.content + '作者补写。' }
    const novel = { id: 'novel', chapters: [edited, setup] } as Novel
    const [candidate] = buildImportCandidates(novel, 'job', facts, ['foreshadowing'], 17)
    expect(candidate).toMatchObject({ id: 'import:job:foreshadowing:封印', chapterId: 'c1', evidence: [{ sourceId: 'c1', quote: setupQuote }] })
    expect(JSON.parse(candidate.proposedValue)).toMatchObject({
      title: '封印', description: '门仍关着（截至第 17 章，在已读范围内未见回收）', status: 'planted',
    })
    expect(buildImportCandidates({ ...novel, chapters: [edited] }, 'job', facts, ['foreshadowing'], 17)).toEqual([])
  })

  it('validates the outline response for the requested step', () => {
    expect(parseOutline(reply({ outline: '## 第一卷' }), 'book')).toEqual({ outline: '## 第一卷' })
    expect(() => parseOutline(reply({ summary: '甲'.repeat(601), keyTurningPoints: '', characterChanges: '' }), 'volume')).toThrow()
  })

  it('omits unchanged suggestions and does not create drafts for an unassigned volume', () => {
    const original = chapter(0, setupQuote)
    const novel = {
      chapters: [original], outline: '旧纲', settings: { otherSettings: '已有' },
      volumes: [{ id: 'v', summary: '同值', keyTurningPoints: '旧转折', characterChanges: '' }],
    } as Novel
    const facts = parseExtract(reply({ settings: [{ path: 'otherSettings', value: '已有', quotes: [setupQuote] }] }),
      original, ['settings'], 'a').facts
    const part = { summary: '同值', keyTurningPoints: '新转折', characterChanges: '' }
    const drafts = buildImportDrafts(novel, facts, {
      volumes: [{ volumeId: 'v', part, chapterIds: [original.id] }, { volumeId: '-1', part, chapterIds: [original.id] }],
      book: { part: { outline: '新纲' }, chapterIds: [original.id] },
    }, ['settings', 'outline'])
    expect(drafts.map(draft => draft.id)).toEqual(['outline', 'volume:v:keyTurningPoints'])
    expect(drafts[1]).toMatchObject({ baseValue: '旧转折', proposedValue: '新转折', chapterIds: ['c0'], status: 'pending' })
  })

  it('writes against the baseline, recognizes an applied value, and preserves a conflicting edit', () => {
    const novel = { outline: '原大纲' } as Novel
    const [draft] = buildImportDrafts(novel, undefined, {
      volumes: [], book: { part: { outline: '新大纲' }, chapterIds: ['c1'] },
    }, ['outline'])
    expect(applyDraftToNovel(novel, draft, '新大纲')).toBe('applied')
    expect(applyDraftToNovel(novel, draft, '新大纲')).toBe('applied')
    expect(applyDraftToNovel(novel, draft, '另一版')).toBe('conflict')
    expect(novel.outline).toBe('新大纲')
  })
})
