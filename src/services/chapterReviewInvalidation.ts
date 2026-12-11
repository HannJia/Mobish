import type { Novel } from '@/types/novel'
import type { KnowledgeBase } from '@/types/knowledge'
import type { StoryAggregate } from './storyAggregate'
import { buildReviewContextVersion, buildChapterReviewSignature, buildChapterReviewSourceVersion } from './reconstructionReviewVersion'
import { isReviewCoverageComplete } from './chapterReviewAcceptance'
import { beginChapterReviewInvalidationScope, clearChapterReview, endChapterReviewInvalidationScope, registerChapterReviewInvalidation } from './chapterReviewInvalidationRequests'
import { createProjectionScope, withProjectionScope } from './effectiveStory'

interface ReviewIdentity { signature: string; sourceVersionId: string }

/** During a story transaction, defer chapter invalidation requests until actual inputs are compared. */
export function invalidateChapterReviews(novel: Novel, chapterIds: string[]): string[] {
  return registerChapterReviewInvalidation(novel, chapterIds)
}

/**
 * The per-chapter projection is expensive (~0.2 s each), so the work is written as a generator that
 * yields between chapters. The synchronous runner drains it at once; the async runner hands the main
 * thread back to the page every few milliseconds so the UI stays responsive on long books.
 */
type Steps<T> = Generator<void, T, void>

function runSync<T>(steps: Steps<T>): T {
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

function yieldToPage(): Promise<void> {
  return new Promise(resolve => {
    if (typeof window === 'undefined' || typeof window.MessageChannel === 'undefined') {
      setTimeout(resolve, 0)
      return
    }

    // Hidden Chromium pages throttle chained timers, delaying the whole save transaction.
    const { port1, port2 } = new window.MessageChannel()
    port1.onmessage = () => {
      port1.close()
      port2.close()
      resolve()
    }
    port2.postMessage(null)
  })
}

async function runAsync<T>(steps: Steps<T>): Promise<T> {
  let sliceStart = performance.now()
  let step = steps.next()
  while (!step.done) {
    if (performance.now() - sliceStart > 24) { await yieldToPage(); sliceStart = performance.now() }
    step = steps.next()
  }
  return step.value
}

/** Short books finish in well under a frame; only long ones are worth splitting (and splitting adds timer hops). */
const YIELD_FROM_WRITTEN_CHAPTERS = 8

function* reviewInputsSteps(aggregate: StoryAggregate, knowledge: KnowledgeBase[]): Steps<Map<string, ReviewIdentity>> {
  const { novel, workspace } = aggregate
  const scope = createProjectionScope()
  const identities = new Map<string, ReviewIdentity>()
  const written = novel.chapters.filter(chapter => chapter.content.trim())
  const split = written.length >= YIELD_FROM_WRITTEN_CHAPTERS
  for (const chapter of written) {
    withProjectionScope(scope, () => {
      const context = buildReviewContextVersion(novel, chapter, knowledge, workspace.creationDraft, workspace.canonMutations, workspace.storyMemories)
      identities.set(chapter.id, { signature: buildChapterReviewSignature(chapter.content, context),
        sourceVersionId: buildChapterReviewSourceVersion(chapter.content, context) })
    })
    if (split) yield
  }
  return identities
}


/**
 * Review identities are a pure function of these inputs. When a transaction leaves them byte-identical,
 * the expensive per-chapter projection does not need to run again (it is ~0.3 s per chapter).
 */
function reviewInputsKey(aggregate: StoryAggregate, knowledge: KnowledgeBase[]): string {
  const { workspace } = aggregate
  // Review never reads the save time or how a character's picture is shown, so changing only those
  // keeps the key (and every chapter's identity) as it was.
  const { updatedAt: _, ...rest } = aggregate.novel
  const characters = rest.characters.map(({ avatarColor: _c, avatarId: _i, avatarImage: _u, avatarOff: _o, autoAvatarId: _a, important: _m, ...character }) => character)
  // An object (not an array) so an absent field stays absent when the inputs are rebuilt from the key.
  const { creationDraft, canonMutations, storyMemories } = workspace
  return JSON.stringify({ novel: { ...rest, characters }, knowledge, creationDraft, canonMutations, storyMemories })
}

/**
 * A transaction's settled inputs are usually the next transaction's starting inputs, so identities are
 * kept by the exact key (a few recent ones only). A changed byte in any input is a different key.
 */
const identityCache = new Map<string, Map<string, ReviewIdentity>>()
const IDENTITY_CACHE_LIMIT = 3

function* identitiesFor(key: string, aggregate: StoryAggregate, knowledge: KnowledgeBase[]): Steps<Map<string, ReviewIdentity>> {
  const cached = identityCache.get(key)
  if (cached) return cached
  const identities = yield* reviewInputsSteps(aggregate, knowledge)
  if (identityCache.size >= IDENTITY_CACHE_LIMIT) identityCache.delete(identityCache.keys().next().value!)
  identityCache.set(key, identities)
  return identities
}

/** Rebuild the review inputs from their key; the key is their exact JSON. */
function inputsFromKey(key: string): [StoryAggregate, KnowledgeBase[]] {
  const { novel, knowledge, creationDraft, canonMutations, storyMemories } = JSON.parse(key)
  return [{ novel, workspace: { creationDraft, canonMutations, storyMemories } } as StoryAggregate, knowledge]
}

let warmGeneration = 0
let warming: Promise<void> = Promise.resolve()
let warmingKey = ''

/**
 * Clearing invalidated reviews changes the inputs once more, so the settled identities are computed in
 * the background for the next transaction. A transaction that starts meanwhile cancels the warm-up.
 */
function warmIdentities(key: string) {
  const generation = ++warmGeneration
  warmingKey = key
  warming = (async () => {
    const steps = identitiesFor(key, ...inputsFromKey(key))
    let sliceStart = performance.now()
    let step = steps.next()
    while (!step.done) {
      if (performance.now() - sliceStart > 24) { await yieldToPage(); sliceStart = performance.now() }
      if (generation !== warmGeneration) return
      step = steps.next()
    }
  })()
}

/** Forget every cached identity table and stop the warm-up (tests start from a cold cache). */
export function resetReviewIdentityCache() {
  warmGeneration++
  identityCache.clear()
}

/** Resolves once the background warm-up started by the last transaction has finished or stopped. */
export function reviewIdentityWarmup(): Promise<void> {
  return warming
}

function* invalidationSteps<R>(aggregate: StoryAggregate, knowledge: KnowledgeBase[], operation: () => R) {
  const { novel, workspace } = aggregate
  warmGeneration++
  const capturedKnowledge = JSON.parse(JSON.stringify(knowledge)) as KnowledgeBase[]
  const beforeKey = reviewInputsKey(aggregate, capturedKnowledge)
  const priorReports = new Set((workspace.impactReports || []).map(report => report.id))
  let value: R
  let requests: string[][] = []
  // From here to the end of the operation nothing yields, so the mutation stays atomic.
  const scope = beginChapterReviewInvalidationScope(novel)
  try {
    value = operation()
    if (value && typeof (value as { then?: unknown }).then === 'function') throw new Error('故事事务修改必须同步完成')
  } finally { requests = endChapterReviewInvalidationScope(novel) }
  const afterKey = reviewInputsKey(aggregate, capturedKnowledge)
  // Identical inputs give identical identities: skip the whole-book projection (both passes).
  // Otherwise the starting identities come from the key, since the operation has already run.
  const unchanged = afterKey === beforeKey
  const before = unchanged ? new Map<string, ReviewIdentity>() : yield* identitiesFor(beforeKey, ...inputsFromKey(beforeKey))
  const after = unchanged ? before : yield* identitiesFor(afterKey, aggregate, capturedKnowledge)
  const invalidated = new Set<string>()
  if (!unchanged) for (const chapter of novel.chapters) {
    const previous = before.get(chapter.id), current = after.get(chapter.id)
    if (previous?.signature === current?.signature) continue
    // Accepting an already reviewed candidate may publish its matching report in this transaction.
    const matchingReview = current && chapter.contentReviewSignature === current.signature
      && isReviewCoverageComplete(chapter.contentReviewCoverage, current.signature, chapter.content)
      && workspace.chapterReviews?.some(review => review.chapterId === chapter.id
        && review.sourceVersionId === current.sourceVersionId && review.completedAt !== undefined
        && review.status !== 'running' && review.status !== 'failed')
    if (matchingReview) continue
    clearChapterReview(chapter)
    // Keep a finished status only where the operation asked for it (own-candidate
    // acceptance, full-book replace) and for the body it registered. Review
    // signature/coverage remain cleared until rereview.
    const retained = scope.retainedStatuses.get(chapter.id)
    if (retained && retained.content === chapter.content) chapter.status = retained.status
    if (current) invalidated.add(chapter.id)
  }
  // Keep every returned registration array live while narrowing it to the actual
  // invalidation set. This also updates arrays retained by callers or result objects.
  for (const requested of requests) requested.splice(0, requested.length, ...requested.filter(id => invalidated.has(id)))
  for (const report of workspace.impactReports || []) if (!priorReports.has(report.id)) {
    report.reviewPolicy = 'changed-inputs'
    report.reviewChapterIds = [...invalidated]
  }
  // Recompute later only if something feeding the identities moved after this point.
  const settledKey = reviewInputsKey(aggregate, capturedKnowledge)
  return { value, reviewChapterIds: [...invalidated], settledKey, assertKnowledgeCurrent(currentKnowledge: KnowledgeBase[]) {
    if (reviewInputsKey(aggregate, currentKnowledge) === settledKey) return
    const after = runSync(identitiesFor(afterKey, ...inputsFromKey(afterKey)))
    const current = runSync(reviewInputsSteps(aggregate, currentKnowledge))
    if (current.size !== after.size || [...after].some(([id, input]) => current.get(id)?.signature !== input.signature)) {
      throw new Error('知识库参考已变化，本次故事修改未保存，请核对后重试。')
    }
  } }
}

/** Run one synchronous mutation against a private aggregate, before its atomic durable save. */
export function withStoryReviewInvalidation<R>(aggregate: StoryAggregate, knowledge: KnowledgeBase[], operation: () => R) {
  return runSync(invalidationSteps(aggregate, knowledge, operation))
}

/**
 * Compute the current identities in the background before a save is likely (an editor opened), so the
 * save itself only has to project the changed book. Nothing happens when they are already known.
 */
export function prepareStoryReviewIdentities(aggregate: StoryAggregate, knowledge: KnowledgeBase[]) {
  const key = reviewInputsKey(aggregate, JSON.parse(JSON.stringify(knowledge)))
  if (!identityCache.has(key)) warmIdentities(key)
}

/** Same result, but gives the page back to the UI between chapters; the aggregate must be a private copy. */
export async function withStoryReviewInvalidationAsync<R>(aggregate: StoryAggregate, knowledge: KnowledgeBase[], operation: () => R) {
  // A warm-up for exactly these starting inputs is already part way through: let it finish instead of starting over.
  if (warmingKey === reviewInputsKey(aggregate, JSON.parse(JSON.stringify(knowledge)))) await warming
  const result = await runAsync(invalidationSteps(aggregate, knowledge, operation))
  if (!identityCache.has(result.settledKey)) warmIdentities(result.settledKey)
  return result
}
