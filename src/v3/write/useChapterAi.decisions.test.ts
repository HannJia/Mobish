import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { computed, effectScope, ref, type Ref } from 'vue'
import { buildAnalysisSourceVersionId, buildChapterAnalysisCandidates, withAnalysisPayloadId } from '@/services/reconstructionCandidates'
import { applyCandidateChangeToCanon } from '@/services/reconstructionCanon'
import * as storyAggregate from '@/services/storyAggregate'
import type { ReviewFinding } from '@/types/reconstruction'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { useChapterAi } from './useChapterAi'
import { chapterReviewRuns } from './chapterReviewRuns'
import { chapterCompletionRuns, stopChapterCompletion } from './chapterCompletionRuns'
import * as metadata from '@/services/chapterMetadata'
import { SemanticSourceChangedError, syncSemanticIndexForNovel } from '@/services/semanticIndex'
import type { useChapterSession } from './useChapterSession'
import type { CandidateChange } from '@/types/reconstruction'
import type { ChapterRevision } from '@/types/novel'
import { useConfigStore, type ModelConfig } from '@/stores/config'
import { useOnboardingStore } from '@/stores/onboarding'
import { buildChapterReviewInput } from '@/services/chapterReviewInput'
import { requestCoveredContentReview } from '@/services/chapterReview'
import { normalizeChapterEndingCheck } from '@/services/chapterEnding'
import { requestChapterReviewWithCoverage } from '@/services/chapterReviewCoverage'
import { saveChapterReviewSnapshot } from '@/services/chapterReviewTransactions'
import { projectStoryTime, recordStoryTime } from '@/types/storyTime'
import { deriveChapterWorkflow } from '../selectors/chapterWorkflow'

const replacement = vi.hoisted(() => vi.fn())
const analyze = vi.hoisted(() => vi.fn())
const ending = vi.hoisted(() => ({ requestChapterEndingCheck: vi.fn(), generateEndingContinuation: vi.fn() }))
vi.mock('@/services/ai', async importOriginal => ({ ...await importOriginal<typeof import('@/services/ai')>(), callAI: analyze }))
vi.mock('@/composables/useChapterEndingCheck', () => ({ useChapterEndingCheck: () => ending }))
vi.mock('@/services/selectionAssistant', () => ({ requestSelectionReplacement: replacement }))
vi.mock('@/services/semanticIndex', async importOriginal => ({ ...await importOriginal<typeof import('@/services/semanticIndex')>(),
  syncSemanticIndexForNovel: vi.fn(),
}))
vi.mock('@/stores/styleLearning', () => ({ useStyleLearningStore: () => ({ personalStyleFor: () => '' }) }))
vi.mock('@/services/chapterReview', async importOriginal => ({ ...await importOriginal<typeof import('@/services/chapterReview')>(),
  requestCoveredContentReview: vi.fn(),
}))
vi.mock('@/services/context', async importOriginal => ({ ...await importOriginal<typeof import('@/services/context')>(),
  buildWritingContext: () => ({ outlineContext: '世界类型：港城', worldSettings: '世界类型：港城', previousSummary: '', lastParagraph: '', chapterGuidance: '', semanticEvidence: '' }),
  augmentWritingContextWithVectorMemory: async (_novel: unknown, _chapter: unknown, context: unknown) => context,
  buildChapterFactCard: () => '合成事实卡',
}))

describe('V3 author decision submission', () => {
  let pinia: ReturnType<typeof createPinia>
  const reply = { content: JSON.stringify({ events: [{ title: '收到信' }], characters: [], knowledgeChanges: [], relationshipChanges: [] }) }
  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    analyze.mockReset().mockResolvedValue(reply)
    vi.mocked(syncSemanticIndexForNovel).mockReset().mockResolvedValue(undefined as never)
    ending.requestChapterEndingCheck.mockReset().mockResolvedValue({ isComplete: true })
    ending.generateEndingContinuation.mockReset()
  })
  afterEach(() => { chapterCompletionRuns.clear(); chapterReviewRuns.clear(); disposePinia(pinia); vi.restoreAllMocks() })
  function setup() {
    const novels = useNovelStore()
    const novel = novels.addNovel({ genre: '', subGenre: '', tags: [], targetWordCountMin: 1, targetWordCountMax: 2,
      settings: novels.defaultSettings(), writingStyle: novels.defaultWritingStyle() })
    const chapter = novels.addChapter(novel.id, { content: '林澈没有拆信。' })!
    const reviewVersion = ref('review-version')
    const session = { novel: ref(novel), chapter: ref(chapter), content: ref(chapter.content), title: ref(chapter.title), saved: ref(true),
      contentVersion: ref('body-version'), contextVersion: ref('ctx'), reviewSourceVersion: reviewVersion, findings: ref([]), candidates: ref([]),
      workflow: ref({ reviewCurrent: true }), pendingRevision: ref(undefined), loading: ref(false),
      saveNow: vi.fn().mockResolvedValue(true), markChanged: vi.fn() } as unknown as ReturnType<typeof useChapterSession>
    const ai = useChapterAi({ session, editor: ref() })
    const workspace = useReconstructionWorkspaceStore()
    const accept = vi.spyOn(workspace, 'acceptStoryCandidate').mockResolvedValue({} as any)
    const candidate: CandidateChange = { id: 'candidate-1', novelId: novel.id, chapterId: chapter.id, type: 'knowledge',
      sourceVersionId: 'body-version', status: 'proposed', proposedValue: '{}', evidence: [],
      createdAt: '2026-11-08T00:00:00.000Z', updatedAt: '2026-11-08T00:00:00.000Z' }
    return { ai, session, workspace, accept, candidate, reviewVersion }
  }
  it('forwards the exact viewed record, source version, author note and identity decision', async () => {
    const { ai, accept, candidate } = setup()
    const memory = { action: 'new' as const, confirmed: true as const }
    await ai.acceptCandidate(candidate, '{"fact":"信件内容"}', '已核对引文', memory, 'review-version')
    expect(accept).toHaveBeenCalledWith(candidate.novelId, candidate.id, expect.any(String), '{"fact":"信件内容"}',
      { expectedRecord: candidate, expectedSourceVersionId: 'review-version', authorNote: '已核对引文', characterMemoryDecision: memory })
  })
  it('采纳后别的章审校作废时，说清楚是哪几章', async () => {
    const { ai, session, accept, candidate } = setup()
    const novels = useNovelStore(), novelId = session.novel.value!.id
    const later = novels.addChapter(novelId, { content: '林澈把信收好。' })!
    later.contentReviewSignature = 'reviewed'
    await ai.acceptCandidate(candidate)
    expect(ai.statusText.value).toBe('故事变化候选已采纳入典。')
    accept.mockImplementationOnce(async () => { novels.getNovel(novelId)!.chapters.find(row => row.id === later.id)!.contentReviewSignature = ''; return {} as any })
    await ai.acceptCandidate(candidate)
    expect(ai.statusText.value).toBe('故事变化候选已采纳入典。第 2 章用到了它，需要重新审校。')
  })
  it.each([false, true])('采纳后分别提示可以重审和需要重审的章（混合：%s）', async mixed => {
    const { ai, session, accept, candidate } = setup()
    const novels = useNovelStore(), novelId = session.novel.value!.id
    const contents = ['拆信。', '读信。', '回信。']
    if (mixed) contents.push('寄信。')
    for (const content of contents) {
      const row = novels.addChapter(novelId, { content, contentReviewSignature: 'reviewed' })!
      if (mixed && row.chapterIndex === 4) row.status = 'writing'
      else row.status = mixed && row.chapterIndex === 3 ? 'completed' : 'finalized'
    }
    accept.mockImplementationOnce(async () => {
      for (const row of novels.getNovel(novelId)!.chapters.slice(1)) {
        row.contentReviewSignature = ''
        if (row.status === 'completed') row.status = 'writing'
      }
      return { id: 'record', novelId, candidateId: candidate.id, chapterId: candidate.chapterId,
        type: candidate.type, summary: '信件内容', appliedAt: candidate.updatedAt }
    })
    await ai.acceptCandidate(candidate)
    expect(ai.statusText.value).toBe(mixed
      ? '故事变化候选已采纳入典。第 2、3 章用到了它，定稿不变，可以重审。第 5 章用到了它，需要重新审校。'
      : '故事变化候选已采纳入典。第 2、3、4 章用到了它，定稿不变，可以重审。')
  })
  it('rejects a changed source during saving and leaves the candidate untouched', async () => {
    const { ai, session, accept, candidate, reviewVersion } = setup()
    vi.mocked(session.saveNow).mockImplementationOnce(async () => { reviewVersion.value = 'changed-version'; return true })
    await expect(ai.acceptCandidate(candidate)).rejects.toThrow('正文或审校依据已经变化')
    expect(accept).not.toHaveBeenCalled()
    expect(candidate.status).toBe('proposed')
  })

  it('records a review with zero findings only after the commit succeeds', async () => {
    const { ai, session, workspace } = setup()
    vi.spyOn(useConfigStore(), 'getModelForTask').mockReturnValue({ id: 'review-model' } as ModelConfig)
    const source = buildChapterReviewInput(session.novel.value!, session.chapter.value!, { knowledge: [],
      creationDraft: undefined, canonMutations: [], storyMemories: [] })
    ;(session.contextVersion as Ref<string>).value = source.contextVersion
    const report = '总体判断：可通过\n必改数量：0'
    vi.mocked(requestCoveredContentReview).mockResolvedValue(report)
    const commit = vi.spyOn(workspace, 'commitChapterReview').mockRejectedValueOnce(new Error('写盘失败'))
      .mockImplementation(async (_id, submission) => ({ review: submission.review, changed: true }))
    const onboarding = useOnboardingStore()
    await expect(ai.reviewChapter()).rejects.toThrow('写盘失败')
    expect(onboarding.state.achieved).toEqual([])
    await expect(ai.reviewChapter()).resolves.toBe(report)
    expect(commit).toHaveBeenCalledTimes(2)
    expect(commit.mock.calls[1][1].review.findings).toEqual([])
    expect(onboarding.state.achieved).toEqual(['first_review_completed'])
  })
  function setupReview(content: string) {
    const { ai, session, workspace } = setup()
    const novel = session.novel.value!, chapter = session.chapter.value!
    const novels = useNovelStore()
    novels.updateChapter(novel.id, chapter.id, { content, summary: '林澈没有拆信。' })
    recordStoryTime(novel, { chapterId: chapter.id, chapterIndex: chapter.chapterIndex, content,
      mode: 'absolute', startDay: 0, endDay: 0, source: 'author' }, chapter.updatedAt, () => 'time')
    session.content.value = content
    const { contextVersion } = buildChapterReviewInput(novel, chapter)
    ;(session.contextVersion as Ref<string>).value = contextVersion
    const workflow = session.workflow.value!
    workflow.reviewCurrent = false
    vi.spyOn(useConfigStore(), 'getModelForTask').mockReturnValue({ id: 'review-model' } as ModelConfig)
    const save = vi.spyOn(novels, 'saveNovelNow').mockResolvedValue(undefined)
    const aggregate = { novel, workspace: workspace.snapshotForPersistence(novel.id) }
    const commit = vi.spyOn(workspace, 'commitChapterReview').mockImplementation(async (_, input) => {
      const result = saveChapterReviewSnapshot(aggregate, input, chapter.updatedAt)
      workspace.replaceChapterReview(novel.id, result.review)
      workspace.replaceChapterFindings(novel.id, chapter.id, result.review.findings)
      Object.assign(workflow, deriveChapterWorkflow({ chapter, content, contextVersion, latestReview: result.review,
        findings: result.review.findings, candidates: [], storyTimeKnown: true, hasPlan: false, hasPendingRevision: false }))
      return result
    })
    const inspect = vi.fn<Parameters<typeof requestChapterReviewWithCoverage>[1]>()
    vi.mocked(requestCoveredContentReview).mockImplementation(options => requestChapterReviewWithCoverage(options.source,
      inspect, options.onProgress, { binding: options.checkpointKey!, checkpoint: options.checkpoint, onCheckpoint: options.onCheckpoint! }))
    vi.spyOn(workspace, 'carryConfirmedStoryChanges').mockResolvedValue(0)
    vi.spyOn(workspace, 'prepareChapterAnalysis').mockResolvedValue({ novel, canonMutations: [] })
    const saveAnalysis = vi.spyOn(workspace, 'saveChapterAnalysis').mockResolvedValue({ changed: true, candidates: 1, dataChanges: 0 })
    const complete = vi.spyOn(workspace, 'completeChapter').mockResolvedValue({ pending: 0, changed: true })
    return { ai, session, chapter, aggregate, inspect, save, commit, saveAnalysis, complete }
  }

  const passed = '总体判断：可通过\n必改数量：0'

  it.each(['离开', '切章'])('审校中途%s，原章继续审校，重新打开能看到进度和报告', async action => {
    const { ai, session, chapter, inspect, commit } = setupReview('林澈没有拆信。')
    const novel = session.novel.value!
    const other = useNovelStore().addChapter(novel.id, { content: '另一章。' })!
    const before = JSON.stringify(other)
    const original = { ...session, novel: computed(() => novel), chapter: computed(() => chapter),
      content: ref(chapter.content), title: ref(chapter.title) }
    let reopened!: ReturnType<typeof useChapterAi>
    inspect.mockImplementationOnce(async () => {
      vi.mocked(requestCoveredContentReview).mock.lastCall![0].onChunk!('正在读信')
      if (action === '离开') Object.assign(session.novel, { value: undefined })
      Object.assign(session.chapter, { value: action === '离开' ? undefined : other })
      Object.assign(session.workflow, { value: undefined })
      session.content.value = other.content
      session.title.value = other.title
      ai.statusText.value = '其他提示'
      ai.error.value = '其他错误'
      expect(ai.reviewBusy.value).toBe(false)
      expect(ai.reviewReport.value).toBe('')
      expect(ai.reviewCoverage.value).toBeUndefined()
      reopened = useChapterAi({ session: original, editor: ref() })
      expect(reopened.reviewBusy.value).toBe(true)
      expect(reopened.reviewCoverage.value?.totalChunks).toBe(1)
      expect(reopened.reviewRun.value?.progress).toBe('审校进度 0/1')
      expect(reopened.reviewReport.value).toBe('正在读信')
      await expect(reopened.reviewChapter()).rejects.toThrow('本章正在审校，等这一次出结果。')
      return passed
    })
    const report = await ai.reviewChapter()
    expect(commit).toHaveBeenCalledWith(novel.id, expect.objectContaining({ chapterId: chapter.id }))
    expect(chapter.contentReview).toBe(report)
    expect(JSON.stringify(other)).toBe(before)
    expect(ai.statusText.value).toBe('其他提示')
    expect(ai.error.value).toBe('其他错误')
    expect(session.markChanged).not.toHaveBeenCalled()
    expect(ai.reviewReport.value).toBe('')
    expect(ai.reviewCoverage.value).toBeUndefined()
    expect(reopened.reviewBusy.value).toBe(false)
    expect(reopened.reviewRun.value?.status).toBe('done')
    expect(reopened.reviewReport.value).toBe(report)
  })

  it.each(['改正文', '删章节', '改依据'])('离开后%s，记录失败原因且不向已离开的页面抛错', async change => {
    const { ai, session, aggregate, chapter, inspect, commit, save } = setupReview('林澈没有拆信。')
    inspect.mockImplementationOnce(async () => {
      Object.assign(session.chapter, { value: undefined })
      Object.assign(session.novel, { value: undefined })
      if (change === '改正文') chapter.content += '信落在地上。'
      if (change === '删章节') aggregate.novel.chapters.splice(0)
      if (change === '改依据') aggregate.novel.outline = '新的全书大纲'
      return passed
    })
    const pending = ai.reviewChapter()
    const run = ai.reviewRun.value!
    await expect(pending).resolves.toBeUndefined()
    expect(run).toMatchObject({ status: 'failed', error: '正文或写作依据已经变化，请重新开始本次 AI 操作。' })
    expect(commit).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    expect(ai.error.value).toBe('')
  })

  it.each(['title', 'content'] as const)('审校时编辑器的 %s 有未保存的改动', async field => {
    const { ai, session, inspect, commit } = setupReview('林澈没有拆信。')
    inspect.mockImplementationOnce(async () => {
      session[field].value += '改'
      return passed
    })
    await expect(ai.reviewChapter()).rejects.toThrow('正文或写作依据已经变化')
    expect(commit).not.toHaveBeenCalled()
  })

  it('刚改的字还没保存就点重审，先保存再取依据，不会被自己拦下', async () => {
    const { ai, session, chapter, inspect, commit } = setupReview('林澈没有拆信。')
    const novel = session.novel.value!
    session.content.value = '林澈没有拆信。他把信收好。'
    vi.mocked(session.saveNow).mockImplementationOnce(async () => {
      useNovelStore().updateChapter(novel.id, chapter.id, { content: session.content.value })
      return true
    })
    inspect.mockResolvedValueOnce(passed)
    await ai.reviewChapter()
    expect(projectStoryTime(novel, chapter).known).toBe(false)
    expect(inspect).toHaveBeenCalledOnce()
    expect(commit).toHaveBeenCalledOnce()
    expect(ai.reviewRun.value?.status).toBe('done')
  })

  it('保存未成功时不请求审校', async () => {
    const { ai, session, inspect } = setupReview('林澈没有拆信。')
    vi.mocked(session.saveNow).mockResolvedValueOnce(false)
    await expect(ai.reviewChapter()).rejects.toThrow('正文尚未保存。')
    expect(inspect).not.toHaveBeenCalled()
  })

  it.each([true, false])('完成本章途中切章，审校成功为 %s 时按原章结果继续或报告失败', async success => {
    const { ai, session, inspect, commit, complete } = setupReview('林澈没有拆信。')
    const other = useNovelStore().addChapter(session.novel.value!.id, { content: '另一章。' })!
    const before = JSON.stringify(other)
    inspect.mockImplementationOnce(async () => {
      Object.assign(session.chapter, { value: other })
      Object.assign(session.workflow, { value: undefined })
      ai.error.value = '另一章的提示'
      if (!success) throw new Error('审校断网')
      return passed
    })
    if (success) await ai.completeChapter()
    else await expect(ai.completeChapter()).rejects.toThrow('审校断网')
    expect(commit).toHaveBeenCalledTimes(success ? 1 : 0)
    expect(analyze).toHaveBeenCalledTimes(success ? 1 : 0)
    expect(complete).toHaveBeenCalledTimes(success ? 1 : 0)
    expect(ai.error.value).toBe('另一章的提示')
    expect(JSON.stringify(other)).toBe(before)
  })

  it('按顺序记录每步开始时间，进入保存后不能停止', async () => {
    const { ai, chapter, aggregate: { novel }, inspect, saveAnalysis } = setupReview('林澈没有拆信。')
    const novels = useNovelStore()
    novels.updateChapter(novel.id, chapter.id, { summary: '' })
    const steps = ['summary', 'ending', 'review', 'changes', 'save']
    let now = 100
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    function check(step: string) {
      expect(ai.completionRun.value).toMatchObject({ status: 'running', steps, step, startedAt: 100, stepStartedAt: now })
      now += 10
    }
    const summary = '林澈没有拆信。'
    vi.spyOn(metadata, 'requestChapterMetadata').mockImplementation(async ({ signal }) => {
      check('summary')
      expect(signal).toBeInstanceOf(AbortSignal)
      return { title: '', summary }
    })
    vi.spyOn(novels, 'saveChapterSummary').mockImplementation(async () => {
      novels.updateChapter(novel.id, chapter.id, { summary })
    })
    ending.requestChapterEndingCheck.mockImplementationOnce(async () => { check('ending'); return { isComplete: true } })
    inspect.mockImplementationOnce(async () => { check('review'); return passed })
    analyze.mockImplementationOnce(async () => { check('changes'); return reply })
    saveAnalysis.mockImplementationOnce(async () => {
      check('save')
      ai.stopCompletion()
      expect(ai.completeBusy.value).toBe(true)
      return { changed: true, candidates: 1, dataChanges: 0 }
    })
    await ai.completeChapter()
    expect(ai.completionRun.value).toMatchObject({ status: 'done', steps, step: 'save', stepStartedAt: 140, error: '' })
  })

  it('提取时切章，另一章自动保存使索引过期也只完成原章', async () => {
    const { ai, session, chapter, aggregate: { novel }, inspect, saveAnalysis, complete } = setupReview('林澈没有拆信。')
    const novels = useNovelStore()
    const other = novels.addChapter(novel.id, { title: '天亮', content: '另一章。' })!
    inspect.mockResolvedValue(passed)
    analyze.mockImplementationOnce(async () => {
      Object.assign(session.chapter, { value: other })
      session.content.value = other.content
      session.title.value = other.title
      ai.statusText.value = '另一章的提示'
      ai.error.value = '另一章的错误'
      expect(ai.completeBusy.value).toBe(false)
      return reply
    })
    vi.mocked(syncSemanticIndexForNovel).mockImplementationOnce(async () => {
      novels.updateChapter(novel.id, other.id, { content: '天亮了。' })
      await novels.saveNovelNow(novel.id)
      throw new SemanticSourceChangedError()
    })
    await ai.completeChapter()
    expect(saveAnalysis.mock.calls[0][1]).toMatchObject({ chapterId: chapter.id, candidates: [{ chapterId: chapter.id }] })
    expect(complete.mock.calls[0][0]).toBe(novel.id)
    expect(complete.mock.calls[0][1]).toMatchObject({ chapterId: chapter.id, content: chapter.content })
    expect(ai.statusText.value).toBe('另一章的提示')
    expect(ai.error.value).toBe('另一章的错误')
    expect(session.title.value).toBe('天亮')
  })

  it('卸载后继续完成，重开可见待核对数量', async () => {
    const scope = effectScope()
    const { ai, session, inspect, complete } = scope.run(() => setupReview('林澈没有拆信。'))!
    inspect.mockResolvedValue(passed)
    complete.mockResolvedValue({ pending: 1, changed: true })
    ending.requestChapterEndingCheck.mockImplementationOnce(async () => {
      scope.stop()
      ai.statusText.value = '已经离开'
      return { isComplete: true }
    })
    await ai.completeChapter()
    expect(ai.statusText.value).toBe('已经离开')
    const reopened = useChapterAi({ session, editor: ref() })
    expect(reopened.completionRun.value).toMatchObject({ status: 'done', step: 'save', pending: 1 })
    expect(reopened.completeBusy.value).toBe(false)
  })

  it.each([false, true])('沿用后免重审，提取无新变化直接定稿，中途停止为 %s', async stop => {
    const { ai, chapter, aggregate, inspect, saveAnalysis, complete } = setupReview('林澈没有拆信。')
    const { novel } = aggregate
    const workspace = useReconstructionWorkspaceStore()
    vi.mocked(workspace.carryConfirmedStoryChanges).mockRestore()
    vi.mocked(workspace.prepareChapterAnalysis).mockRestore()
    saveAnalysis.mockRestore()
    complete.mockRestore()
    vi.spyOn(storyAggregate, 'readStoryAggregate').mockResolvedValue(aggregate)
    const save = vi.spyOn(storyAggregate, 'saveStoryAggregate').mockResolvedValue()
    useConfigStore().aiWorkflowMode = 'fast'
    const old = { ...chapter, content: '昨夜，' + chapter.content }
    const payload = { events: [], relationshipChanges: [],
      characters: [{ name: '林澈', identity: '信使', evidence: '林澈' }],
      knowledgeChanges: [{ characterName: '林澈', fact: '信中内容', state: 'does_not_know', evidence: chapter.content }] }
    for (const row of buildChapterAnalysisCandidates(novel, old, buildAnalysisSourceVersionId(old.content), payload)) {
      row.status = 'accepted'
      aggregate.workspace.candidates.push(row)
      aggregate.workspace.canonMutations.push(applyCandidateChangeToCanon({ ...novel, chapters: [old] }, row,
        '2026-01-01T00:00:00.000Z', aggregate.workspace.canonMutations).record)
    }
    workspace.publishCreatedWorkspace(novel.id, aggregate.workspace)
    inspect.mockResolvedValue(passed)
    analyze.mockResolvedValue({ content: JSON.stringify(payload) })
    if (stop) {
      analyze.mockImplementationOnce(async () => { ai.stopCompletion(); return reply })
      await expect(ai.completeChapter()).rejects.toThrow()
      expect(ai.completionRun.value).toMatchObject({ status: 'stopped', carried: 2 })
      expect(save).toHaveBeenCalledOnce()
      expect(workspace.getCanonMutations(novel.id)).toHaveLength(4)
    }
    await ai.completeChapter()
    expect(chapter.status).toBe('finalized')
    expect(ai.completionRun.value).toMatchObject({ status: 'done', pending: 0, carried: stop ? 0 : 2 })
    if (!stop) expect(ai.statusText.value).toContain('，另有 2 条沿用之前的核对。')
    const prompt = analyze.mock.calls[0][0].messages[1].content
    expect(prompt).toContain('【本章已核对过的故事变化】')
    expect(prompt).toContain('信使')
    expect(workspace.getCanonMutations(novel.id)).toHaveLength(4)
    await ai.completeChapter()
    expect(inspect).toHaveBeenCalledOnce()
    expect(analyze).toHaveBeenCalledTimes(stop ? 2 : 1)
  })

  it('提取时停止可立即重做，旧请求迟到不会写入', async () => {
    const { ai, inspect, complete, saveAnalysis } = setupReview('林澈没有拆信。')
    inspect.mockResolvedValue(passed)
    let release!: () => void
    analyze.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(reply) }))
    const first = ai.completeChapter()
    const stopped = ai.completionRun.value!
    await vi.waitFor(() => expect(analyze).toHaveBeenCalledOnce())
    ai.stopCompletion()
    expect(analyze.mock.calls[0][0].signal.aborted).toBe(true)
    expect(stopped).toMatchObject({ status: 'stopped', step: 'changes', error: '' })
    expect(ai.error.value).toBe('')
    expect(ai.statusText.value).toBe('已停止。做完的步骤都保存了，再点「完成本章」会接着做。')
    expect(saveAnalysis).not.toHaveBeenCalled()
    await ai.completeChapter()
    release()
    await expect(first).rejects.toThrow()
    expect(stopped.status).toBe('stopped')
    expect(ai.completionRun.value).toMatchObject({ status: 'done', steps: ['changes', 'save'] })
    expect(analyze).toHaveBeenCalledTimes(2)
    expect(ending.requestChapterEndingCheck).toHaveBeenCalledOnce()
    expect(inspect).toHaveBeenCalledOnce()
    expect(saveAnalysis).toHaveBeenCalledOnce()
    expect(complete).toHaveBeenCalledOnce()
  })

  it('审校时停止，分段进度保留，迟到的报告不提交', async () => {
    const { ai, chapter, inspect, commit } = setupReview('雨'.repeat(4200))
    const part = passed + '\n## 本段事实摘要\n雨一直下。'
    inspect.mockResolvedValueOnce(part).mockImplementationOnce(async () => {
      const { novelId, chapterId } = ai.completionRun.value!
      stopChapterCompletion(novelId, chapterId)
      vi.mocked(requestCoveredContentReview).mock.lastCall![0].onChunk!('迟到的报告')
      return part
    })
    await expect(ai.completeChapter()).rejects.toThrow()
    expect(vi.mocked(requestCoveredContentReview).mock.lastCall![0].signal?.aborted).toBe(true)
    expect(ai.reviewRun.value).toMatchObject({ status: 'stopped', report: '', error: '' })
    expect(chapter.contentReviewCoverage?.checkpoint?.chunks).toHaveLength(1)
    expect(commit).not.toHaveBeenCalled()
    expect(ai.error.value).toBe('')
  })

  it.each(['正文', '状态', '未保存的标题', '未保存的正文', '大纲'])('提取中更改%s，不保存旧结果', async change => {
    const { ai, session, chapter, aggregate, inspect, saveAnalysis, complete } = setupReview('林澈没有拆信。')
    inspect.mockResolvedValue(passed)
    analyze.mockImplementationOnce(async () => {
      if (change === '正文') chapter.content += '改'
      if (change === '状态') chapter.status = 'writing'
      if (change === '大纲') aggregate.novel.outline = '新大纲'
      if (change.startsWith('未保存')) {
        const other = { ...session, content: ref(chapter.content), title: ref(chapter.title) }
        useChapterAi({ session: other, editor: ref() })
        other[change === '未保存的正文' ? 'content' : 'title'].value += '改'
      }
      return reply
    })
    const reason = '正文或写作依据已经变化，请重新点完成本章。'
    await expect(ai.completeChapter()).rejects.toThrow(reason)
    expect(ai.completionRun.value).toMatchObject({ status: 'failed', error: reason })
    expect(saveAnalysis).not.toHaveBeenCalled()
    expect(complete).not.toHaveBeenCalled()
  })

  it('同书只完成一章，重复点击不再请求', async () => {
    const { ai, session, aggregate: { novel }, inspect } = setupReview('林澈没有拆信。')
    const other = useNovelStore().addChapter(novel.id, { content: '另一章。' })!
    inspect.mockResolvedValue(passed)
    const first = ai.completeChapter()
    await expect(ai.completeChapter()).rejects.toThrow('本章正在完成')
    Object.assign(session.chapter, { value: other })
    await expect(ai.completeChapter()).rejects.toThrow('第 1 章还在完成，等它做完或停下来再完成这一章。')
    await first
    expect(analyze).toHaveBeenCalledOnce()
  })

  it('提取成功但保存失败，卸载重开后只重试保存', async () => {
    const scope = effectScope()
    const { ai, session, inspect, saveAnalysis } = scope.run(() => setupReview('林澈没有拆信。'))!
    inspect.mockResolvedValue(passed)
    saveAnalysis.mockRejectedValueOnce(new Error('写盘失败'))
    await expect(ai.completeChapter()).rejects.toThrow('写盘失败')
    scope.stop()
    const reopened = useChapterAi({ session, editor: ref() })
    await reopened.completeChapter()
    expect(reopened.completionRun.value).toMatchObject({ status: 'done', steps: ['save'] })
    expect(analyze).toHaveBeenCalledOnce()
    expect(saveAnalysis).toHaveBeenCalledTimes(2)
    expect(saveAnalysis.mock.calls[1][1]).toEqual(saveAnalysis.mock.calls[0][1])
  })

  it('未完成从断点续审，有效审校重审从头请求，失败保留已提交结果', async () => {
    const { ai, chapter, aggregate, inspect, save, commit } = setupReview('雨'.repeat(4200))
    const pass = '总体判断：可通过\n必改数量：0'
    const part = pass + '\n## 本段事实摘要\n雨一直下。'
    inspect.mockResolvedValueOnce(part).mockRejectedValueOnce(new Error('断网'))
      .mockResolvedValueOnce(part).mockResolvedValueOnce(pass)
      .mockResolvedValueOnce(part).mockRejectedValueOnce(new Error('停止'))
    await expect(ai.reviewChapter()).rejects.toThrow('断网')
    expect(chapter.contentReviewCoverage?.checkpoint?.chunks).toHaveLength(1)
    const report = await ai.reviewChapter()
    expect(inspect.mock.calls.map(([chunk, kind]) => kind === 'global' ? kind : chunk.index)).toEqual([0, 1, 1, 'global'])
    expect(chapter.contentReview).toBe(report)
    const before = JSON.stringify(aggregate)
    save.mockClear()
    await expect(ai.reviewChapter()).rejects.toThrow('停止')
    expect(inspect.mock.calls.slice(4).map(([chunk]) => chunk.index)).toEqual([0, 1])
    expect(save).not.toHaveBeenCalled()
    expect(commit).toHaveBeenCalledOnce()
    expect(JSON.stringify(aggregate)).toBe(before)
    expect(ai.reviewCoverage.value).toBeUndefined()
    expect(ai.reviewRun.value?.coverage).toEqual(chapter.contentReviewCoverage)
    expect(ai.reviewReport.value).toBe(report)
    inspect.mockResolvedValueOnce(part.replace('可通过', '建议修改')).mockResolvedValueOnce(part).mockResolvedValueOnce(pass)
    await ai.reviewChapter()
    expect(chapter.contentReview).toContain('总体判断：建议修改\n必改数量：0')
    expect(commit).toHaveBeenCalledTimes(2)
  })

  it('首次审校提交失败时仍复用已保存的完整断点', async () => {
    const { ai, inspect, commit } = setupReview('林澈没有拆信。')
    inspect.mockResolvedValueOnce('总体判断：可通过\n必改数量：0')
    commit.mockRejectedValueOnce(new Error('写盘失败'))
    await expect(ai.reviewChapter()).rejects.toThrow('写盘失败')
    await ai.reviewChapter()
    expect(inspect).toHaveBeenCalledOnce()
    expect(commit).toHaveBeenCalledTimes(2)
  })

  it('完成本章在新审校和已有审校未通过时都不请求章节分析', async () => {
    const { ai, inspect } = setupReview('林澈没有拆信。')
    inspect.mockResolvedValue('总体判断：必须修改\n必改数量：1\n## 必改问题\n1. [剧情] 信件去向不明')
    const reason = '还有 1 条必改问题。改好正文后重审，或把确实有意保留的标为「有意设计」。'
    await expect(ai.completeChapter()).rejects.toThrow(reason)
    await expect(ai.completeChapter()).rejects.toThrow(reason)
    expect(ai.error.value).toBe(reason)
    expect(inspect).toHaveBeenCalledOnce()
    expect(analyze).not.toHaveBeenCalled()
  })

  it.each([
    ['已采纳', 0, 0],
    ['待处理', 0, 1],
    ['旧正文', 1, 0],
    ['部分过期', 1, 0],
    ['局部提取', 1, 0],
    ['没有候选', 1, 0],
  ] as const)('完成本章时只复用当前正文的完整提取结果：%s', async (state, calls, pending) => {
    const { ai, session, chapter, aggregate, inspect, complete } = setupReview('林澈没有拆信。')
    inspect.mockResolvedValue(passed)
    const { novel } = aggregate
    const version = buildAnalysisSourceVersionId(state === '旧正文' ? '旧正文' : chapter.content)
    const [first, second] = buildChapterAnalysisCandidates(novel, chapter, version, {
      events: [{ title: '收到信' }, { title: '没有拆信' }],
    })
    if (!pending) first.status = 'accepted'
    if (state !== '没有候选') session.candidates.value.push(state === '局部提取' ? first : withAnalysisPayloadId(first))
    if (state === '部分过期') session.candidates.value.push({ ...withAnalysisPayloadId(second), status: 'stale' })
    useReconstructionWorkspaceStore().replaceCandidates(novel.id, session.candidates.value)
    complete.mockResolvedValue({ pending, changed: true })

    await ai.completeChapter()
    expect(analyze).toHaveBeenCalledTimes(calls)
    expect(ai.completionRun.value?.steps).toEqual(calls ? ['ending', 'review', 'changes', 'save'] : ['ending', 'review', 'save'])
    expect(complete).toHaveBeenCalledWith(novel.id, expect.objectContaining({
      chapterId: chapter.id, analysisComplete: true, analysisBaseline: expect.any(String),
    }), expect.any(AbortSignal), expect.any(Function))
    if (pending) expect(ai.statusText.value).toContain('还有 1 条故事变化候选待处理')
  })

  const incomplete = {
    isComplete: false, isValidCliffhanger: false, openAction: '拆信',
    reason: '林澈正要拆信，还没拆开。', continuationInstruction: '交代他有没有拆开信。',
  }

  function setupEnding() {
    const { ai, session, inspect, complete } = setupReview('林澈正要拆信。')
    ending.requestChapterEndingCheck.mockResolvedValue(incomplete)
    inspect.mockResolvedValue(passed)
    return { ai, session, inspect, complete }
  }

  it('结尾没通过时说明原因，作者照样完成后仍审校并提取故事变化', async () => {
    const { ai, inspect, complete } = setupEnding()
    await expect(ai.completeChapter()).rejects.toThrow(/^结尾检查没有通过：林澈正要拆信，还没拆开。$/)
    expect(ai.endingIssue.value).toEqual({
      openAction: '拆信', reason: incomplete.reason, suggestion: incomplete.continuationInstruction, revisionId: '',
    })
    expect(complete).not.toHaveBeenCalled()
    await ai.completeChapter({ acceptEnding: true })
    expect(ai.endingIssue.value).toBeUndefined()
    expect(ending.requestChapterEndingCheck).toHaveBeenCalledOnce()
    expect(inspect).toHaveBeenCalledOnce()
    expect(analyze).toHaveBeenCalledOnce()
    expect(complete).toHaveBeenCalledOnce()
  })

  it('照样完成后审校失败，重试同一份正文不再检查结尾', async () => {
    const { ai, session, inspect, complete } = setupEnding()
    await expect(ai.completeChapter()).rejects.toThrow(incomplete.reason)
    inspect.mockRejectedValueOnce(new Error('审校失败'))
    await expect(ai.completeChapter({ acceptEnding: true })).rejects.toThrow('审校失败')
    expect(ai.endingIssue.value).toBeUndefined()
    await ai.completeChapter()
    expect(ending.requestChapterEndingCheck).toHaveBeenCalledOnce()
    expect(complete).toHaveBeenCalledOnce()

    session.content.value += '他捏住了封口。'
    const novel = session.novel.value!, chapter = session.chapter.value!
    useNovelStore().updateChapter(novel.id, chapter.id, { content: session.content.value, summary: '他捏住了封口。' })
    recordStoryTime(novel, { chapterId: chapter.id, chapterIndex: chapter.chapterIndex, content: chapter.content,
      mode: 'absolute', startDay: 0, endDay: 0, source: 'author', replace: true, expectedRecordId: 'time' }, chapter.updatedAt, () => 'time2')
    await expect(ai.completeChapter()).rejects.toThrow(incomplete.reason)
    expect(ending.requestChapterEndingCheck).toHaveBeenCalledTimes(2)
    expect(ai.endingIssue.value).toBeDefined()
    session.content.value += '信封开了。'
    expect(ai.endingIssue.value).toBeUndefined()
  })

  it('定稿的章重新完成时审校没通过，说的是必改问题，不说正文变了', async () => {
    const { ai, chapter, inspect, complete } = setupReview('林澈拆开了信。')
    chapter.status = 'finalized'
    ending.requestChapterEndingCheck.mockResolvedValue({ ...incomplete, isComplete: true })
    inspect.mockResolvedValue('总体判断：需修改\n必改数量：1\n1. [剧情连贯性] 信没有来处\n- 原文证据：“林澈拆开了信。”\n- 问题原因：前文没有提到信。\n- 改法类型：改原句\n- 修改建议：交代信从哪来。')
    await expect(ai.completeChapter()).rejects.toThrow('必改问题')
    expect(chapter.status).toBe('writing')
    expect(complete).not.toHaveBeenCalled()
  })

  it('换到正文相同的另一章也不显示原章的结尾说明', async () => {
    const { ai, session } = setupEnding()
    await expect(ai.completeChapter()).rejects.toThrow(incomplete.reason)
    const other = useNovelStore().addChapter(session.novel.value!.id, { content: session.content.value })!
    Object.assign(session.chapter, { value: other })
    expect(ai.endingIssue.value).toBeUndefined()
  })

  it('没有建议时留空，重新检查请求出错时只抛原错', async () => {
    const { ai } = setupEnding()
    const error = new Error('结尾检查返回格式无效')
    ending.requestChapterEndingCheck.mockResolvedValueOnce(normalizeChapterEndingCheck({ isComplete: false, reason: '信还没拆开' }))
      .mockRejectedValueOnce(error)
    await expect(ai.completeChapter()).rejects.toThrow(/^结尾检查没有通过：信还没拆开。$/)
    expect(ai.endingIssue.value).toMatchObject({ openAction: '', suggestion: '' })
    await expect(ai.completeChapter()).rejects.toBe(error)
    expect(ai.endingIssue.value).toBeUndefined()
  })

  it('交给 AI 时生成补全结尾的候选，照样完成时不再生成', async () => {
    const { ai, session } = setupEnding()
    const novel = session.novel.value!
    novel.writingMode = 'ai'
    ending.generateEndingContinuation.mockResolvedValueOnce('他拆开了信。')
    const propose = vi.spyOn(useNovelStore(), 'proposeChapterRevision').mockResolvedValue({ id: 'ending' } as ChapterRevision)
    session.refreshRevision = vi.fn().mockResolvedValue(undefined)
    await expect(ai.completeChapter()).rejects.toThrow(/^结尾检查没有通过：林澈正要拆信，还没拆开。已生成补全结尾的修订候选，请先核对。$/)
    expect(ai.endingIssue.value?.revisionId).toBe('ending')
    expect(propose).toHaveBeenCalledWith(novel.id, session.chapter.value!.id, '林澈正要拆信。\n他拆开了信。', 'ai',
      '整章候选：章节结尾补全', { expectedBaseContent: '林澈正要拆信。', assertLive: expect.any(Function) })
    await ai.completeChapter({ acceptEnding: true })
    expect(ending.generateEndingContinuation).toHaveBeenCalledOnce()
  })

  it('binds rejection to the viewed record and preserves the author explanation', async () => {
    const { ai, workspace, candidate } = setup()
    const reject = vi.spyOn(workspace, 'rejectStoryCandidate').mockResolvedValue(undefined)
    await ai.rejectCandidate(candidate, '证据不足')
    expect(reject).toHaveBeenCalledWith(candidate.novelId, candidate.id, expect.any(String),
      { expectedRecord: candidate, expectedSourceVersionId: 'review-version', authorNote: '证据不足' })
  })
  it('正文标记复用准确引文定位，审核上下文失效后改为淡色待重审标记', () => {
    const { ai, session } = setup()
    ;(session.findings as Ref<ReviewFinding[]>).value = [{ id: 'finding', chapterId: session.chapter.value!.id, type: 'foreshadowing', severity: 'suggestion',
      title: '信件伏笔', explanation: '', evidence: [], blocksFinalization: false, status: 'open',
      sourceVersionId: buildAnalysisSourceVersionId(session.content.value), quotedText: '没有拆信', startOffset: 0, endOffset: 4 }]
    expect(ai.currentMarks.value).toEqual([expect.objectContaining({ id: 'f:finding', start: 2, end: 6, cls: 'mk-fs' })])
    session.workflow.value!.reviewCurrent = false
    expect(ai.currentMarks.value).toEqual([expect.objectContaining({ id: 'f:finding', start: 2, end: 6, cls: 'mk-stale' })])
  })
  it('正文候选只添加装饰，不写正文；上下文变化后撤下候选标记', () => {
    const { ai, session } = setup()
    const before = session.content.value
    ;(session.pendingRevision as unknown as Ref<ChapterRevision | undefined>).value = { id: 'r', chapterId: session.chapter.value!.id, novelId: session.novel.value!.id,
      baseContent: before, proposedContent: before + '他走了。', diff: '', reason: '', source: 'ai', status: 'pending', createdAt: '', updatedAt: '',
      selection: { mode: 'continue', startOffset: before.length, endOffset: before.length, contextVersion: 'ctx' } }
    expect(ai.currentMarks.value).toEqual([expect.objectContaining({ id: 'r:r', start: before.length, end: before.length, cls: 'mk-cand' })])
    expect(session.content.value).toBe(before)
    ;(session.contextVersion as Ref<string>).value = 'changed'
    expect(ai.currentMarks.value).toEqual([])
    expect(session.content.value).toBe(before)
  })
  it('选区续写插在选区之后，不删除作者选中的原文', async () => {
    const { ai, session } = setup()
    vi.spyOn(useConfigStore(), 'getModelForTask').mockReturnValue({ id: 'synthetic', contextWindow: 8000 } as ModelConfig)
    replacement.mockResolvedValueOnce('他把信放回桌上。')
    const propose = vi.spyOn(useNovelStore(), 'proposeChapterRevision').mockResolvedValue(null)
    session.refreshRevision = vi.fn().mockResolvedValue(undefined)
    const original = session.content.value
    await ai.generateSelection('continue', '', { start: 0, end: 2 })
    expect(replacement).toHaveBeenCalledWith(expect.objectContaining({ factCard: '世界类型：港城\n\n合成事实卡' }))
    expect(propose).toHaveBeenCalledWith(session.novel.value!.id, session.chapter.value!.id,
      original.slice(0, 2) + '他把信放回桌上。' + original.slice(2), 'ai', '选区候选：continue', expect.any(Object))
    expect(session.content.value).toBe(original)
    expect(session.refreshRevision).toHaveBeenCalledOnce()
  })
  it('AI 续写片段里段落间的多余空行在生成时合并，开头的换行保留为另起一段', async () => {
    const { ai, session } = setup()
    vi.spyOn(useConfigStore(), 'getModelForTask').mockReturnValue({ id: 'synthetic', contextWindow: 8000 } as ModelConfig)
    replacement.mockResolvedValueOnce('\n\n他把信放回桌上。\n\n\n窗外起了风。')
    const propose = vi.spyOn(useNovelStore(), 'proposeChapterRevision').mockResolvedValue(null)
    session.refreshRevision = vi.fn().mockResolvedValue(undefined)
    const original = session.content.value
    await ai.generateSelection('continue', '', { start: 0, end: 2 })
    expect(propose.mock.calls[0][2]).toBe(original.slice(0, 2) + '\n他把信放回桌上。\n\n窗外起了风。' + original.slice(2))
  })
})
