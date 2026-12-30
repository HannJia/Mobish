import type { Chapter, Novel } from '@/types/novel'
import type { StoryTimeProjection } from './storyTime'

function replacementFields(chapter: Chapter) {
  return {
    content: chapter.content, status: chapter.status, wordCount: chapter.wordCount, updatedAt: chapter.updatedAt,
    versions: chapter.versions, contentReviewSignature: chapter.contentReviewSignature,
    contentReviewCoverage: chapter.contentReviewCoverage, reviewRewriteBlockedSignature: chapter.reviewRewriteBlockedSignature,
  }
}

export interface ReplacementInputs {
  currentWordCount: number
  originals: Map<string, ReturnType<typeof replacementFields>>
}

interface ReviewInvalidationScope {
  requests: string[][]
  retainedStatuses: Map<string, { content: string; status: Chapter['status'] }>
  keptReviewBodies: Map<string, string>
  previousChapterTimes: Map<string, StoryTimeProjection>
  replacement?: ReplacementInputs
}
export const FINISHED_STATUSES: ReadonlyArray<Chapter['status']> = ['completed', 'reviewed', 'finalized']
const scopes = new WeakMap<Novel, ReviewInvalidationScope>()

export function previousChapterTimes(novel: Novel) {
  return scopes.get(novel)?.previousChapterTimes
}

/** Clear one chapter's active review while retaining its durable review history. */
export function clearChapterReview(chapter: Chapter) {
  chapter.contentReviewSignature = ''
  chapter.contentReviewCoverage = undefined
  if (FINISHED_STATUSES.includes(chapter.status)) chapter.status = 'writing'
}

/** Register a conservative invalidation request without importing the heavy projection coordinator. */
export function registerChapterReviewInvalidation(novel: Novel, chapterIds: string[]): string[] {
  const requested = new Set(chapterIds)
  const ids = novel.chapters.filter(chapter => requested.has(chapter.id) && chapter.content.trim()).map(chapter => chapter.id)
  const scope = scopes.get(novel)
  if (scope) scope.requests.push(ids)
  else for (const chapter of novel.chapters) if (requested.has(chapter.id)) clearChapterReview(chapter)
  return ids
}

export function keepReviewsThroughChapter(novel: Novel, chapterId: string): void {
  const scope = scopes.get(novel)
  if (!scope) return
  const { chapterIndex } = novel.chapters.find(chapter => chapter.id === chapterId)!
  for (const chapter of novel.chapters) {
    if (chapter.chapterIndex <= chapterIndex) scope.keptReviewBodies.set(chapter.id, chapter.content)
  }
}

/** Own candidate decisions change review inputs, not the already extracted manuscript. */
export function retainCompletedCandidateSource(novel: Novel, chapterId: string) {
  const chapter = novel.chapters.find(row => row.id === chapterId)
  if (chapter?.status === 'completed') retainChapterStatus(novel, chapter)
}

/**
 * The author chose to keep this chapter's finished status through the current
 * transaction (full-book replace). Its review still lapses until rereviewed;
 * only the status survives, and only while the body is the one registered here.
 */
export function retainChapterStatus(novel: Novel, chapter: Chapter) {
  if (FINISHED_STATUSES.includes(chapter.status) && chapter.content.trim()) {
    scopes.get(novel)?.retainedStatuses.set(chapter.id, { content: chapter.content, status: chapter.status })
  }
}

// 后章入典时，前章已清空的审校无法沿用，仍需保留定稿。
export function retainFinalizedChapterStatuses(novel: Novel) {
  for (const chapter of novel.chapters) {
    if (chapter.status === 'finalized') retainChapterStatus(novel, chapter)
  }
}

/** Only the fields overwritten by replace/undo. Bodies, versions and coverage are shared by reference. */
export function captureReplacementBodies(novel: Novel, targets: readonly Chapter[] = novel.chapters) {
  const scope = scopes.get(novel)
  if (!scope || scope.replacement) return
  scope.replacement = {
    currentWordCount: novel.currentWordCount,
    originals: new Map(targets.map(chapter => [chapter.id, replacementFields(chapter)])),
  }
}

/** Open the private per-novel registration scope used by the transaction coordinator. */
export function beginChapterReviewInvalidationScope(novel: Novel) {
  if (scopes.has(novel)) throw new Error('故事审校事务不能嵌套执行')
  const scope: ReviewInvalidationScope = { requests: [], retainedStatuses: new Map(), keptReviewBodies: new Map(), previousChapterTimes: new Map() }
  scopes.set(novel, scope)
  return scope
}

/** Close the registration scope and return all requests made during the operation. */
export function endChapterReviewInvalidationScope(novel: Novel): string[][] {
  const requests = scopes.get(novel)?.requests || []
  scopes.delete(novel)
  return requests
}
