// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, reactive, ref, watchEffect } from 'vue'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { applyEditorDraftCommand } from '@/services/editorRecovery'
import type { EditorDraft, EditorDraftCommand } from '@/types/editorRecovery'
import { useChapterSession } from './useChapterSession'
import { useOnboardingStore } from '@/stores/onboarding'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import * as reviewVersions from '@/services/reconstructionReviewVersion'
import { buildV3DenseVisualFixture } from '@/test/v3DenseVisualFixture'

const stores = vi.hoisted(() => ({ novels: {} as any, workspace: {} as any,
  style: { recordAuthoredText: vi.fn(), recordAcceptedEdit: vi.fn(), recordRejected: vi.fn() } }))
vi.mock('@/stores/novel', () => ({ useNovelStore: () => stores.novels }))
vi.mock('@/stores/knowledge', () => ({ useKnowledgeStore: () => ({ knowledgeBases: [] }) }))
vi.mock('@/stores/reconstructionWorkspace', () => ({ useReconstructionWorkspaceStore: () => stores.workspace }))
vi.mock('@/stores/styleLearning', () => ({ useStyleLearningStore: () => stores.style }))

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
    chapter = reactive({ id: 'chapter-1', title: '渡口', content: '林澈在渡口等候。', chapterIndex: 0, status: 'writing', wordCount: 8 })
    const novel = reactive({ id: 'novel-1', chapters: [chapter], chapterPlans: [], settings: {}, writingStyle: {} })
    saveFormal = vi.fn().mockResolvedValue(undefined)
    stores.novels = {
      getNovel: () => novel,
      getChapterRevisions: vi.fn().mockResolvedValue([]),
      updateChapter: vi.fn((_owner, _id, patch) => { Object.assign(chapter, patch); return true }),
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
    expect(session.drafts.value).toEqual([])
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
      'user', '作者改写后采纳', { selection: original.selection, expectedBaseContent: original.baseContent })
    expect(stores.novels.acceptChapterRevision).toHaveBeenCalledWith('novel-1', 'chapter-1', 'edited')
    expect(stores.novels.rejectChapterRevision).toHaveBeenCalledWith('original')
    expect(session.content.value).toBe(edited.proposedContent)
    expect(stores.style.recordAcceptedEdit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      revisionId: 'original', aiText: '冒雨在', finalText: '撑伞在',
    }))
    expect(stores.style.recordRejected).not.toHaveBeenCalled()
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
