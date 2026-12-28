import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createChapterSourceBinding, getCurrentChapterSummary, getChapterSummaryStatus } from '@/services/derivedSources'
import { createPinia, setActivePinia } from 'pinia'
import { createNovelDraft, useNovelStore } from '@/stores/novel'
import { useKnowledgeStore } from '@/stores/knowledge'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { bindStoryProposalSource } from '@/services/storyProposalSource'
import { chapterPlanningSourceVersion, type ChapterPlanInput } from '@/services/storyPlanTransactions'
import { findBookTextPlaces } from '@/services/bookTextReplace'
import { createCreationDraftFromNovel } from '@/services/reconstructionCreation'
import { projectStoryTime, recordStoryTime } from '@/services/storyTime'
import * as storyAggregate from '@/services/storyAggregate'
import * as chapterRevisions from '@/services/db/chapterRevisions'
import * as reviewProjection from '@/services/chapterReviewProjection'
import { INSPIRATION_KB_DESC } from '@/services/chatKnowledgeDocument'

describe('novels with bound discussion libraries', () => {
  beforeEach(() => setActivePinia(createPinia()))
  afterEach(() => vi.restoreAllMocks())

  function setup() {
    const novels = useNovelStore()
    const knowledge = useKnowledgeStore()
    const base = knowledge.createKB('待命名', INSPIRATION_KB_DESC)
    const note = knowledge.addEntry(base.id, { title: '灵感讨论笔记', content: '旧港设定', category: '地点', summary: '', tags: [] })!
    const form = { genre: 'fantasy', subGenre: 'xuanhuan', tags: [], targetWordCountMin: 20, targetWordCountMax: 30,
      workingTitle: '旧港', writingStyle: novels.defaultWritingStyle(), settings: novels.defaultSettings(), knowledgeBaseIds: [base.id] }
    return { novels, knowledge, base, note, form }
  }

  it.each(['add', 'publish'])('renames a bound discussion library during %s creation after a valid title is set', method => {
    const { novels, knowledge, base, note, form } = setup()
    const draft = createNovelDraft(form)
    expect(knowledge.getKB(base.id)?.name).toBe('待命名')
    const novel = method === 'add' ? novels.addNovel(form) : novels.publishCreatedNovel(draft)
    expect(novel.knowledgeBaseIds).toEqual([base.id])
    expect(knowledge.getKB(base.id)?.name).toBe('旧港')
    expect(note.title).toBe('《旧港》讨论笔记')
    novels.updateTitle(novel.id, '新港')
    expect(knowledge.getKB(base.id)?.name).toBe('新港')
    expect(note.title).toBe('《新港》讨论笔记')
  })

  it('syncs a shelf rename only after the new title is committed', async () => {
    const { novels, knowledge, base, note, form } = setup()
    const novel = novels.publishCreatedNovel(createNovelDraft({ ...form, workingTitle: '' }))
    vi.spyOn(knowledge, 'flushPendingSaves').mockResolvedValue()
    vi.spyOn(storyAggregate, 'readStoryAggregate').mockResolvedValue({ novel: null, workspace: {
      candidates: [], reviewFindings: [], canonMutations: [], chapterReviews: [], aiRuns: [],
    } })
    const save = vi.spyOn(storyAggregate, 'saveStoryAggregate').mockRejectedValueOnce(new Error('synthetic disk failure'))
      .mockResolvedValueOnce()
    await expect(novels.updateTitleWithImpact(novel.id, '旧港')).rejects.toThrow('synthetic disk failure')
    expect(knowledge.getKB(base.id)?.name).toBe('待命名')
    expect(note.title).toBe('灵感讨论笔记')
    await expect(novels.updateTitleWithImpact(novel.id, '旧港')).resolves.toBe(true)
    expect(save).toHaveBeenCalledTimes(2)
    expect(knowledge.getKB(base.id)?.name).toBe('旧港')
    expect(note.title).toBe('《旧港》讨论笔记')
  })

  it('creates and renames a book safely when its bound library has not loaded', () => {
    const { novels, form } = setup()
    const novel = novels.addNovel({ ...form, knowledgeBaseIds: ['missing'] })
    expect(() => novels.updateTitle(novel.id, '新港')).not.toThrow()
    expect(novel.title).toBe('新港')
  })

  it('commits a chapter plan batch generated with a bound knowledge base', async () => {
    const { novels, knowledge, form } = setup()
    const novel = novels.addNovel(form)
    const workspace = useReconstructionWorkspaceStore()
    vi.spyOn(knowledge, 'flushPendingSaves').mockResolvedValue()
    vi.spyOn(storyAggregate, 'readStoryAggregate').mockResolvedValue({ novel: null, workspace: {
      candidates: [], reviewFindings: [], canonMutations: [], chapterReviews: [], aiRuns: [],
    } })
    const save = vi.spyOn(storyAggregate, 'saveStoryAggregate').mockResolvedValue()
    const planningSourceVersion = chapterPlanningSourceVersion(novel, workspace.getStoryMemories(novel.id), knowledge.knowledgeBases)
    const plan: ChapterPlanInput = {
      horizon: 'next', title: '调查旧港', objective: '找到旧港的登记册', summary: '', beats: [],
      targetChapterStart: 0, targetChapterEnd: 0, relatedArcIds: [], relatedEventIds: [], status: 'planned', source: 'ai',
    }
    const plans = [plan, { ...plan, title: '核对线索', targetChapterStart: 1, targetChapterEnd: 1 }]

    await novels.commitChapterPlanEdit(novel.id, { action: 'create-batch', planningSourceVersion, plans })

    expect(novel.chapterPlans).toMatchObject(plans)
    expect(save).toHaveBeenCalledTimes(1)
  })
})


describe('chapter deletion transactions', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(storyAggregate, 'readStoryAggregate').mockResolvedValue({ novel: null, workspace: {
      candidates: [], reviewFindings: [], canonMutations: [], chapterReviews: [], aiRuns: [],
    } })
    vi.spyOn(storyAggregate, 'saveStoryAggregate').mockResolvedValue()
  })
  afterEach(() => vi.restoreAllMocks())

  function book() {
    const store = useNovelStore()
    const novel = store.addNovel({ genre: 'fantasy', subGenre: 'xuanhuan', tags: [], targetWordCountMin: 20, targetWordCountMax: 30,
      writingStyle: store.defaultWritingStyle(), settings: store.defaultSettings() })
    const first = store.addChapter(novel.id, { title: '合成第一章', content: '甲推开城门。' })!
    const second = store.addChapter(novel.id, { title: '合成第二章', content: '乙离开渡口。' })!
    return { store, novel, first, second }
  }

  it('does not publish deletion until the aggregate is saved and rolls back a failure', async () => {
    const { store, novel, first } = book()
    const before = JSON.stringify(novel)
    let rejectSave!: (error: Error) => void
    vi.mocked(storyAggregate.saveStoryAggregate).mockImplementation(() => new Promise((_, reject) => { rejectSave = reject }))
    const pending = store.deleteChapter(novel.id, first.id)
    const outcome = expect(pending).rejects.toThrow('synthetic disk failure')
    expect(JSON.stringify(novel)).toBe(before)
    await vi.waitFor(() => expect(rejectSave).toBeTypeOf('function'))
    expect(JSON.stringify(novel)).toBe(before)
    rejectSave(new Error('synthetic disk failure'))
    await outcome
    expect(JSON.stringify(novel)).toBe(before)
    expect(useReconstructionWorkspaceStore().getImpactReports(novel.id)).toHaveLength(0)
  })

  it('explicitly refuses a locked deletion and an all-or-nothing clear', async () => {
    const { store, novel, first } = book()
    first.status = 'locked'
    await expect(store.deleteChapter(novel.id, first.id)).rejects.toThrow('锁定')
    await expect(store.clearChapters(novel.id)).rejects.toThrow('锁定')
    expect(novel.chapters).toHaveLength(2)
    expect(storyAggregate.saveStoryAggregate).not.toHaveBeenCalled()
  })

  it('uses an opening baseline and refuses a changed target before saving', async () => {
    const { store, novel, first } = book()
    const baseline = store.captureChapterDeletionBaseline(novel.id, first.id)
    store.updateChapter(novel.id, first.id, { content: '甲没有推开城门。' })
    await expect(store.deleteChapter(novel.id, first.id, baseline)).rejects.toThrow('变化')
    expect(novel.chapters).toHaveLength(2)
    expect(storyAggregate.saveStoryAggregate).not.toHaveBeenCalled()
  })

  it('returns false for duplicate and empty operations without another save', async () => {
    const { store, novel, first } = book()
    expect(await store.deleteChapter(novel.id, first.id)).toBe(true)
    expect(await store.deleteChapter(novel.id, first.id)).toBe(false)
    expect(storyAggregate.saveStoryAggregate).toHaveBeenCalledTimes(1)
    expect(await store.clearChapters(novel.id)).toBe(true)
    expect(await store.clearChapters(novel.id)).toBe(false)
    expect(storyAggregate.saveStoryAggregate).toHaveBeenCalledTimes(2)
  })
})

describe('novel store data panel integration', () => {
  beforeEach(() => setActivePinia(createPinia()))
  afterEach(() => vi.restoreAllMocks())

  function createBook(title: string) {
    const store = useNovelStore()
    const novel = store.addNovel({
      genre: 'fantasy', subGenre: 'xuanhuan', tags: [], targetWordCountMin: 20, targetWordCountMax: 30,
      writingStyle: store.defaultWritingStyle(), settings: store.defaultSettings(),
    })
    store.updateTitle(novel.id, title)
    return novel
  }

  function mockStoryPersistence() {
    vi.spyOn(storyAggregate, 'readStoryAggregate').mockResolvedValue({ novel: null, workspace: {
      candidates: [], reviewFindings: [], canonMutations: [], chapterReviews: [], aiRuns: [],
    } })
    vi.spyOn(storyAggregate, 'saveStoryAggregate').mockResolvedValue(undefined)
  }

  it('keeps each book writing mode independent', () => {
    const store = useNovelStore()
    const first = createBook('AI书')
    const second = createBook('人工书')
    store.setWritingMode(first.id, 'ai')
    store.setWritingMode(second.id, 'manual')
    expect(first.writingMode).toBe('ai')
    expect(second.writingMode).toBe('manual')
    store.setWritingMode(second.id, 'ai')
    store.setWritingMode(first.id, 'manual')
    expect(second.writingMode).toBe('ai')
  })

  it.each(['采纳修订', '恢复旧版本'])('第一章%s只撤本章定稿，第二章保留定稿', async action => {
    mockStoryPersistence()
    const store = useNovelStore(), novel = createBook('城门')
    const first = store.addChapter(novel.id, { content: '林澈进城。', summary: '林澈进了旧城。' })!
    const second = store.addChapter(novel.id, { content: '城门在他身后关上。' })!
    const revised = '林澈在城外停步。'
    if (action === '恢复旧版本') store.updateChapter(novel.id, first.id, { content: revised })
    for (const row of [first, second]) store.updateChapter(novel.id, row.id, { status: 'finalized', contentReviewSignature: 'old-review' })
    if (action === '采纳修订') {
      vi.spyOn(chapterRevisions, 'getChapterRevision').mockResolvedValue({
        id: 'revision', novelId: novel.id, chapterId: first.id, baseContent: first.content, proposedContent: revised,
        source: 'ai', status: 'pending', diff: '', reason: '', createdAt: first.createdAt, updatedAt: first.updatedAt,
      })
      await store.acceptChapterRevision(novel.id, first.id, 'revision')
    } else {
      await store.restoreChapterVersion(novel.id, first.id, first.versions![0].id)
    }
    expect(first).toMatchObject({ status: 'writing', contentReviewSignature: '' })
    expect(second).toMatchObject({ status: 'finalized', contentReviewSignature: '' })
  })

  it('binds author summaries, keeps old bindings after prose edits, and restores their original versions', async () => {
    vi.spyOn(storyAggregate, 'readStoryAggregate').mockResolvedValue({ novel: null, workspace: { candidates: [], reviewFindings: [], canonMutations: [] } })
    vi.spyOn(storyAggregate, 'saveStoryAggregate').mockResolvedValue()
    const store = useNovelStore(), novel = createBook('摘要来源')
    const chapter = store.addChapter(novel.id, { content: '林澈走进旧城。', summary: '林澈进城。' })!
    const binding = chapter.summarySource
    expect(binding?.origin).toBe('author')
    expect(getCurrentChapterSummary(chapter)).toBe('林澈进城。')
    store.updateChapter(novel.id, chapter.id, { content: '林澈离开旧城。' })
    expect(chapter.summarySource).toEqual(binding)
    expect(chapter.summary).toBe('林澈进城。')
    expect(getChapterSummaryStatus(chapter)).toBe('stale')
    const original = chapter.versions!.find(item => JSON.parse(item.snapshot).content === '林澈走进旧城。')!
    store.updateChapter(novel.id, chapter.id, { summary: '林澈出城。' })
    expect(getCurrentChapterSummary(chapter)).toBe('林澈出城。')
    await store.restoreChapterVersion(novel.id, chapter.id, original.id)
    expect(chapter.summarySource).toEqual(binding)
    expect(getCurrentChapterSummary(chapter)).toBe('林澈进城。')
    store.updateChapter(novel.id, chapter.id, { summary: '' })
    expect(chapter.summarySource).toBeUndefined()
    expect(getChapterSummaryStatus(chapter)).toBe('empty')
  })

  it('does not promote an unbound historical summary when restoring it', async () => {
    vi.spyOn(storyAggregate, 'readStoryAggregate').mockResolvedValue({ novel: null, workspace: { candidates: [], reviewFindings: [], canonMutations: [] } })
    vi.spyOn(storyAggregate, 'saveStoryAggregate').mockResolvedValue()
    const store = useNovelStore(), novel = createBook('待核对摘要')
    const chapter = store.addChapter(novel.id, { content: '作者正文。' })!
    store.updateChapter(novel.id, chapter.id, { summary: '历史总结。', summarySource: undefined })
    expect(getChapterSummaryStatus(chapter)).toBe('unverified')
    store.updateChapter(novel.id, chapter.id, { summary: '核对后的总结。' })
    const history = chapter.versions!.find(item => JSON.parse(item.snapshot).summary === '历史总结。')!
    await store.restoreChapterVersion(novel.id, chapter.id, history.id)
    expect(chapter.summary).toBe('历史总结。')
    expect(chapter.summarySource).toBeUndefined()
    expect(getCurrentChapterSummary(chapter)).toBe('')
  })

  it('预览后副本或正文有一处变化就不保存，锁定后也不能用旧预览替换', async () => {
    mockStoryPersistence()
    const store = useNovelStore(), novel = createBook('旧名')
    const chapter = store.addChapter(novel.id, { content: '旧名', title: '旧名', summary: '旧名' })!
    const draft = createCreationDraftFromNovel(novel, novel.updatedAt)
    useReconstructionWorkspaceStore().setCreationDraft(novel.id, draft)
    const find = () => findBookTextPlaces(novel, draft, '旧名', '新名')
    const places = find().map(place => ({ key: place.key,
      copies: place.copies.map(copy => ({ key: copy.key, expected: copy.before, next: copy.after })) }))
    const chapters = [{ chapterId: chapter.id, expected: '旧名', next: '新名' }]
    const save = () => store.replaceBookText(novel.id, { chapters, places }, '全书替换前版本')
    draft.contract.title = '再改'
    await expect(save()).rejects.toThrow('有内容在预览后变过，请重新预览。')
    draft.contract.title = '旧名'
    chapters[0].expected = '过期'
    await expect(save()).rejects.toThrow('有内容在预览后变过，请重新预览。')
    chapters[0].expected = '旧名'
    store.updateChapter(novel.id, chapter.id, { status: 'locked' })
    expect(find().some(row => row.area === 'chapter')).toBe(false)
    await expect(save()).rejects.toThrow('有内容在预览后变过，请重新预览。')
    await expect(store.replaceBookText(novel.id, { places, chapters: [] }, '全书替换前版本')).rejects.toThrow('重新预览')
    expect(storyAggregate.saveStoryAggregate).not.toHaveBeenCalled()
    expect(novel.title).toBe('旧名')
    expect(chapter).toMatchObject({ title: '旧名', content: '旧名', summary: '旧名' })
  })

  it('replaces several chapters in one transaction, keeping a version per chapter and the finished status of each chapter', async () => {
    vi.spyOn(storyAggregate, 'readStoryAggregate').mockResolvedValue({ novel: null, workspace: { candidates: [], reviewFindings: [], canonMutations: [] } })
    const save = vi.spyOn(storyAggregate, 'saveStoryAggregate').mockResolvedValue()
    const store = useNovelStore(), novel = createBook('全书替换')
    const first = store.addChapter(novel.id, { content: '林澈进城。' })!
    const second = store.addChapter(novel.id, { content: '林澈出城，林澈回头。' })!
    const third = store.addChapter(novel.id, { content: '林澈睡了。' })!
    store.updateChapter(novel.id, second.id, { status: 'completed', contentReviewSignature: 'old-review' })
    store.updateChapter(novel.id, third.id, { status: 'finalized' })
    const project = vi.spyOn(reviewProjection, 'projectChapterReview')
    const changed = await store.replaceChapterContents(novel.id, [
      { chapterId: first.id, expected: '林澈进城。', next: '林澄进城。' },
      { chapterId: second.id, expected: '林澈出城，林澈回头。', next: '林澄出城，林澈回头。' },
      { chapterId: third.id, expected: '林澈睡了。', next: '' },
    ], '全书替换前版本')
    const book = store.getNovel(novel.id)!
    const [one, two, three] = [first.id, second.id, third.id].map(id => book.chapters.find(chapter => chapter.id === id)!)
    expect(changed).toEqual([first.id, second.id, third.id])
    expect(project).not.toHaveBeenCalled()
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0][0].workspace.impactReports?.[0].reviewChapterIds).toEqual([first.id, second.id])
    expect([one.content, two.content, three.content]).toEqual(['林澄进城。', '林澄出城，林澈回头。', ''])
    // 作者选择保留完成状态：完成的章不回到写作中，但审校结果作废；替换成空正文的章回到草稿。
    expect([one.status, two.status, three.status]).toEqual(['writing', 'completed', 'draft'])
    expect(two.contentReviewSignature).toBe('')
    const kept = two.versions![two.versions!.length - 1]
    expect([kept.label, JSON.parse(kept.snapshot).content]).toEqual(['全书替换前版本', '林澈出城，林澈回头。'])
    await expect(store.replaceChapterContents(novel.id, [
      { chapterId: first.id, expected: '林澄进城。', next: '甲' },
      { chapterId: second.id, expected: '林澈出城，林澈回头。', next: '乙' },
    ], '全书替换前版本')).rejects.toThrow('正文已经变化')
    expect(store.getNovel(novel.id)!.chapters.find(chapter => chapter.id === first.id)!.content).toBe('林澄进城。')
  })

  it('全书替换和撤销都保留确认过的故事时间和有效的总结，原先失效的不会变有效', async () => {
    mockStoryPersistence()
    const store = useNovelStore(), novel = createBook('时间')
    const first = store.addChapter(novel.id, { content: '林澈进城。' })!
    const second = store.addChapter(novel.id, { content: '林澈出城。' })!
    const now = novel.updatedAt
    const confirm = (chapter: typeof first, id: string) => recordStoryTime(novel, { chapterId: chapter.id, chapterIndex: chapter.chapterIndex,
      content: chapter.content, mode: 'absolute', startDay: 1, endDay: 2, source: 'author' }, now, () => id)
    confirm(first, 'a'); confirm(second, 'b')
    for (const chapter of [first, second]) Object.assign(chapter, { summary: '赶路。', summarySource: createChapterSourceBinding(chapter, '赶路。', 'ai', now) })
    store.updateChapter(novel.id, second.id, { content: '林澈连夜出城。' })
    const known = () => [first, second].map(row => novel.chapters.find(chapter => chapter.id === row.id)!)
      .map(chapter => [projectStoryTime(novel, chapter).known, getChapterSummaryStatus(chapter)])
    const expected = [[true, 'current'], [false, 'stale']]
    expect(known()).toEqual(expected)
    const edits = [
      { chapterId: first.id, expected: '林澈进城。', next: '林墨进城。' },
      { chapterId: second.id, expected: '林澈连夜出城。', next: '林墨连夜出城。' },
    ]
    await store.replaceBookText(novel.id, { chapters: edits, places: [] }, '全书替换前版本')
    expect(known()).toEqual(expected)
    await store.replaceBookText(novel.id, { chapters: edits.map(edit => ({ ...edit, expected: edit.next, next: edit.expected })), places: [] }, '撤销')
    expect(known()).toEqual(expected)
  })

  it('少量替换与撤销只比较后续有正文的章节，锁定章不能改，仍可因前文失效', async () => {
    mockStoryPersistence()
    const store = useNovelStore(), novel = createBook('少量替换')
    const prefix = store.addChapter(novel.id, { content: '进城。', contentReviewSignature: 'keep' })!
    const first = store.addChapter(novel.id, { content: '抵达旧城。' })!
    const second = store.addChapter(novel.id, { content: '找到旧信。', summary: '找到旧信' })!
    const locked = store.addChapter(novel.id, { content: '城中落雨。', contentReviewSignature: 'old' })!
    store.addChapter(novel.id, { content: '  ' })
    store.updateChapter(novel.id, second.id, { status: 'reviewed' })
    store.updateChapter(novel.id, locked.id, { status: 'locked' })
    const edits = [
      { chapterId: second.id, expected: second.content, next: '寄出一封新信。' },
      { chapterId: first.id, expected: first.content, next: '' },
    ]
    const project = vi.spyOn(reviewProjection, 'projectChapterReview')
    await expect(store.replaceChapterContents(novel.id, [...edits,
      { chapterId: locked.id, expected: locked.content, next: '不能动' }], '全书替换前版本')).rejects.toThrow('已锁定')
    expect(storyAggregate.saveStoryAggregate).not.toHaveBeenCalled()
    await store.replaceChapterContents(novel.id, edits, '全书替换前版本')
    const book = () => store.getNovel(novel.id)!.chapters
    expect(book()[1].status).toBe('draft')
    expect(getCurrentChapterSummary(book()[2])).toBe('')
    expect(book()[3]).toMatchObject({ status: 'locked', content: '城中落雨。', contentReviewSignature: '' })
    await store.replaceChapterContents(novel.id, edits.map(({ chapterId, expected, next }) => (
      { chapterId, expected: next, next: expected })), '撤销全书替换前版本')
    expect(project.mock.calls.map(([, c]) => c.id)).toEqual([locked.id, locked.id, locked.id, locked.id])
    expect(book().map(c => c.content)).toEqual(['进城。', '抵达旧城。', '找到旧信。', '城中落雨。', '  '])
    expect(book()[0]).toMatchObject({ id: prefix.id, contentReviewSignature: 'keep' })
    expect(book()[2].status).toBe('reviewed')
    expect(getCurrentChapterSummary(book()[2])).toBe('找到旧信')
    expect(book()[2].versions?.slice(-2).map(v => v.label)).toEqual(['全书替换前版本', '撤销全书替换前版本'])
    const saves = vi.mocked(storyAggregate.saveStoryAggregate).mock.calls
    expect(saves.map(([a]) => a.workspace.impactReports?.slice(-1)[0]?.reviewChapterIds)).toEqual([
      [second.id, locked.id], [first.id, second.id, locked.id],
    ])
  })

  it('archives every inspiration message independently from assistant retention and clearing', () => {
    const store = useNovelStore()
    const first = createBook('灵感书')
    const second = createBook('另一本书')
    const messages = Array.from({ length: 65 }, (_, index) => ({
      id: `idea-${index}`, role: 'user' as const, content: `想法${index}`, timestamp: first.createdAt,
    }))
    store.setInspirationHistory(first.id, messages)
    messages[0].content = '调用方后来修改了内容'
    for (let index = 0; index < 60; index++) {
      store.addChatMessage(first.id, { id: `chat-${index}`, role: 'user', content: '正文阶段的问题', timestamp: first.createdAt })
    }
    expect(first.chatHistory).toHaveLength(50)
    expect(first.inspirationHistory).toHaveLength(65)
    expect(first.inspirationHistory?.[0].content).toBe('想法0')
    store.clearChatHistory(first.id)
    expect(first.chatHistory).toHaveLength(0)
    expect(first.inspirationHistory).toHaveLength(65)
    expect(second.inspirationHistory).toHaveLength(0)
    expect(second.chatHistory).toHaveLength(0)
  })

  it('rejects duplicate creates and changes relationships only through explicit edits', async () => {
    const store = useNovelStore()
    const book = createBook('关系测试')
  vi.spyOn(storyAggregate, 'readStoryAggregate').mockResolvedValue({ novel: null, workspace: { candidates: [], reviewFindings: [], canonMutations: [], chapterReviews: [], aiRuns: [] } })
  vi.spyOn(storyAggregate, 'saveStoryAggregate').mockResolvedValue()

    const target = await store.addCharacter(book.id, { name: '乙' })!
    const relation = { targetId: target.id, targetName: target.name, relation: '同事', dimension: 'allegiance' }
    const source = await store.addCharacter(book.id, { name: '甲', relationships: [relation] })!
    await expect(store.addCharacter(book.id, { name: '甲', relationships: [relation, { ...relation, relation: '合伙人' }] })).rejects.toThrow()
    expect(source.relationships).toEqual([relation])
    await store.updateCharacter(book.id, source.id, { relationships: [relation, { ...relation, relation: '合伙人', dimension: 'hierarchy' }] })
    expect(source.relationships.map(item => item.relation)).toEqual(['同事', '合伙人'])
    expect(book.characters).toHaveLength(2)
  })

  it('creates books with an explicit manual mode unless the author selected AI', () => {
    const manual = createBook('默认人工书')
    expect(manual.writingMode).toBe('manual')
    const store = useNovelStore()
    const ai = store.addNovel({ genre: 'fantasy', subGenre: 'xuanhuan', tags: [], targetWordCountMin: 20, targetWordCountMax: 30,
      writingStyle: store.defaultWritingStyle(), settings: store.defaultSettings(), writingMode: 'ai' })
    expect(ai.writingMode).toBe('ai')
    expect(manual.writingMode).toBe('manual')
  })

  it('batch-applies editable changes, rejects others, and keeps books isolated', async () => {
    mockStoryPersistence()
    const store = useNovelStore()
    const first = createBook('第一本书')
    const second = createBook('第二本书')
    const panel = (await store.addDataPanelItem(first.id, {
      name: '主角状态', category: '角色', relatedKeywords: ['主角'], fields: [
        { id: 'level', name: '等级', value: '1', unit: '级', note: '', type: 'number' },
        { id: 'coins', name: '金币', value: '10', unit: '枚', note: '', type: 'number' },
        { id: 'remaining', name: '剩余金币', value: '10', unit: '枚', note: '', type: 'formula', formula: '金币', autoCalculate: true },
      ],
    }))!
    const level = (await store.addDataPanelChange(first.id, {
      itemId: panel.id, fieldId: 'level', itemName: panel.name, fieldName: '等级', oldValue: '1', newValue: '2', reason: '正文明确升级', confidence: 'clear', chapterIndex: 0,
    }))!
    const coins = (await store.addDataPanelChange(first.id, {
      itemId: panel.id, fieldId: 'coins', itemName: panel.name, fieldName: '金币', oldValue: '10', newValue: '15', reason: '正文获得金币', confidence: 'clear', chapterIndex: 0,
    }))!

    expect(await store.applyDataPanelChanges(first.id, [level.id], { [level.id]: '3' })).toBe(1)
    expect(await store.rejectDataPanelChanges(first.id, [coins.id])).toBe(1)
    expect(panel.fields.find(field => field.id === 'level')?.value).toBe('3')
    expect(level.status).toBe('accepted')
    expect(coins.status).toBe('rejected')
    expect(second.dataPanels).toHaveLength(0)
    expect(second.dataPanelChanges).toHaveLength(0)
  })

  it('queues automation for confirmation and advances the rolling next plan', async () => {
    mockStoryPersistence()
    const store = useNovelStore()
    const novel = createBook('滚动计划测试')
    store.addChapter(novel.id, { title: '调查开始', content: '调查从矿区入口开始。' })
    const automationChapter = store.addChapter(novel.id, { title: '矿区回报', content: '矿工仍未找到。' })!
    novel.chapterPlans = [{
      id: 'current', horizon: 'next', title: '当前章节', objective: '完成当前目标', summary: '当前计划', beats: ['行动'],
      targetChapterStart: 0, targetChapterEnd: 0, relatedArcIds: [], relatedEventIds: [], status: 'active', source: 'user',
      createdAt: novel.createdAt, updatedAt: novel.updatedAt,
    }, {
      id: 'near', horizon: 'near', title: '进入矿区', objective: '找到失踪矿工', summary: '连续调查矿道', beats: ['问询', '入矿'],
      targetChapterStart: 1, targetChapterEnd: 4, relatedArcIds: [], relatedEventIds: [], status: 'planned', source: 'user',
      createdAt: novel.createdAt, updatedAt: novel.updatedAt,
    }]
    expect(store.completeChapterPlans(novel.id, 0)).toBe(1)
    expect(novel.chapterPlans[0].status).toBe('awaiting_review')
    const plan = store.ensureNextChapterPlan(novel.id, 0)
    expect(plan?.horizon).toBe('next')
    expect(plan?.targetChapterStart).toBe(1)
    expect(store.ensureNextChapterPlan(novel.id, 0)?.id).toBe(plan?.id)
    expect(novel.chapterPlans.filter(item => item.horizon === 'next' && ['planned', 'active'].includes(item.status))).toHaveLength(1)

    const panel = (await store.addDataPanelItem(novel.id, {
      name: '任务进度', category: '任务', relatedKeywords: ['矿工'], fields: [{
        id: 'days', name: '已过天数', value: '0', unit: '天', note: '', type: 'days', automationRules: [{
          id: 'rule', trigger: 'per_chapter', amount: 1, interval: 1, enabled: true,
        }],
      }],
    }))!
    expect(automationChapter.chapterIndex).toBe(1)
    expect(await store.queueAutomaticDataPanelChanges(novel.id, automationChapter.chapterIndex, automationChapter.content)).toBe(1)
    expect(novel.dataPanelChanges[0].status).toBe('pending')
    expect(panel.fields[0].value).toBe('0')
    await store.applyDataPanelChange(novel.id, novel.dataPanelChanges[0].id)
    expect(panel.fields[0].value).toBe('1')
  })

  it('confirms evidence-backed promises and goals without accepting stale text', async () => {
    // SQL/kernel durability is exercised in storyTransactions.test.ts.
    vi.spyOn(storyAggregate, 'readStoryAggregate').mockResolvedValue({ novel: null, workspace: { candidates: [], reviewFindings: [], canonMutations: [] } })
    vi.spyOn(storyAggregate, 'saveStoryAggregate').mockResolvedValue(undefined)
    const store = useNovelStore()
    const novel = createBook('期待核对')
    const chapter = store.addChapter(novel.id, { title: '第一章', volumeIndex: 0 })!
    store.updateChapter(novel.id, chapter.id, { content: '她留下了一封封存十年的密信，主角终于找到了入口。' })
    const plan = store.addChapterPlan(novel.id, {
      horizon: 'next', title: '找到入口', objective: '找到入口', summary: '', beats: [],
      targetChapterStart: chapter.chapterIndex, targetChapterEnd: chapter.chapterIndex,
      relatedArcIds: [], relatedEventIds: [], status: 'active', source: 'user',
    })!
    store.completeChapterPlans(novel.id, chapter.chapterIndex)
    const proposal = store.addStoryStateProposal(novel.id, {
      targetType: 'chapter_plan', targetId: plan.id, targetTitle: plan.title, field: 'status',
      oldValue: 'awaiting_review', newValue: 'completed', reason: '找到了入口', evidence: '主角终于找到了入口',
      chapterSource: bindStoryProposalSource(chapter, '主角终于找到了入口'),
      chapterIndex: chapter.chapterIndex, source: 'ai',
    })!
    const promise = store.addStoryStateProposal(novel.id, {
      targetType: 'event', targetId: 'draft:secret', targetTitle: '密信', field: 'create',
      oldValue: '', newValue: 'planted', reason: '未来揭开密信', evidence: '封存十年的密信',
      chapterSource: bindStoryProposalSource(chapter, '封存十年的密信'),
      eventDraft: { title: '密信', description: '未来揭开密信', evidence: '封存十年的密信',
        characters: [], relatedArcIds: [] }, chapterIndex: chapter.chapterIndex, source: 'ai',
    })!
    expect(await store.applyStoryStateProposal(novel.id, proposal.id)).toBe(true)
    expect(plan.status).toBe('completed')
    expect(useReconstructionWorkspaceStore().getImpactReports(novel.id)).toHaveLength(1)
    expect(useReconstructionWorkspaceStore().getImpactReports(novel.id)[0].changes[0]).toMatchObject({ target: { kind: 'plan', id: plan.id }, action: 'confirm', fields: ['status'] })
    expect(await store.applyStoryStateProposal(novel.id, promise.id)).toBe(true)
    expect(novel.eventLog.find(event => event.title === '密信')?.status).toBe('planted')
    expect(useReconstructionWorkspaceStore().getImpactReports(novel.id)).toHaveLength(2)
    expect(useReconstructionWorkspaceStore().getImpactReports(novel.id)[1].changes[0]).toMatchObject({ target: { kind: 'event' }, action: 'create', fields: ['$exists'] })

    const stale = store.addStoryStateProposal(novel.id, {
      targetType: 'event', targetId: 'draft:stale', targetTitle: '旧伏笔', field: 'create',
      oldValue: '', newValue: 'planted', reason: '', evidence: '封存十年的密信',
      chapterSource: bindStoryProposalSource(chapter, '封存十年的密信'),
      eventDraft: { title: '旧伏笔', description: '已过期', evidence: '封存十年的密信',
        characters: [], relatedArcIds: [] }, chapterIndex: chapter.chapterIndex, source: 'ai',
    })!
    store.updateChapter(novel.id, chapter.id, { content: '主角进入了城门。' })
    expect(await store.applyStoryStateProposal(novel.id, stale.id)).toBe(false)
    expect(novel.eventLog.some(event => event.title === '旧伏笔')).toBe(false)
    expect(useReconstructionWorkspaceStore().getImpactReports(novel.id)).toHaveLength(2)
  })

  it('keeps scans idempotent and applies multi-chapter changes in chronological order', async () => {
    mockStoryPersistence()
    const store = useNovelStore()
    const novel = createBook('数据顺序测试')
    const panel = (await store.addDataPanelItem(novel.id, {
      name: '能量核心', category: '资源', relatedKeywords: ['能量'], fields: [
        { id: 'energy', name: '能量', value: '1', unit: '级', note: '', type: 'number' },
      ],
    }))!
    const first = (await store.addDataPanelChange(novel.id, {
      itemId: panel.id, fieldId: 'energy', itemName: panel.name, fieldName: '能量',
      oldValue: '1', newValue: '2', reason: '第一章提升', confidence: 'clear', chapterIndex: 0,
    }))!
    const second = (await store.addDataPanelChange(novel.id, {
      itemId: panel.id, fieldId: 'energy', itemName: panel.name, fieldName: '能量',
      oldValue: '2', newValue: '3', reason: '第二章提升', confidence: 'clear', chapterIndex: 1,
    }))!

    expect(await store.applyDataPanelChanges(novel.id, [second.id, first.id])).toBe(2)
    expect(panel.fields[0].value).toBe('3')

    const third = (await store.addDataPanelChange(novel.id, {
      itemId: panel.id, fieldId: 'energy', itemName: panel.name, fieldName: '能量',
      oldValue: '3', newValue: '4', reason: '第三章提升', confidence: 'clear', chapterIndex: 2,
    }))!
    expect(await store.rejectDataPanelChange(novel.id, third.id)).toBe(true)
    expect(await store.addDataPanelChange(novel.id, {
      itemId: panel.id, fieldId: 'energy', itemName: panel.name, fieldName: '能量',
      oldValue: '3', newValue: '4', reason: '重复扫描', confidence: 'clear', chapterIndex: 2,
    })).toBeNull()
  })

  it('does not overwrite a field when the pending old value is stale', async () => {
    mockStoryPersistence()
    const store = useNovelStore()
    const novel = createBook('数据冲突测试')
    const panel = (await store.addDataPanelItem(novel.id, {
      name: '库存', category: '资源', relatedKeywords: [], fields: [
        { id: 'stock', name: '数量', value: '5', unit: '', note: '', type: 'number' },
      ],
    }))!
    const change = (await store.addDataPanelChange(novel.id, {
      itemId: panel.id, fieldId: 'stock', itemName: panel.name, fieldName: '数量',
      oldValue: '4', newValue: '6', reason: '过期建议', confidence: 'clear', chapterIndex: 0,
    }))!

    expect(await store.applyDataPanelChange(novel.id, change.id)).toBe(false)
    expect(panel.fields[0].value).toBe('5')
    expect(change.status).toBe('pending')
  })
})
