// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, reactive, ref, watchEffect } from 'vue'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { applyEditorDraftCommand } from '@/services/editorRecovery'
import { flushEditorDrafts, isDraftFlushTokenActive, type DraftFlushToken } from '@/services/appLifecycle'
import type { EditorDraft, EditorDraftCommand } from '@/types/editorRecovery'
import { useChapterSession } from './useChapterSession'
import { useOnboardingStore } from '@/stores/onboarding'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import * as reviewVersions from '@/services/reconstructionReviewVersion'
import { reviewWarmupDelay } from '@/services/chapterReviewInvalidation'
import { buildV3DenseVisualFixture } from '@/test/v3DenseVisualFixture'
import { markAiAccepted } from '@/v3/writingLog'

const stores = vi.hoisted(() => ({ novels: {} as any, workspace: {} as any,
  style: { recordAuthoredText: vi.fn(), recordAcceptedEdit: vi.fn(), recordRejected: vi.fn() } }))
vi.mock('@/stores/novel', () => ({ useNovelStore: () => stores.novels }))
vi.mock('@/stores/knowledge', () => ({ useKnowledgeStore: () => ({ knowledgeBases: [] }) }))
vi.mock('@/stores/reconstructionWorkspace', () => ({ useReconstructionWorkspaceStore: () => stores.workspace }))
vi.mock('@/stores/styleLearning', () => ({ useStyleLearningStore: () => stores.style }))
vi.mock('@/v3/writingLog', () => ({ markAiAccepted: vi.fn() }))

describe('V3 chapter session recovery lifecycle', () => {
  let pinia: ReturnType<typeof createPinia>
  let wrapper: ReturnType<typeof mount>
  let session: ReturnType<typeof useChapterSession>
  let rows: EditorDraft[]
  let chapter: any
  let saveFormal: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    pinia = createPinia(); setActivePinia(pinia)
    rows = []
    chapter = reactive({ id: 'chapter-1', title: '渡口', content: '林澈在渡口等候。', chapterIndex: 0, status: 'writing', wordCount: 8, versions: [] as Array<{ snapshot: string }> })
    const novel = reactive({ id: 'novel-1', chapters: [chapter], chapterPlans: [], settings: {}, writingStyle: {} })
    saveFormal = vi.fn().mockResolvedValue(undefined)
    stores.novels = {
      getNovel: () => novel,
      getChapterRevisions: vi.fn().mockResolvedValue([]),
      updateChapter: vi.fn((_owner, _id, patch) => {
        if (patch.content !== undefined && patch.content !== chapter.content) {
          chapter.versions.push({ snapshot: JSON.stringify({ content: chapter.content }) })
        }
        Object.assign(chapter, patch); return true
      }),
      rejectChapterRevision: vi.fn().mockResolvedValue(undefined),
      saveNovelNow: saveFormal,
    }
    stores.workspace = {
      hydrateFromPersistence: vi.fn().mockResolvedValue(undefined),
      prepareStoryReviewAfterOpen: vi.fn(),
      getCreationDraft: () => undefined, getCanonMutations: () => [], getStoryMemories: () => [],
      getReviewFindings: () => [], getCandidates: () => [], getLatestChapterReview: () => undefined,
      getEditorDrafts: () => rows.filter(row => row.status === 'active'),
      trackEditorDraftWork: (work: Promise<unknown>) => work,
      saveEditorDraft: vi.fn(async (command: EditorDraftCommand) => {
        const result = applyEditorDraftCommand(rows, command, '2026-11-08T12:00:00.000Z')
        rows = result.drafts
        return result.draft
      }),
    }
    wrapper = mount(defineComponent({
      setup() { session = useChapterSession({ novelId: ref('novel-1'), chapterId: ref('chapter-1') }); return () => null },
    }))
    await flushPromises()
  })

  afterEach(() => { wrapper.unmount(); disposePinia(pinia); vi.useRealTimers(); vi.restoreAllMocks() })

  it('开章到装载完成只计算一次审校上下文版本', async () => {
    wrapper.unmount()
    const version = vi.spyOn(reviewVersions, 'buildReviewContextVersion')
    const storyMemories = ref([])
    stores.workspace.getStoryMemories = () => storyMemories.value
    stores.workspace.hydrateFromPersistence.mockImplementationOnce(async () => {
      await Promise.resolve()
      storyMemories.value = []
    })
    wrapper = mount(defineComponent({
      setup() {
        session = useChapterSession({ novelId: ref('novel-1'), chapterId: ref('chapter-1') })
        watchEffect(() => { void session.contextVersion.value })
        return () => null
      },
    }))
    await flushPromises()
    expect(session.contextVersion.value).not.toBe('')
    expect(version).toHaveBeenCalledTimes(1)
  })

  it('打开未审校章节展示工作流不构建上下文，有覆盖记录或主动审校才计算', () => {
    const version = vi.spyOn(reviewVersions, 'buildReviewContextVersion')
    expect(session.workflow.value?.reviewCurrent).toBe(false)
    expect(version).not.toHaveBeenCalled()
    chapter.contentReviewCoverage = { signature: 'old', totalChunks: 1, completedChunks: 1,
      coveredCharacters: chapter.content.length, totalCharacters: chapter.content.length, globalStatus: 'not-needed', status: 'complete' }
    expect(session.workflow.value?.coverage).toBeNull()
    expect(version).toHaveBeenCalledTimes(1)
    delete chapter.contentReviewCoverage
    expect(session.workflow.value?.coverage).toBeNull()
    expect(version).toHaveBeenCalledTimes(1)
    expect(session.reviewSignature.value).not.toBe('')
    expect(version).toHaveBeenCalledTimes(2)
  })

  it('角色原地修改后用最新资料计算审校上下文版本', () => {
    const novel = stores.novels.getNovel('novel-1')
    const [character] = buildV3DenseVisualFixture().novel.characters
    novel.characters = [{ ...character, name: '林澈', aliases: [], provenance: undefined }]
    const before = session.contextVersion.value
    novel.characters[0].name = '陈伯'
    const after = session.contextVersion.value
    expect(after).not.toBe(before)
    expect(after).toBe(reviewVersions.buildReviewContextVersion(novel, chapter))
  })

  it('载入未改动章节时不制造可恢复草稿或安排自动保存', async () => {
    await vi.advanceTimersByTimeAsync(6000)
    expect(rows).toEqual([])
    expect(saveFormal).not.toHaveBeenCalled()
    expect(chapter.versions).toEqual([])
    expect(session.drafts.value).toEqual([])
  })

  it('组合输入停顿超过 5 秒时不写确认前草稿或正式正文，取消后补齐原正文保存', async () => {
    session.content.value = '已确认正文'
    await flushPromises()
    session.beginComposition()
    await vi.advanceTimersByTimeAsync(6000)
    expect(rows).toEqual([])
    expect(saveFormal).not.toHaveBeenCalled()

    // Esc 取消组合输入，没有新的 update:modelValue，但之前的确认正文仍须落盘。
    session.endComposition()
    await flushPromises()
    expect(saveFormal).toHaveBeenCalledOnce()
    expect(chapter.content).toBe('已确认正文')
    expect(rows.filter(row => row.status === 'active')).toEqual([])
  })

  it('组合结束后保存确认正文，下一次保存的版本快照也只含已确认文本', async () => {
    session.beginComposition()
    await vi.advanceTimersByTimeAsync(6000)
    expect(stores.workspace.saveEditorDraft).not.toHaveBeenCalled()
    expect(stores.novels.updateChapter).not.toHaveBeenCalled()
    expect(chapter.versions).toEqual([])

    session.content.value = '最终确认正文'
    session.endComposition()
    await vi.advanceTimersByTimeAsync(5000)
    expect(saveFormal).toHaveBeenCalledOnce()
    expect(chapter.content).toBe('最终确认正文')
    expect(rows.filter(row => row.status === 'active')).toEqual([])

    session.content.value = '下一次确认的正文'
    await vi.advanceTimersByTimeAsync(5000)
    expect(chapter.versions.map(({ snapshot }: { snapshot: string }) => JSON.parse(snapshot).content))
      .toEqual(['林澈在渡口等候。', '最终确认正文'])
  })

  it('未改动章节在组合期间显式 saveNow 不写恢复草稿', async () => {
    session.beginComposition()
    await expect(session.saveNow()).resolves.toBe(true)
    expect(stores.workspace.saveEditorDraft).not.toHaveBeenCalled()
    expect(chapter.versions).toEqual([])
    session.endComposition()
  })

  it.each([1000, 6000])('组合期间显式保存确认正文后，新上屏文字仍按自己的 5 秒计时保存（已过 %i ms）', async delay => {
    session.content.value = '此前确认正文'
    await flushPromises()
    session.beginComposition()
    await vi.advanceTimersByTimeAsync(delay)
    await expect(session.saveNow()).resolves.toBe(true)
    expect(chapter.content).toBe('此前确认正文')
    expect(rows.filter(row => row.status === 'active')).toEqual([])
    const draftWrites = stores.workspace.saveEditorDraft.mock.calls.length
    await expect(session.saveNow()).resolves.toBe(true)
    expect(stores.workspace.saveEditorDraft).toHaveBeenCalledTimes(draftWrites)
    await vi.advanceTimersByTimeAsync(5000)
    saveFormal.mockClear()

    session.content.value = '此前确认正文雨'
    session.endComposition()
    await vi.advanceTimersByTimeAsync(4999)
    expect(saveFormal).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(saveFormal).toHaveBeenCalledOnce()
    expect(chapter.content).toBe('此前确认正文雨')
  })

  it('关窗刷盘在组合期间也只刷此前确认正文', async () => {
    session.content.value = '关窗前确认正文'
    await flushPromises()
    session.beginComposition()
    await vi.advanceTimersByTimeAsync(6000)
    expect(saveFormal).not.toHaveBeenCalled()
    await flushEditorDrafts()
    expect(saveFormal).toHaveBeenCalledOnce()
    expect(chapter.content).toBe('关窗前确认正文')
    expect(rows.filter(row => row.status === 'active')).toEqual([])
  })

  it('正在写的草稿不进可恢复列表，保存期间也不会弹出恢复提示', async () => {
    session.content.value = '林澈在渡口等候陈伯。'
    await vi.advanceTimersByTimeAsync(300)
    expect(rows.filter(row => row.status === 'active')).toHaveLength(1)
    expect(session.drafts.value).toEqual([])
    let release!: () => void
    saveFormal.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    const saving = session.saveNow()
    await flushPromises()
    session.content.value = '林澈在渡口等候陈伯，雨下大了。'
    await vi.advanceTimersByTimeAsync(300)
    expect(session.drafts.value).toEqual([])
    release()
    await expect(saving).resolves.toBe(true)
    expect(session.drafts.value).toEqual([])
  })

  it('重开章节时列出上次留下且与已保存正文不同的草稿', async () => {
    session.content.value = '上次没保存的正文。'
    await vi.advanceTimersByTimeAsync(300)
    wrapper.unmount()
    rows.push({ ...rows[0], id: 'same-as-saved', payload: { ...rows[0].payload, content: chapter.content, title: chapter.title } })
    wrapper = mount(defineComponent({
      setup() { session = useChapterSession({ novelId: ref('novel-1'), chapterId: ref('chapter-1') }); return () => null },
    }))
    await flushPromises()
    expect(session.drafts.value.map(draft => draft.payload?.content)).toEqual(['上次没保存的正文。'])
  })

  it('can save repeatedly and persist the next edit after retiring a draft', async () => {
    session.content.value = '林澈在渡口等候陈伯。'
    await vi.advanceTimersByTimeAsync(300)
    const firstId = rows.find(row => row.status === 'active')!.id
    await expect(session.saveNow()).resolves.toBe(true)
    await expect(session.saveNow()).resolves.toBe(true)
    session.content.value = '林澈与陈伯一同离开渡口。'
    await vi.advanceTimersByTimeAsync(300)
    const next = rows.find(row => row.status === 'active')!
    expect(next.id).not.toBe(firstId)
    expect(next.payload?.content).toBe(session.content.value)
    await expect(session.saveNow()).resolves.toBe(true)
    await expect(session.saveNow()).resolves.toBe(true)
    expect(chapter.content).toBe('林澈与陈伯一同离开渡口。')
    expect(rows.filter(row => row.status === 'active')).toEqual([])
    expect(session.saveError.value).toBe('')
  })

  it('retains the recovery input when the formal save fails, then supports retry', async () => {
    session.content.value = '未落盘的作者修改。'
    await flushPromises()
    saveFormal.mockRejectedValueOnce(new Error('磁盘写入失败'))
    await expect(session.saveNow()).rejects.toThrow('磁盘写入失败')
    expect(useOnboardingStore().state.achieved).toEqual([])
    expect(rows.find(row => row.status === 'active')?.payload?.content).toBe('未落盘的作者修改。')
    expect(stores.style.recordAuthoredText).not.toHaveBeenCalled()
    await expect(session.saveNow()).resolves.toBe(true)
    await expect(session.saveNow()).resolves.toBe(true)
    expect(stores.style.recordAuthoredText).toHaveBeenNthCalledWith(1, expect.objectContaining({
      previous: '林澈在渡口等候。', next: '未落盘的作者修改。',
      sourceId: 'save:chapter-1:' + buildAnalysisSourceVersionId('未落盘的作者修改。'),
    }))
    expect(useOnboardingStore().state.achieved).toEqual(['first_chapter_saved'])
    expect(rows.filter(row => row.status === 'active')).toEqual([])
  })

  it('关窗保存失败后不能把内存中的正文当作已保存，再关窗要重试并收回对应草稿', async () => {
    session.content.value += '关窗前的最后一句。'
    await flushPromises()
    saveFormal.mockRejectedValueOnce(new Error('磁盘写入失败'))
    await expect(flushEditorDrafts()).rejects.toThrow('磁盘写入失败')
    expect(chapter.content).toBe(session.content.value)
    session.saveError.value = '' // 关闭提示不等于完成保存
    expect(session.saved.value).toBe(false)
    expect(rows[0].status).toBe('active')
    await flushEditorDrafts()
    expect(saveFormal).toHaveBeenCalledTimes(2)
    expect(session.saved.value).toBe(true)
    expect(rows).toEqual([expect.objectContaining({ status: 'discarded', payload: null })])
    expect(stores.style.recordAuthoredText).toHaveBeenCalledOnce()
  })

  it.each([0, 300])('受保护的保存同时覆盖草稿提交与清理，完成后权限失效（已输入 %i ms）', async delay => {
    session.content.value += '立即备份。'
    await vi.advanceTimersByTimeAsync(delay)
    const tokens: DraftFlushToken[] = []
    const writer = stores.workspace.saveEditorDraft
    stores.workspace.saveEditorDraft = vi.fn((command: EditorDraftCommand, token?: DraftFlushToken) => {
      if (!token || !isDraftFlushTokenActive(token)) return Promise.reject(new Error('操作没有临时保存权限'))
      tokens.push(token)
      return writer(command, token)
    })
    await flushEditorDrafts()
    expect(tokens).toHaveLength(delay ? 1 : 2)
    expect(tokens.some(isDraftFlushTokenActive)).toBe(false)
    expect(rows[0].status).toBe('discarded')
    expect(saveFormal).toHaveBeenCalledOnce()
  })

  it.each([false, true])('commits edited text and learns once even if closing the original fails (%s)', async closeFails => {
    const original = { id: 'original', novelId: 'novel-1', chapterId: 'chapter-1', status: 'pending',
      baseContent: chapter.content, proposedContent: '林澈冒雨在渡口等候。',
      selection: { mode: 'expand', startOffset: 2, endOffset: 3, contextVersion: 'v' } }
    const edited = { ...original, id: 'edited', proposedContent: '林澈撑伞在渡口等候。' }
    const order: string[] = []
    stores.novels.getChapterRevisions.mockResolvedValue([original])
    stores.novels.proposeChapterRevision = vi.fn(async () => { order.push('propose'); return edited })
    stores.novels.acceptChapterRevision = vi.fn(async () => {
      order.push('accept')
      chapter.content = edited.proposedContent
      return { ...edited, status: 'accepted', appliedAt: '2026-11-30T00:00:00.000Z' }
    })
    stores.novels.rejectChapterRevision = vi.fn(async () => {
      order.push('reject')
      if (closeFails) throw new Error('关闭失败')
    })
    await session.refreshRevision()
    const work = session.acceptRevision('original', '撑伞在')
    if (closeFails) await expect(work).rejects.toThrow('已采纳改写，原候选未能关闭')
    else await expect(work).resolves.toBe(true)
    expect(order).toEqual(['propose', 'accept', 'reject'])
    expect(stores.novels.proposeChapterRevision).toHaveBeenCalledWith('novel-1', 'chapter-1', edited.proposedContent,
      'user', '作者改写后采纳 · 来源修订 original', { selection: original.selection, expectedBaseContent: original.baseContent })
    expect(stores.novels.acceptChapterRevision).toHaveBeenCalledWith('novel-1', 'chapter-1', 'edited')
    expect(stores.novels.rejectChapterRevision).toHaveBeenCalledWith('original')
    expect(session.content.value).toBe(edited.proposedContent)
    expect(stores.style.recordAcceptedEdit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      revisionId: 'original', aiText: '冒雨在', finalText: '撑伞在',
    }))
    expect(stores.style.recordRejected).not.toHaveBeenCalled()
  })

  it('records net new words when an AI revision, including an edited one, is accepted', async () => {
    const original = { id: 'ai-revision', novelId: 'novel-1', chapterId: 'chapter-1', status: 'pending', source: 'ai',
      baseContent: chapter.content, proposedContent: `${chapter.content} 新增的候选文字`, diff: '', reason: '', createdAt: '', updatedAt: '' }
    stores.novels.getChapterRevisions.mockResolvedValue([original])
    stores.novels.proposeChapterRevision = vi.fn(async () => ({ ...original, id: 'edited-ai-revision', source: 'user', proposedContent: `${chapter.content} 修改后的候选文字` }))
    stores.novels.acceptChapterRevision = vi.fn(async (_novelId: string, _chapterId: string, id: string) => {
      chapter.content = id === 'edited-ai-revision' ? `${chapter.content} 修改后的候选文字` : original.proposedContent
      return { ...original, id, status: 'accepted', source: id === 'edited-ai-revision' ? 'user' : 'ai' }
    })
    await session.refreshRevision()
    await session.acceptRevision('ai-revision', '修改后的候选文字')
    expect(markAiAccepted).toHaveBeenCalledWith('修改后的候选文字'.replace(/\s/g, '').length)
  })

  it('records net new words when an accepted review replacement grows the正文', async () => {
    const before = session.content.value
    const replacement = `${before} 新增审校文字`
    stores.novels.proposeChapterRevision = vi.fn(async () => ({ id: 'review-revision', novelId: 'novel-1', chapterId: 'chapter-1', status: 'pending', source: 'review',
      baseContent: before, proposedContent: replacement, diff: '', reason: '', createdAt: '', updatedAt: '' }))
    stores.novels.acceptChapterRevision = vi.fn(async () => {
      chapter.content = replacement
      return { id: 'review-revision', status: 'accepted' }
    })
    await session.acceptReviewReplacement('finding-1', session.reviewSourceVersion.value, before, replacement, 0, before.length)
    expect(markAiAccepted).toHaveBeenCalledWith('新增审校文字'.replace(/\s/g, '').length)
  })

  const batchEdits = [
    { findingIds: ['a'], start: 0, end: 2, suggested: '少年', text: '那个少年' },
    { findingIds: ['b'], start: 5, end: 7, suggested: '停留', text: '等着' },
  ]

  it('一次采纳多处只生成一条已接受修订和一条版本，按处记录作者改字', async () => {
    const before = session.content.value
    const proposed = '那个少年在渡口等着。'
    const revision = { id: 'batch', status: 'pending', baseContent: before, proposedContent: proposed, source: 'review' }
    const appliedAt = '2026-12-27T00:00:00.000Z'
    stores.novels.proposeChapterRevision = vi.fn().mockResolvedValue(revision)
    stores.novels.acceptChapterRevision = vi.fn(async () => {
      stores.novels.updateChapter('novel-1', 'chapter-1', { content: proposed })
      const accepted = { ...revision, status: 'accepted', appliedAt }
      stores.novels.getChapterRevisions.mockResolvedValue([accepted])
      return accepted
    })
    expect(await session.acceptFindingBatch(before, batchEdits)).toBe(true)
    expect(stores.novels.proposeChapterRevision).toHaveBeenCalledOnce()
    expect(stores.novels.proposeChapterRevision).toHaveBeenCalledWith('novel-1', 'chapter-1', proposed, 'review',
      '一起修改 · 2 处', { expectedBaseContent: before })
    expect(stores.novels.acceptChapterRevision).toHaveBeenCalledWith('novel-1', 'chapter-1', 'batch', { edits: batchEdits })
    expect(session.content.value).toBe(proposed)
    expect(session.revisionHistory.value).toMatchObject([{ id: 'batch', status: 'accepted' }])
    expect(session.pendingRevisions.value).toEqual([])
    expect(chapter.versions).toHaveLength(1)
    expect(JSON.parse(chapter.versions[0].snapshot).content).toBe(before)
    expect(markAiAccepted).toHaveBeenCalledWith(2)
    expect(stores.style.recordAcceptedEdit.mock.calls.map(([entry]) => entry)).toMatchObject([
      { revisionId: 'batch:0', aiText: '少年', finalText: '那个少年', now: appliedAt },
      { revisionId: 'batch:1', aiText: '停留', finalText: '等着', now: appliedAt },
    ])
  })

  it('一起修改采纳失败时关闭刚建的候选，正文不变', async () => {
    const before = session.content.value
    const revision = { id: 'failed', status: 'pending' }
    stores.novels.proposeChapterRevision = vi.fn().mockResolvedValue(revision)
    stores.novels.getChapterRevisions.mockResolvedValue([revision])
    stores.novels.acceptChapterRevision = vi.fn().mockRejectedValue(new Error('写盘失败'))
    stores.novels.rejectChapterRevision.mockImplementation(async () => { revision.status = 'rejected' })
    await expect(session.acceptFindingBatch(before, batchEdits)).rejects.toThrow('写盘失败')
    expect(stores.novels.rejectChapterRevision).toHaveBeenCalledWith('failed')
    await session.refreshRevision()
    expect(session.pendingRevisions.value).toEqual([])
    expect(session.content.value).toBe(before)
    expect(chapter.content).toBe(before)
    expect(chapter.versions).toEqual([])
  })

  it('does not record a chapter achievement for a title or text still in the editor', async () => {
    session.title.value = '新章名'
    session.content.value = ' \n'
    await flushPromises()
    let release!: () => void
    saveFormal.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    const saving = session.saveTitle()
    await flushPromises()
    session.content.value = '保存标题期间才写下的正文。'
    release()
    await expect(saving).resolves.toBe(true)
    expect(useOnboardingStore().state.achieved).toEqual([])
    await expect(session.saveNow()).resolves.toBe(true)
    expect(useOnboardingStore().state.achieved).toEqual(['first_chapter_saved'])
  })

  it('does not retire newer input typed while the formal save is pending', async () => {
    session.content.value = '开始保存的正文。'
    await flushPromises()
    let release!: () => void
    saveFormal.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    const saving = session.saveNow()
    await flushPromises()
    session.content.value = '保存期间继续写下的新正文。'
    await vi.advanceTimersByTimeAsync(300)
    release()
    await expect(saving).resolves.toBe(true)
    expect(rows.find(row => row.status === 'active')?.payload?.content).toBe('保存期间继续写下的新正文。')
    await expect(session.saveNow()).resolves.toBe(true)
    await expect(session.saveNow()).resolves.toBe(true)
    expect(chapter.content).toBe('保存期间继续写下的新正文。')
    expect(rows.filter(row => row.status === 'active')).toEqual([])
  })

  it('切章等正文落盘超过静默期也不启动预热，保存失败后解除等待', async () => {
    session.content.value = '切章前最后一句。'
    let fail!: (reason: Error) => void
    saveFormal.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject }))
    const saving = session.saveNow()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(1500)
    expect(reviewWarmupDelay()).toBeGreaterThan(0)
    fail(new Error('磁盘写入失败'))
    await expect(saving).rejects.toThrow('磁盘写入失败')
    expect(reviewWarmupDelay()).toBe(0)
  })

  it('serializes an automatic save overlapping a manual save', async () => {
    session.content.value = '自动与手动保存重叠的正文。'
    await flushPromises()
    let release!: () => void
    saveFormal.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    const automatic = session.saveNow()
    await flushPromises()
    const manual = session.saveNow()
    await flushPromises()
    release()
    await expect(Promise.all([automatic, manual])).resolves.toEqual([true, true])
    expect(saveFormal).toHaveBeenCalledTimes(1)
    expect(rows.filter(row => row.status === 'active')).toEqual([])
  })

  it('关窗遇到正在提交的正文要等待原保存，不提前放行或重复提交', async () => {
    session.content.value += '仍在保存。'
    await flushPromises()
    let release!: () => void
    saveFormal.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    const writing = session.saveNow()
    await flushPromises()
    expect(session.saved.value).toBe(false)
    const closed = vi.fn()
    const closing = flushEditorDrafts().then(closed)
    await flushPromises()
    expect(closed).not.toHaveBeenCalled()
    release()
    await Promise.all([writing, closing])
    expect(closed).toHaveBeenCalledOnce()
    expect(saveFormal).toHaveBeenCalledOnce()
    expect(rows[0].status).toBe('discarded')
  })

  it('合并恢复草稿写入：300 毫秒内的连续输入只写一次草稿', async () => {
    const save = stores.workspace.saveEditorDraft as ReturnType<typeof vi.fn>
    for (const text of ['一', '一二', '一二三', '一二三四']) {
      session.content.value = text
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(save).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(300)
    expect(save).toHaveBeenCalledTimes(1)
    expect(rows.find(row => row.status === 'active')?.payload?.content).toBe('一二三四')
  })

  it('正文修改后保存清空旧审校，不投影整书；只改标题仍按签名决定是否保留', async () => {
    const version = vi.spyOn(reviewVersions, 'buildReviewContextVersion').mockReturnValue('ctx')
    chapter.contentReviewSignature = reviewVersions.buildChapterReviewSignature(chapter.content, 'ctx')
    session.title.value = '新渡口'
    await session.saveTitle()
    expect(chapter.contentReviewSignature).toBe(reviewVersions.buildChapterReviewSignature(chapter.content, 'ctx'))
    version.mockReturnValue('changed')
    session.title.value = '另一个渡口'
    await session.saveTitle()
    expect(chapter.contentReviewSignature).toBe('')
    expect(version).toHaveBeenCalledTimes(2)

    chapter.contentReviewSignature = reviewVersions.buildChapterReviewSignature(chapter.content, 'changed')
    session.content.value = '林澈在岸边等候。'
    await session.saveNow()
    expect(chapter.contentReviewSignature).toBe('')
    expect(version).toHaveBeenCalledTimes(2)
  })

  it('等草稿时正文被同步为同一份，须再次验证审校依据', async () => {
    const version = vi.spyOn(reviewVersions, 'buildReviewContextVersion').mockReturnValue('current')
    session.content.value = '同步的新内容。'
    const saving = session.saveNow()
    chapter.content = session.content.value
    chapter.contentReviewSignature = reviewVersions.buildChapterReviewSignature(chapter.content, 'old')
    await expect(saving).resolves.toBe(true)
    expect(version).toHaveBeenCalledTimes(1)
    expect(chapter.contentReviewSignature).toBe('')
  })

  it('审校签名跟随停笔快照，保存前立即追上实时正文', async () => {
    const before = session.reviewSignature.value
    session.content.value = '林澈在渡口等候，雨下大了。'
    await flushPromises()
    expect(session.stale.value).toBe(true)
    expect(session.reviewSignature.value).toBe(before)
    await vi.advanceTimersByTimeAsync(300)
    expect(session.stale.value).toBe(false)
    expect(session.reviewSignature.value).not.toBe(before)
    session.content.value = '林澈在渡口等候，雨停了。'
    const saving = session.saveNow()
    expect(session.stale.value).toBe(false)
    await expect(saving).resolves.toBe(true)
    expect(chapter.content).toBe('林澈在渡口等候，雨停了。')
  })

  it('保存期间的输入不会被保存结果覆盖，并排入下一次保存', async () => {
    session.content.value = '第一版正文。'
    await vi.advanceTimersByTimeAsync(300)
    let release!: () => void
    saveFormal.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    const saving = session.saveNow()
    await flushPromises()
    expect(session.saving.value).toBe(true)
    session.content.value = '第一版正文。保存时接着写。'
    release()
    await expect(saving).resolves.toBe(true)
    expect(chapter.content).toBe('第一版正文。')
    expect(session.content.value).toBe('第一版正文。保存时接着写。')
    expect(session.saved.value).toBe(false)
    await vi.advanceTimersByTimeAsync(5300)
    expect(chapter.content).toBe('第一版正文。保存时接着写。')
  })
})
