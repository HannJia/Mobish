import { createRequire } from 'node:module'
import { createPinia, setActivePinia } from 'pinia'
import { expect, it } from 'vitest'
import type { ProjectBackup } from './projectBackup'
import type { StoryAggregate } from './storyAggregate'
import {
  captureChapterDeletionBaseline, captureChapterRestoreBaseline, ChapterOrderOperation,
  previewChapterDeletion, previewChapterRestore,
} from './chapterDeletionTransactions'
import { resetReviewIdentityCache, withStoryReviewInvalidationAsync } from './chapterReviewInvalidation'

const { makeLibrary } = createRequire(import.meta.url)('../../scripts/live/chapter-order-benchmark.cjs')

// In-memory private aggregate, including the outer review transaction but not disk or rendering.
it.each(['F', 'B', 'F+', 'B+'])('large book %s: delete and restore chapters', async group => {
  setActivePinia(createPinia())
  const data: ProjectBackup = makeLibrary(group)
  const complex = group.endsWith('+')
  const novel = data.novels[0], knowledge = data.knowledgeBases
  const { novelId: _, ...workspace } = data.reconstructionWorkspaces[0]
  const aggregate: StoryAggregate = { novel, workspace }
  const original = novel.chapters.map(row => [row.id, row.content, row.chapterIndex])
  let seq = 0
  const id = () => 'order-' + ++seq
  const elapsed = (label: string, start: number, budget = 5000) => {
    const ms = performance.now() - start
    console.info(`[chapter-order ${group}] ${label}: ${ms.toFixed(1)} ms`)
    expect(ms).toBeLessThan(budget)
  }
  const middle = Math.floor(original.length / 2)
  for (const position of complex ? [middle] : [middle, original.length - 1]) {
    resetReviewIdentityCache()
    const target = novel.chapters[position].id
    const following = novel.chapters.slice(position + 1).map(row => row.id)
    const earlier = complex ? novel.chapters.slice(position - 8, position).map(row => row.id) : []
    let start = performance.now()
    const preview = previewChapterDeletion(novel, workspace, target, knowledge)
    const deletion = captureChapterDeletionBaseline(novel, target)
    elapsed(`${position} preview delete`, start)
    expect(preview.blockingReason).toBeUndefined()
    start = performance.now()
    const removed = await withStoryReviewInvalidationAsync(aggregate, knowledge,
      ChapterOrderOperation.delete(target, deletion, id, () => {}))
    removed.assertKnowledgeCurrent(knowledge)
    elapsed(`${position} delete`, start, complex ? 20_000 : 5000)
    expect(removed.reviewChapterIds).toEqual([...earlier, ...following])
    expect(novel.archivedChapters![0].content).toBe(original[position][1])
    start = performance.now()
    const recovery = previewChapterRestore(novel, workspace, target, knowledge)
    const restoration = captureChapterRestoreBaseline(novel, target)
    elapsed(`${position} preview restore`, start)
    expect(recovery.blockingReason).toBeUndefined()
    start = performance.now()
    const restored = await withStoryReviewInvalidationAsync(aggregate, knowledge,
      ChapterOrderOperation.restore(target, restoration, id, () => {}))
    restored.assertKnowledgeCurrent(knowledge)
    elapsed(`${position} restore`, start, complex ? 20_000 : 5000)
    expect(restored.reviewChapterIds).toEqual([...earlier, target, ...following])
    expect(novel.chapters.map(row => [row.id, row.content, row.chapterIndex])).toEqual(original)
  }
}, 60_000)
