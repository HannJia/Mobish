import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { ProjectBackup } from './projectBackup'
import type { StoryAggregate } from './storyAggregate'
import {
  captureChapterDeletionBaseline, captureChapterRestoreBaseline, ChapterOrderOperation, deleteChaptersWithImpact,
  previewChapterDeletion, previewChapterRestore, restoreArchivedChapterWithImpact,
} from './chapterDeletionTransactions'
import { buildReviewContextVersion } from './reconstructionReviewVersion'
import { projectChapterReview } from './chapterReviewProjection'
import { createStoryMemoryBinding } from './storyMemory'
import { resetReviewIdentityCache, withStoryReviewInvalidation, withStoryReviewInvalidationAsync } from './chapterReviewInvalidation'

vi.mock('./chapterReviewProjection', async original => {
  const actual = await original<typeof import('./chapterReviewProjection')>()
  return { ...actual, projectChapterReview: vi.fn(actual.projectChapterReview) }
})

const { makeDatasetBackup } = createRequire(import.meta.url)('../../scripts/benchmark-project-kernel.cjs')
const now = '2026-12-17T00:00:00.000Z'

function book(heavy = false) {
  const data: ProjectBackup = makeDatasetBackup({ books: 1, chapters: 6, characters: 720, heavy })
  const { novelId: _, ...workspace } = data.reconstructionWorkspaces[0]
  const novel = data.novels[0]
  // Keep the same kinds of inputs as F, small enough to run the original comparison on every test.
  novel.characters = novel.characters.slice(0, 5)
  for (const base of data.knowledgeBases) base.entries = base.entries.slice(0, 2)
  novel.chapters[4].content = ''
  novel.chapters[4].wordCount = 0
  novel.chapters[4].status = 'draft'
  novel.chapters.forEach(row => { row.contentReviewSignature = 'previous-' + row.id })
  return { aggregate: { novel, workspace }, knowledge: data.knowledgeBases }
}

// Reference: project every chapter on both sides, not just the chapters that have reviews.
// The domain compares before clearing review flags, so put the original statuses back for this check.
function reference(before: StoryAggregate, after: StoryAggregate, knowledge: ProjectBackup['knowledgeBases']) {
  const next = structuredClone(after)
  const original = new Map(before.novel.chapters.map(row => [row.id, row]))
  for (const row of next.novel.chapters) {
    row.status = (original.get(row.id) ?? before.novel.archivedChapters!.find(item => item.id === row.id)!).status
  }
  const version = ({ novel, workspace }: StoryAggregate, row: typeof next.novel.chapters[number]) =>
    buildReviewContextVersion(novel, row, knowledge, workspace.creationDraft, workspace.canonMutations, workspace.storyMemories)
  return next.novel.chapters.filter(row => {
    const old = original.get(row.id)
    return !old || version(before, old) !== version(next, row)
  }).map(row => row.id)
}

describe('deletion and restoration review boundaries', () => {
  beforeEach(() => { setActivePinia(createPinia()); vi.clearAllMocks(); resetReviewIdentityCache() })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it.each(['first', 'middle', 'tail', 'heavy', 'early character', 'earlier plan', 'gaps'] as const)(
    'matches the original projected IDs in order, including empty chapters: %s', kind => {
      const { aggregate, knowledge } = book(kind === 'heavy' || kind === 'early character')
      const { novel, workspace } = aggregate
      if (kind === 'earlier plan') {
        novel.chapterPlans = [{ id: 'p', title: '信', targetChapterStart: 0, targetChapterEnd: 0, objective: '',
          horizon: 'next', source: 'user', status: 'planned', summary: '', beats: [], relatedArcIds: [], relatedEventIds: [],
          createdAt: now, updatedAt: now, outline: { plot: '书信', keyEvents: [], endingState: '', castCharacterIds: [],
            mustHappen: [], withheldReveals: [{ content: '旧信', untilChapterNumber: 3 }, { content: '真相', untilChapterNumber: 6 }] } }]
      }
      if (kind === 'gaps') { novel.chapters[3].chapterIndex = 8; novel.chapters.reverse() }
      const target = novel.chapters[kind === 'first' ? 0 : kind === 'tail' ? 5 : kind === 'early character' ? 1 : 2].id
      const before = structuredClone(aggregate)
      expect(previewChapterDeletion(novel, workspace, target, knowledge).blockingReason).toBeUndefined()
      expect(aggregate).toEqual(before)
      deleteChaptersWithImpact(aggregate, target, captureChapterDeletionBaseline(novel, target), now, () => 'delete', knowledge)
      const deleted = reference(before, aggregate, knowledge)
      expect(workspace.impactReports![0].reviewChapterIds).toEqual(deleted)
      if (kind === 'earlier plan' || kind === 'early character') expect(deleted).toContain(before.novel.chapters[0].id)
      for (const row of novel.chapters) expect(row.contentReviewSignature).toBe(deleted.includes(row.id) ? '' : 'previous-' + row.id)

      const archived = structuredClone(aggregate)
      expect(previewChapterRestore(novel, workspace, target, knowledge).blockingReason).toBeUndefined()
      expect(aggregate).toEqual(archived)
      restoreArchivedChapterWithImpact(aggregate, target, captureChapterRestoreBaseline(novel, target), now, () => 'restore', knowledge)
      if (kind === 'earlier plan') expect(novel.chapterPlans).toEqual(before.novel.chapterPlans)
      expect(workspace.impactReports![1].reviewChapterIds).toEqual(reference(archived, aggregate, knowledge))
    })

  it.each([
    ['bounded', []], ['earlier clue', [1, 2]], ['past event', [2]], ['upcoming event', [0, 1, 2]],
    ['visible arc', [0, 1, 2]], ['important arc', [0, 1, 2]], ['unverified event', [0, 1, 2]],
  ] as const)(
    'matches full projection with forward references: %s', async (kind, expected) => {
      vi.setSystemTime(new Date(now))
      const { aggregate, knowledge } = book()
      const { novel, workspace } = aggregate
      const target = novel.chapters[3].id
      const scope = { kind: 'scene' as const, chapterId: novel.chapters[0].id, startOffset: 0, endOffset: 10 }
      workspace.storyMemories = [{ id: 'memory', novelId: novel.id, scope, title: '回顾', summary: '船员',
        source: createStoryMemoryBinding(novel, scope, '船员', 'author', now), history: [] }]
      novel.eventLog = Array.from({ length: 7 }, (_, i) => ({
        id: 'event-' + i, title: '线索' + i, description: '', type: '伏笔', status: 'planted', timestamp: now,
        characters: [], source: i === 0 && kind === 'unverified event' ? 'ai' : 'user',
        chapterIndex: i < 6 ? 0 : 5, targetChapter: i < 6 ? 1 : 5,
      }))
      if (kind === 'upcoming event') novel.eventLog.shift()
      if (kind === 'past event') novel.eventLog[6].chapterIndex = 1
      novel.storyArcs = Array.from({ length: 24 }, (_, i) => ({
        id: 'arc-' + i, title: '远航' + i, description: '长途航行，寻找消失的纸船。'.repeat(4),
        type: 'main', importance: kind === 'important arc' && i === 23 ? 5 : 1, status: 'active',
        reactivateAt: '', characterIds: [], createdAt: now, updatedAt: now,
        nodes: [{ id: 'node-' + i, title: '会面', description: '', status: 'pending', createdAt: now, updatedAt: now,
          targetChapter: i === 23 || (kind === 'visible arc' && i === 0) ? 5 : 0 }],
      }))
      if (kind === 'earlier clue') novel.chapterPlans = [{ id: 'p', title: '信', targetChapterStart: 1, targetChapterEnd: 1,
        horizon: 'near', objective: '', summary: '', beats: [], source: 'user', status: 'planned', relatedArcIds: [], relatedEventIds: [],
        createdAt: now, updatedAt: now, outline: { plot: '', keyEvents: [], endingState: '', castCharacterIds: [],
          mustHappen: [], withheldReveals: [{ content: '旧信', untilChapterNumber: 6 }] } }]
      for (const restore of [false, true]) {
        const before = structuredClone(aggregate)
        const id = () => restore ? 'restore' : 'delete'
        vi.clearAllMocks()
        const result = await withStoryReviewInvalidationAsync(aggregate, knowledge, restore
          ? ChapterOrderOperation.restore(target, captureChapterRestoreBaseline(novel, target), id, () => {})
          : ChapterOrderOperation.delete(target, captureChapterDeletionBaseline(novel, target), id, () => {}))
        const projected = new Set(vi.mocked(projectChapterReview).mock.calls.map(([, row]) => row.chapterIndex))
        const all = reference(before, aggregate, knowledge)
        expect(result.reviewChapterIds).toEqual(all.filter(id => novel.chapters.find(row => row.id === id)!.content.trim()))
        expect(projected).toEqual(new Set(expected))
      }
    })

  it.each(['user', 'ai'] as const)('blocks unchanged cross-chapter citations on both preview paths: %s', source => {
    const { aggregate: { novel, workspace }, knowledge } = book(true)
    const target = novel.chapters[2].id
    const first = workspace.chapterReviews[0]
    // AI without provenance forces the conservative path; the forward citation is already renumbered.
    novel.eventLog = [{ id: 'e', title: '旧约', description: '', chapterIndex: 0, source,
      type: '主线', characters: [], timestamp: now }]
    expect(previewChapterDeletion(novel, workspace, target, knowledge).blockingReason).toBeUndefined()
    expect(projectChapterReview).not.toHaveBeenCalled()
    first.findings[0].evidence[0].sourceId = target
    expect(previewChapterDeletion(novel, workspace, target, knowledge).blockingReason).toContain('仍引用')
    expect(vi.mocked(projectChapterReview).mock.calls.map(([, row]) => row.id)).toEqual(source === 'ai' ? [first.chapterId, first.chapterId] : [])
    first.findings[0].evidence[0].sourceId = first.chapterId
    deleteChaptersWithImpact({ novel, workspace }, target, captureChapterDeletionBaseline(novel, target), now, () => 'd', knowledge)
    vi.clearAllMocks()
    expect(previewChapterRestore(novel, workspace, target).blockingReason).toBeUndefined()
    expect(projectChapterReview).not.toHaveBeenCalled()
  })

  it.each([false, true])('matches the full outer transaction on delete and restore (shared inputs: %s)', async complex => {
    vi.setSystemTime(new Date(now))
    const { aggregate, knowledge } = book(true)
    const { novel, workspace } = aggregate
    if (complex) {
      novel.storyArcs = [{ id: 'arc', title: '航行', description: '', type: 'main', importance: 1,
        status: 'active', reactivateAt: '', characterIds: [], createdAt: now, updatedAt: now, nodes: [
          { id: 'node', title: '到港', description: '', targetChapter: 5, status: 'pending', createdAt: now, updatedAt: now },
        ] }]
    }
    const target = novel.chapters[2].id
    const reference = structuredClone(aggregate)
    for (const restore of [false, true]) {
      const id = () => restore ? 'restore' : 'delete'
      const full = withStoryReviewInvalidation(reference, knowledge, () => restore
        ? restoreArchivedChapterWithImpact(reference, target, captureChapterRestoreBaseline(reference.novel, target), now, id, knowledge)
        : deleteChaptersWithImpact(reference, target, captureChapterDeletionBaseline(reference.novel, target), now, id, knowledge))
      resetReviewIdentityCache()
      vi.clearAllMocks()
      const begin = vi.fn()
      const actual = await withStoryReviewInvalidationAsync(aggregate, knowledge, restore
        ? ChapterOrderOperation.restore(target, captureChapterRestoreBaseline(novel, target), id, begin)
        : ChapterOrderOperation.delete(target, captureChapterDeletionBaseline(novel, target), id, begin))
      actual.assertKnowledgeCurrent(knowledge)
      expect(begin).toHaveBeenCalledOnce()
      if (!complex) expect(projectChapterReview).not.toHaveBeenCalled()
      expect(actual.reviewChapterIds).toEqual(full.reviewChapterIds)
      expect(actual.reviewChapterIds).not.toContain('benchmark-chapter-005')
      expect(workspace.impactReports!.slice(-1)[0].reviewChapterIds).toEqual(full.reviewChapterIds)
      expect(aggregate).toEqual(reference)
    }
  })

  it('still checks knowledge changed during persistence even on the independent path', async () => {
    const { aggregate, knowledge } = book(true)
    const target = aggregate.novel.chapters[2].id
    const result = await withStoryReviewInvalidationAsync(aggregate, knowledge, ChapterOrderOperation.delete(target,
      captureChapterDeletionBaseline(aggregate.novel, target), () => 'd', () => {}))
    expect(projectChapterReview).not.toHaveBeenCalled()
    expect(() => result.assertKnowledgeCurrent([])).toThrow('知识库参考已变化')
  })

  it('yields before mutating a complex book and never reprojects the renumbered suffix', async () => {
    const { aggregate, knowledge } = book()
    const { novel } = aggregate
    novel.eventLog.push({ id: 'event', title: '约定', description: '', chapterIndex: 0, targetChapter: 5,
      type: '主线', characters: [], timestamp: now, source: 'user' })
    const target = novel.chapters[2].id
    const snapshot = structuredClone(aggregate)
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 30))
    const pending = withStoryReviewInvalidationAsync(aggregate, knowledge, ChapterOrderOperation.delete(target,
      captureChapterDeletionBaseline(novel, target), () => 'delete', () => {}))
    expect(projectChapterReview).toHaveBeenCalledOnce()
    expect(aggregate).toEqual(snapshot)
    await pending
    const projected = new Set(vi.mocked(projectChapterReview).mock.calls.map(([, row]) => row.id))
    expect(projected).toEqual(new Set(snapshot.novel.chapters.slice(0, 2).map(row => row.id)))
    expect(novel.chapters).toHaveLength(5)
    // A later ordinary edit must not see the prefix as a complete cache hit.
    vi.clearAllMocks()
    const edit = withStoryReviewInvalidation(aggregate, knowledge, () => { novel.chapters[4].content += '改写' })
    expect(edit.reviewChapterIds).toContain(novel.chapters[4].id)
    expect(projectChapterReview).toHaveBeenCalledTimes(8)
  })
})
