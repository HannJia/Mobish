import type { Chapter, Novel } from '@/types/novel'
import type { ReviewFinding } from '@/types/reconstruction'
import type { KnowledgeBase } from '@/types/knowledge'
import type { StoryAggregate } from './storyAggregate'
import type { ChapterOrderOperation, ChapterOrderReview } from './chapterDeletionTransactions'
import { buildReviewContextVersion, buildChapterReviewSignature, buildChapterReviewSourceVersion } from './reconstructionReviewVersion'
import { isReviewCoverageComplete } from './chapterReviewAcceptance'
import { beginChapterReviewInvalidationScope, clearChapterReview, endChapterReviewInvalidationScope, registerChapterReviewInvalidation, type ReplacementInputs } from './chapterReviewInvalidationRequests'
import { createProjectionScope, withProjectionScope } from './effectiveStory'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { reviewCreationDraft } from './reconstructionPlanning'
import { projectChapterReview } from './chapterReviewProjection'
import { chapterReviewId, isReviewCurrent, latestChapterReview } from './reconstructionReview'
import { canUseReviewFinding } from './reviewFindingCarry'
import type { StoryTimeProjection } from './storyTime'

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
/** Yielded when a transaction needs the identities a running warm-up is computing; the async runner awaits it. */
const AWAIT_WARMUP = Symbol('await-warmup')
type Steps<T> = Generator<void | typeof AWAIT_WARMUP, T, void>

/** The synchronous runner cannot wait, so a transaction run this way computes everything itself. */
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
    if (step.value === AWAIT_WARMUP) { warmAwaited = true; wakeWarmup?.(); await warming; sliceStart = performance.now() }
    else if (performance.now() - sliceStart > 24) { await yieldToPage(); sliceStart = performance.now() }
    step = steps.next()
  }
  return step.value
}

/** Short books finish in well under a frame; only long ones are worth splitting (and splitting adds timer hops). */
const YIELD_FROM_WRITTEN_CHAPTERS = 8

function* reviewInputsSteps(aggregate: StoryAggregate, knowledge: KnowledgeBase[],
  only?: ReadonlyMap<string, string> | ReadonlySet<string>): Steps<Map<string, ReviewIdentity>> {
  const { novel, workspace } = aggregate
  const scope = createProjectionScope()
  const identities = new Map<string, ReviewIdentity>()
  const written = novel.chapters.filter(chapter => (!only || only.has(chapter.id)) && chapter.content.trim())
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
  // Review ignores an unconfirmed draft, so creating or editing one (the contract page) keeps the key.
  const { canonMutations, storyMemories } = workspace
  const creationDraft = reviewCreationDraft(workspace.creationDraft)
  return JSON.stringify({ novel: { ...rest, characters }, knowledge, creationDraft, canonMutations, storyMemories })
}

/**
 * A transaction's settled inputs are usually the next transaction's starting inputs, so identities are
 * kept by the exact key (a few recent ones only). A changed byte in any input is a different key.
 */
const identityCache = new Map<string, Map<string, ReviewIdentity>>()
const IDENTITY_CACHE_LIMIT = 3
/** How often a lookup hit, missed, and had to rebuild the whole book from its key (tests only). */
let cacheHits = 0, cacheMisses = 0, rebuiltFromKey = 0
export function reviewIdentityCacheStats() { return { hits: cacheHits, misses: cacheMisses, rebuiltFromKey } }

/** The inputs are asked for only on a miss: rebuilding them from a key parses the whole book's JSON. */
function* identitiesFor(key: string, inputs: () => [StoryAggregate, KnowledgeBase[]], awaitWarmup = false): Steps<Map<string, ReviewIdentity>> {
  // A warm-up for exactly these inputs is part way through: let it finish instead of starting over.
  if (awaitWarmup && !identityCache.has(key) && warmActive && warmingKey === key) yield AWAIT_WARMUP
  const cached = identityCache.get(key)
  if (cached) { cacheHits++; return cached }
  cacheMisses++
  const identities = yield* reviewInputsSteps(...inputs())
  if (identityCache.size >= IDENTITY_CACHE_LIMIT) identityCache.delete(identityCache.keys().next().value!)
  identityCache.set(key, identities)
  return identities
}

/** Rebuild the review inputs from their key; the key is their exact JSON. */
function inputsFromKey(key: string): [StoryAggregate, KnowledgeBase[]] {
  rebuiltFromKey++
  const { novel, knowledge, creationDraft, canonMutations, storyMemories } = JSON.parse(key)
  return [{ novel, workspace: { creationDraft, canonMutations, storyMemories } } as StoryAggregate, knowledge]
}

let warmGeneration = 0
let warming: Promise<void> = Promise.resolve()
let warmingKey = ''
let warmActive = false
/** A transaction is waiting for the running warm-up: it no longer steps aside for typing. */
let warmAwaited = false
/** Ends the warm-up's current pause for typing early (a transaction started waiting for it). */
let wakeWarmup: (() => void) | undefined

/**
 * The warm-up steps aside while the author types: a chapter takes tens to hundreds of milliseconds on a
 * long book, and a key pressed meanwhile waits for it. No chapter starts within INPUT_QUIET_MS of the last
 * keyboard, input-method or chapter navigation event. Only timing changes, never the identities.
 */
const INPUT_QUIET_MS = 800
let lastInputAt = -Infinity
let pendingChapterSaves = 0
export function noteAuthorInput() { lastInputAt = performance.now() }
/** A click on another chapter may first have to wait for a draft and the formal save. */
export async function deferWarmupDuringChapterSave<T>(save: () => Promise<T>): Promise<T> {
  pendingChapterSaves++
  try { return await save() }
  finally { pendingChapterSaves-- }
}
export function reviewWarmupDelay() {
  if (pendingChapterSaves) return INPUT_QUIET_MS
  return Math.max(0, lastInputAt + INPUT_QUIET_MS - performance.now())
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  for (const type of ['keydown', 'beforeinput', 'compositionupdate']) window.addEventListener(type, noteAuthorInput, { capture: true, passive: true })
}
function quietAfterInput(): Promise<void> | undefined {
  const wait = reviewWarmupDelay()
  if (wait <= 0 || warmAwaited) return undefined
  return new Promise(resolve => {
    const timer = setTimeout(done, wait)
    function done() { clearTimeout(timer); if (wakeWarmup === done) wakeWarmup = undefined; resolve() }
    wakeWarmup = done
  })
}

function stopWarmup() {
  warmGeneration++
  warmActive = false
  wakeWarmup?.()
}

/**
 * Clearing invalidated reviews changes the inputs once more, so the settled identities are computed in
 * the background for the next transaction. A transaction that starts meanwhile cancels the warm-up,
 * unless it starts from these same inputs and can wait (see invalidationSteps).
 */
function warmIdentities(key: string) {
  // Already being computed: restarting would throw away the chapters done so far.
  if (warmActive && warmingKey === key) return
  stopWarmup()
  const generation = warmGeneration
  warmingKey = key
  warmActive = true
  warmAwaited = false
  warming = (async () => {
    try {
      const steps = identitiesFor(key, () => inputsFromKey(key))
      let sliceStart = performance.now()
      // The first next() also parses the key and, for a short book, computes every chapter.
      while (generation === warmGeneration) {
        const quiet = quietAfterInput()
        if (quiet) {
          await quiet
          sliceStart = performance.now()
          continue
        }
        if (steps.next().done) return
        if (performance.now() - sliceStart > 24) { await yieldToPage(); sliceStart = performance.now() }
      }
    } finally { if (generation === warmGeneration) warmActive = false }
  })()
}

/** Forget every cached identity table and stop the warm-up (tests start from a cold cache). */
export function resetReviewIdentityCache() {
  stopWarmup()
  lastInputAt = -Infinity
  identityCache.clear()
  cacheHits = cacheMisses = rebuiltFromKey = 0
}

/** Resolves once the background warm-up started by the last transaction has finished or stopped. */
export function reviewIdentityWarmup(): Promise<void> {
  return warming
}

/**
 * A chapter's own checks (including character state through this chapter) and prior
 * evidence cannot see later prose. There is no corresponding upper bound: even
 * beyond the summary window, buildSemanticRecords and scanContinuity use ALL
 * previous bodies. Missing/stale reviews still count in the impact report.
 */
function replacementReviewRange(aggregate: StoryAggregate, knowledge: KnowledgeBase[], beforeKey: string, inputs: ReplacementInputs) {
  const { novel } = aggregate
  let first = Infinity
  const replaced = new Set<string>()
  const chapters = novel.chapters.map(chapter => {
    const original = inputs.originals.get(chapter.id)
    if (!original || original.content === chapter.content) return chapter
    first = Math.min(first, chapter.chapterIndex)
    // review-v8 includes the body version. Equal hashes (including collisions)
    // and potentially matching active reviews still need the full comparison.
    if (!chapter.contentReviewSignature && !chapter.contentReviewCoverage
      && buildAnalysisSourceVersionId(original.content) !== buildAnalysisSourceVersionId(chapter.content)) {
      replaced.add(chapter.id)
    }
    return { ...chapter, ...original }
  })
  if (!Number.isSafeInteger(first) || novel.chapters.some(c => !Number.isSafeInteger(c.chapterIndex) || c.chapterIndex < 0)) return
  // Restore only the known edits in a shallow view. Changes to anything else
  // (e.g. story clock invalidation, planning or chapter order) require the full path.
  const previous = { ...aggregate, novel: { ...novel, chapters, currentWordCount: inputs.currentWordCount } }
  if (replaced.size !== chapters.length && reviewInputsKey(previous, knowledge) !== beforeKey) return
  const unresolved = new Set<string>()
  for (const chapter of novel.chapters) {
    if (chapter.chapterIndex >= first && !replaced.has(chapter.id)
      && (chapter.content.trim() || inputs.originals.get(chapter.id)?.content.trim())) unresolved.add(chapter.id)
  }
  return { previous, beforeKey, replaced, unresolved }
}

function rebindChapterReview(aggregate: StoryAggregate, chapter: Chapter, knowledge: KnowledgeBase[],
  previous: ReviewIdentity, current: ReviewIdentity, previousTime?: StoryTimeProjection) {
  const { novel, workspace } = aggregate
  const review = latestChapterReview(workspace.chapterReviews, chapter.id)
  if (!review?.completedAt || !isReviewCurrent(review, previous.sourceVersionId)
    || chapter.contentReviewSignature !== previous.signature
    || !isReviewCoverageComplete(chapter.contentReviewCoverage, previous.signature, chapter.content)) return false

  if (previousTime) {
    // 只换回审校所见的本章时间。前章、面板和本地检查仍取保存后的实际值。
    const check = projectChapterReview(novel, chapter, { ...workspace, knowledge }, previousTime)
    if (buildChapterReviewSignature(chapter.content, check.contextVersion) !== previous.signature) return false
  }

  // 正文和证据没变，只迁移原先单独绑定到这次审校的意见。
  const body = buildAnalysisSourceVersionId(chapter.content)
  const rebind = (row: ReviewFinding) => row.chapterId === chapter.id && canUseReviewFinding(row, body, previous.sourceVersionId, false)
    ? { ...row, carriedReviewVersion: current.sourceVersionId } : row
  workspace.reviewFindings = workspace.reviewFindings.map(rebind)
  // 写作台按版本生成编号，须释放原编号供旧版本重审。
  const id = review.id === chapterReviewId(chapter.id, previous.sourceVersionId)
    ? chapterReviewId(chapter.id, current.sourceVersionId) : review.id
  workspace.chapterReviews = workspace.chapterReviews!
    .filter(row => row.chapterId !== chapter.id || row.sourceVersionId !== current.sourceVersionId)
    .map(row => row === review ? { ...row, id, sourceVersionId: current.sourceVersionId, findings: row.findings.map(rebind) } : row)
  chapter.contentReviewSignature = current.signature
  // 已审完的断点只记录当时的请求，续审才需要核对 binding。
  chapter.contentReviewCoverage = { ...chapter.contentReviewCoverage!, signature: current.signature }
  return true
}

function* invalidationSteps<R>(aggregate: StoryAggregate, knowledge: KnowledgeBase[],
  operation: (() => R) | ChapterOrderOperation<R>, awaitWarmup = false) {
  const { novel, workspace } = aggregate
  const capturedKnowledge = JSON.parse(JSON.stringify(knowledge)) as KnowledgeBase[]
  // A standalone deletion/restoration supplies its own original signatures during planning.
  const beforeKey = typeof operation === 'function' ? reviewInputsKey(aggregate, capturedKnowledge) : undefined
  // A warm-up for other inputs is no longer useful. One for these starting inputs is kept when the
  // caller can wait for it, and only waited on if the operation turns out to change review inputs.
  const keepWarmup = awaitWarmup && warmActive && warmingKey === beforeKey
  if (!keepWarmup) stopWarmup()
  const priorReports = new Set((workspace.impactReports || []).map(report => report.id))
  let value: R
  let requests: string[][] = []
  // Order changes may yield during read-only planning. They mutate the private aggregate
  // in one synchronous step and never publish it before the usual live and disk checks.
  let order: ChapterOrderReview | undefined
  const scope = beginChapterReviewInvalidationScope(novel)
  try {
    if (typeof operation === 'function') value = operation()
    else {
      const result = yield* operation.run(aggregate, capturedKnowledge)
      value = result.value
      order = result.review
    }
    if (value && typeof (value as { then?: unknown }).then === 'function') throw new Error('故事事务修改必须同步完成')
  } finally { requests = endChapterReviewInvalidationScope(novel) }
  const afterKey = reviewInputsKey(aggregate, capturedKnowledge)
  const compareBook = beforeKey !== undefined && afterKey !== beforeKey
  const compare = compareBook || !!order?.beforeSignatures.size
  let before = new Map<string, ReviewIdentity>(), after = new Map<string, ReviewIdentity>()
  const replacement = compareBook && scope.replacement
    ? replacementReviewRange(aggregate, capturedKnowledge, beforeKey, scope.replacement) : undefined
  if (replacement) {
    if (keepWarmup) stopWarmup()
    const { previous, unresolved } = replacement
    // Never publish partial tables under a whole-book key.
    if (unresolved.size) {
      before = identityCache.get(replacement.beforeKey) ?? (yield* reviewInputsSteps(previous, capturedKnowledge, unresolved))
      after = identityCache.get(afterKey) ?? (yield* reviewInputsSteps(aggregate, capturedKnowledge, unresolved))
    }
  } else if (compareBook) {
    before = yield* identitiesFor(beforeKey, () => inputsFromKey(beforeKey), keepWarmup)
    after = yield* identitiesFor(afterKey, () => [aggregate, capturedKnowledge])
  } else if (order?.beforeSignatures.size) {
    // Status and story time may have changed during the mutation. Recheck that prefix using
    // the final inputs, without ever putting a partial identity table into the book cache.
    after = yield* reviewInputsSteps(aggregate, capturedKnowledge, order.beforeSignatures)
  }
  const invalidated = new Set<string>()
  const reopened = new Set<string>()
  if (order || compare) for (const chapter of novel.chapters) {
    if (replacement?.replaced.has(chapter.id)) {
      if (chapter.content.trim()) invalidated.add(chapter.id)
      continue
    }
    // Either side may be a cached whole-book table while the other is partial.
    if (replacement && !replacement.unresolved.has(chapter.id)) continue
    if (order && !order.beforeSignatures.has(chapter.id)) {
      // The order change already cleared new and renumbered chapters. Reports, unlike
      // candidate invalidation, count only written chapters and follow directory order.
      if (order.changed.has(chapter.id) && chapter.content.trim()) invalidated.add(chapter.id)
      continue
    }
    const original = before.get(chapter.id)
    const previous = order ? order.beforeSignatures.get(chapter.id) : original?.signature
    const current = after.get(chapter.id)
    if (previous === current?.signature) continue
    const previousTime = scope.previousChapterTimes.get(chapter.id)
    const keptBody = scope.keptReviewBodies.get(chapter.id)
    if ((previousTime || keptBody === chapter.content) && original && current
      && rebindChapterReview(aggregate, chapter, capturedKnowledge, original, current, previousTime)) continue
    // 候选稿可带入新审校，确认时间或故事变化不能让过期审校重新匹配。
    const matchingReview = !previousTime && keptBody === undefined && current && chapter.contentReviewSignature === current.signature
      && isReviewCoverageComplete(chapter.contentReviewCoverage, current.signature, chapter.content)
      && workspace.chapterReviews?.some(review => review.chapterId === chapter.id
        && review.sourceVersionId === current.sourceVersionId && review.completedAt !== undefined
        && review.status !== 'running' && review.status !== 'failed')
    if (matchingReview) continue
    const { status } = chapter
    clearChapterReview(chapter)
    // Keep a finished status only where the operation asked for it (chapter-driven
    // changes, full-book replace), for the body it registered, and only if the
    // operation did not reopen the chapter itself. Review signature/coverage
    // remain cleared until rereview.
    const retained = scope.retainedStatuses.get(chapter.id)
    if (retained && retained.content === chapter.content && retained.status === status) chapter.status = status
    // 只记这次清除审校退回的章，排除操作本身已经重开的章。
    if (current && chapter.status !== status) reopened.add(chapter.id)
    if (current) invalidated.add(chapter.id)
  }
  // Keep every returned registration array live while narrowing it to the actual
  // invalidation set. This also updates arrays retained by callers or result objects.
  for (const requested of requests) requested.splice(0, requested.length, ...requested.filter(id => invalidated.has(id)))
  for (const report of workspace.impactReports || []) if (!priorReports.has(report.id)) {
    report.reviewPolicy = 'changed-inputs'
    report.reviewChapterIds = [...invalidated]
  }
  // With no unresolved replacements the operation already cleared all affected
  // reviews before afterKey was taken. Only the report was filled in above.
  const settledKey = !compare || replacement?.unresolved.size === 0 ? afterKey : reviewInputsKey(aggregate, capturedKnowledge)
  return { value, reviewChapterIds: [...invalidated], reopened, settledKey, partial: !!scope.replacement, assertKnowledgeCurrent(currentKnowledge: KnowledgeBase[]) {
    if (reviewInputsKey(aggregate, currentKnowledge) === settledKey) return
    const after = runSync(identitiesFor(afterKey, () => inputsFromKey(afterKey)))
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
export async function withStoryReviewInvalidationAsync<R>(aggregate: StoryAggregate, knowledge: KnowledgeBase[],
  operation: (() => R) | ChapterOrderOperation<R>) {
  const result = await runAsync(invalidationSteps(aggregate, knowledge, operation, true))
  // A reorder or replacement intentionally has no full table. Do not immediately rebuild the book we just skipped.
  if (typeof operation === 'function' && !result.partial && !identityCache.has(result.settledKey)) warmIdentities(result.settledKey)
  return result
}
