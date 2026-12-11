import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { characterStateFixture, stateTestTime as now } from '@/test/characterStateFixture'
import type { ChapterReview, ReconstructionWorkspaceSnapshot } from '@/types/reconstruction'
import { buildChapterReviewSignature, buildChapterReviewSourceVersion, buildReviewContextVersion } from './reconstructionReviewVersion'
import { withStoryReviewInvalidation, withStoryReviewInvalidationAsync, invalidateChapterReviews, prepareStoryReviewIdentities, resetReviewIdentityCache, reviewIdentityWarmup } from './chapterReviewInvalidation'
import { registerChapterReviewInvalidation, retainCompletedCandidateSource } from './chapterReviewInvalidationRequests'
import { projectChapterReview } from './chapterReviewProjection'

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
})
