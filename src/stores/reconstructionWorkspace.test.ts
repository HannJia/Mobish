import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useReconstructionWorkspaceStore } from './reconstructionWorkspace'
import { createEmptyCreationDraft, type CandidateChange, type ChapterOutlineCandidate, type ChapterReview } from '@/types/reconstruction'
import { createAiRun } from '@/services/reconstructionAiRun'
import { saveReconstructionRun } from '@/services/db/reconstructionRuns'
import { loadReconstructionWorkspace, saveReconstructionWorkspace, type ReconstructionWorkspaceSnapshot } from '@/services/db/reconstruction'
import { useNovelStore } from './novel'
import { characterStateFixture } from '@/test/characterStateFixture'
import type { StoryAggregate } from '@/services/storyAggregate'
import { buildChapterReviewInput, buildChapterReviewSubmission } from '@/services/chapterReviewInput'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import { projectDataPanelReferences, recordDataPanelReference } from '@/services/dataPanelReference'
import * as review from '@/services/chapterReviewInvalidation'
import * as ai from '@/services/ai'
import type { ModelConfig } from './config'

vi.mock('@/services/db/reconstructionRuns', () => ({ saveReconstructionRun: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/services/db/reconstruction', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/db/reconstruction')>(),
  loadReconstructionWorkspace: vi.fn(),
  saveReconstructionWorkspace: vi.fn(),
}))
vi.mock('@/services/storyAggregate', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/storyAggregate')>(),
  readStoryAggregate: vi.fn(async (id: string) => ({ workspace: await loadReconstructionWorkspace(id) })),
  saveStoryAggregate: vi.fn(async (aggregate: StoryAggregate) => {
    await saveReconstructionWorkspace(aggregate.novel.id, aggregate.workspace)
  }),
}))

describe('flushing reconstruction workspaces', () => {
  const disk = new Map<string, ReconstructionWorkspaceSnapshot>()
  const now = '2026-10-26T00:00:00.000Z'
  const draft = () => createEmptyCreationDraft({ id: 'creation:book', now })
  const empty = () => ({ canonMutations: [], reviewFindings: [], candidates: [] })
  const load = vi.mocked(loadReconstructionWorkspace)
  const save = vi.mocked(saveReconstructionWorkspace)

  beforeEach(() => {
    setActivePinia(createPinia())
    disk.clear()
    load.mockReset().mockImplementation(async id => structuredClone(disk.get(id) || empty()))
    save.mockReset().mockImplementation(async (id, snapshot) => { disk.set(id, structuredClone(snapshot)) })
  })

  it('打开后连续输入不读取预热快照；切换作品后只为当前作品准备一次', async () => {
    const store = useReconstructionWorkspaceStore()
    const { novel } = characterStateFixture()
    const prepare = vi.spyOn(review, 'prepareStoryReviewIdentities').mockImplementation(() => {})
    const lookup = vi.spyOn(useNovelStore(), 'getNovel').mockReturnValue(novel)
    vi.useFakeTimers()
    review.resetReviewIdentityCache()
    try {
      store.prepareStoryReviewAfterOpen('previous')
      await vi.advanceTimersByTimeAsync(1200)
      review.noteAuthorInput()
      await vi.advanceTimersByTimeAsync(400)
      expect(load).not.toHaveBeenCalled()
      store.prepareStoryReviewAfterOpen(novel.id)
      await vi.advanceTimersByTimeAsync(1400)
      review.noteAuthorInput()
      store.prepareStoryReviewAfterOpen(novel.id)
      await vi.advanceTimersByTimeAsync(600)
      expect(load).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(201)
      expect(load.mock.calls).toEqual([[novel.id]])
      expect(prepare).toHaveBeenCalledTimes(1)
      expect(prepare.mock.calls[0][0].novel).toBe(novel)
    } finally {
      vi.useRealTimers()
      review.resetReviewIdentityCache()
      lookup.mockRestore()
      prepare.mockRestore()
    }
  })

  it('saves chapter outlines and publishes persisted outline candidates', async () => {
    const store = useReconstructionWorkspaceStore()
    const { novel } = characterStateFixture()
    novel.chapterPlans = []
    vi.spyOn(useNovelStore(), 'transactNovel').mockImplementation(async (_id, operation) => {
      const { value, persist } = await operation(novel)
      await persist?.()
      return value
    })
    const outline = { plot: '寻找旧钥匙', keyEvents: ['发现线索'], endingState: '获得钥匙',
      castCharacterIds: [], mustHappen: [], withheldReveals: [{ content: '钥匙的用途', untilChapterNumber: 3 }] }
    const input = { chapterNumber: 1, title: '旧钥匙', outline, baseVersion: '' }
    await store.saveChapterOutline(novel.id, input)
    expect(novel.chapterPlans).toContainEqual(expect.objectContaining({ outline }))

    const candidates: ChapterOutlineCandidate[] = [{ id: 'outline-candidate', chapterNumber: 2, title: '新的线索', outline,
      baseVersion: '', source: 'ai', status: 'pending', createdAt: now }]
    await store.saveChapterOutlineCandidates(novel.id, candidates)
    expect(store.getChapterOutlineCandidates(novel.id)).toEqual(candidates)
    expect(disk.get(novel.id)?.chapterOutlineCandidates).toEqual(candidates)
  })

  function mockOutlineNovel() {
    const { novel } = characterStateFixture()
    novel.chapterPlans = []
    vi.spyOn(useNovelStore(), 'getNovel').mockReturnValue(novel)
    vi.spyOn(useNovelStore(), 'transactNovel').mockImplementation(async (_id, operation) => {
      const { value, persist } = await operation(novel)
      await persist?.()
      return value
    })
    return novel
  }

  it('只有数据可沿用时保存一次，保留本章审校和完成状态以及后章定稿', async () => {
    const store = useReconstructionWorkspaceStore()
    const novel = mockOutlineNovel()
    const [chapter, next] = novel.chapters
    chapter.content = '鲛脂单价十二。'
    novel.dataPanels = [{ id: 'resin', category: '资源', name: '鲛脂', relatedKeywords: [], createdAt: now, updatedAt: now,
      fields: [{ id: 'price', name: '单价', value: '12', unit: '', note: '', type: 'number' }] }]
    recordDataPanelReference(novel.dataPanels[0], undefined, { kind: 'chapter', novelId: novel.id,
      chapterId: chapter.id, chapterIndex: 0, sourceVersionId: buildAnalysisSourceVersionId(chapter.content),
      referenceVersion: 'resin', quote: chapter.content }, now, 'revision')
    chapter.content += '天亮了。'
    next.content = '他又去买鲛脂。'
    const input = buildChapterReviewInput(novel, chapter)
    await store.commitChapterReview(novel.id, buildChapterReviewSubmission(input, '总体判断：可通过\n必改数量：0', {
      signature: input.signature, status: 'complete', globalStatus: 'not-needed', completedChunks: 1, totalChunks: 1,
      coveredCharacters: chapter.content.length, totalCharacters: chapter.content.length,
    }, [], [], now))
    chapter.status = 'completed'
    next.status = 'finalized'
    save.mockClear()
    expect(await store.carryConfirmedStoryChanges(novel.id, chapter.id)).toBe(0)
    expect(save).toHaveBeenCalledTimes(1)
    expect(projectDataPanelReferences(novel, 1).items[0].fields[0].value).toBe('12')
    expect(next.status).toBe('finalized')
    expect(chapter.status).toBe('completed')
    const current = buildChapterReviewInput(novel, chapter)
    expect(chapter.contentReviewSignature).toBe(current.signature)
    expect(store.getLatestChapterReview(novel.id, chapter.id)!.sourceVersionId).toBe(current.sourceVersionId)
    expect(await store.carryConfirmedStoryChanges(novel.id, chapter.id)).toBe(0)
    expect(save).toHaveBeenCalledTimes(1)
  })

  const outlineModel = { maxTokens: 4096 } as ModelConfig
  const outlineResponse = (title: string) => ({
    content: JSON.stringify({ title, summary: '林岚从柜子里找到旧钥匙。', beats: ['发现钥匙'],
      endingState: '柜门还没关。', viewpoint: '', cast: [] }), finishReason: 'stop',
  })

  it('saves each chapter outline candidate before notifying the caller', async () => {
    const store = useReconstructionWorkspaceStore()
    const novel = mockOutlineNovel()
    const request = vi.spyOn(ai, 'callAI')
      .mockResolvedValueOnce(outlineResponse('旧钥匙'))
      .mockResolvedValueOnce(outlineResponse('新钥匙'))
    const onSaved = vi.fn().mockImplementationOnce((candidate: ChapterOutlineCandidate) => {
      expect(store.getChapterOutlineCandidates(novel.id)).toEqual([candidate])
      expect(disk.get(novel.id)?.chapterOutlineCandidates).toEqual([candidate])
    })
    try {
      const saved = await store.generateChapterOutlineCandidates(novel.id, [1, 2], outlineModel, undefined, onSaved)
      expect(saved.map(candidate => candidate.chapterNumber)).toEqual([1, 2])
      expect(onSaved.mock.calls).toEqual([[saved[0]], [saved[1]]])
      expect(saved[0]).toMatchObject({ title: '旧钥匙', source: 'ai', status: 'pending', baseVersion: '' })
      expect(store.getChapterOutlineCandidates(novel.id)).toEqual(saved)
      expect(disk.get(novel.id)?.chapterOutlineCandidates).toEqual(saved)
      expect(novel.chapterPlans).toEqual([])
    } finally { request.mockRestore() }
  })

  it('keeps the first candidate when the second request is aborted', async () => {
    const store = useReconstructionWorkspaceStore()
    const novel = mockOutlineNovel()
    const controller = new AbortController()
    const onSaved = vi.fn()
    let release!: () => void
    const request = vi.spyOn(ai, 'callAI')
      .mockResolvedValueOnce(outlineResponse('旧钥匙'))
      .mockImplementationOnce(async () => {
        await new Promise<void>(resolve => { release = resolve })
        return outlineResponse('新钥匙')
      })
    try {
      const pending = store.generateChapterOutlineCandidates(novel.id, [1, 2], outlineModel, controller.signal, onSaved)
      const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      await vi.waitFor(() => expect(release).toBeTypeOf('function'))
      controller.abort()
      release()
      await rejected
      const saved = store.getChapterOutlineCandidates(novel.id)
      expect(saved.map(candidate => candidate.chapterNumber)).toEqual([1])
      expect(disk.get(novel.id)?.chapterOutlineCandidates).toEqual(saved)
      expect(onSaved.mock.calls).toEqual([[saved[0]]])
      expect(save).toHaveBeenCalledOnce()
    } finally { request.mockRestore() }
  })

  it('propagates a model error after saving the earlier candidate', async () => {
    const store = useReconstructionWorkspaceStore()
    const novel = mockOutlineNovel()
    const error = new Error('模型挂了')
    const request = vi.spyOn(ai, 'callAI')
      .mockResolvedValueOnce(outlineResponse('旧钥匙'))
      .mockRejectedValueOnce(error)
    try {
      await expect(store.generateChapterOutlineCandidates(novel.id, [1, 2], outlineModel)).rejects.toBe(error)
      const saved = store.getChapterOutlineCandidates(novel.id)
      expect(saved.map(candidate => candidate.chapterNumber)).toEqual([1])
      expect(disk.get(novel.id)?.chapterOutlineCandidates).toEqual(saved)
    } finally { request.mockRestore() }
  })

  it('uses a pending outline for an adjacent chapter as context', async () => {
    const store = useReconstructionWorkspaceStore()
    const novel = mockOutlineNovel()
    const existing: ChapterOutlineCandidate = {
      id: 'existing-outline', chapterNumber: 1, title: '旧钥匙',
      outline: { plot: '寻找旧钥匙', keyEvents: ['发现线索'], endingState: '获得钥匙',
        castCharacterIds: [], mustHappen: [], withheldReveals: [] },
      baseVersion: '', source: 'ai', status: 'pending', createdAt: now,
    }
    disk.set(novel.id, { ...empty(), chapterOutlineCandidates: [existing] })
    await store.hydrateFromPersistence(novel.id)
    const request = vi.spyOn(ai, 'callAI').mockResolvedValueOnce(outlineResponse('新钥匙'))
    try {
      await store.generateChapterOutlineCandidates(novel.id, [2], outlineModel)
      const prompt = String(request.mock.calls[0][0].messages[1].content)
      expect(prompt).toContain('【上一章章末落点】\n获得钥匙')
    } finally { request.mockRestore() }
  })

  it('skips all reads and writes for unchanged hydrated books, then saves an in-place edit to one book', async () => {
    const store = useReconstructionWorkspaceStore()
    disk.set('book', { ...empty(), creationDraft: draft() })
    await Promise.all(['book', 'other'].map(id => store.hydrateFromPersistence(id)))
    load.mockClear()

    await store.flushPendingSaves(['book', 'other', 'unopened'])
    expect(load).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()

    store.getCreationDraft('book')!.contract.title = '关窗前编辑'
    await store.flushPendingSaves(['book', 'other'])
    expect(load.mock.calls).toEqual([['book']])
    expect(save).toHaveBeenCalledOnce()
    expect(disk.get('book')?.creationDraft?.contract.title).toBe('关窗前编辑')

    await store.flushPendingSaves(['book', 'other'])
    expect(load).toHaveBeenCalledOnce()
    expect(save).toHaveBeenCalledOnce()
  })

  it('writes a workspace first edited before hydration while retaining unowned rows', async () => {
    const store = useReconstructionWorkspaceStore()
    const run = createAiRun({ id: 'run', mode: 'assist', taskType: 'review', now })
    disk.set('book', { ...empty(), aiRuns: [run] })
    store.setCreationDraft('book', draft())
    await store.flushPendingSaves(['book'])
    expect(save).toHaveBeenCalledOnce()
    expect(disk.get('book')?.aiRuns).toEqual([run])
    expect(disk.get('book')?.creationDraft).toEqual(draft())
  })

  it('uses the committed adoption as the baseline and saves concurrent live edits', async () => {
    const store = useReconstructionWorkspaceStore()
    const persisted = { ...empty(), novelId: 'book', chapterReviews: [], aiRuns: [], creationDraft: draft() }
    disk.set('book', persisted)
    store.adoptProjectWorkspaces([persisted])
    await store.flushPendingSaves(['book'])
    expect(load).not.toHaveBeenCalled()

    const live = structuredClone(persisted)
    live.creationDraft.contract.title = '恢复时的编辑'
    store.publishCreatedWorkspace('book', live, persisted)
    await store.flushPendingSaves(['book'])
    expect(load).toHaveBeenCalledOnce()
    expect(disk.get('book')?.creationDraft?.contract.title).toBe('恢复时的编辑')

    store.clearNovel('book')
    store.setCreationDraft('book', draft())
    await store.flushPendingSaves(['book'])
    expect(load).toHaveBeenCalledTimes(2)
    expect(disk.get('book')?.creationDraft).toEqual(draft())
  })

  it('keeps edits made during a write and retries a failed flush', async () => {
    const store = useReconstructionWorkspaceStore()
    disk.set('book', { ...empty(), creationDraft: draft() })
    await store.hydrateFromPersistence('book')
    const live = store.getCreationDraft('book')!
    live.contract.title = '第一次编辑'
    save.mockRejectedValueOnce(new Error('写盘失败'))
    await expect(store.flushPendingSaves(['book'])).rejects.toThrow('写盘失败')

    save.mockImplementationOnce(async (id, snapshot) => {
      live.contract.title = '写入期间的编辑'
      disk.set(id, structuredClone(snapshot))
    })
    await store.flushPendingSaves(['book'])
    expect(save).toHaveBeenCalledTimes(3)
    expect(disk.get('book')?.creationDraft?.contract.title).toBe('写入期间的编辑')
  })
})

describe('reconstruction workspace candidate store', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('deduplicates candidates and filters pending candidates by chapter', () => {
    const store = useReconstructionWorkspaceStore()
    const candidate: CandidateChange = {
      id: 'candidate-1',
      novelId: 'novel-1',
      chapterId: 'chapter-1',
      type: 'fact',
      proposedValue: '新增事实',
      evidence: [],
      status: 'proposed',
      createdAt: '2026-10-26T00:00:00.000Z',
      updatedAt: '2026-10-26T00:00:00.000Z',
    }

    expect(store.addCandidateChanges('novel-1', [candidate, candidate])).toBe(1)
    expect(store.addCandidateChanges('novel-1', [candidate])).toBe(0)
    expect(store.getPendingCandidates('novel-1', 'chapter-1')).toHaveLength(1)
    expect(store.pendingCount).toBe(1)
  })

  it('invalidates pending candidates from an older chapter source version', () => {
    const store = useReconstructionWorkspaceStore()
    const candidate = (id: string, sourceVersionId: string): CandidateChange => ({
      id,
      novelId: 'novel-1',
      chapterId: 'chapter-1',
      type: 'fact',
      sourceVersionId,
      proposedValue: '{}',
      evidence: [],
      status: 'proposed',
      createdAt: '2026-10-26T00:00:00.000Z',
      updatedAt: '2026-10-26T00:00:00.000Z',
    })

    store.addCandidateChanges('novel-1', [candidate('candidate-v1', 'content:v1')])
    store.markChapterCandidatesStale('novel-1', 'chapter-1', 'content:v2')
    expect(store.getCandidates('novel-1')[0].status).toBe('stale')
    expect(store.getPendingCandidates('novel-1', 'chapter-1', 'content:v2')).toEqual([])

    store.addCandidateChanges('novel-1', [candidate('candidate-v2', 'content:v2')])
    expect(store.getPendingCandidates('novel-1', 'chapter-1', 'content:v2').map(item => item.id)).toEqual(['candidate-v2'])
  })

  it('marks older candidates stale when a new analysis is added', () => {
    const store = useReconstructionWorkspaceStore()
    const base: CandidateChange = {
      id: 'candidate-v1', novelId: 'novel-1', chapterId: 'chapter-1', type: 'fact',
      sourceVersionId: 'content:v1', proposedValue: '{}', evidence: [], status: 'proposed',
      createdAt: '2026-10-26T00:00:00.000Z', updatedAt: '2026-10-26T00:00:00.000Z',
    }
    const next = { ...base, id: 'candidate-v2', sourceVersionId: 'content:v2' }
    store.addCandidateChanges('novel-1', [base])
    store.addCandidateChanges('novel-1', [next])
    expect(store.getCandidates('novel-1').find(item => item.id === 'candidate-v1')?.status).toBe('stale')
    expect(store.getPendingCandidates('novel-1', 'chapter-1', 'content:v2')).toEqual([next])
  })

  it('records each Canon mutation once per candidate', () => {
    const store = useReconstructionWorkspaceStore()
    const mutation = {
      id: 'canon-mutation-1', candidateId: 'candidate-1', novelId: 'novel-1',
      chapterId: 'chapter-1', type: 'fact' as const, summary: '新增角色',
      appliedAt: '2026-10-26T00:00:00.000Z',
    }

    expect(store.recordCanonMutation('novel-1', mutation)).toBe(true)
    expect(store.recordCanonMutation('novel-1', mutation)).toBe(false)
    expect(store.hasCanonMutation('novel-1', 'candidate-1')).toBe(true)
    expect(store.getCanonMutations('novel-1')).toHaveLength(1)
  })

  it('keeps a creation draft separate from candidate history', () => {
    const store = useReconstructionWorkspaceStore()
    const draft = { id: 'creation:novel-1', entry: 'idea', mode: 'author', stage: 'contract', contract: {} as any, skeletons: [], volumes: [], chapterPlans: [], scenePlans: [], approval: {}, updatedAt: '2026-10-26T00:00:00.000Z' } as any
    store.setCreationDraft('novel-1', draft)
    expect(store.getCreationDraft('novel-1')).toMatchObject({ id: draft.id, stage: 'contract' })
    expect(store.updateCreationDraft('novel-1', { stage: 'skeleton' })?.stage).toBe('skeleton')
    expect(store.getCreationDraft('novel-1')?.stage).toBe('skeleton')
  })

  it('replaces only the same chapter review source version and keeps history', () => {
    const store = useReconstructionWorkspaceStore()
    const review = (id: string, sourceVersionId: string, startedAt: string, status: ChapterReview['status']): ChapterReview => ({
      id,
      chapterId: 'chapter-1',
      sourceVersionId,
      startedAt,
      completedAt: startedAt,
      deterministicChecksPassed: true,
      semanticChecksPassed: status === 'ready_to_finalize',
      findings: [],
      candidateChanges: [],
      status,
    })

    store.replaceChapterReview('novel-1', review('review-v1-old', 'content:v1', '2026-10-26T00:00:00.000Z', 'needs_revision'))
    store.replaceChapterReview('novel-1', review('review-v1-new', 'content:v1', '2026-10-26T00:01:00.000Z', 'ready_to_finalize'))
    store.replaceChapterReview('novel-1', review('review-v2', 'content:v2', '2026-10-26T00:02:00.000Z', 'ready_to_finalize'))

    expect(store.getChapterReviews('novel-1', 'chapter-1')).toHaveLength(2)
    expect(store.getLatestChapterReview('novel-1', 'chapter-1')?.id).toBe('review-v2')
    expect(store.getChapterReviews('novel-1', 'chapter-1').map(item => item.sourceVersionId).sort()).toEqual(['content:v1', 'content:v2'])
  })

  it('clears chapter reviews with the rest of a novel workspace', () => {
    const store = useReconstructionWorkspaceStore()
    store.replaceChapterReview('novel-1', {
      id: 'review-1', chapterId: 'chapter-1', sourceVersionId: 'content:v1',
      startedAt: '2026-10-26T00:00:00.000Z', deterministicChecksPassed: true,
      findings: [], candidateChanges: [], status: 'ready_to_finalize',
    })
    store.clearNovel('novel-1')
    expect(store.getChapterReviews('novel-1')).toEqual([])
  })

  it('upserts and removes persisted AI runs by novel', () => {
    const store = useReconstructionWorkspaceStore()
    const run = {
      id: 'run-1', mode: 'autonomous' as const, taskType: 'draft' as const, targetId: 'chapter-1',
      chapterStart: 0, chapterEnd: 2, tokenBudget: 1000, usedTokens: 10, status: 'queued' as const,
      createdAt: '2026-10-26T00:00:00.000Z', updatedAt: '2026-10-26T00:00:00.000Z',
    }
    store.replaceAiRun('novel-1', run)
    store.replaceAiRun('novel-1', { ...run, status: 'paused', usedTokens: 50, updatedAt: '2026-10-26T00:01:00.000Z' })
    expect(store.getAiRuns('novel-1')).toHaveLength(1)
    expect(store.getAiRun('novel-1', 'run-1')?.status).toBe('paused')
    expect(store.removeAiRun('novel-1', 'run-1')).toBe(true)
    expect(store.removeAiRun('novel-1', 'run-1')).toBe(false)
    expect(store.getAiRuns('novel-1')).toEqual([])
  })

  it('publishes a run only after the exact captured ledger is durable', async () => {
    const store = useReconstructionWorkspaceStore()
    const run = createAiRun({ id: 'run', mode: 'autonomous', taskType: 'draft', chapterStart: 0, chapterEnd: 1,
      tokenBudget: 1000, now: '2026-10-28T09:00:00.000Z' })
    let release!: () => void
    vi.mocked(saveReconstructionRun).mockImplementationOnce(async () => new Promise<void>(resolve => { release = resolve }))
    const saving = store.saveAiRun('novel-1', run)
    run.tokenBudget = 9999
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect(store.getAiRuns('novel-1')).toEqual([])
    release(); await saving
    expect(store.getAiRun('novel-1', run.id)?.tokenBudget).toBe(1000)
    vi.mocked(saveReconstructionRun).mockRejectedValueOnce(new Error('账本写盘失败'))
    await expect(store.saveAiRun('novel-1', { ...run, status: 'running' })).rejects.toThrow('写盘失败')
    expect(store.getAiRun('novel-1', run.id)).toMatchObject({ status: 'queued', tokenBudget: 1000 })
  })

  it('saves explicit quota changes without overwriting a concurrent run update', async () => {
    const store = useReconstructionWorkspaceStore()
    const run = { ...createAiRun({ id: 'limits-run', mode: 'autonomous', taskType: 'draft', chapterStart: 0, chapterEnd: 1,
      tokenBudget: 1000, now: '2026-10-28T09:00:00.000Z' }), status: 'paused' as const }
    store.replaceAiRun('novel-1', run)
    vi.mocked(saveReconstructionRun).mockRejectedValueOnce(new Error('额度写盘失败'))
    await expect(store.saveAiRunLimits('novel-1', run, { tokenBudget: 3000, requestLimit: 10 })).rejects.toThrow('写盘失败')
    expect(store.getAiRun('novel-1', run.id)).toEqual(run)
    await store.saveAiRunLimits('novel-1', run, { tokenBudget: 3000, requestLimit: 10 })
    expect(store.getAiRun('novel-1', run.id)).toMatchObject({ status: 'paused', tokenBudget: 3000, requestLimit: 10 })
    await expect(store.saveAiRunLimits('novel-1', run, { tokenBudget: 9000, requestLimit: 20 })).rejects.toThrow('任务记录已经变化')
    expect(store.getAiRun('novel-1', run.id)?.tokenBudget).toBe(3000)
  })
})
