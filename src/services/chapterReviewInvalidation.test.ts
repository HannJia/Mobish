import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { characterStateFixture, knowledgeCandidate, stateTestTime as now } from '@/test/characterStateFixture'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import * as storyAggregate from './storyAggregate'
import { buildChapterReviewInput, buildChapterReviewSubmission } from './chapterReviewInput'
import { captureDataClockBaseline, confirmDataChapterTime } from './dataPanelTransactions'
import { createEmptyCreationDraft, type ChapterReview, type ReconstructionWorkspaceSnapshot } from '@/types/reconstruction'
import { buildChapterReviewSignature, buildChapterReviewSourceVersion, buildReviewContextVersion } from './reconstructionReviewVersion'
import * as reviewVersions from './reconstructionReviewVersion'
import { createChapterSourceBinding } from './derivedSources'
import { invalidateStoryTimeSources, projectStoryTime, recordStoryTime } from './storyTime'
import { captureStoryImpact } from './storyImpactAnalysis'
import { appendStoryImpactReport } from './storyImpactTransactions'
import type { StoryAggregate } from './storyAggregate'
import { withStoryReviewInvalidation, withStoryReviewInvalidationAsync, invalidateChapterReviews, noteAuthorInput, prepareStoryReviewIdentities, resetReviewIdentityCache, reviewIdentityCacheStats, reviewIdentityWarmup, deferWarmupDuringChapterSave } from './chapterReviewInvalidation'
import { captureReplacementBodies, registerChapterReviewInvalidation, retainChapterStatus, retainCompletedCandidateSource, retainFinalizedChapterStatuses } from './chapterReviewInvalidationRequests'
import { projectChapterReview } from './chapterReviewProjection'
import { createCreationDraftFromNovel } from './reconstructionCreation'
import type { Chapter } from '@/types/novel'
import { deriveChapterWorkflow, finalizedRecheckReason, reopenedChapter } from '@/v3/selectors/chapterWorkflow'
import { acceptStoryChange, storyDecisionSourceVersion } from './storyDecisions'
import { buildAnalysisSourceVersionId, buildChapterAnalysisCandidates } from './reconstructionCandidates'
import { chapterReviewId, latestChapterReview } from './reconstructionReview'
import { applyEntityDefinitionEdit } from './entityDefinitionEditing'
import { commitChapterCompletion } from './chapterCompletionTransactions'
import { captureChapterAnalysisBaseline } from './chapterAnalysisTransactions'
import { captureEventCausalityBaseline } from './eventCausality'
import { commitEventCausality, eventCausalityDraftFromCandidate } from './eventCausalityTransactions'

vi.mock('./chapterReviewProjection', async importOriginal => {
  const actual = await importOriginal<typeof import('./chapterReviewProjection')>()
  return { ...actual, projectChapterReview: vi.fn(actual.projectChapterReview) }
})

const coverageFor = (signature: string, source: string, overrides: Record<string, unknown> = {}) => ({
  signature, totalChunks: 1, completedChunks: 1, coveredCharacters: source.length, totalCharacters: source.length,
  globalStatus: 'not-needed' as const, status: 'complete' as const, ...overrides,
})

function review(chapterId: string, sourceVersionId: string): ChapterReview {
  return { id: 'review-1', chapterId, sourceVersionId, startedAt: now, completedAt: now, deterministicChecksPassed: true,
    semanticChecksPassed: true, findings: [], candidateChanges: [], status: 'ready_to_finalize' }
}

describe('chapter review invalidation coordinator', () => {
  beforeEach(() => { setActivePinia(createPinia()); resetReviewIdentityCache() })

  it('skips both passes when no review input changed (a new picture or save time included) and projects each written chapter once per pass otherwise', () => {
    const { novel } = characterStateFixture()
    novel.chapters.forEach((chapter, index) => { chapter.content = '第' + (index + 1) + '章已写正文' })
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    const written = novel.chapters.length
    vi.mocked(projectChapterReview).mockClear()
    withStoryReviewInvalidation({ novel, workspace }, [], () => 'unchanged')
    // 只换头像、改「算不算重要人物」、保存时间变了，都不进审校，不用算全书
    withStoryReviewInvalidation({ novel, workspace }, [], () => {
      Object.assign(novel.characters[0], { avatarImage: 'data:image/webp;base64,AAAA', avatarId: undefined, avatarOff: undefined, important: true, avatarColor: '#000' })
      novel.updatedAt = '2030-01-01T00:00:00.000Z'
    })
    expect(vi.mocked(projectChapterReview)).not.toHaveBeenCalled()

    vi.mocked(projectChapterReview).mockClear()
    withStoryReviewInvalidation({ novel, workspace }, [], () => { novel.chapters[0].content = '改过的正文' })
    expect(vi.mocked(projectChapterReview)).toHaveBeenCalledTimes(written * 2)

    resetReviewIdentityCache()
    vi.mocked(projectChapterReview).mockClear()
    withStoryReviewInvalidation({ novel, workspace }, [], () => { novel.chapters[0].content = '再改一次' })
    expect(vi.mocked(projectChapterReview)).toHaveBeenCalledTimes(written * 2)
  })

  it('事务前那一遍命中缓存时，不再从缓存键把整本书重新解析一遍', async () => {
    const { novel } = characterStateFixture()
    novel.chapters.forEach((chapter, index) => { chapter.content = '第' + (index + 1) + '章已写正文' })
    const aggregate = { novel, workspace: { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] } as ReconstructionWorkspaceSnapshot }
    await withStoryReviewInvalidationAsync(aggregate, [], () => { novel.chapters[0].content = '改过的正文' })
    await reviewIdentityWarmup()
    const before = reviewIdentityCacheStats()
    vi.mocked(projectChapterReview).mockClear()
    withStoryReviewInvalidation(aggregate, [], () => { novel.chapters[1].content = '第二章改过' })
    const after = reviewIdentityCacheStats()
    // 事务前命中、事务后没命中（只算这一遍，用手上的书，不用解析）
    expect(after.hits - before.hits).toBe(1)
    expect(after.misses - before.misses).toBe(1)
    expect(after.rebuiltFromKey).toBe(before.rebuiltFromKey)
    expect(vi.mocked(projectChapterReview)).toHaveBeenCalledTimes(novel.chapters.length)
    // 缓存冷着的时候仍然要从键重建事务前的书
    resetReviewIdentityCache()
    withStoryReviewInvalidation(aggregate, [], () => { novel.chapters[2].content = '第三章改过' })
    expect(reviewIdentityCacheStats()).toEqual({ hits: 0, misses: 2, rebuiltFromKey: 1 })
  })

  it('后台预热在作者打字时让路，停手后接着算完；等它的事务不受打字影响，算出的结果不变', async () => {
    const { novel } = characterStateFixture()
    // 写过的章够多（8 章起）预热才逐章让出
    const template = novel.chapters[0]
    while (novel.chapters.length < 10) novel.chapters.push({ ...template, id: 'extra-' + novel.chapters.length, chapterIndex: novel.chapters.length })
    novel.chapters.forEach((chapter, index) => { chapter.content = '第' + (index + 1) + '章已写正文' })
    const aggregate = { novel, workspace: { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] } as ReconstructionWorkspaceSnapshot }
    const settled = (promise: Promise<unknown>, ms: number) => Promise.race([promise.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), ms))])

    vi.mocked(projectChapterReview).mockClear()
    noteAuthorInput()
    const started = performance.now()
    prepareStoryReviewIdentities(aggregate, [])
    // 刚打过字：连整书的 JSON 和第一章也等停手再计算
    expect(await settled(reviewIdentityWarmup(), 300)).toBe(false)
    expect(reviewIdentityCacheStats().rebuiltFromKey).toBe(0)
    expect(projectChapterReview).not.toHaveBeenCalled()
    await reviewIdentityWarmup()
    expect(performance.now() - started).toBeGreaterThanOrEqual(700)
    expect(vi.mocked(projectChapterReview)).toHaveBeenCalledTimes(novel.chapters.length)
    // 预热的结果就是事务前那一遍：命中，不再算
    const before = reviewIdentityCacheStats()
    withStoryReviewInvalidation(aggregate, [], () => { novel.chapters[1].content = '第二章改过' })
    expect(reviewIdentityCacheStats().hits - before.hits).toBe(1)

    // 事务在等预热：即使保存未结束且作者一直在打字也不能互等
    resetReviewIdentityCache()
    noteAuthorInput()
    prepareStoryReviewIdentities(aggregate, [])
    const typing = setInterval(noteAuthorInput, 50)
    const transaction = deferWarmupDuringChapterSave(() =>
      withStoryReviewInvalidationAsync(aggregate, [], () => { novel.chapters[2].content = '第三章改过' }))
    try { expect(await settled(transaction, 600)).toBe(true) } finally { clearInterval(typing); await transaction; await reviewIdentityWarmup(); resetReviewIdentityCache() }
  })

  it('短书同样等待静默；更换输入时取消旧预热，停手后只重建新快照', async () => {
    const { novel } = characterStateFixture()
    novel.chapters = [{ ...novel.chapters[0], content: '最初的正文' }]
    const aggregate = { novel, workspace: { candidates: [], reviewFindings: [], canonMutations: [] } }
    vi.useFakeTimers()
    try {
      vi.mocked(projectChapterReview).mockClear()
      noteAuthorInput()
      prepareStoryReviewIdentities(aggregate, [])
      const first = reviewIdentityWarmup()
      await vi.advanceTimersByTimeAsync(600)
      noteAuthorInput()
      novel.chapters[0].content = '改后的正文'
      prepareStoryReviewIdentities(aggregate, [])
      await vi.advanceTimersByTimeAsync(600)
      await first
      expect(projectChapterReview).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(201)
      await reviewIdentityWarmup()
      expect(reviewIdentityCacheStats().rebuiltFromKey).toBe(1)
      expect(projectChapterReview).toHaveBeenCalledTimes(1)
      withStoryReviewInvalidation(aggregate, [], () => { novel.chapters[0].content = '再改一次' })
      expect(reviewIdentityCacheStats().hits).toBe(1)
    } finally { resetReviewIdentityCache(); vi.useRealTimers() }
  })

  it('warms the settled identities after an async transaction and never serves them once an input moves', async () => {
    const { novel: base } = characterStateFixture()
    base.chapters.forEach((chapter, index) => { chapter.content = '第' + (index + 1) + '章已写正文'; chapter.status = 'finalized'; chapter.contentReviewSignature = 'old' })
    const make = () => ({ novel: JSON.parse(JSON.stringify(base)) as typeof base,
      workspace: { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] } as ReconstructionWorkspaceSnapshot })
    const steps = [
      (aggregate: ReturnType<typeof make>) => { aggregate.novel.chapters[0].content = '改过的正文' },
      (aggregate: ReturnType<typeof make>) => { aggregate.novel.chapters[1].content = '第二章改过' },
    ]
    const cold = make()
    const expected = steps.map(step => {
      resetReviewIdentityCache()
      const result = withStoryReviewInvalidation(cold, [], () => step(cold))
      return { ids: result.reviewChapterIds, chapters: JSON.stringify(cold.novel.chapters) }
    })

    resetReviewIdentityCache()
    const warm = make()
    const written = warm.novel.chapters.length
    const first = await withStoryReviewInvalidationAsync(warm, [], () => steps[0](warm))
    expect(first.reviewChapterIds).toEqual(expected[0].ids)
    await reviewIdentityWarmup()
    vi.mocked(projectChapterReview).mockClear()
    const second = withStoryReviewInvalidation(warm, [], () => steps[1](warm))
    // 事务前那一遍取自后台预热，只算事务后一遍
    expect(vi.mocked(projectChapterReview)).toHaveBeenCalledTimes(written)
    expect(second.reviewChapterIds).toEqual(expected[1].ids)
    expect(JSON.stringify(warm.novel.chapters)).toBe(expected[1].chapters)

    // 事务之外改了正文，缓存的键对不上，事务前那一遍重新算
    warm.novel.chapters[2].content = '事务外改过'
    vi.mocked(projectChapterReview).mockClear()
    withStoryReviewInvalidation(warm, [], () => { warm.novel.chapters[1].content = '第二章再改' })
    expect(vi.mocked(projectChapterReview)).toHaveBeenCalledTimes(written * 2)
  })

  it('computes the current identities ahead of a save, so the save only projects the changed book', async () => {
    const { novel } = characterStateFixture()
    novel.chapters.forEach((chapter, index) => { chapter.content = '第' + (index + 1) + '章已写正文' })
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    prepareStoryReviewIdentities({ novel, workspace }, [])
    await reviewIdentityWarmup()
    vi.mocked(projectChapterReview).mockClear()
    withStoryReviewInvalidation({ novel, workspace }, [], () => { novel.characters[0].personality = '多疑' })
    expect(vi.mocked(projectChapterReview)).toHaveBeenCalledTimes(novel.chapters.length)
  })

  it('lets a warm-up for the same starting book finish instead of starting over', async () => {
    const { novel } = characterStateFixture()
    const template = novel.chapters[0]
    while (novel.chapters.length < 10) novel.chapters.push({ ...template, id: 'extra-' + novel.chapters.length, chapterIndex: novel.chapters.length })
    novel.chapters.forEach((chapter, index) => { chapter.content = '第' + (index + 1) + '章已写正文' })
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    let tick = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (tick += 30))
    try {
      vi.mocked(projectChapterReview).mockClear()
      // 打开表单后马上保存：预算才算了一章，保存接着等它算完，不从头再算
      prepareStoryReviewIdentities({ novel, workspace }, [])
      await withStoryReviewInvalidationAsync({ novel, workspace }, [], () => { novel.characters[0].personality = '多疑' })
      expect(vi.mocked(projectChapterReview)).toHaveBeenCalledTimes(novel.chapters.length * 2)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('does not wait for a warm-up when the transaction leaves review inputs alone, and does not restart it', async () => {
    const { novel } = characterStateFixture()
    const template = novel.chapters[0]
    while (novel.chapters.length < 10) novel.chapters.push({ ...template, id: 'extra-' + novel.chapters.length, chapterIndex: novel.chapters.length })
    novel.chapters.forEach((chapter, index) => { chapter.content = '第' + (index + 1) + '章已写正文' })
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    let tick = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (tick += 30))
    try {
      vi.mocked(projectChapterReview).mockClear()
      // 第一次打开契约页之后马上又存了一次没确认的草稿：不进审校，不必等后台把全书算完
      prepareStoryReviewIdentities({ novel, workspace }, [])
      const started = vi.mocked(projectChapterReview).mock.calls.length
      await withStoryReviewInvalidationAsync({ novel, workspace }, [], () => { novel.updatedAt = '2030-01-01T00:00:00.000Z' })
      expect(vi.mocked(projectChapterReview).mock.calls.length).toBeLessThan(novel.chapters.length)
      expect(started).toBeGreaterThan(0)
      // 预热接着算完，而且只算一遍
      await reviewIdentityWarmup()
      expect(vi.mocked(projectChapterReview)).toHaveBeenCalledTimes(novel.chapters.length)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('stops the warm-up when the next transaction starts', async () => {
    const { novel } = characterStateFixture()
    // 写过正文的章节达到 8 章才会分批让出主线程，这里补足到 10 章。
    const template = novel.chapters[0]
    while (novel.chapters.length < 10) novel.chapters.push({ ...template, id: 'extra-' + novel.chapters.length, chapterIndex: novel.chapters.length })
    novel.chapters.forEach((chapter, index) => { chapter.content = '第' + (index + 1) + '章已写正文'; chapter.status = 'finalized'; chapter.contentReviewSignature = 'old' })
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    let tick = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (tick += 30))
    try {
      await withStoryReviewInvalidationAsync({ novel, workspace }, [], () => { novel.chapters[0].content = '改过的正文' })
      vi.mocked(projectChapterReview).mockClear()
      withStoryReviewInvalidation({ novel, workspace }, [], () => { novel.chapters[1].content = '第二章改过' })
      const ownPass = vi.mocked(projectChapterReview).mock.calls.length
      await reviewIdentityWarmup()
      // 预热只算了一章就让出；下一次事务开始后它不再继续，事务前、事务后两遍都由事务自己算
      expect(ownPass).toBe(novel.chapters.length * 2)
      expect(vi.mocked(projectChapterReview)).toHaveBeenCalledTimes(novel.chapters.length * 2)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it.each(['timer', 'message'] as const)('keeps async review results identical with the %s scheduler', async scheduler => {
    const make = () => {
      const { novel } = characterStateFixture()
      // 写过正文的章节达到 8 章才会分批让出主线程，这里补足到 10 章。
      const template = novel.chapters[0]
      while (novel.chapters.length < 10) novel.chapters.push({ ...template, id: 'extra-' + novel.chapters.length, chapterIndex: novel.chapters.length })
      novel.chapters.forEach((chapter, index) => { chapter.content = '第' + (index + 1) + '章已写正文'; chapter.status = 'finalized'; chapter.contentReviewSignature = 'old' })
      const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
      return { novel, workspace }
    }
    const change = (aggregate: ReturnType<typeof make>) => () => { aggregate.novel.chapters[0].content = '改过的正文'; return 'done' }
    const left = make(), right = make()
    const sync = withStoryReviewInvalidation(left, [], change(left))
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const messages = vi.spyOn(MessagePort.prototype, 'postMessage')
    if (scheduler === 'message') vi.stubGlobal('window', { MessageChannel })
    let tick = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (tick += 30))
    try {
      const asynchronous = await withStoryReviewInvalidationAsync(right, [], change(right))
      expect(asynchronous.value).toBe(sync.value)
      const indexes = (aggregate: ReturnType<typeof make>, ids: string[]) => ids.map(id => aggregate.novel.chapters.findIndex(chapter => chapter.id === id))
      expect(indexes(right, asynchronous.reviewChapterIds)).toEqual(indexes(left, sync.reviewChapterIds))
      expect(right.novel.chapters.map(chapter => chapter.contentReviewSignature)).toEqual(left.novel.chapters.map(chapter => chapter.contentReviewSignature))
      if (scheduler === 'message') {
        expect(messages).toHaveBeenCalled()
        expect(timers).not.toHaveBeenCalled()
      } else {
        expect(timers).toHaveBeenCalled()
      }
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('reopens only the chapters an author secret becomes visible to, and none for a secret kept from the AI', () => {
    const { novel } = characterStateFixture()
    expect(novel.chapters.length).toBeGreaterThanOrEqual(3)
    const finalize = () => novel.chapters.forEach((chapter, index) => {
      chapter.content = '第' + (index + 1) + '章已写正文'; chapter.status = 'finalized'; chapter.contentReviewSignature = 'old'
    })
    finalize()
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    withStoryReviewInvalidation({ novel, workspace }, [], () => {
      novel.secretSettings = [{ id: 'kept', content: '天幕之外另有一界', visibility: { mode: 'never' }, updatedAt: now }]
    })
    expect(novel.chapters.map(chapter => chapter.status)).toEqual(novel.chapters.map(() => 'finalized'))
    withStoryReviewInvalidation({ novel, workspace }, [], () => {
      novel.secretSettings!.push({ id: 'late', content: '师父是主谋', visibility: { mode: 'from-chapter', chapter: 2 }, updatedAt: now })
    })
    expect(novel.chapters[0]).toMatchObject({ status: 'finalized', contentReviewSignature: 'old' })
    expect(novel.chapters.slice(1).map(chapter => chapter.status)).toEqual(novel.chapters.slice(1).map(() => 'writing'))
  })

  it('keeps finished chapters when the contract page creates an empty draft, and skips the whole-book projection', () => {
    const { novel } = characterStateFixture()
    novel.chapters.forEach((chapter, index) => { chapter.content = '第' + (index + 1) + '章已写正文'; chapter.status = 'completed' })
    // A plan over the first chapter: with no draft it goes into the review context as a plan line, with a draft it does not.
    novel.chapterPlans = [{ id: 'plan-1', horizon: 'next', status: 'planned', title: '钥匙', objective: '得到线索', summary: '雨夜',
      beats: ['递伞'], targetChapterStart: 0, targetChapterEnd: 0, relatedArcIds: [], relatedEventIds: [], source: 'user', createdAt: now, updatedAt: now }]
    for (const chapter of novel.chapters) chapter.contentReviewSignature = buildChapterReviewSignature(chapter.content, buildReviewContextVersion(novel, chapter))
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    const signatures = novel.chapters.map(chapter => chapter.contentReviewSignature)
    vi.mocked(projectChapterReview).mockClear()

    const opened = withStoryReviewInvalidation({ novel, workspace }, [], () => { workspace.creationDraft = createCreationDraftFromNovel(novel, now) })
    expect(opened.reviewChapterIds).toEqual([])
    expect(novel.chapters.map(chapter => chapter.status)).toEqual(novel.chapters.map(() => 'completed'))
    expect(novel.chapters.map(chapter => chapter.contentReviewSignature)).toEqual(signatures)
    expect(vi.mocked(projectChapterReview)).not.toHaveBeenCalled()
    // Editing the contract before it is confirmed does not touch review either.
    withStoryReviewInvalidation({ novel, workspace }, [], () => { workspace.creationDraft!.contract.coreTheme = '雨城旧案' })
    expect(vi.mocked(projectChapterReview)).not.toHaveBeenCalled()
    expect(buildReviewContextVersion(novel, novel.chapters[0], [], workspace.creationDraft)).toBe(buildReviewContextVersion(novel, novel.chapters[0]))

    // A confirmed story does reach review: its approved contract is part of every chapter's inputs.
    const confirmed = createEmptyCreationDraft({ id: 'creation', now })
    confirmed.contract.approval = 'approved'; confirmed.approval.contract = 'approved'; confirmed.approval.skeleton = 'approved'
    confirmed.skeletons = [{ id: 'skeleton', title: '钥匙', premise: '雨城', logline: '追查真相', promise: '解开雨城谜团', ending: '找到真相',
      beats: [], approval: 'approved', updatedAt: now }]
    confirmed.selectedSkeletonId = 'skeleton'
    expect(buildReviewContextVersion(novel, novel.chapters[0], [], confirmed)).not.toBe(buildReviewContextVersion(novel, novel.chapters[0]))
    withStoryReviewInvalidation({ novel, workspace }, [], () => { workspace.creationDraft = confirmed })
    expect(vi.mocked(projectChapterReview)).toHaveBeenCalled()
  })

  it('keeps the public invalidation helper conservative outside a transaction', () => {
    const { novel } = characterStateFixture()
    const chapter = novel.chapters[0]
    chapter.content = '已写正文'; chapter.status = 'finalized'; chapter.contentReviewSignature = 'old'
    expect(invalidateChapterReviews(novel, [chapter.id])).toEqual([chapter.id])
    expect(chapter.contentReviewSignature).toBe('')
    expect(chapter.status).toBe('writing')
  })

  it('updates a directly returned registration array in place when the input is unchanged', () => {
    const { novel } = characterStateFixture(), chapter = novel.chapters[0]
    chapter.content = '保留审核的正文'; chapter.status = 'finalized'; chapter.contentReviewSignature = 'existing'
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    let retained: string[] | undefined
    const result = withStoryReviewInvalidation({ novel, workspace }, [], () => {
      retained = registerChapterReviewInvalidation(novel, [chapter.id])
      novel.updatedAt = '2026-10-31T00:00:00.000Z'
      return retained
    })
    expect(result.value).toBe(retained)
    expect(retained).toEqual([])
    expect(chapter.contentReviewSignature).toBe('existing')
    expect(chapter.status).toBe('finalized')
  })

  it.each([
    ['missing coverage', undefined],
    ['failed coverage', { status: 'failed', completedChunks: 0, coveredCharacters: 0 }],
    ['incomplete coverage', { completedChunks: 0, coveredCharacters: 0 }],
  ])('does not preserve a matching signature with %s', (_label, changes) => {
    const { novel } = characterStateFixture(), chapter = novel.chapters[0]
    chapter.content = '需要完整审核的正文'; chapter.status = 'finalized'
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    let sourceVersionId = ''
    withStoryReviewInvalidation({ novel, workspace }, [], () => {
      novel.outline += '新增设定'
      const context = buildReviewContextVersion(novel, chapter), signature = buildChapterReviewSignature(chapter.content, context)
      sourceVersionId = buildChapterReviewSourceVersion(chapter.content, context)
      chapter.contentReviewSignature = signature
      chapter.contentReviewCoverage = changes === undefined ? undefined : coverageFor(signature, chapter.content, changes)
      ;(workspace.chapterReviews ||= []).push(review(chapter.id, sourceVersionId))
    })
    expect(chapter.contentReviewSignature).toBe('')
    expect(chapter.contentReviewCoverage).toBeUndefined()
    expect(chapter.status).toBe('writing')
  })

  it('preserves a current, source-matched review only when coverage is complete', () => {
    const { novel } = characterStateFixture(), chapter = novel.chapters[0]
    chapter.content = '完整审核的正文'; chapter.status = 'finalized'
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    withStoryReviewInvalidation({ novel, workspace }, [], () => {
      novel.outline += '新增设定'
      const context = buildReviewContextVersion(novel, chapter), signature = buildChapterReviewSignature(chapter.content, context)
      const sourceVersionId = buildChapterReviewSourceVersion(chapter.content, context)
      chapter.contentReviewSignature = signature
      chapter.contentReviewCoverage = coverageFor(signature, chapter.content)
      ;(workspace.chapterReviews ||= []).push(review(chapter.id, sourceVersionId))
    })
    expect(chapter.contentReviewSignature).not.toBe('')
    expect(chapter.contentReviewCoverage?.status).toBe('complete')
    expect(chapter.status).toBe('finalized')
  })

  it('rejects a historical report with the wrong source even when the signature is current', () => {
    const { novel } = characterStateFixture(), chapter = novel.chapters[0]
    chapter.content = '来源必须匹配的正文'; chapter.status = 'finalized'
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    withStoryReviewInvalidation({ novel, workspace }, [], () => {
      novel.outline += '新增设定'
      const context = buildReviewContextVersion(novel, chapter), signature = buildChapterReviewSignature(chapter.content, context)
      chapter.contentReviewSignature = signature
      chapter.contentReviewCoverage = coverageFor(signature, chapter.content)
      ;(workspace.chapterReviews ||= []).push(review(chapter.id, 'historical-source'))
    })
    expect(chapter.contentReviewSignature).toBe('')
    expect(chapter.status).toBe('writing')
  })

  it('reports a changed global input for rereview even without a graph range', () => {
    const { novel } = characterStateFixture(), chapter = novel.chapters[0]
    chapter.content = '全局输入变化的正文'; chapter.status = 'finalized'
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    const result = withStoryReviewInvalidation({ novel, workspace }, [], () => {
      novel.outline += '全局设定变化'
      return [] as string[]
    })
    expect(result.reviewChapterIds).toContain(chapter.id)
    expect(result.value).toEqual([])
  })

  it.each([false, true])('retains only an identical completed candidate source (body changed=%s)', changed => {
    const { novel } = characterStateFixture(), chapter = novel.chapters[0]
    chapter.status = 'completed'; chapter.contentReviewSignature = 'old'
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    withStoryReviewInvalidation({ novel, workspace }, [], () => {
      retainCompletedCandidateSource(novel, chapter.id)
      novel.outline += '入典后需重审的依据'
      if (changed) chapter.content += '正文改动'
    })
    expect(chapter.contentReviewSignature).toBe('')
    expect(chapter.status).toBe(changed ? 'writing' : 'completed')
  })

  it.each([2, 1_650])('1,650 章替换末尾 %i 章，无需重算、预热或从键重建整书', async count => {
    const { novel } = characterStateFixture()
    const template = novel.chapters[0]
    while (novel.chapters.length < 1_650) novel.chapters.push({ ...template, id: 'replace-' + novel.chapters.length, chapterIndex: novel.chapters.length })
    novel.chapters.forEach((chapter, index) => {
      chapter.content = `原正文${index}`.padEnd(3_455, '山')
      chapter.status = 'finalized'
      chapter.contentReviewSignature = 'old-' + index
    })
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    vi.mocked(projectChapterReview).mockClear()

    const targets = novel.chapters.slice(-count)
    const result = await withStoryReviewInvalidationAsync({ novel, workspace }, [], () => {
      captureReplacementBodies(novel, targets)
      for (const chapter of targets) {
        chapter.content += '替换后'
        chapter.contentReviewSignature = ''
        chapter.contentReviewCoverage = undefined
        retainChapterStatus(novel, chapter)
      }
      return targets.map(chapter => chapter.id)
    })
    await reviewIdentityWarmup()
    result.assertKnowledgeCurrent([])
    expect(vi.mocked(projectChapterReview)).not.toHaveBeenCalled()
    expect(reviewIdentityCacheStats().rebuiltFromKey).toBe(0)
    expect(result.reviewChapterIds).toEqual(targets.map(chapter => chapter.id))
    expect(novel.chapters.every(chapter => chapter.status === 'finalized')).toBe(true)
  })

  it('keeps the same invalidation set as full comparison and never caches partial results as a whole book', () => {
    const { novel } = characterStateFixture()
    const template = novel.chapters[0]
    while (novel.chapters.length < 20) novel.chapters.push({ ...template, id: 'partial-replace-' + novel.chapters.length, chapterIndex: novel.chapters.length })
    novel.chapters.forEach((chapter, index) => {
      chapter.content = `原正文${index}`
      chapter.status = 'finalized'
      chapter.contentReviewSignature = 'old-' + index
    })
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    const reference = structuredClone({ novel, workspace })
    function replace(book: typeof novel) {
      const target = book.chapters[7]
      target.content += '替换后'
      target.contentReviewSignature = ''
      target.contentReviewCoverage = undefined
      for (const chapter of book.chapters) retainChapterStatus(book, chapter)
    }
    const full = withStoryReviewInvalidation(reference, [], () => replace(reference.novel))
    resetReviewIdentityCache()
    vi.mocked(projectChapterReview).mockClear()

    const partial = withStoryReviewInvalidation({ novel, workspace }, [], () => {
      captureReplacementBodies(novel)
      replace(novel)
    })

    expect(vi.mocked(projectChapterReview)).toHaveBeenCalledTimes((novel.chapters.length - 8) * 2)
    expect(partial.reviewChapterIds).toEqual(full.reviewChapterIds)
    expect(novel.chapters).toEqual(reference.novel.chapters)
    vi.mocked(projectChapterReview).mockClear()
    withStoryReviewInvalidation({ novel, workspace }, [], () => { novel.outline += '新的设定' })
    expect(vi.mocked(projectChapterReview)).toHaveBeenCalledTimes(novel.chapters.length * 2)
  })

  it.each([
    { indices: [11, 7, 10], cache: 'cold', summary: true },
    { indices: [11, 7, 10], cache: 'cold', summary: false },
    { indices: [11, 7, 10], cache: 'before', summary: true },
    { indices: [11, 7, 10], cache: 'after', summary: true },
    { indices: [25, 24], cache: 'cold', summary: true },
  ])('替换及撤销 $indices 与全量判定和影响报告一致（缓存 $cache，摘要 $summary）', async ({ indices, cache, summary }) => {
    const { novel } = characterStateFixture()
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    const repeated = '那封从来没有人拆开过的旧信此刻正躺在石桥下面。'
    novel.chapters = Array.from({ length: 26 }, (_, i) => ({
      ...novel.chapters[0], id: 'sparse-' + i, chapterIndex: i, title: '行程' + i,
      content: i === 9 ? '  ' : i === 7 || i === 23 ? repeated : '行至驿站' + i + '。',
      status: i === 23 ? 'locked' : i === 9 ? 'draft' : 'finalized',
    }))
    const chapters = novel.chapters
    if (summary) {
      chapters[7].summary = '旧信在桥下'
      chapters[7].summarySource = createChapterSourceBinding(chapters[7], chapters[7].summary, 'author', now)
    } else {
      // 没有任何摘要时，两段不同的重复原句分别影响紧邻章和 16 章后的锁定章。
      chapters[8].content = '从城里送来的最后一批药材已经在门口堆了三天。'
      chapters[7].content += chapters[8].content
    }
    // 下标 8 没有审校记录，13 已失效，23 已锁定且有完整审校。
    for (const i of [4, 7, 12, 23, 24]) {
      const chapter = chapters[i], context = buildReviewContextVersion(novel, chapter)
      const signature = buildChapterReviewSignature(chapter.content, context)
      chapter.contentReviewSignature = signature
      chapter.contentReviewCoverage = coverageFor(signature, chapter.content)
      workspace.chapterReviews!.push({ ...review(chapter.id, buildChapterReviewSourceVersion(chapter.content, context)), id: 'review-' + i })
    }
    chapters[13].contentReviewSignature = 'stale'
    workspace.chapterReviews!.push({ ...review(chapters[13].id, 'old-source'), id: 'review-13', status: 'failed' })
    const reference = structuredClone({ novel, workspace })
    const originals = chapters.map(chapter => chapter.content)
    const first = Math.min(...indices)
    const suffix = chapters.filter(c => c.chapterIndex >= first && !indices.includes(c.chapterIndex) && c.content.trim()).map(c => c.id)
    for (const undo of [false, true]) {
      function replace(aggregate: StoryAggregate, warmOnly = false) {
        const book = aggregate.novel, before = captureStoryImpact(book, aggregate.workspace)
        const targets = indices.map(i => book.chapters[i])
        for (const chapter of targets) {
          chapter.content = undo ? originals[chapter.chapterIndex] : '改写后' + chapter.chapterIndex
          chapter.contentReviewSignature = ''
          chapter.contentReviewCoverage = undefined
        }
        if (warmOnly) return []
        for (const chapter of book.chapters) retainChapterStatus(book, chapter)
        appendStoryImpactReport(aggregate, before, targets.map(c => ({
          target: { kind: 'chapter', id: c.id, label: c.title }, action: 'update', fields: ['content'],
        })), [], now, () => undo ? 'undo' : 'replace')
        return registerChapterReviewInvalidation(book, book.chapters.map(c => c.id))
      }
      resetReviewIdentityCache()
      const full = withStoryReviewInvalidation(reference, [], () => replace(reference))
      resetReviewIdentityCache()
      if (cache !== 'cold') {
        const warm = structuredClone({ novel, workspace })
        if (cache === 'after') replace(warm, true)
        prepareStoryReviewIdentities(warm, [])
        await reviewIdentityWarmup()
      }
      const version = vi.spyOn(reviewVersions, 'buildReviewContextVersion')
      try {
        const actual = await withStoryReviewInvalidationAsync({ novel, workspace }, [], () => {
          captureReplacementBodies(novel)
          return replace({ novel, workspace })
        })
        await reviewIdentityWarmup()
        if (cache === 'cold') expect(reviewIdentityCacheStats().rebuiltFromKey).toBe(0)
        expect(actual.reviewChapterIds).toEqual(full.reviewChapterIds)
        expect(actual.value).toEqual(full.value)
        expect(workspace.impactReports).toEqual(reference.workspace.impactReports)
        expect(workspace.chapterReviews).toEqual(reference.workspace.chapterReviews)
        expect(novel.chapters).toEqual(reference.novel.chapters)
        expect(chapters[4].contentReviewCoverage?.status).toBe('complete')
        expect(chapters[23].status).toBe('locked')
        if (first === 7) {
          expect(actual.reviewChapterIds).toEqual(expect.arrayContaining([chapters[7].id, chapters[8].id, chapters[23].id]))
          expect(actual.reviewChapterIds).not.toContain(chapters[9].id)
        } else expect(actual.reviewChapterIds).toEqual([chapters[24].id, chapters[25].id])
        expect(version.mock.calls.map(([, chapter]) => chapter.id)).toEqual(cache === 'cold' ? [...suffix, ...suffix] : suffix)
      } finally { version.mockRestore() }
    }
  })

  it('替换同时改总纲时回退，前序章节也按原算法判定', () => {
    const { novel } = characterStateFixture()
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], canonMutations: [] }
    const result = withStoryReviewInvalidation({ novel, workspace }, [], () => {
      captureReplacementBodies(novel)
      novel.chapters[2].content += '改动'
      novel.outline += '改动了全书背景'
    })
    expect(result.reviewChapterIds).toEqual(novel.chapters.map(c => c.id))
  })

  it('替换使故事时间锚点失效时，按实际时间和前文输入与全量结果对照', () => {
    const { novel } = characterStateFixture(), target = novel.chapters[1]
    recordStoryTime(novel, { chapterId: target.id, chapterIndex: target.chapterIndex, content: target.content,
      source: 'author', mode: 'absolute', startDay: 1, endDay: 2 }, now, () => 'time-1')
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], canonMutations: [] }
    const reference = structuredClone({ novel, workspace })
    function replace(book: typeof novel) {
      book.chapters[1].content += '天色将晚。'
      expect(invalidateStoryTimeSources(book)).toBe(1)
    }
    const full = withStoryReviewInvalidation(reference, [], () => replace(reference.novel))
    resetReviewIdentityCache()
    const actual = withStoryReviewInvalidation({ novel, workspace }, [], () => {
      captureReplacementBodies(novel, [target])
      replace(novel)
    })
    expect(actual.reviewChapterIds).toEqual(full.reviewChapterIds)
    expect(actual.reviewChapterIds).toEqual([target.id, novel.chapters[2].id])
    expect(novel).toEqual(reference.novel)
  })
})

describe('前章改动后的定稿', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(storyAggregate, 'readStoryAggregate').mockResolvedValue({ novel: null, workspace: {
      candidates: [], reviewFindings: [], canonMutations: [],
    } })
    vi.spyOn(storyAggregate, 'saveStoryAggregate').mockResolvedValue()
  })
  afterEach(() => vi.restoreAllMocks())

  async function finalizedBook() {
    const { novel, store } = characterStateFixture()
    const workspace = useReconstructionWorkspaceStore()
    const [first, second, third] = novel.chapters
    async function inspect(row: Chapter, report: string, at: string) {
      const input = buildChapterReviewInput(novel, row, { canonMutations: workspace.getCanonMutations(novel.id) })
      await workspace.commitChapterReview(novel.id, buildChapterReviewSubmission(input, report, coverageFor(input.signature, row.content),
        workspace.getChapterReviews(novel.id), workspace.getCandidates(novel.id), at))
      return input.sourceVersionId
    }
    for (const row of novel.chapters) {
      const version = await inspect(row, '总体判断：可通过', now)
      await workspace.finalizeChapter(novel.id, row.id, version, now)
    }
    const summarize = () => store.saveChapterSummary(novel.id, first.id, first.content, first.summary, '林澈误信城主死讯。')
    return { novel, store, workspace, first, second, third, inspect, summarize }
  }

  function completedBook() {
    const { novel, store } = characterStateFixture()
    const workspace = useReconstructionWorkspaceStore()
    const at = new Date(Date.now() - 1000).toISOString()
    for (const row of novel.chapters) {
      row.status = 'completed'
      row.updatedAt = at
      row.summary = row.content
      row.summarySource = createChapterSourceBinding(row, row.summary, 'author', at)
      const input = buildChapterReviewInput(novel, row)
      row.contentReviewSignature = input.signature
      row.contentReviewCoverage = coverageFor(input.signature, row.content)
      workspace.replaceChapterReview(novel.id, buildChapterReviewSubmission(input, '总体判断：可通过', row.contentReviewCoverage, [], [], at).review)
    }
    const reopened = (row: Chapter) => reopenedChapter(novel, row, workspace.getLatestChapterReview(novel.id, row.id),
      workspace.getImpactReports(novel.id), workspace.getCanonMutations(novel.id))
    return { novel, store, workspace, reopened }
  }

  it('改人物资料后重新完成第一章，正文总结没变不提示第二章前面改过', async () => {
    const { novel, store, workspace, reopened } = completedBook()
    const [first, second] = novel.chapters
    const original = { content: first.content, summary: first.summary }
    await store.updateCharacter(novel.id, novel.characters[0].id, { gender: 'male' })
    expect(novel.chapters.map(row => row.status)).toEqual(['writing', 'writing', 'writing'])
    const reviewAt = new Date().toISOString()
    const input = buildChapterReviewInput(novel, first)
    await workspace.commitChapterReview(novel.id, buildChapterReviewSubmission(input, '总体判断：可通过',
      coverageFor(input.signature, first.content), workspace.getChapterReviews(novel.id), workspace.getCandidates(novel.id), reviewAt))
    const beforeComplete = first.updatedAt
    await new Promise(resolve => setTimeout(resolve, 10))
    await workspace.completeChapter(novel.id, { chapterId: first.id, content: first.content,
      reviewVersion: input.sourceVersionId, analysisComplete: true, analysisBaseline: captureChapterAnalysisBaseline(novel, first) })
    expect(first.updatedAt).not.toBe(beforeComplete)
    expect(first.status).toBe('finalized')
    expect(first).toMatchObject(original)
    expect(reopened(second)).toEqual({ earlier: [] })
  })

  it('改第一章总结再完成，只提示第二、三章退回，自己改过正文后不再算退回', async () => {
    const { novel, store, workspace, reopened } = completedBook()
    const [first, second, third] = novel.chapters
    await store.saveChapterSummary(novel.id, first.id, first.content, first.summary, '林澈误信城主死讯。')
    const notice = workspace.reopenedNotice
    expect(notice).toEqual({ novelId: novel.id, chapterIndexes: [1, 2] })
    await workspace.completeChapter(novel.id, { chapterId: first.id, content: first.content,
      reviewVersion: workspace.getLatestChapterReview(novel.id, first.id)!.sourceVersionId,
      analysisComplete: true, analysisBaseline: captureChapterAnalysisBaseline(novel, first) })
    expect(workspace.reopenedNotice).toBe(notice)
    expect(first.status).toBe('finalized')
    for (const row of [second, third]) {
      expect(row.status).toBe('writing')
      expect(reopened(row)).toEqual({ earlier: [0] })
    }
    store.updateChapter(novel.id, second.id, { content: second.content + '雨停了。' })
    expect(reopened(second)).toBeNull()
  })

  it('人物资料改过能查到原因，跳过写入或保存失败不更新提示，再次退回换新提示', async () => {
    const { novel, store, workspace, reopened } = completedBook()
    const [first, second, third] = novel.chapters
    second.status = 'reviewed'
    third.status = 'finalized'
    await store.updateCharacter(novel.id, novel.characters[0].id, { gender: 'male' })
    expect(reopened(third)).toEqual({ earlier: [] })
    const notice = workspace.reopenedNotice
    expect(notice).toEqual({ novelId: novel.id, chapterIndexes: [0, 1, 2] })
    first.status = 'completed'
    await workspace.transactStory(novel.id, ({ novel }) => { novel.outline = '未提交的方向' }, () => true)
    expect(workspace.reopenedNotice).toBe(notice)
    vi.mocked(storyAggregate.saveStoryAggregate).mockRejectedValueOnce(new Error('保存失败'))
    await expect(store.updateOutlineWithImpact(novel.id, '新方向')).rejects.toThrow('保存失败')
    expect(workspace.reopenedNotice).toBe(notice)
    await store.updateOutlineWithImpact(novel.id, '新方向')
    expect(workspace.reopenedNotice).not.toBe(notice)
    expect(workspace.reopenedNotice).toEqual({ novelId: novel.id, chapterIndexes: [0] })
  })

  it('同一次修改里主动重开或改了正文的章不提示', async () => {
    const { novel, workspace } = completedBook()
    await workspace.transactStory(novel.id, ({ novel }) => {
      novel.chapters[0].status = 'writing'
      novel.chapters[1].content += '雨停了。'
      novel.outline = '城主归来'
    })
    expect(workspace.reopenedNotice).toEqual({ novelId: novel.id, chapterIndexes: [2] })
  })

  it('手写细纲、采纳细纲都记录实际退回的章', async () => {
    const { novel, workspace, reopened } = completedBook()
    const [first, second] = novel.chapters
    const outline = { plot: '林澈找信', endingState: '见到苏禾', keyEvents: [], castCharacterIds: [], mustHappen: [], withheldReveals: [] }
    await workspace.saveChapterOutline(novel.id, { chapterNumber: 1, title: '找信', outline })
    expect(reopened(first)).toEqual({ earlier: [] })
    await workspace.saveChapterOutlineCandidates(novel.id, [{ id: 'plan', chapterNumber: 2, title: '回信', outline,
      baseVersion: '', source: 'ai', status: 'pending', createdAt: now }])
    await workspace.adoptChapterOutlineCandidates(novel.id, ['plan'])
    expect(reopened(second)).toEqual({ earlier: [] })
    expect(workspace.reopenedNotice).toEqual({ novelId: novel.id, chapterIndexes: [1] })
  })

  it('第一章修改正文后重新确认原结束日，后两章时间恢复并保留定稿', async () => {
    const { novel, store, first, second, third } = await finalizedBook()
    const input = { chapterId: first.id, chapterIndex: 0, mode: 'absolute' as const, startDay: 0, endDay: 1 }
    await store.confirmChapterStoryTime(novel.id, { ...input, content: first.content }, captureDataClockBaseline(novel))
    for (const chapter of [second, third]) {
      await store.confirmChapterStoryTime(novel.id, { chapterId: chapter.id, chapterIndex: chapter.chapterIndex,
        content: chapter.content, mode: 'relative', elapsedDays: 1 }, captureDataClockBaseline(novel))
    }
    const expectedRecordId = projectStoryTime(novel, first).recordId
    store.updateChapter(novel.id, first.id, { content: first.content + '雨停了。' })
    for (const chapter of [second, third]) {
      expect(chapter.status).toBe('finalized')
      expect(projectStoryTime(novel, chapter).known).toBe(false)
    }
    await store.confirmChapterStoryTime(novel.id, { ...input, content: first.content, replace: true, expectedRecordId }, captureDataClockBaseline(novel))
    for (const chapter of [second, third]) {
      expect(chapter.status).toBe('finalized')
      expect(projectStoryTime(novel, chapter).known).toBe(true)
    }
  })

  it.each(['总结', '故事变化', '故事时间'])('第一章更新%s，后两章保留定稿，采纳第三章变化也不撤第二章定稿', async change => {
    const { novel, store, workspace, first, second, third, summarize } = await finalizedBook()
    for (const row of [second, third]) expect(row.contentReviewCoverage?.status).toBe('complete')
    if (change === '总结') await summarize()
    if (change === '故事变化') {
      const candidate = knowledgeCandidate(novel, 0)
      workspace.addCandidateChanges(novel.id, [candidate])
      await workspace.acceptStoryCandidate(novel.id, candidate.id, now)
    }
    if (change === '故事时间') {
      await store.confirmChapterStoryTime(novel.id, { chapterId: first.id, chapterIndex: 0, content: first.content,
        mode: 'absolute', startDay: 0, endDay: 2 }, captureDataClockBaseline(novel))
    }
    for (const row of [second, third]) {
      expect(row.status).toBe('finalized')
      expect(row.contentReviewSignature).toBe('')
      expect(row.contentReviewCoverage).toBeUndefined()
    }

    const context = () => buildReviewContextVersion(novel, second, [], undefined, workspace.getCanonMutations(novel.id))
    const before = context()
    const [candidate] = buildChapterAnalysisCandidates(novel, third, buildAnalysisSourceVersionId(third.content), {
      characters: [{ name: '林澈', gender: '男', evidence: third.content }],
    })
    workspace.addCandidateChanges(novel.id, [candidate])
    await workspace.acceptStoryCandidate(novel.id, candidate.id, now)
    expect(context()).not.toBe(before)
    expect(second).toMatchObject({ status: 'finalized', contentReviewSignature: '' })
  })

  it.each([true, false])('正文未动的定稿章重审，是否通过：%s', async passed => {
    const { novel, workspace, second, inspect, summarize } = await finalizedBook()
    await summarize()
    expect(second).toMatchObject({ status: 'finalized', contentReviewSignature: '' })
    await inspect(second, passed ? '总体判断：可通过' : '总体判断：必须修改\n必改数量：1\n## 必改问题\n1. 时间矛盾', '2026-10-28T00:00:00.000Z')
    const latestReview = workspace.getLatestChapterReview(novel.id, second.id)
    const workflow = deriveChapterWorkflow({ chapter: second, content: second.content, contextVersion: buildReviewContextVersion(novel, second),
      latestReview, findings: workspace.getReviewFindings(novel.id, second.id), candidates: [], hasPlan: true, storyTimeKnown: false, hasPendingRevision: false })
    expect(workspace.reopenedNotice).toBeNull()
    expect(second.status).toBe(passed ? 'finalized' : 'writing')
    expect(workflow.reviewCurrent).toBe(true)
    expect(finalizedRecheckReason(novel, second, workflow.reviewCurrent, latestReview, workspace.getCanonMutations(novel.id))).toBe('')
  })
})

describe('采纳故事变化后的审校', () => {
  beforeEach(() => setActivePinia(createPinia()))

  function setup() {
    const { novel } = characterStateFixture()
    const [first, chapter, later] = novel.chapters
    first.status = 'finalized'
    chapter.status = 'completed'
    later.status = 'reviewed'
    chapter.content += '林澈是新任城尉，他接过了信。'
    chapter.summary = '苏禾出示书信。'
    chapter.summarySource = createChapterSourceBinding(chapter, chapter.summary, 'author', now)
    novel.eventLog = ['出示书信', '怀疑苏禾'].map((title, index) => ({ id: 'event-' + index, title, chapterIndex: 1,
      description: title, characters: ['林澈'], type: '主线' as const, status: 'developing' as const, timestamp: now }))
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], canonMutations: [] }
    const aggregate = { novel, workspace }
    for (const row of novel.chapters) {
      const context = buildReviewContextVersion(novel, row)
      const version = buildChapterReviewSourceVersion(row.content, context)
      const saved = review(row.id, version)
      saved.id = chapterReviewId(row.id, version)
      if (row === first) saved.status = 'approved'
      workspace.chapterReviews!.push(saved)
      row.contentReviewSignature = buildChapterReviewSignature(row.content, context)
      row.contentReviewCoverage = coverageFor(row.contentReviewSignature, row.content)
    }
    const body = buildAnalysisSourceVersionId(chapter.content)
    const [character] = buildChapterAnalysisCandidates(novel, chapter, body, {
      characters: [{ name: '林澈', gender: '男', identity: '城尉', evidence: '林澈是新任城尉，他接过了信。' }],
    })
    const workflow = (row: Chapter) => deriveChapterWorkflow({ chapter: row, content: row.content,
      contextVersion: buildReviewContextVersion(novel, row, [], workspace.creationDraft, workspace.canonMutations),
      latestReview: latestChapterReview(workspace.chapterReviews, row.id), findings: workspace.reviewFindings,
      candidates: workspace.candidates.filter(c => c.chapterId === row.id), hasPlan: false, storyTimeKnown: true, hasPendingRevision: false })
    return { aggregate, novel, workspace, first, chapter, later, character, body, workflow }
  }

  it('这一步自己把定稿章改回写作中的，不再改回定稿', () => {
    const { aggregate, novel, chapter, later } = setup()
    chapter.status = later.status = 'finalized'
    withStoryReviewInvalidation(aggregate, [], () => {
      retainFinalizedChapterStatuses(novel)
      later.status = 'writing'
      novel.characters[0].personality = '沉稳'
    })
    expect(chapter).toMatchObject({ status: 'finalized', contentReviewSignature: '' })
    expect(later).toMatchObject({ status: 'writing', contentReviewSignature: '' })
  })

  it('单独填写前章时间，完成章退回写作中，定稿章只清除审校', () => {
    const { aggregate, novel, first, chapter, later } = setup()
    invalidateChapterReviews(novel, [first.id])
    later.status = 'finalized'
    confirmDataChapterTime(aggregate, { chapterId: first.id, chapterIndex: 0, content: first.content,
      mode: 'absolute', startDay: 0, endDay: 2, source: 'author' }, captureDataClockBaseline(novel), now, () => 'time')
    expect(chapter).toMatchObject({ status: 'writing', contentReviewSignature: '' })
    expect(later).toMatchObject({ status: 'finalized', contentReviewSignature: '' })
  })

  it('补上性别后保留前章定稿和本章完成，后章照常过期，直接修改设定仍需重审', () => {
    const { aggregate, novel, workspace, first, chapter, later, character, workflow } = setup()
    const before = first.contentReviewSignature
    workspace.candidates.push(character)
    const result = withStoryReviewInvalidation(aggregate, [], () => acceptStoryChange(aggregate, character.id, now))
    expect(novel.characters[0].gender).toBe('male')
    expect(first.contentReviewSignature).not.toBe(before)
    expect(first.status).toBe('finalized')
    expect(workflow(first).reviewCurrent).toBe(true)
    expect(chapter.status).toBe('completed')
    expect(workflow(chapter).reviewCurrent).toBe(true)
    expect(workflow(later).reviewCurrent).toBe(false)
    expect(result.reviewChapterIds).toEqual([later.id])
    expect(workspace.impactReports![0].reviewChapterIds).toEqual([later.id])

    const person = novel.characters[0]
    withStoryReviewInvalidation(aggregate, [], () => applyEntityDefinitionEdit(novel, { action: 'update', kind: 'character',
      entityId: person.id, expectedEntity: JSON.stringify(person), updates: { personality: '谨慎' } }, now, () => 'author'))
    expect(workflow(first).reviewCurrent).toBe(false)
    expect(first.status).toBe('writing')
    expect(workflow(chapter).reviewCurrent).toBe(false)
  })

  it('逐条保存知情、人物、事件和情节线后仍能完成并定稿', () => {
    const { aggregate, novel, workspace, chapter, character, body, workflow } = setup()
    const knowledge = Array.from({ length: 10 }, (_, i) => knowledgeCandidate(novel, 1, { fact: '书信线索' + i }))
    const changes = [...knowledge, character, ...buildChapterAnalysisCandidates(novel, chapter, body, {
      events: [{ title: '接过书信', evidence: '他接过了信。' }],
      globalPlans: [{ id: 'event-0', status: 'resolved', evidence: '他接过了信。' }],
    })]
    const review = latestChapterReview(workspace.chapterReviews, chapter.id)!
    const finding = { id: 'note', chapterId: chapter.id, sourceVersionId: body, carriedReviewVersion: review.sourceVersionId,
      type: 'style' as const, severity: 'suggestion' as const, title: '称呼', explanation: '核对称呼', evidence: [],
      blocksFinalization: false, status: 'intentional' as const, authorNote: '刻意保留' }
    const stale = { ...finding, id: 'old', status: 'stale' as const }
    workspace.reviewFindings = [finding, stale]
    review.findings = [finding, stale]
    workspace.candidates.push(...changes)
    for (const change of changes) {
      withStoryReviewInvalidation(aggregate, [], () => acceptStoryChange(aggregate, change.id, now))
      const version = storyDecisionSourceVersion(aggregate, chapter.id, [])
      const saved = latestChapterReview(workspace.chapterReviews, chapter.id)!
      expect(saved).toMatchObject({ sourceVersionId: version, id: chapterReviewId(chapter.id, version) })
      expect(saved.candidateChanges.find(row => row.id === change.id)?.status).toBe('accepted')
      expect(saved.findings).toEqual([{ ...finding, carriedReviewVersion: version }, stale])
      expect(workspace.reviewFindings).toEqual(saved.findings)
      expect(workflow(chapter)).toMatchObject({ reviewCurrent: true, primary: 'finalize' })
    }
    const result = withStoryReviewInvalidation(aggregate, [], () => commitChapterCompletion(aggregate, {
      chapterId: chapter.id, content: chapter.content, reviewVersion: storyDecisionSourceVersion(aggregate, chapter.id, []),
      analysisComplete: true, analysisBaseline: captureChapterAnalysisBaseline(novel, chapter, workspace.canonMutations),
    }, now, () => 'completion'))
    expect(result.value.pending).toBe(0)
    expect(chapter.status).toBe('finalized')
    expect(workflow(chapter).reviewCurrent).toBe(true)
  })

  it.each(['过期', '未完成', '正文改变'])('采纳不能恢复审校（%s）', reason => {
    const { aggregate, novel, workspace, chapter, character, workflow } = setup()
    if (reason === '过期') novel.characters[0].personality = '沉稳'
    if (reason === '未完成') delete latestChapterReview(workspace.chapterReviews, chapter.id)!.completedAt
    workspace.candidates.push(character)
    withStoryReviewInvalidation(aggregate, [], () => {
      acceptStoryChange(aggregate, character.id, now)
      if (reason === '正文改变') chapter.content += '雨停了。'
    })
    expect(workflow(chapter).reviewCurrent).toBe(false)
    expect(chapter.contentReviewCoverage).toBeUndefined()
  })

  it('确认因果候选后保留本章审校和采纳决定', () => {
    const { aggregate, novel, workspace, chapter, body, workflow } = setup()
    const [candidate] = buildChapterAnalysisCandidates(novel, chapter, body, {
      eventCausalityChanges: [{ fromEventId: 'event-0', toEventId: 'event-1', relation: 'causes',
        explanation: '信中内容引起怀疑', evidence: '林澈开始怀疑苏禾。' }],
    })
    workspace.candidates.push(candidate)
    withStoryReviewInvalidation(aggregate, [], () => commitEventCausality(aggregate, {
      draft: eventCausalityDraftFromCandidate(candidate), openBaseline: captureEventCausalityBaseline(novel, workspace.canonMutations),
      candidateId: candidate.id, expectedCandidate: JSON.stringify(candidate),
    }, now, () => 'edge'))
    expect(workflow(chapter).reviewCurrent).toBe(true)
    expect(latestChapterReview(workspace.chapterReviews, chapter.id)!.candidateChanges[0].status).toBe('accepted')
    expect(workspace.impactReports![0].reviewChapterIds).not.toContain(chapter.id)
  })
})
