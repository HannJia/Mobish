import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { characterStateFixture, knowledgeCandidate, stateTestTime as now } from '@/test/characterStateFixture'
import { confirmTestContractCards } from '@/test/contractCardsFixture'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { countNovelWords } from '@/utils/format'
import { countKeptMentions, currentBookText, findBookTextPlaces, type BookTextPlace } from './bookTextReplace'
import { fieldOccurrences } from './replaceOccurrences'
import { buildReviewContext, buildWritingContext } from './context'
import { buildChapterReviewInput } from './chapterReviewInput'
import { projectChapterReview } from './chapterReviewProjection'
import { materializeReviewContexts } from './reviewContextPlan'
import { captureSkeletonBaselines } from './creationDraft'
import { creationDirectionSignature } from './creationTransactions'
import { creationUpstreamReminder, recordCreationUpstreamCheck } from './creationUpstreamChecks'
import { createChapterSourceBinding, getChapterSummaryStatus } from './derivedSources'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { createCreationDraftFromNovel, syncCreationDraftPlanning } from './reconstructionCreation'
import { buildScenePlanningPrompt, getApprovedPlanning } from './reconstructionPlanning'
import { contractCardConfirmed, contractCards } from './storyContract'
import { acceptStoryChange } from './storyDecisions'
import { writingAdviceReferenceVersion } from './writingAdviceSource'
import { validateReconstructionCreationDraft } from './reconstructionBackupValidation'
import * as repository from './storyAggregate'

const from = '林澈', to = '周启山'
function book() {
  const { novel, store } = characterStateFixture()
  novel.title = from + '传'
  novel.synopsis = from + '和' + from
  novel.outline = from + '追查旧案'
  novel.settings.coreConflict.mainConflict = from + '要查明真相'
  novel.settings.worldBuilding.specialRules = from + '不能离城'
  novel.writingStyle.sampleRules = '跟随' + from
  novel.volumes = [0, 1].map(i => ({ id: 'v' + i, volumeIndex: i, title: from + '卷', theme: '悬疑',
    summary: from + '进城', keyTurningPoints: from + '失踪', characterChanges: from + '醒悟', estimatedChapters: 2, estimatedWordCount: 1 }))
  novel.chapterPlans = [1, 0].map(i => ({ id: 'p' + i, horizon: 'next', title: from + '回家', objective: from + '破案',
    summary: from + '入城', beats: [from + '遇险'], targetChapterStart: i, targetChapterEnd: i, relatedArcIds: [], relatedEventIds: [],
    status: 'planned', source: 'user', createdAt: now, updatedAt: now }))
  novel.chapterPlans[0].outline = { plot: from + '入城', keyEvents: [from + '遇险'], endingState: from + '脱险',
    castCharacterIds: ['person-0'], mustHappen: [from + '回家'], withheldReveals: [{ content: from + '的身世', untilChapterNumber: 3 }] }
  const [first, second] = novel.chapters
  for (const chapter of novel.chapters) chapter.status = 'writing'
  first.title = from + '出城'
  first.status = 'completed'
  first.contentReviewSignature = 'old'
  first.summary = from + '出城'
  first.summarySource = createChapterSourceBinding(first, first.summary, 'ai', now)
  second.sceneNotes = [{ id: 'note', source: 'user', title: '重逢', content: from + '来访', createdAt: now, updatedAt: now }]
  first.contentReview = from + '的审校意见'
  novel.chatHistory.push({ id: 'chat', role: 'user', content: from, timestamp: now })
  novel.characters[0].relationships = [{ targetId: 'person-1', targetName: '苏禾', relation: from + '的朋友' }]
  novel.characters[1].relationships = [{ targetId: 'person-0', targetName: from, relation: '朋友' }]
  novel.eventLog.push({ id: 'event', title: from + '的信', type: '伏笔', characters: [from, 'person-0'],
    chapterIndex: 0, description: from + '来信', evidence: from, timestamp: now })
  novel.dataPanels.push({ id: 'item', name: from, category: '角色', relatedKeywords: [from], fields: [
    { id: 'f', name: '住址', value: from + '家', unit: '', note: '' }], createdAt: now, updatedAt: now })
  novel.secretSettings = [{ id: 'secret', content: from + '的身世', visibility: { mode: 'from-chapter', chapter: 2 }, updatedAt: now }]

  let draft = createCreationDraftFromNovel(novel, now)
  draft.contract = confirmTestContractCards({ ...draft.contract, approval: 'approved', endingDirection: from + '回家' }, now)
  draft.approval = { contract: 'approved', skeleton: 'approved', 'volume-outline': 'approved', 'chapter-outline': 'approved' }
  draft.selectedSkeletonId = 'selected'
  draft.skeletons = [{ id: 'selected', title: '回家', premise: from, promise: '真相', logline: '归程', ending: '破案',
    beats: [{ id: 'beat', title: '发现', description: from, relatedCharacterIds: [], relatedPlotlineIds: [], kind: 'opening' }],
    approval: 'approved', updatedAt: now }]
  draft = captureSkeletonBaselines(draft, now, () => 'initial')
  draft = syncCreationDraftPlanning(draft, novel, now)
  for (const row of [...draft.volumes, ...draft.chapterPlans]) row.approval = 'approved'
  draft.chapterPlans[1].objective = from + '追踪' + from
  draft.chapterPlans[1].endingState = from + '的悬念'
  draft.chapterPlans[1].scenePlanIds = ['scene']
  draft.scenePlans = [{ id: 'scene', chapterPlanId: 'chapter-plan:p0', order: 1, title: '遇险', purpose: from,
    requiredActions: [from], informationChanges: [], outputState: from, status: 'planned', approval: 'approved' }]
  draft.acceptedOutline = { contentSignature: buildAnalysisSourceVersionId(novel.outline),
    directionSignature: creationDirectionSignature(draft), confirmedAt: now }
  for (const stage of ['skeleton', 'outline', 'volume-outline'] as const) draft = recordCreationUpstreamCheck(draft, novel, stage, now)
  const workspace = useReconstructionWorkspaceStore()
  workspace.setCreationDraft(novel.id, draft)
  const current = () => workspace.getCreationDraft(novel.id)!
  const find = () => findBookTextPlaces(novel, current(), from, to)
  return { novel, store, current, find }
}

function edits(places: BookTextPlace[], undo = false) {
  return places.map(place => ({ key: place.key, copies: place.copies.map(({ key, before, after }) =>
    ({ key, expected: undo ? after : before, next: undo ? before : after })) }))
}

describe('全书替换', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(repository, 'readStoryAggregate').mockResolvedValue({ novel: null, workspace: { candidates: [], reviewFindings: [], canonMutations: [] } })
    vi.spyOn(repository, 'saveStoryAggregate').mockResolvedValue(undefined)
  })
  afterEach(() => vi.restoreAllMocks())

  it('按章号列出，合并各份文字，只有场景规划命中也可替换', () => {
    const { novel, current, find } = book()
    const places = find()
    expect(places.slice(0, 3).map(row => [row.label, row.count])).toEqual([['书名', 1], ['作品简介', 2], ['总纲', 1]])
    expect(places.filter(row => row.label === '第 1 卷 · 概要').map(row => row.copies.length)).toEqual([2])
    expect(places.find(row => row.label === '第 2 章章纲 · 概要')!.copies).toHaveLength(3)
    const goals = places.filter(row => row.label.endsWith('章纲 · 目标'))
    expect(goals.map(row => row.label)).toEqual(['第 1 章章纲 · 目标', '第 2 章章纲 · 目标'])
    expect(goals[0]).toMatchObject({ count: 1, before: '林澈破案', after: '周启山破案' })
    expect(goals[0].copies[1].after).toBe('周启山追踪周启山')
    novel.chapterPlans![1].objective = '破案'
    expect(find().find(row => row.key === goals[0].key)).toMatchObject({ before: '林澈追踪林澈', count: 2, separable: true })
    expect(findBookTextPlaces(novel, current(), '', to)).toEqual([])
    expect(findBookTextPlaces(novel, current(), from, from)).toEqual([])
    novel.synopsis = 'Aa aaa https://example.org/aa'
    expect(findBookTextPlaces(novel, current(), 'aa', 'B', () => true)[0]).toMatchObject({
      count: 1, after: 'Aa Ba https://example.org/aa', separable: false,
    })
  })

  it('网址里的白河不占序号，可以只换第二处，也可以两处都保留', () => {
    const { novel, current } = book()
    novel.outline = 'https://example.org/白河，白河渡口的巡河使白河'
    expect(fieldOccurrences(novel.outline, '')).toEqual([])
    expect(fieldOccurrences(novel.outline, '白河')).toEqual([novel.outline.indexOf('白河渡口'), novel.outline.lastIndexOf('白河')])
    const [all] = findBookTextPlaces(novel, current(), '白河', '白砚')
    const [place] = findBookTextPlaces(novel, current(), '白河', '白砚', (key, nth) => key === all.key && nth === 0)
    expect(place).toMatchObject({ key: all.key, separable: true, count: 1, after: 'https://example.org/白河，白河渡口的巡河使白砚' })
    expect(findBookTextPlaces(novel, current(), '白河', '白砚', () => true)).toEqual([])
  })

  it('契约和作品设定里的主要矛盾相同时，两份只换第二处，撤销后逐份还原', async () => {
    const { novel, store, current } = book()
    const before = '宋迟要守住白河渡口，巡河使白河要把渡口收归河府'
    const after = '宋迟要守住白河渡口，巡河使白砚要把渡口收归河府'
    current().contract.centralConflict = before
    novel.settings.coreConflict.mainConflict = before
    const conflicts = () => [current().contract.centralConflict, novel.settings.coreConflict.mainConflict]
    const places = findBookTextPlaces(novel, current(), '白河', '白砚', (_, nth) => nth === 0)
    expect(places[0]).toMatchObject({ separable: true, count: 1, before, after })
    expect(places[0].copies.map(copy => copy.after)).toEqual([after, after])
    await store.replaceBookText(novel.id, { places: edits(places), chapters: [] }, '全书替换前版本')
    expect(conflicts()).toEqual([after, after])
    await store.replaceBookText(novel.id, { places: edits(places, true), chapters: [] }, '撤销全书替换前版本')
    expect(conflicts()).toEqual([before, before])
  })

  it('主要矛盾的两份原文不同，即使处数相同也只能整条换', () => {
    const { novel, current } = book()
    current().contract.centralConflict = '白河守住白河渡口'
    novel.settings.coreConflict.mainConflict = '白河渡口等来了白河'
    const [place] = findBookTextPlaces(novel, current(), '白河', '白砚', () => true)
    expect(place).toMatchObject({ separable: false, count: 2, after: '白砚守住白砚渡口' })
    expect(place.copies.map(copy => copy.after)).toEqual(['白砚守住白砚渡口', '白砚渡口等来了白砚'])
  })

  it('正文和资料一起写入，确认仍有效，撤销逐份还原', async () => {
    const { novel, store, current, find } = book()
    const places = find()
    const chapters = novel.chapters.map(({ id, content }) => ({ chapterId: id, expected: content, next: content.split(from).join(to) }))
    const original = JSON.parse(JSON.stringify([novel, current()]))
    const saved = await store.replaceBookText(novel.id, { places: edits(places), chapters }, '全书替换前版本')
    expect(repository.saveStoryAggregate).toHaveBeenCalledTimes(1)
    expect(saved.placeKeys).toEqual(places.map(row => row.key))
    expect(find()).toEqual([])
    for (const place of places) expect(currentBookText(novel, current(), place.key)).toEqual(
      place.copies.map(({ key, after }) => ({ key, text: after })))
    for (const chapter of novel.chapters) {
      expect(chapter.wordCount).toBe(countNovelWords(chapter.content))
      const contexts = [buildWritingContext(novel, chapter, 32000, current(), [], [], []),
        buildReviewContext(novel, chapter, chapter.content, 32000, undefined, current(), [], [], [])]
      for (const context of contexts) for (const text of Object.values(context)) expect(text).not.toContain(from)
    }
    expect(novel.currentWordCount).toBe(novel.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0))
    expect(novel.chapters[0]).toMatchObject({ status: 'completed', contentReviewSignature: '', contentReview: from + '的审校意见' })
    expect(getChapterSummaryStatus(novel.chapters[0])).toBe('current')
    expect(novel.characters[1].relationships[0].targetName).toBe(to)
    expect(novel.eventLog[0]).toMatchObject({ characters: [to, 'person-0'], evidence: from })
    expect(novel.chatHistory[0].content).toBe(from)
    for (const row of [novel.chapters[0], novel.volumes[0], novel.chapterPlans![0]]) expect(row.versions![0].snapshot).toContain(from)
    expect(current().skeletonHistory![0].snapshot.premise).toBe(from)
    function check() {
      const draft = current()
      validateReconstructionCreationDraft(draft)
      expect(contractCards.every(card => contractCardConfirmed(draft.contract, card.id))).toBe(true)
      expect(draft.acceptedOutline).toMatchObject({ contentSignature: buildAnalysisSourceVersionId(novel.outline),
        directionSignature: creationDirectionSignature(draft) })
      for (const stage of ['skeleton', 'outline', 'volume-outline'] as const) expect(creationUpstreamReminder(draft, novel, stage)).toBeUndefined()
      expect(getApprovedPlanning(draft, 0, novel)!.chapters[0].scenes).toHaveLength(1)
    }
    check()
    await store.replaceBookText(novel.id, { places: edits(places, true), chapters: chapters.map(({ chapterId, expected, next }) =>
      ({ chapterId, expected: next, next: expected })) }, '撤销全书替换前版本')
    check()
    const withoutHistory = (value: unknown) => JSON.parse(JSON.stringify(value, (key, item) =>
      ['updatedAt', 'createdAt', 'versions', 'provenance', 'referenceHistory', 'skeletonHistory', 'revisionId',
        'contentReviewSignature', 'contentReviewCoverage'].includes(key) ? undefined : item))
    expect(withoutHistory([novel, current()])).toEqual(withoutHistory(original))
  })

  it('已经过期的确认和总结仍过期', async () => {
    const { novel, store, current, find } = book()
    const draft = current(), chapter = novel.chapters[0]
    draft.contract.centralConflict += '改动'
    novel.outline += '改动'
    chapter.summary += '改动'
    novel.chapterPlans![1].objective += '改动'
    await store.replaceBookText(novel.id, { places: edits(find()), chapters: [
      { chapterId: chapter.id, expected: chapter.content, next: to }] }, '全书替换前版本')
    expect(contractCardConfirmed(current().contract, 'conflict')).toBe(false)
    expect(current().acceptedOutline!.contentSignature).not.toBe(buildAnalysisSourceVersionId(novel.outline))
    expect(current().acceptedOutline!.directionSignature).not.toBe(creationDirectionSignature(current()))
    expect(creationUpstreamReminder(current(), novel, 'volume-outline')!.changed).toEqual(['contract', 'outline'])
    expect(getApprovedPlanning(current(), 0, novel)!.chapters).toEqual([])
    expect(getChapterSummaryStatus(chapter)).toBe('stale')
  })

  it('契约记录只留在审校标识里，不发给模型', () => {
    const { novel, current } = book(), draft = current(), chapter = novel.chapters[0]
    const advice = () => writingAdviceReferenceVersion(novel, chapter, draft)
    const baseline = advice()
    const history = [{ cardId: 'conflict', signature: '["旧案记录"]', savedAt: now }]
    draft.contract.cardHistory = history
    expect(advice()).toBe(baseline)
    expect(JSON.stringify(buildWritingContext(novel, chapter, 8000, draft, [], [], []))).not.toContain('旧案记录')
    expect(buildScenePlanningPrompt(draft, 'chapter-plan:p0', [])).not.toContain('旧案记录')
    // 让原契约完整落在审校的篇幅内，按旧格式逐字拼回修改记录。
    novel.chapterPlans = []
    // 数据条目按检索相关度排序，分数会随契约文字变，不便逐字比。
    novel.dataPanels = []
    const { updatedAt: _date, approval: _approval, cardConfirmations: _cards, ...contract } = draft.contract
    const { cardHistory: _history, ...plain } = draft.contract
    const before = { ...draft, contract: plain }
    const content = JSON.stringify(getApprovedPlanning(before, 0, novel)!.contract)
    const parts = materializeReviewContexts(chapter.content, text => {
      const context = buildReviewContext(novel, chapter, text, undefined, undefined, before, [], [], [])
      for (const field of ['chapterGuidance', 'structuredState', 'outline'] as const) {
        expect(context[field]).toContain(content)
        context[field] = context[field]!.replace(content, JSON.stringify(contract))
      }
      return context
    })
    const review = projectChapterReview(novel, chapter, { creationDraft: draft })
    expect(review.buildContext(chapter.content)).toEqual(parts[0].context)
    expect(review.contextVersion).toBe(buildAnalysisSourceVersionId(JSON.stringify({ chapter: [chapter.id, 0],
      parts, localBlock: review.localBlock, alerts: review.alerts })))
    // 标识照旧，发给模型的那份不带修改记录。
    const input = buildChapterReviewInput(novel, chapter, { creationDraft: draft })
    expect(input.contextVersion).toBe(review.contextVersion)
    expect(JSON.stringify(input.buildContext(chapter.content))).not.toContain('旧案记录')
    expect(input.buildContext(chapter.content)).toEqual(buildChapterReviewInput(novel, chapter, { creationDraft: before }).buildContext(chapter.content))
  })

  it('按条统计有效的故事变化，正文改过后保留原始记录和证据', async () => {
    const { novel, store } = characterStateFixture()
    const candidate = knowledgeCandidate(novel, 1)
    const aggregate: repository.StoryAggregate = { novel, workspace: { candidates: [candidate], reviewFindings: [], canonMutations: [] } }
    acceptStoryChange(aggregate, candidate.id, now)
    const records = aggregate.workspace.canonMutations
    expect(countKeptMentions(novel, records, from)).toBe(1)
    const previous = JSON.stringify(records)
    vi.mocked(repository.readStoryAggregate).mockResolvedValue(aggregate)
    const chapter = novel.chapters[1]
    await store.replaceBookText(novel.id, { chapters: [{ chapterId: chapter.id, expected: chapter.content, next: to }],
      places: edits(findBookTextPlaces(novel, undefined, from, to)) }, '全书替换前版本')
    const saved = vi.mocked(repository.saveStoryAggregate).mock.calls[0][0].workspace.canonMutations
    expect(JSON.stringify(saved)).toBe(previous)
    expect(countKeptMentions(novel, saved, from)).toBe(0)
  })
})
