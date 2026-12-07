import { describe, expect, it } from 'vitest'
import type { ChapterOutline } from '@/types/novel'
import type { StoryAggregate } from './storyAggregate'
import type { ChapterPlanDraft } from './storyPlanning'
import { buildV3DenseVisualFixture } from '@/test/v3DenseVisualFixture'
import { buildWritingContext } from './context'
import { projectChapterReview } from './chapterReviewProjection'
import { splitReviewChunks } from './chapterReviewCheckpoint'
import { buildReviewContextVersion } from './reconstructionReviewVersion'
import { createCreationDraftFromNovel } from './reconstructionCreation'
import {
  adoptChapterOutlineCandidates, buildChapterOutlineCandidate, chapterPlanDraftsToOutlineCandidates,
  discardChapterOutlineCandidates, dismissOutlineOpeningCheck, saveChapterOutline, saveChapterOutlineCandidates,
} from './chapterOutlineTransactions'

const now = '2026-12-06T00:00:00.000Z'
const later = '2026-12-06T01:00:00.000Z'
let sequence = 0
const id = () => `outline-test-${++sequence}`

function fixture(): StoryAggregate {
  const { novel } = buildV3DenseVisualFixture()
  novel.chapters = novel.chapters.slice(0, 2).map((chapter, index) => ({
    ...chapter, content: index === 0 ? '林雨在雨夜递出一把伞。' : '', summary: '', sceneNotes: [],
    status: 'draft' as const,
  }))
  novel.characters = [{ ...novel.characters[0], id: 'hero', name: '林雨', firstAppearChapter: 0, status: '活跃', relationships: [], provenance: undefined }]
  novel.settings.protagonist.name = '林雨'
  novel.chapterPlans = []
  novel.eventLog = []
  novel.storyArcs = []
  novel.dataPanels = []
  novel.knowledgeBaseIds = []
  return { novel, workspace: { candidates: [], reviewFindings: [], canonMutations: [] } }
}

const outline: ChapterOutline = {
  plot: '雨夜相遇\n告别', keyEvents: ['雨夜递伞'], endingState: '失语',
  viewpointCharacterId: 'hero', castCharacterIds: ['hero'], mustHappen: [],
  withheldReveals: [{ content: '匿名主页', untilChapterNumber: 3 }],
}

function save(aggregate: StoryAggregate, content = outline, planId?: string, chapterNumber = 1, time = now) {
  return saveChapterOutline(aggregate, { planId, chapterNumber, title: `细纲${chapterNumber}`, outline: content }, time, id)
}

function draft(chapterNumber: number): ChapterPlanDraft {
  return {
    horizon: 'next', title: `候选${chapterNumber}`, objective: '相遇', summary: '雨中相遇', beats: ['雨夜递伞'],
    targetChapterStart: chapterNumber - 1, targetChapterEnd: chapterNumber - 1,
    relatedArcIds: [], relatedEventIds: [], source: 'ai', status: 'planned',
  }
}

function candidates(aggregate: StoryAggregate, ...numbers: number[]) {
  return chapterPlanDraftsToOutlineCandidates(aggregate.novel, numbers.map(draft), 'ai', now, id)
}

function identity(aggregate: StoryAggregate): string {
  return buildReviewContextVersion(aggregate.novel, aggregate.novel.chapters[0])
}

describe('chapter outline transactions', () => {
  it('makes a hand-written outline effective and synchronizes the old columns', () => {
    const aggregate = fixture()
    const plan = save(aggregate)
    expect(aggregate.novel.chapterPlans).toEqual([plan])
    expect(plan).toMatchObject({ outline, summary: outline.plot, beats: outline.keyEvents,
      objective: '雨夜相遇', chapterId: aggregate.novel.chapters[0].id, source: 'user' })
    const changed = save(aggregate, { ...outline, plot: '雨中告别' }, plan.id, 1, later)
    expect(changed).toMatchObject({ summary: '雨中告别', objective: '雨夜相遇' })
  })

  it('keeps converted candidates and cross-chapter drafts outside effective story state', () => {
    const aggregate = fixture()
    const plan = save(aggregate)
    const before = identity(aggregate)
    const rows = chapterPlanDraftsToOutlineCandidates(aggregate.novel, [draft(1), { ...draft(2), targetChapterEnd: 4 }], 'ai', now, id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ planId: plan.id, chapterNumber: 1 })
    rows[0].outline.endingState = '重逢'
    saveChapterOutlineCandidates(aggregate, rows, now)
    expect(aggregate.novel.chapterPlans).toEqual([plan])
    expect(identity(aggregate)).toBe(before)
    expect(aggregate.workspace.chapterOutlineCandidates?.[0].status).toBe('pending')
    discardChapterOutlineCandidates(aggregate, [rows[0].id], later)
    expect(aggregate.workspace.chapterOutlineCandidates?.[0]).toMatchObject({ status: 'discarded', decidedAt: later })
    expect(aggregate.novel.chapterPlans).toEqual([plan])
    expect(identity(aggregate)).toBe(before)
  })

  it('discards only selected pending candidates in a batch', () => {
    const aggregate = fixture()
    const [first, second, adopted, discarded, untouched] = candidates(aggregate, 1, 2, 3, 4, 5)
    adopted.status = 'adopted'
    adopted.decidedAt = now
    discarded.status = 'discarded'
    discarded.decidedAt = now
    saveChapterOutlineCandidates(aggregate, [first, second, adopted, discarded, untouched], now)

    discardChapterOutlineCandidates(aggregate, [first.id, second.id, adopted.id, discarded.id], later)

    expect(aggregate.workspace.chapterOutlineCandidates).toEqual([
      { ...first, status: 'discarded', decidedAt: later },
      { ...second, status: 'discarded', decidedAt: later },
      adopted, discarded, untouched,
    ])
  })

  it('adopts only the selected chapters in a batch', () => {
    const aggregate = fixture()
    const plan = save(aggregate)
    const batch = candidates(aggregate, 1, 2)
    batch[0].outline.endingState = '重逢'
    saveChapterOutlineCandidates(aggregate, batch, now)
    adoptChapterOutlineCandidates(aggregate, [batch[0].id], later)
    expect(aggregate.novel.chapterPlans).toHaveLength(1)
    expect(aggregate.novel.chapterPlans?.[0]).toMatchObject({ id: plan.id, outline: batch[0].outline, source: 'ai' })
    expect(aggregate.workspace.chapterOutlineCandidates?.map(item => item.status)).toEqual(['adopted', 'pending'])
    expect(aggregate.workspace.chapterOutlineCandidates?.[0].decidedAt).toBe(later)
  })

  it('preserves the entire aggregate when one selected candidate has a version conflict', () => {
    const aggregate = fixture()
    save(aggregate)
    const second = save(aggregate, outline, undefined, 2)
    const batch = candidates(aggregate, 1, 2)
    saveChapterOutlineCandidates(aggregate, batch, now)
    save(aggregate, { ...outline, endingState: '作者的新结尾' }, second.id, 2, later)
    const before = JSON.stringify(aggregate)
    expect(() => adoptChapterOutlineCandidates(aggregate, batch.map(item => item.id), later)).toThrow('第 2 章')
    expect(JSON.stringify(aggregate)).toBe(before)
    expect(() => saveChapterOutline(aggregate, { planId: second.id, chapterNumber: 2,
      title: '旧表单', outline, expectedUpdatedAt: now }, later, id)).toThrow('这章细纲在别处改过了，请刷新后再改')
  })

  it('rejects adoption when an outline from the generation snapshot was edited', () => {
    const aggregate = fixture()
    const plan = save(aggregate)
    const snapshot = structuredClone(aggregate.novel)
    const candidate = buildChapterOutlineCandidate(snapshot, 1, { title: '候选细纲', outline }, now, id)
    save(aggregate, { ...outline, endingState: '作者改了结尾' }, plan.id, 1, later)
    saveChapterOutlineCandidates(aggregate, [candidate], later)
    expect(() => adoptChapterOutlineCandidates(aggregate, [candidate.id], later)).toThrow('生成后发生变化')
  })

  it('rejects adoption when an outline was created during generation', () => {
    const aggregate = fixture()
    const candidate = buildChapterOutlineCandidate(structuredClone(aggregate.novel), 1, { title: '候选细纲', outline }, now, id)
    save(aggregate)
    saveChapterOutlineCandidates(aggregate, [candidate], later)
    expect(() => adoptChapterOutlineCandidates(aggregate, [candidate.id], later)).toThrow('生成后发生变化')
  })

  it('replaces only pending AI candidates for the same chapter', () => {
    const aggregate = fixture()
    const [oldAi, breakdown, otherChapter, adopted, latest] = candidates(aggregate, 1, 1, 2, 1, 1)
    breakdown.source = 'breakdown'
    adopted.status = 'adopted'
    adopted.decidedAt = now
    saveChapterOutlineCandidates(aggregate, [adopted, oldAi, breakdown, otherChapter], now)
    saveChapterOutlineCandidates(aggregate, [latest], later)
    expect(aggregate.workspace.chapterOutlineCandidates).toEqual([
      adopted, { ...oldAi, status: 'discarded', decidedAt: later },
      breakdown, otherChapter, latest,
    ])
  })

  it.each([true, false])('creates one opening reminder when the next chapter has text: %s', hasText => {
    const aggregate = fixture()
    aggregate.novel.chapters[1].content = hasText ? '第二章已经开始。' : ''
    const plan = save(aggregate)
    dismissOutlineOpeningCheck(aggregate, 2, plan.id)
    save(aggregate, { ...outline, endingState: '新的结尾' }, plan.id, 1, later)
    save(aggregate, { ...outline, endingState: '再次修改结尾' }, plan.id, 1, later)
    const checks = aggregate.workspace.outlineOpeningChecks!
    expect(checks).toHaveLength(1)
    expect(checks[0]).toMatchObject({ chapterNumber: 2, fromPlanId: plan.id, createdAt: later })
    expect(checks[0].chapterId).toBe(hasText ? aggregate.novel.chapters[1].id : undefined)
  })

  it('creates an opening reminder for a planned chapter without a chapter record', () => {
    const aggregate = fixture()
    aggregate.novel.chapters = aggregate.novel.chapters.slice(0, 1)
    save(aggregate, outline, undefined, 2)
    const first = save(aggregate)
    expect(aggregate.workspace.outlineOpeningChecks).toBeUndefined()
    save(aggregate, { ...outline, endingState: '她终于叫出了他的名字' }, first.id, 1, later)
    expect(aggregate.workspace.outlineOpeningChecks).toEqual([{ chapterNumber: 2, fromPlanId: first.id, createdAt: later }])
  })

  it('keeps review identity stable for same-content saves and reminder dismissal', () => {
    const aggregate = fixture()
    const plan = save(aggregate)
    const before = identity(aggregate)
    expect(save(aggregate, outline, plan.id, 1, later).updatedAt).toBe(now)
    expect(identity(aggregate)).toBe(before)
    dismissOutlineOpeningCheck(aggregate, 2, plan.id)
    expect(identity(aggregate)).toBe(before)
  })

  it('shares the confirmed outline across writing and every review segment', () => {
    const aggregate = fixture()
    const chapter = aggregate.novel.chapters[0]
    chapter.content = Array.from({ length: 400 }, (_, index) => `雨夜第${index + 1}段，林雨撑伞走过长街，路灯映出一串水光。她没有开口。`).join('\n\n')
    const plan = save(aggregate)
    dismissOutlineOpeningCheck(aggregate, 2, plan.id)
    const creationDraft = createCreationDraftFromNovel(aggregate.novel, now)
    const context = buildWritingContext(aggregate.novel, chapter, undefined, creationDraft, [], [], [])
    const projection = projectChapterReview(aggregate.novel, chapter, { creationDraft })
    const parts = splitReviewChunks(chapter.content)
    expect(parts.length).toBeGreaterThan(1)
    const guidances = [context.chapterGuidance, ...parts.map(part => projection.buildContext(part.text).chapterGuidance)]
    for (const guidance of guidances) {
      expect(guidance).toContain('1. 雨夜递伞')
      expect(guidance).toContain('章末状态：失语')
      expect(guidance).toContain('视角：林雨')
      expect(guidance).toContain('本章不得揭露：匿名主页')
    }
    const [candidate] = candidates(aggregate, 1)
    candidate.outline.endingState = '重逢'
    saveChapterOutlineCandidates(aggregate, [candidate], now)
    expect(aggregate.novel.chapterPlans?.[0].outline?.endingState).toBe('失语')
    adoptChapterOutlineCandidates(aggregate, [candidate.id], later)
    expect(aggregate.novel.chapterPlans?.[0].outline?.endingState).toBe('重逢')
    expect(aggregate.workspace.outlineOpeningChecks).toEqual([{ chapterNumber: 2, fromPlanId: plan.id, createdAt: later }])
    const second = aggregate.novel.chapters[1]
    second.content = '林雨收起了伞。'
    const secondProjection = projectChapterReview(aggregate.novel, second, { creationDraft })
    expect(secondProjection.buildContext(splitReviewChunks(second.content)[0].text).chapterGuidance).toContain('本章不得揭露：匿名主页')
  })
})
