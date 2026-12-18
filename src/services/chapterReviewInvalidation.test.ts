import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { characterStateFixture, stateTestTime as now } from '@/test/characterStateFixture'
import { createEmptyCreationDraft, type ChapterReview, type ReconstructionWorkspaceSnapshot } from '@/types/reconstruction'
import { buildChapterReviewSignature, buildChapterReviewSourceVersion, buildReviewContextVersion } from './reconstructionReviewVersion'
import { withStoryReviewInvalidation, withStoryReviewInvalidationAsync, invalidateChapterReviews, noteAuthorInput, prepareStoryReviewIdentities, resetReviewIdentityCache, reviewIdentityCacheStats, reviewIdentityWarmup, deferWarmupDuringChapterSave } from './chapterReviewInvalidation'
import { captureReplacementBodies, registerChapterReviewInvalidation, retainChapterStatus, retainCompletedCandidateSource } from './chapterReviewInvalidationRequests'
import { projectChapterReview } from './chapterReviewProjection'
import { createCreationDraftFromNovel } from './reconstructionCreation'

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

  it('does not project or start warming chapters already invalidated by full-book replacement', async () => {
    const { novel } = characterStateFixture()
    const template = novel.chapters[0]
    while (novel.chapters.length < 1_650) novel.chapters.push({ ...template, id: 'replace-' + novel.chapters.length, chapterIndex: novel.chapters.length })
    novel.chapters.forEach((chapter, index) => {
      chapter.content = `原正文${index}`
      chapter.status = 'finalized'
      chapter.contentReviewSignature = 'old-' + index
    })
    const workspace: ReconstructionWorkspaceSnapshot = { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }
    vi.mocked(projectChapterReview).mockClear()

    const result = await withStoryReviewInvalidationAsync({ novel, workspace }, [], () => {
      captureReplacementBodies(novel)
      for (const chapter of novel.chapters) {
        chapter.content += '替换后'
        chapter.contentReviewSignature = ''
        chapter.contentReviewCoverage = undefined
        retainChapterStatus(novel, chapter)
      }
      return novel.chapters.map(chapter => chapter.id)
    })
    await reviewIdentityWarmup()
    expect(vi.mocked(projectChapterReview)).not.toHaveBeenCalled()
    expect(reviewIdentityCacheStats().rebuiltFromKey).toBe(0)
    expect(result.reviewChapterIds).toEqual(novel.chapters.map(chapter => chapter.id))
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

    expect(vi.mocked(projectChapterReview)).toHaveBeenCalledTimes((novel.chapters.length - 1) * 2)
    expect(partial.reviewChapterIds).toEqual(full.reviewChapterIds)
    expect(novel.chapters).toEqual(reference.novel.chapters)
    vi.mocked(projectChapterReview).mockClear()
    withStoryReviewInvalidation({ novel, workspace }, [], () => { novel.outline += '新的设定' })
    expect(vi.mocked(projectChapterReview)).toHaveBeenCalledTimes(novel.chapters.length * 2)
  })
})
