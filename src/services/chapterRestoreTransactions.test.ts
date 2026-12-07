import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { Chapter, ChapterPlan } from '@/types/novel'
import { createEmptyCreationDraft, type CandidateChange } from '@/types/reconstruction'
import { characterStateFixture } from '@/test/characterStateFixture'
import {
  captureChapterDeletionBaseline, captureChapterRestoreBaseline, deleteChaptersWithImpact,
  previewChapterRestore, restoreArchivedChapterWithImpact,
} from './chapterDeletionTransactions'
import { buildChapterReviewSignature, buildReviewContextVersion } from './reconstructionReviewVersion'
import { syncCreationDraftPlanning } from './reconstructionCreation'
import type { StoryAggregate } from './storyAggregate'

const now = '2026-10-31T09:00:00.000Z'
const restoredAt = '2026-10-31T10:00:00.000Z'
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value))
let sequence = 0
const id = () => 'restore-test-' + ++sequence

function fixture(): StoryAggregate {
  const novel = copy(characterStateFixture().novel)
  novel.chapters.push({ ...novel.chapters[2], id: 'chapter-d', chapterIndex: 3, title: '第四章' })
  for (const chapter of novel.chapters) chapter.volumeIndex = 0
  novel.volumes = [{ id: 'volume', volumeIndex: 0, title: '卷一', theme: '', summary: '', keyTurningPoints: '',
    characterChanges: '', estimatedChapters: 8, estimatedWordCount: 1 }]
  return { novel, workspace: { candidates: [], canonMutations: [], chapterReviews: [], reviewFindings: [], aiRuns: [] } }
}

function remove(aggregate: StoryAggregate, chapterId: string) {
  expect(deleteChaptersWithImpact(aggregate, chapterId, captureChapterDeletionBaseline(aggregate.novel, chapterId), now, id)).toBe(true)
}

function restore(aggregate: StoryAggregate, archivedId: string) {
  return restoreArchivedChapterWithImpact(aggregate, archivedId, captureChapterRestoreBaseline(aggregate.novel, archivedId), restoredAt, id)
}

function planFor(first: number, last = first): ChapterPlan {
  return {
    id: `plan-${first}-${last}`, title: `章纲 ${first}–${last}`, objective: '', summary: '', beats: [], horizon: 'near',
    targetChapterStart: first - 1, targetChapterEnd: last - 1, relatedArcIds: [], relatedEventIds: [],
    status: 'planned', source: 'user', createdAt: now, updatedAt: now,
    outline: { plot: `细纲〔${first}〕`, keyEvents: [], endingState: '', castCharacterIds: [], mustHappen: [], withheldReveals: [] },
  }
}

function stage(title: string, start: number, end: number) {
  return { id: title, title, targetChapterStart: start, targetChapterEnd: end, endChange: '' }
}

function approve(aggregate: StoryAggregate, chapter: Chapter) {
  const { novel, workspace } = aggregate
  const context = buildReviewContextVersion(novel, chapter, [], workspace.creationDraft, workspace.canonMutations, workspace.storyMemories)
  const signature = buildChapterReviewSignature(chapter.content, context)
  chapter.status = 'finalized'
  chapter.contentReviewSignature = signature
  chapter.contentReviewCoverage = { signature, totalChunks: 1, completedChunks: 1, totalCharacters: chapter.content.length,
    coveredCharacters: chapter.content.length, status: 'complete', globalStatus: 'complete' }
  chapter.reviewRewriteBlockedSignature = signature
}

describe('chapter restore domain boundary', () => {
  beforeEach(() => { setActivePinia(createPinia()); sequence = 0 })

  it('previews and reverses the middle deletion of a chapter and its planning coordinates', () => {
    const aggregate = fixture(), { novel, workspace } = aggregate
    const removed = novel.chapters[1]
    novel.chapterPlans = [planFor(1), planFor(2), planFor(3), planFor(4), planFor(6), planFor(1, 4)]
    novel.chapterPlans[0].outline!.withheldReveals = [{ content: '钥匙的来历', untilChapterNumber: 4 }]
    novel.chapterPlans[1].status = 'awaiting_review'
    novel.chapterPlans[1].chapterId = removed.id
    novel.characters[0].firstAppearChapter = 3
    novel.eventLog = [{
      id: 'event', title: '来信', description: '', characters: [], type: '主线', timestamp: now,
      chapterIndex: 2, targetChapter: 3, lastProgressChapterIndex: 2, resolvedChapterIndex: 3,
    }]
    novel.storyArcs = [{ id: 'arc', title: '赴港', description: '', type: 'main', importance: 1, status: 'active', reactivateAt: '', characterIds: [],
      nodes: [{ id: 'node', title: '到港', description: '', targetChapter: 3, actualChapter: 2, status: 'completed', createdAt: now, updatedAt: now }],
      createdAt: now, updatedAt: now }]
    novel.volumes[0].stages = [stage('启程', 0, 2), stage('抵达', 3, 4)]
    const original = copy(novel)
    remove(aggregate, removed.id)
    expect(novel.archivedChapters![0].archivedPlans).toEqual([{ id: 'plan-2-2', status: 'awaiting_review' }])
    const deletedState = copy(aggregate)
    const preview = previewChapterRestore(novel, workspace, removed.id)
    expect(aggregate).toEqual(deletedState)
    expect(preview).toMatchObject({
      kind: 'middle', outline: 'restored', chapter: { id: removed.id, number: 2 },
      movedOutlineChapterCount: 3,
      outlineMoves: [{ before: [2, 3], after: [3, 4] }, { before: [5, 5], after: [6, 6] }],
      changedRangePlans: [{ title: original.chapterPlans![5].title, before: [1, 3], after: [1, 4] }],
    })
    expect(restore(aggregate, removed.id)).toBe(true)
    expect(novel.chapters.map(row => [row.id, row.chapterIndex])).toEqual(original.chapters.map(row => [row.id, row.chapterIndex]))
    expect(novel.chapterPlans).toEqual(original.chapterPlans)
    expect(novel.chapterPlans.slice(2, 5).map(row => row.targetChapterStart + 1))
      .toEqual(preview.outlineMoves.flatMap(({ after: [start, end] }) => Array.from({ length: end - start + 1 }, (_, index) => start + index)))
    expect(novel.characters).toEqual(original.characters)
    expect(novel.eventLog).toEqual(original.eventLog)
    expect(novel.storyArcs).toEqual(original.storyArcs)
    expect(novel.volumes).toEqual(original.volumes)
    expect(novel.archivedChapters).toEqual([])
    expect(novel.currentWordCount).toBe(original.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0))
  })

  it('restores a tail chapter against its untouched outline', () => {
    const aggregate = fixture(), { novel, workspace } = aggregate
    const tail = novel.chapters[3]
    novel.chapterPlans = [planFor(4), planFor(5), planFor(3, 6)]
    const plans = copy(novel.chapterPlans)
    remove(aggregate, tail.id)
    expect(novel.archivedChapters![0]).not.toHaveProperty('archivedPlans')
    expect(previewChapterRestore(novel, workspace, tail.id))
      .toMatchObject({ kind: 'tail', outline: 'restored', chapter: { number: 4 }, movedOutlineChapterCount: 0, outlineMoves: [], changedRangePlans: [] })
    expect(restore(aggregate, tail.id)).toBe(true)
    expect(novel.chapterPlans).toEqual(plans)
    expect(restore(aggregate, tail.id)).toBe(false)
  })

  it.each([true, false])('inserts at the archived index with reverse restoration order %s', reverse => {
    const aggregate = fixture(), { novel } = aggregate
    const original = novel.chapters.map(chapter => chapter.id)
    const [, b, c] = original
    remove(aggregate, b)
    remove(aggregate, c)
    for (const archivedId of reverse ? [c, b] : [b, c]) expect(restore(aggregate, archivedId)).toBe(true)
    expect(novel.chapters.map(chapter => chapter.id)).toEqual(reverse ? original : [original[0], c, b, original[3]])
  })

  it('asks the author to check an older archive with no outline record', () => {
    const aggregate = fixture(), { novel, workspace } = aggregate
    const chapter = novel.chapters[1]
    remove(aggregate, chapter.id)
    delete novel.archivedChapters![0].archivedPlans
    delete novel.archivedChapters![0].archivedDraftPlans
    expect(previewChapterRestore(novel, workspace, chapter.id)).toMatchObject({
      outline: 'unknown',
      reviewItems: expect.arrayContaining(['原来的细纲可能已归档，请在结构页核对']),
    })
    expect(restore(aggregate, chapter.id)).toBe(true)
  })

  it('keeps the occupied novel outline while restoring an unoccupied draft plan', () => {
    const aggregate = fixture(), { novel, workspace } = aggregate
    const plan = planFor(2)
    delete plan.outline
    novel.chapterPlans = [plan]
    const draft = syncCreationDraftPlanning(createEmptyCreationDraft({ id: 'creation', now }), novel, now)
    workspace.creationDraft = draft
    const draftPlan = draft.chapterPlans[0]
    draftPlan.status = 'awaiting_review'
    const [, b, c, d] = novel.chapters
    remove(aggregate, b.id)
    remove(aggregate, d.id)
    remove(aggregate, c.id)
    const replacement = { ...planFor(2), id: 'replacement' }
    novel.chapterPlans.push(replacement)
    expect(previewChapterRestore(novel, workspace, b.id)).toMatchObject({
      kind: 'tail', outline: 'occupied',
      reviewItems: ['第 2 章已有细纲，原来的细纲保留在归档里，请在结构页核对'],
    })
    expect(restore(aggregate, b.id)).toBe(true)
    expect(novel.chapterPlans).toEqual([{ ...plan, status: 'archived' }, replacement])
    expect(workspace.creationDraft!.chapterPlans[0]).toMatchObject({ id: draftPlan.id, status: 'awaiting_review', number: 2, endNumber: 2 })
  })

  it.each([
    { stages: [stage('启程', 0, 2)], expected: [stage('启程', 0, 3)] },
    { stages: [stage('启程', 0, 0), stage('抵达', 1, 2)], expected: [stage('启程', 0, 1), stage('抵达', 2, 3)] },
  ])('assigns an inserted chapter to the preceding stage at a shared boundary', ({ stages, expected }) => {
    const aggregate = fixture(), { novel } = aggregate
    const archivedId = novel.chapters[1].id
    remove(aggregate, archivedId)
    novel.volumes[0].stages = stages
    expect(restore(aggregate, archivedId)).toBe(true)
    expect(novel.volumes[0].stages).toEqual(expected)
  })

  it.each([
    ['id', '这一章和目录里的章节重复，无法恢复。'],
    ['locked', '恢复会调整已锁定的章节，请先解锁。'],
    ['task', '有正在进行的 AI 任务涉及这些章节，请先完成或取消任务。'],
    ['order', '章节编号或顺序有误，请先核对目录。'],
  ] as const)('blocks restoration for %s without changing the aggregate', (kind, reason) => {
    const aggregate = fixture(), { novel, workspace } = aggregate
    const archivedId = novel.chapters[1].id
    remove(aggregate, archivedId)
    const [first, shifted] = novel.chapters
    if (kind === 'id') first.id = archivedId
    else if (kind === 'locked') shifted.status = 'locked'
    else if (kind === 'order') shifted.chapterIndex = first.chapterIndex
    else workspace.aiRuns = [{ id: 'task', mode: 'autonomous', taskType: 'draft', status: 'running',
      chapterStart: shifted.chapterIndex, chapterEnd: shifted.chapterIndex, createdAt: now, updatedAt: now }]
    const before = copy(aggregate)
    expect(previewChapterRestore(novel, workspace, archivedId).blockingReason).toBe(reason)
    expect(() => restore(aggregate, archivedId)).toThrow(reason)
    expect(aggregate).toEqual(before)
  })

  it('invalidates reviews and candidates for the restored and shifted chapters in one impact report', () => {
    const aggregate = fixture(), { novel, workspace } = aggregate
    const [first, archived, ...shifted] = novel.chapters
    approve(aggregate, archived)
    remove(aggregate, archived.id)
    for (const chapter of novel.chapters) approve(aggregate, chapter)
    const firstSnapshot = copy(first)
    const reportCount = workspace.impactReports!.length
    const affectedIds = [archived.id, ...shifted.map(row => row.id)]
    workspace.candidates = [first, archived, ...shifted].map((row, index): CandidateChange => ({
      id: id(), novelId: novel.id, chapterId: row.id, type: 'fact', proposedValue: '待核对事实',
      status: index === 1 ? 'deferred' : 'proposed',
      createdAt: now, updatedAt: now, evidence: [],
    }))
    expect(restore(aggregate, archived.id)).toBe(true)
    expect(novel.chapters[0]).toEqual(firstSnapshot)
    for (const row of novel.chapters.slice(1)) {
      expect(row).toMatchObject({ status: row.content.trim() ? 'writing' : 'draft', contentReviewSignature: '', reviewRewriteBlockedSignature: '', updatedAt: restoredAt })
      expect(row.contentReviewCoverage).toBeUndefined()
    }
    expect(workspace.candidates.map(row => row.status)).toEqual(['proposed', 'stale', 'stale', 'stale'])
    expect(workspace.impactReports).toHaveLength(reportCount + 1)
    expect(workspace.impactReports![reportCount]).toMatchObject({
      reviewPolicy: 'changed-inputs', reviewChapterIds: affectedIds,
      changes: [
        { target: { kind: 'chapter', id: archived.id }, action: 'create', fields: ['$exists', 'content'] },
        ...shifted.map(row => ({ target: { kind: 'chapter', id: row.id }, action: 'update', fields: ['chapterIndex'] })),
      ],
    })
  })

  it.each([
    { order: [2, 1], expected: [0, 1, 2, 3] },
    { order: [1, 2], expected: [0, 2, 1, 3] },
  ])('restores two deleted neighbours at their archived positions in order $order', ({ order, expected }) => {
    const aggregate = fixture(), { novel } = aggregate
    const ids = novel.chapters.map(chapter => chapter.id)
    remove(aggregate, ids[1])
    remove(aggregate, ids[2])
    expect(novel.archivedChapters!.map(chapter => chapter.chapterIndex)).toEqual([1, 1])
    for (const index of order) {
      expect(previewChapterRestore(novel, aggregate.workspace, ids[index]).chapter.number).toBe(2)
      expect(restore(aggregate, ids[index])).toBe(true)
    }
    expect([...novel.chapters].sort((a, b) => a.chapterIndex - b.chapterIndex).map(chapter => chapter.id)).toEqual(expected.map(index => ids[index]))
    expect(novel.archivedChapters).toEqual([])
  })

  it('can delete the same chapter again after it was restored', () => {
    const aggregate = fixture(), { novel } = aggregate
    const chapterId = novel.chapters[1].id
    novel.chapterPlans = [planFor(2)]
    remove(aggregate, chapterId)
    expect(restore(aggregate, chapterId)).toBe(true)
    remove(aggregate, chapterId)
    expect(novel.archivedChapters).toMatchObject([{ id: chapterId, chapterIndex: 1, archivedPlans: [{ id: 'plan-2-2', status: 'planned' }] }])
    expect(novel.chapterPlans[0].status).toBe('archived')
  })
})
