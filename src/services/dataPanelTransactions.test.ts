import { beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { createPinia, setActivePinia } from 'pinia'
import { useNovelStore } from '@/stores/novel'
import { characterStateFixture } from '@/test/characterStateFixture'
import type { Chapter, DataPanelChange, DataPanelField } from '@/types/novel'
import type { StoryAggregate } from './storyAggregate'
import { bindAuthorDataPanelProposalSource, bindDataPanelProposalSource, carryDataPanelReferences, dataPanelProposalSourceIsCurrent } from './dataPanelProposalSource'
import { buildDataMemoryProposals } from './dataPanelExtraction'
import { captureChapterAnalysisBaseline, commitChapterAnalysis } from './chapterAnalysisTransactions'
import { dataPanelProposalBlock } from './dataPanelProposalMutations'
import { captureDataClockBaseline, captureDataPanelBaseline, confirmDataChapterTime, confirmStoryTimeRelative, decideDataPanelProposals, editDataPanel, editDataStoryClock, queueDataPanelAutomation } from './dataPanelTransactions'
import { STORY_CLOCK_SOURCE } from './dataPanel'
import { equipmentSnapshot } from './dataPanelEquipment'
import { buildReviewContextVersion } from './reconstructionReviewVersion'
import { createTestProjectBackup } from '@/test/projectBackupFixture'
import { parseProjectBackup } from './projectBackup'
import { setStoryTimeOrigin } from '@/types/storyTime'
import { invalidateStoryTimeSources, normalizeStoryClock, projectStoryTime, rebindStoryTimeSource, recordStoryTime, storyTimeWaitingFor } from './storyTime'
import { buildChapterReviewInput, buildChapterReviewSubmission } from './chapterReviewInput'
import { splitReviewChunks } from './chapterReviewCheckpoint'
import { saveChapterReviewSnapshot } from './chapterReviewTransactions'
import { withStoryReviewInvalidation } from './chapterReviewInvalidation'
import { chapterReviewId, latestChapterReview } from './reconstructionReview'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { resolveStoryFinding } from './storyDecisions'
import { deriveChapterWorkflow } from '@/v3/selectors/chapterWorkflow'
import { applyEntityDefinitionEdit } from './entityDefinitionEditing'
import { projectDataPanelReferences } from './dataPanelReference'

const now = '2026-10-31T00:00:00.000Z'
let sequence = 0
const id = () => 'data-test-' + ++sequence
function setup() {
  const store = useNovelStore()
  const novel = store.addNovel({ genre: 'fantasy', subGenre: 'xuanhuan', tags: [], targetWordCountMin: 20, targetWordCountMax: 30,
    writingStyle: store.defaultWritingStyle(), settings: store.defaultSettings() })
  const chapter = store.addChapter(novel.id, { content: '林澈拾起两枚铜钱，放入背包。', title: '计划中的灵稻' })!
  setStoryTimeOrigin(novel, 0, '故事起点', now, () => 'story-origin-' + novel.id)
  novel.dataPanels = [{ id: 'pack', name: '背包', category: '自定义', fields: [{ id: 'coins', name: '铜钱', value: '0', unit: '枚', note: '', type: 'number' }],
    relatedKeywords: [], createdAt: now, updatedAt: now }]
  const aggregate: StoryAggregate = { novel, workspace: { candidates: [], canonMutations: [], reviewFindings: [] } }
  const proposal: DataPanelChange = { id: id(), itemId: 'pack', itemName: '背包', fieldId: 'coins', fieldName: '铜钱', oldValue: '0', newValue: '2',
    reason: '拾起两枚铜钱', chapterIndex: chapter.chapterIndex, createdAt: now, status: 'pending' }
  proposal.sourceBinding = bindDataPanelProposalSource(novel, chapter, proposal, 'chapter')
  novel.dataPanelChanges.push(proposal)
  return { novel, chapter, proposal, aggregate, field: novel.dataPanels[0].fields[0] }
}

beforeEach(() => { setActivePinia(createPinia()); sequence = 0 })

describe('重新确认前章的故事时间', () => {
  const absolute = { mode: 'absolute' as const, startDay: 0, endDay: 1 }
  const relative = { mode: 'relative' as const, elapsedDays: 1 }
  const later = '2026-11-01T00:00:00.000Z'

  function chain() {
    const context = setup()
    const { novel, chapter: first } = context
    novel.dataPanelChanges = []
    const second = useNovelStore().addChapter(novel.id, { content: '林澈穿过石桥。' })!
    const third = useNovelStore().addChapter(novel.id, { content: '林澈抵达城门。' })!
    function confirm(chapter: Chapter, time: typeof absolute | typeof relative) {
      const expectedRecordId = projectStoryTime(novel, chapter).recordId
      return recordStoryTime(novel, { chapterId: chapter.id, chapterIndex: chapter.chapterIndex, content: chapter.content,
        ...time, label: chapter.title, source: 'author', replace: !!expectedRecordId, expectedRecordId }, expectedRecordId ? later : now, id).record!
    }
    confirm(first, absolute)
    confirm(second, relative)
    confirm(third, relative)
    const known = () => [first, second, third].map(chapter => projectStoryTime(novel, chapter).known)
    return { ...context, first, second, third, confirm, known }
  }

  it('改过正文再确认同一天，只追加前章，保留后章的记录和全书时钟，备份可读', () => {
    const { novel, first, second, third, confirm, known } = chain()
    const [, , secondRecord, thirdRecord] = novel.storyClock!.history!.map(row => ({ ...row }))
    expect(storyTimeWaitingFor(novel, third)).toBeUndefined()
    first.content += '天黑了。'
    expect(invalidateStoryTimeSources(novel)).toBe(3)
    const before = novel.storyClock!
    const snapshot = JSON.stringify(before)
    expect(storyTimeWaitingFor(novel, first)).toBeUndefined()
    expect(storyTimeWaitingFor(novel, second)).toBe(first)
    expect(storyTimeWaitingFor(novel, third)).toBe(first)
    expect(storyTimeWaitingFor(novel, { ...third, content: '未保存的改动' })).toBeUndefined()

    const firstRecord = confirm(first, absolute)
    expect(JSON.stringify(before)).toBe(snapshot)
    expect(known()).toEqual([true, true, true])
    expect(storyTimeWaitingFor(novel, third)).toBeUndefined()
    const clock = novel.storyClock!
    expect(clock.history).toHaveLength(before.history!.length + 1)
    expect(clock.history![2]).toEqual({ ...secondRecord, dependsOnRecordId: firstRecord.id, confirmationOrder: firstRecord.confirmationOrder + 1 })
    expect(clock.history![3]).toEqual({ ...thirdRecord, confirmationOrder: firstRecord.confirmationOrder + 2 })
    expect(clock).toMatchObject({ currentDay: 3, label: third.title, lastChapterIndex: 2, confirmationSequence: firstRecord.confirmationOrder + 2 })
    const backup = createTestProjectBackup([novel], [])
    const { validateBackup } = createRequire(import.meta.url)('../../app-main/projectKernelRpc.cjs')
    validateBackup(backup)
    const restored = parseProjectBackup(JSON.stringify(backup)).novels[0]
    expect(restored.chapters.map(chapter => projectStoryTime(restored, chapter).known)).toEqual([true, true, true])
  })

  it('只看前章结束日，改回原日或改成相对时间也能接上', () => {
    const { novel, first, second, third, confirm, known } = chain()
    confirm(first, { ...absolute, startDay: 0.5 })
    expect(known()).toEqual([true, true, true])
    const before = novel.storyClock!
    confirm(first, { ...absolute, endDay: 2 })
    expect(before.history![2].status).toBe('current')
    expect(known()).toEqual([true, false, false])
    expect(novel.storyClock).toMatchObject({ currentDay: 2, lastChapterIndex: 0 })
    expect(storyTimeWaitingFor(novel, second)).toBeUndefined()
    expect(storyTimeWaitingFor(novel, third)).toBe(second)
    confirm(first, absolute)
    expect(known()).toEqual([true, true, true])
    confirm(first, relative)
    expect(known()).toEqual([true, true, true])
  })

  it('第二章也改过正文时，第三章只等第二章', () => {
    const { novel, first, second, third, confirm, known } = chain()
    first.content += '风起。'
    second.content += '雨停。'
    invalidateStoryTimeSources(novel)
    expect(storyTimeWaitingFor(novel, second)).toBeUndefined()
    expect(storyTimeWaitingFor(novel, third)).toBe(second)
    confirm(first, absolute)
    expect(known()).toEqual([true, false, false])
    confirm(second, relative)
    expect(known()).toEqual([true, true, true])
  })

  it('等前章确认期间全书替换了后章的字，确认后仍能接上', () => {
    const { novel, first, second, confirm, known } = chain()
    first.content += '风起。'
    invalidateStoryTimeSources(novel)
    const next = second.content.replace('林澈', '林墨')
    rebindStoryTimeSource(novel, second.id, second.content, next)
    second.content = next
    expect(known()).toEqual([false, false, false])
    confirm(first, absolute)
    expect(known()).toEqual([true, true, true])
  })

  it('插章调序后即使新前章结束日相同也不转接旧依赖', () => {
    const { novel, first, second, third, confirm } = chain()
    const inserted = useNovelStore().addChapter(novel.id, { content: '林澈停在桥头。' })!
    expect(storyTimeWaitingFor(novel, inserted)).toBeUndefined()
    novel.chapters = [first, inserted, third, second]
    novel.chapters.forEach((chapter, i) => { chapter.chapterIndex = i })
    invalidateStoryTimeSources(novel)
    expect(storyTimeWaitingFor(novel, third)).toBeUndefined()
    confirm(inserted, { ...absolute, endDay: 2 })
    expect(projectStoryTime(novel, second).known).toBe(false)
    expect(projectStoryTime(novel, third).known).toBe(false)
  })

  it('格式损坏的最新记录即使规范化后字段齐全也不能接回', () => {
    const { novel, first, second, confirm, known } = chain()
    novel.storyClock!.history!.push({ ...novel.storyClock!.history![2], id: id(), confirmedAt: '错误日期' })
    novel.storyClock = normalizeStoryClock(novel.storyClock, now)
    first.content += '天亮了。'
    invalidateStoryTimeSources(novel)
    expect(storyTimeWaitingFor(novel, second)).toBeUndefined()
    confirm(first, absolute)
    expect(known()).toEqual([true, false, false])
  })

  it('起点改名从第一章接回，改日则断开，独立的明确日期仍可保留时钟', () => {
    const { novel, first, third, confirm, known } = chain()
    confirm(first, relative)
    const clock = setStoryTimeOrigin(novel, 0, '元年', later, id)
    expect(known()).toEqual([true, true, true])
    expect(projectStoryTime(novel, first).startRecordId).toBe(clock.origin!.id)
    expect(clock).toMatchObject({ currentDay: 3, label: third.title, lastChapterIndex: 2 })
    setStoryTimeOrigin(novel, 1, '次日', later, id)
    expect(known()).toEqual([false, false, false])
    expect(novel.storyClock).toMatchObject({ currentDay: 1, label: '次日', lastChapterIndex: -1 })
    confirm(third, { ...absolute, startDay: 2, endDay: 3 })
    setStoryTimeOrigin(novel, 2, '第三日', later, id)
    expect(known()).toEqual([false, false, true])
    expect(novel.storyClock).toMatchObject({ currentDay: 3, label: third.title, lastChapterIndex: 2 })
  })

  it('前章接回后，第三章已结算的经过天数不重复累计', () => {
    const { novel, first, third, aggregate, field } = chain()
    field.automationRules = [{ id: 'days', trigger: 'elapsed_days', sourceFieldName: STORY_CLOCK_SOURCE, amount: 1, interval: 1, enabled: true }]
    const queue = () => queueDataPanelAutomation(novel, third.chapterIndex, third.content, now, id).added
    expect(queue()).toBe(1)
    expect(decideDataPanelProposals(aggregate, [novel.dataPanelChanges[0].id], 'accept', {}, now, id)).toBe(1)
    const expectedRecordId = projectStoryTime(novel, first).recordId
    first.content += '天黑了。'
    invalidateStoryTimeSources(novel)
    confirmDataChapterTime(aggregate, { chapterId: first.id, chapterIndex: 0, content: first.content, ...absolute,
      source: 'author', replace: true, expectedRecordId }, captureDataClockBaseline(novel), later, id)
    expect(projectStoryTime(novel, third).known).toBe(true)
    expect(projectDataPanelReferences(novel).issues).toEqual([])
    expect(queue()).toBe(0)
    expect(novel.dataPanelChanges).toHaveLength(1)
    expect(field.value).toBe('1')
    expect(field.automationRules[0]).toMatchObject({ lastSourceValue: 3, appliedCount: 1 })
  })

  function settled(trigger: 'per_chapter' | 'on_mention' | 'elapsed_days') {
    const { novel, chapter, aggregate, field } = setup()
    novel.dataPanelChanges = []
    field.automationRules = [{ id: 'gain', trigger, amount: 1, interval: 1, enabled: true,
      sourceFieldName: trigger === 'elapsed_days' ? STORY_CLOCK_SOURCE : undefined }]
    function confirm(endDay: number) {
      const expectedRecordId = projectStoryTime(novel, chapter).recordId
      confirmDataChapterTime(aggregate, { ...absolute, endDay, chapterId: chapter.id, chapterIndex: 0, content: chapter.content,
        source: 'author', replace: !!expectedRecordId, expectedRecordId }, captureDataClockBaseline(novel), now, id)
      return projectStoryTime(novel, chapter).recordId
    }
    const initial = confirm(1)
    expect(decideDataPanelProposals(aggregate, [novel.dataPanelChanges[0].id], 'accept', {}, now, id)).toBe(1)
    const source = novel.dataPanels[0].referenceHistory!.revisions[0].source
    return { novel, chapter, aggregate, field, rule: field.automationRules[0], source, initial, confirm }
  }

  it.each(['per_chapter', 'on_mention', 'elapsed_days'] as const)('改字后沿用 %s，下一章继续推算', trigger => {
    const { novel, chapter, aggregate, field, rule, source, initial, confirm } = settled(trigger)
    chapter.content += '天黑了。'
    const current = confirm(1)
    expect(current).not.toBe(initial)
    if (trigger === 'elapsed_days') {
      expect(rule.storyTimeCursor).toEqual({ value: 1, sources: [{ recordId: current, boundary: 'end', day: 1 }] })
      expect(source).toMatchObject({ time: { end: { recordId: current },
        cursors: [{ cursor: { sources: [{ recordId: current, boundary: 'start', day: 0 }] } }] } })
    }
    expect(projectDataPanelReferences(novel).issues.length).toBeGreaterThan(0)
    expect(carryDataPanelReferences(novel, chapter)).toBe(true)
    expect(carryDataPanelReferences(novel, chapter)).toBe(false)
    expect(projectDataPanelReferences(novel)).toMatchObject({ issues: [], items: [{ fields: [{ value: '1' }] }] })
    expect(queueDataPanelAutomation(novel, 0, chapter.content, later, id).added).toBe(0)
    expect(novel.dataPanelChanges).toHaveLength(1)
    expect(rule).toMatchObject({ appliedCount: 1, lastEvaluatedChapterIndex: 0 })
    expect(field.value).toBe('1')
    const backup = createTestProjectBackup([novel], [])
    const { validateBackup } = createRequire(import.meta.url)('../../app-main/projectKernelRpc.cjs')
    validateBackup(backup)
    const restored = parseProjectBackup(JSON.stringify(backup)).novels[0]
    expect(projectDataPanelReferences(restored)).toMatchObject({ issues: [], items: [{ fields: [{ value: '1' }] }] })
    const next = useNovelStore().addChapter(novel.id, { content: '林澈放下背包。' })!
    confirmStoryTimeRelative(aggregate, next.id, 1, captureDataClockBaseline(novel), later, id)
    expect(novel.dataPanelChanges[0]).toMatchObject({ status: 'pending', chapterIndex: 1, oldValue: '1', newValue: '2' })
  })

  it('不再提到背包时不沿用按出现次数推算的数值', () => {
    const { novel, chapter } = settled('on_mention')
    chapter.content = '林澈走过石桥。'
    expect(carryDataPanelReferences(novel, chapter)).toBe(false)
    expect(projectDataPanelReferences(novel).items[0].fields).toEqual([])
  })

  it('结束日不同时不转移已结算的结束时间', () => {
    const { novel, chapter, rule, source, initial, confirm } = settled('elapsed_days')
    chapter.content += '又过了一天。'
    confirm(2)
    carryDataPanelReferences(novel, chapter)
    expect(rule.storyTimeCursor!.sources[0].recordId).toBe(initial)
    expect(source).toMatchObject({ time: { end: { recordId: initial } } })
    expect(projectDataPanelReferences(novel).issues.join()).toContain('时间')
    expect(novel.dataPanelChanges).toHaveLength(1)
  })

  it('只改故事起点名称，规则和已应用的推算都改用新起点', () => {
    const { novel, chapter, aggregate, field } = setup()
    field.automationRules = [{ id: 'days', trigger: 'elapsed_days', sourceFieldName: STORY_CLOCK_SOURCE, amount: 1, interval: 1, enabled: true }]
    const rename = (label: string) => editDataStoryClock(aggregate, 0, label, captureDataClockBaseline(novel), now, id).clock.origin!.id
    const first = rename('元年')
    confirmDataChapterTime(aggregate, { ...absolute, chapterId: chapter.id, chapterIndex: 0, content: chapter.content,
      source: 'author' }, captureDataClockBaseline(novel), now, id)
    expect(decideDataPanelProposals(aggregate, [novel.dataPanelChanges[0].id], 'accept', {}, now, id)).toBe(1)
    const current = rename('新历元年')
    expect(current).not.toBe(first)
    expect(field.automationRules[0].storyTimeCursor!.sources[0].recordId).toBe(current)
    expect(projectDataPanelReferences(novel).issues).toEqual([])
  })
})

describe('确认本章时间后的审校', () => {
  function reviewChapter(aggregate: StoryAggregate, chapter: Chapter) {
    const { novel, workspace } = aggregate
    const input = buildChapterReviewInput(novel, chapter, workspace)
    const report = '总体判断：必须修改\n必改数量：1\n## 必改问题\n1. 人物称呼\n## 建议修改\n1. 节奏\n2. 语气'
    const length = chapter.content.length
    const chunks = splitReviewChunks(chapter.content).map(({ index, start, end }) => ({
      index, start, end, report: report + '\n## 本段事实摘要\n林澈在赶路。',
    }))
    const submission = buildChapterReviewSubmission(input, report, {
      signature: input.signature, status: 'complete', globalStatus: chunks.length > 1 ? 'complete' : 'not-needed',
      totalChunks: chunks.length, completedChunks: chunks.length, totalCharacters: length, coveredCharacters: length,
      checkpoint: { version: 1, binding: 'original-request', sourceVersionId: buildAnalysisSourceVersionId(chapter.content),
        totalCharacters: length, totalChunks: chunks.length, chunks, globalReport: chunks.length > 1 ? report : undefined },
    }, workspace.chapterReviews || [], workspace.candidates, now)
    const { review } = saveChapterReviewSnapshot(aggregate, submission, now)
    resolveStoryFinding(aggregate, review.findings[0].id, 'intentional', now)
    resolveStoryFinding(aggregate, review.findings[1].id, 'accepted', now)
    resolveStoryFinding(aggregate, review.findings[2].id, 'deferred', now)
    return review
  }

  function workflow({ novel, workspace }: StoryAggregate, chapter: Chapter) {
    return deriveChapterWorkflow({ chapter, content: chapter.content, contextVersion: buildChapterReviewInput(novel, chapter, workspace).contextVersion,
      latestReview: latestChapterReview(workspace.chapterReviews, chapter.id), storyTimeKnown: projectStoryTime(novel, chapter).known,
      findings: workspace.reviewFindings.filter(row => row.chapterId === chapter.id), candidates: [], hasPlan: false, hasPendingRevision: false })
  }

  it.each(['absolute', 'relative'] as const)('只确认本章时间时保留审校和作者决定，后章照常过期（%s）', mode => {
    const { novel, chapter: first, aggregate } = setup()
    recordStoryTime(novel, { chapterId: first.id, chapterIndex: 0, content: first.content, mode: 'absolute',
      startDay: 0, endDay: 3, source: 'author' }, now, id)
    const chapter = useNovelStore().addChapter(novel.id, { content: '林澈走过石桥。' + '雨一直下。'.repeat(650) })!
    const next = useNovelStore().addChapter(novel.id, { content: '林澈抵达城门。' })!
    const review = reviewChapter(aggregate, chapter)
    reviewChapter(aggregate, next)
    const coverage = JSON.parse(JSON.stringify(chapter.contentReviewCoverage))
    const findings = JSON.parse(JSON.stringify(aggregate.workspace.reviewFindings))
    expect(workflow(aggregate, chapter).reviewCurrent).toBe(true)
    expect(workflow(aggregate, next).reviewCurrent).toBe(true)
    const baseline = captureDataClockBaseline(novel)
    const result = withStoryReviewInvalidation(aggregate, [], () => mode === 'absolute'
      ? confirmDataChapterTime(aggregate, { chapterId: chapter.id, chapterIndex: 1, content: chapter.content,
        mode, startDay: 3, endDay: 5, source: 'author' }, baseline, now, id)
      : confirmStoryTimeRelative(aggregate, chapter.id, 2, baseline, now, id))

    const current = workflow(aggregate, chapter)
    expect(current).toMatchObject({ reviewCurrent: true, primary: 'complete', status: 'ready_to_finalize' })
    expect(current.gate.find(row => row.key === 'review')?.state).toBe('ok')
    expect(chapter.contentReviewSignature).not.toBe(coverage.signature)
    expect(chapter.contentReviewCoverage).toEqual({ ...coverage, signature: chapter.contentReviewSignature })
    expect(aggregate.workspace.reviewFindings).toEqual(findings)
    const { sourceVersionId } = buildChapterReviewInput(novel, chapter, aggregate.workspace)
    expect(latestChapterReview(aggregate.workspace.chapterReviews, chapter.id)).toEqual({
      ...review, id: chapterReviewId(chapter.id, sourceVersionId), sourceVersionId })
    expect(workflow(aggregate, next).reviewCurrent).toBe(false)
    expect(result.reviewChapterIds).toEqual([next.id])
    expect(aggregate.workspace.impactReports![0].reviewChapterIds).toEqual([next.id])

    withStoryReviewInvalidation(aggregate, [], () => { chapter.content += '雨停了。' })
    expect(workflow(aggregate, chapter).reviewCurrent).toBe(false)
  })

  it('替换时间时只迁移有效意见，覆盖目标版本的旧记录', () => {
    const { novel, chapter, aggregate } = setup()
    const input = { chapterId: chapter.id, chapterIndex: 0, content: chapter.content, mode: 'absolute' as const,
      startDay: 0, endDay: 1, source: 'author' as const }
    const first = recordStoryTime(novel, input, now, id)
    const target = buildChapterReviewInput(novel, chapter).sourceVersionId
    const second = recordStoryTime(novel, { ...input, endDay: 2, replace: true, expectedRecordId: first.record!.id }, now, id)
    const review = reviewChapter(aggregate, chapter)
    const { workspace } = aggregate
    workspace.chapterReviews!.push({ ...review, id: chapterReviewId(chapter.id, target), sourceVersionId: target, completedAt: '2026-10-30T00:00:00.000Z' })
    const carried = { ...review.findings[2], carriedReviewVersion: review.sourceVersionId }
    const stale = [{ ...carried, id: id(), status: 'stale' as const }, { ...carried, id: id(), sourceVersionId: 'old-body' },
      { ...carried, id: id(), carriedReviewVersion: 'old-review' }]
    for (const rows of [workspace.reviewFindings, review.findings]) rows.splice(2, 1, { ...carried }, ...stale.map(row => ({ ...row })))

    confirmDataChapterTime(aggregate, { ...input, replace: true, expectedRecordId: second.record!.id }, captureDataClockBaseline(novel), now, id)
    expect(workflow(aggregate, chapter).reviewCurrent).toBe(true)
    expect(workspace.chapterReviews).toHaveLength(1)
    expect(workspace.chapterReviews![0]).toMatchObject({ id: chapterReviewId(chapter.id, target), sourceVersionId: target, completedAt: now })
    expect(workspace.reviewFindings.slice(2)).toEqual([{ ...carried, carriedReviewVersion: target }, ...stale])
    expect(workspace.chapterReviews![0].findings).toEqual(workspace.reviewFindings)
    const backup = createTestProjectBackup([novel], [], [], [], [{ ...workspace, novelId: novel.id, chapterReviews: workspace.chapterReviews!, aiRuns: [] }])
    const { validateBackup } = createRequire(import.meta.url)('../../app-main/projectKernelRpc.cjs')
    validateBackup(backup)
    const restored = parseProjectBackup(JSON.stringify(backup))
    expect(restored.reconstructionWorkspaces[0].reviewFindings).toEqual(workspace.reviewFindings)
    expect(workflow({ novel: restored.novels[0], workspace: restored.reconstructionWorkspaces[0] }, restored.novels[0].chapters[0]).reviewCurrent).toBe(true)
  })

  it('改回原来的时间也不恢复确认前已过期的审校', () => {
    const { novel, chapter, aggregate } = setup()
    const input = { chapterId: chapter.id, chapterIndex: 0, content: chapter.content, mode: 'relative' as const,
      elapsedDays: 1, source: 'author' as const }
    const first = recordStoryTime(novel, input, now, id)
    const review = reviewChapter(aggregate, chapter)
    const second = recordStoryTime(novel, { ...input, elapsedDays: 2, replace: true, expectedRecordId: first.record!.id }, now, id)
    expect(workflow(aggregate, chapter).reviewCurrent).toBe(false)
    confirmDataChapterTime(aggregate, { ...input, replace: true, expectedRecordId: second.record!.id }, captureDataClockBaseline(novel), now, id)
    expect(workflow(aggregate, chapter).reviewCurrent).toBe(false)
    expect(aggregate.workspace.chapterReviews).toEqual([review])
  })

  it('同次保存中自动推算的数值进入面板并新增本地问题时，审校仍失效', () => {
    const { novel, chapter, aggregate, field } = setup()
    chapter.content = '背包中铜钱0枚。'
    novel.dataPanelChanges = []
    field.automationRules = [{ id: 'days', trigger: 'elapsed_days', sourceFieldName: STORY_CLOCK_SOURCE, amount: 1, interval: 1, enabled: true }]
    const review = reviewChapter(aggregate, chapter)
    withStoryReviewInvalidation(aggregate, [], () => {
      confirmStoryTimeRelative(aggregate, chapter.id, 2, captureDataClockBaseline(novel), now, id)
      field.value = novel.dataPanelChanges[0].newValue
    })
    expect(buildChapterReviewInput(novel, chapter).alerts).toHaveLength(1)
    expect(workflow(aggregate, chapter).reviewCurrent).toBe(false)
    expect(aggregate.workspace.chapterReviews).toEqual([review])
    expect(aggregate.workspace.impactReports![0].reviewChapterIds).toContain(chapter.id)
  })
})

describe('提取已有字段的变化', () => {
  function coins(value: string, changes: string[][]) {
    const { novel, chapter, field } = setup()
    field.value = value
    return buildDataMemoryProposals(novel, chapter.chapterIndex, chapter.content,
      changes.map(([oldValue, newValue]) => ({ itemId: 'pack', fieldName: field.name, oldValue, newValue })))
      .map(row => [row.oldValue, row.newValue])
  }

  it('旧值带单位或抄成更早的值时，从现值接到本次提取的最近值', () => {
    expect(coins('7', [['7枚', '6'], ['2', '3']])).toEqual([['7', '6'], ['6', '3']])
  })

  it('连续变化保留原顺序，旧值也可以是前面任一次的新值或现值', () => {
    const changes = [['6', '3'], ['3', '2'], ['2', '5'], ['3', '4'], ['6', '1']]
    expect(coins('6', changes)).toEqual(changes)
  })
})

describe('正文和自动规则更新同一字段', () => {
  const triggers = ['per_chapter', 'on_mention', 'elapsed_days'] as const
  function nights(trigger: typeof triggers[number], interval = 1) {
    const { novel, chapter, aggregate, field } = setup()
    novel.dataPanelChanges = []
    chapter.content = '背包记录了夜数。'
    field.name = '夜数'
    field.automationRules = [{ id: trigger, trigger, amount: 1, interval, enabled: true,
      sourceFieldName: trigger === 'elapsed_days' ? STORY_CLOCK_SOURCE : undefined }]
    const addChapter = () => useNovelStore().addChapter(novel.id, { content: '背包又记录了夜数。' })!
    const time = (row: Chapter, elapsedDays = 1) => recordStoryTime(novel, { chapterId: row.id, chapterIndex: row.chapterIndex,
      content: row.content, mode: 'relative', elapsedDays, source: 'author' }, now, id)
    const extract = (newValue: string, row = chapter) => commitChapterAnalysis(aggregate, {
      chapterId: row.id, sourceVersionId: buildAnalysisSourceVersionId(row.content), baseline: captureChapterAnalysisBaseline(novel, row),
      candidates: [], dataProposals: buildDataMemoryProposals(novel, row.chapterIndex, row.content, [
        { itemId: 'wrong', itemName: '背包', fieldName: '夜数', newValue, reason: row.content },
      ]),
    }, now, id)
    const queue = (row = chapter) => queueDataPanelAutomation(novel, row.chapterIndex, row.content, now, id)
    const accept = (row: DataPanelChange) => decideDataPanelProposals(aggregate, [row.id], 'accept', {}, now, id)
    const complete = (row: Chapter, elapsedDays?: number) => {
      if (trigger === 'elapsed_days') time(row, elapsedDays)
      queue(row)
      row.status = 'completed'
    }
    const pending = () => novel.dataPanelChanges.filter(change => change.status === 'pending')
    return { novel, chapter, aggregate, field, addChapter, time, extract, queue, accept, complete, pending }
  }

  it.each(triggers)('三章都完成后才处理第一章，%s 每次只补提下一章', trigger => {
    const { chapter, aggregate, field, addChapter, complete, pending, accept } = nights(trigger)
    const second = addChapter(), third = addChapter()
    for (const row of [chapter, second, third]) complete(row)
    second.status = 'reviewed'
    third.status = 'finalized'
    for (let index = 0; index < 3; index++) {
      expect(pending()).toMatchObject([{ chapterIndex: index, oldValue: String(index), newValue: String(index + 1) }])
      expect(withStoryReviewInvalidation(aggregate, [], () => accept(pending()[0])).value).toBe(1)
    }
    expect(pending()).toEqual([])
    expect(field.value).toBe('3')
    expect(field.automationRules![0].appliedCount).toBe(3)
  })

  it.each(triggers)('忽略第一章的 %s 后，第二章从原值继续，不影响审校', trigger => {
    const { chapter, aggregate, field, addChapter, complete, pending } = nights(trigger)
    complete(chapter)
    const next = addChapter()
    complete(next)
    next.contentReviewSignature = 'review'
    expect(decideDataPanelProposals(aggregate, [pending()[0].id], 'reject', {}, now, id)).toBe(1)
    expect(field.value).toBe('0')
    expect(pending()).toMatchObject([{ chapterIndex: 1, oldValue: '0', newValue: '1' }])
    expect(next.contentReviewSignature).toBe('review')
    expect(aggregate.workspace.impactReports).toBeUndefined()
  })

  it('第二章没有提到背包，按出现次数跳到第三章', () => {
    const { chapter, addChapter, complete, accept, pending } = nights('on_mention')
    const second = addChapter(), third = addChapter()
    second.content = '林澈走过石桥。'
    for (const row of [chapter, second, third]) complete(row)
    expect(accept(pending()[0])).toBe(1)
    expect(pending()).toMatchObject([{ chapterIndex: 2, oldValue: '1', newValue: '2' }])
  })

  it('每两天结算一次，第二章不足两天，第三章连同余数补提两步', () => {
    const { chapter, complete, addChapter, accept, pending } = nights('elapsed_days', 2)
    complete(chapter, 2)
    complete(addChapter())
    complete(addChapter(), 3)
    expect(accept(pending()[0])).toBe(1)
    expect(pending()).toMatchObject([{ chapterIndex: 2, oldValue: '1', newValue: '3' }])
  })

  it.each(['per_chapter', 'on_mention'] as const)('第二章未完成，%s 仍按单独完成第三章时的规则计算', trigger => {
    const { chapter, addChapter, complete, accept, pending } = nights(trigger)
    complete(chapter)
    addChapter().status = 'writing'
    complete(addChapter())
    expect(accept(pending()[0])).toBe(1)
    // 每章推算按章号差走两步，按出现次数只算第三章这一次。
    expect(pending()).toMatchObject([{ chapterIndex: 2, oldValue: '1', newValue: trigger === 'per_chapter' ? '3' : '2' }])
  })

  it('采纳正文结清推算后，补提替换第二章相同的正文值', () => {
    const { chapter, addChapter, complete, extract, accept, pending } = nights('per_chapter')
    complete(chapter)
    const [automatic] = pending()
    extract('5')
    const [explicit] = pending()
    const next = addChapter()
    complete(next)
    extract('6', next)
    expect(accept(explicit)).toBe(1)
    expect(automatic.status).toBe('rejected')
    expect(pending()).toMatchObject([{ chapterIndex: 1, oldValue: '5', newValue: '6', sourceBinding: { kind: 'automation' } }])
  })

  it.each([true, false])('只补提已处理字段的启用规则，批量与逐条结果相同（批量 %s）', batch => {
    const { novel, chapter, aggregate, field, addChapter, complete, pending } = nights('per_chapter')
    const panel = novel.dataPanels[0]
    const other = (key: string): DataPanelField => ({ ...field, id: key, name: key, automationRules: [
      { id: key, trigger: 'per_chapter', amount: 1, interval: 1, enabled: true },
    ] })
    panel.fields.push(other('days'))
    field.automationRules!.push({ id: 'off', trigger: 'per_chapter', amount: 10, interval: 1, enabled: false })
    complete(chapter)
    const next = addChapter()
    complete(next)
    next.status = 'locked'
    panel.fields.push(other('weight'))
    novel.dataPanels.push({ ...panel, id: 'other', name: '行囊', fields: [other(field.id)] })
    const apply = () => {
      const ids = pending().map(row => row.id)
      if (batch) expect(decideDataPanelProposals(aggregate, ids, 'accept', {}, now, id)).toBe(2)
      else for (const key of ids) expect(decideDataPanelProposals(aggregate, [key], 'accept', {}, now, id)).toBe(1)
    }
    apply()
    expect(pending().map(row => [row.itemId, row.fieldId, row.chapterIndex, row.newValue]).sort()).toEqual([
      ['pack', field.id, 1, '2'], ['pack', 'days', 1, '2'],
    ])
    expect(field.automationRules![1].pendingChapterIndex).toBeUndefined()
    apply()
    expect(panel.fields.map(row => row.value)).toEqual(['2', '2', '0'])
    expect(pending()).toEqual([])
  })

  it.each(triggers.flatMap(trigger => [true, false].map(first => ({ trigger, first }))))(
    '$trigger 提取在先为 $first 时只保留自动推算', ({ trigger, first }) => {
      const { novel, chapter, time, extract, queue, accept, addChapter } = nights(trigger)
      time(chapter)
      if (first) expect(extract('1').dataChanges).toBe(1)
      expect(queue()).toEqual({ added: 1, changed: true })
      if (!first) expect(extract('1').dataChanges).toBe(0)
      expect(novel.dataPanelChanges).toMatchObject([{ sourceBinding: { kind: 'automation' }, oldValue: '0', newValue: '1' }])
      expect(accept(novel.dataPanelChanges[0])).toBe(1)
      expect(queue().added).toBe(0)
      const next = addChapter()
      time(next)
      expect(queue(next).added).toBe(1)
      expect(novel.dataPanelChanges[0]).toMatchObject({ oldValue: '1', newValue: '2' })
    })

  it('夜数已按规则推到 1，提取到「0 → 1」时不重复生成', () => {
    const { novel, chapter, queue, accept } = nights('per_chapter')
    queue()
    expect(accept(novel.dataPanelChanges[0])).toBe(1)
    expect(buildDataMemoryProposals(novel, chapter.chapterIndex, chapter.content, [
      { itemName: '背包', fieldName: '夜数', oldValue: '0', newValue: '1', reason: chapter.content },
    ])).toEqual([])
  })

  it.each(triggers)('选择正文值后 %s 只从下一章继续', trigger => {
    const { novel, chapter, field, time, extract, queue, accept, addChapter } = nights(trigger)
    time(chapter)
    queue()
    extract('5')
    const [explicit, automatic] = novel.dataPanelChanges
    expect(accept(explicit)).toBe(1)
    expect(automatic.status).toBe('rejected')
    expect(field.automationRules![0].pendingChapterIndex).toBeUndefined()
    expect(queue().added).toBe(0)
    const next = addChapter()
    time(next)
    expect(queue(next).added).toBe(1)
    expect(novel.dataPanelChanges[0]).toMatchObject({ oldValue: '5', newValue: '6' })
  })

  it('选择推算后保留正文提案并指出当前值', () => {
    const { novel, queue, extract, accept } = nights('on_mention')
    extract('5')
    queue()
    const [automatic, explicit] = novel.dataPanelChanges
    expect(accept(automatic)).toBe(1)
    expect(explicit.status).toBe('pending')
    expect(dataPanelProposalBlock(novel, explicit)).toEqual({ kind: 'value', current: '1' })
    expect(accept(explicit)).toBe(0)
  })

  it.each([true, false])('每两天推算一次，第三天确认正文后保留一天余数（先确认时间 %s）', first => {
    const { novel, chapter, field, time, extract, queue, accept, addChapter } = nights('elapsed_days', 2)
    if (first) { time(chapter, 3); queue() }
    extract('5')
    expect(accept(novel.dataPanelChanges[0])).toBe(1)
    if (!first) time(chapter, 3)
    expect(queue().added).toBe(0)
    expect(field.automationRules![0].lastSourceValue).toBe(2)
    const next = addChapter()
    time(next)
    expect(queue(next).added).toBe(1)
    expect(novel.dataPanelChanges[0]).toMatchObject({ oldValue: '5', newValue: '6' })
  })

  it('本章确认正文也结清前章预留的多条规则', () => {
    const { novel, chapter, field, time, extract, queue, accept, addChapter } = nights('elapsed_days')
    field.automationRules!.push({ id: 'mention', trigger: 'on_mention', amount: 1, interval: 1, enabled: true })
    time(chapter)
    queue()
    const previous = novel.dataPanelChanges[0]
    const next = addChapter()
    time(next)
    extract('5', next)
    expect(accept(novel.dataPanelChanges[0])).toBe(1)
    expect(previous.status).toBe('rejected')
    expect(field.automationRules!.map(rule => rule.appliedCount)).toEqual([2, 2])
    expect(queue(next).added).toBe(0)
  })
})

describe('逐条应用同一盏灯的变化', () => {
  function lamp() {
    const { novel, chapter, aggregate, field } = setup()
    const panel = novel.dataPanels[0]
    panel.name = '灯'; panel.category = '装备'
    field.name = '灯油'; field.value = '9'
    chapter.content = '宋迟装备了灯。灯重三斤，可用两夜，灯油还剩五份。'
    const proposals = buildDataMemoryProposals(novel, 0, chapter.content, {
      equipmentChanges: [{ itemName: '灯', ownerItemName: '宋迟', state: 'equipped', confidence: 'clear', reason: '宋迟装备了灯' }],
      dataChanges: [
        { itemName: '灯', fieldName: '重量', newValue: '3', confidence: 'clear', reason: '灯重三斤' },
        { itemName: '灯', fieldName: '夜数', newValue: '2', confidence: 'clear', reason: '可用两夜' },
        { itemName: '灯', fieldName: '灯油', newValue: '5', confidence: 'clear', reason: '灯油还剩五份' },
      ],
    })
    novel.dataPanelChanges = proposals.map((proposal): DataPanelChange => ({ ...proposal, createdAt: now, status: 'pending',
      id: proposal.mutation?.kind === 'equipment' ? '归属' : proposal.fieldName,
      sourceBinding: bindDataPanelProposalSource(novel, chapter, proposal, 'chapter') }))
    const accept = (...ids: string[]) => decideDataPanelProposals(aggregate, ids, 'accept', {}, now, id)
    return { novel, chapter, panel, field, accept }
  }

  function twoChapters() {
    const { novel, chapter, aggregate, field } = setup()
    const panel = novel.dataPanels[0]
    panel.name = '灯'; panel.category = '装备'
    field.name = '灯油'; field.value = '7'
    panel.fields.push({ ...field, id: 'weight', name: '重量', value: '2' })
    chapter.content = '宋迟装备了灯，灯油剩六份，灯重三斤。'
    const next = useNovelStore().addChapter(novel.id, { content: '林澈收起了灯，灯油剩三份。' })!
    novel.dataPanelChanges = []
    for (const row of [chapter, next]) {
      const first = row === chapter
      const dataChanges = [{ itemName: '灯', fieldName: '灯油', newValue: first ? '6' : '3', reason: row.content }]
      if (first) dataChanges.push({ itemName: '灯', fieldName: '重量', newValue: '3', reason: row.content })
      const proposals = buildDataMemoryProposals(novel, row.chapterIndex, row.content, { dataChanges, equipmentChanges: [
        { itemName: '灯', ownerItemName: first ? '宋迟' : '林澈', state: first ? 'equipped' : 'stored', confidence: 'clear', reason: row.content },
      ] })
      for (const proposal of proposals) novel.dataPanelChanges.push({ ...proposal, id: row.chapterIndex + proposal.fieldName,
        createdAt: now, status: 'pending', sourceBinding: bindDataPanelProposalSource(novel, row, proposal, 'chapter') })
    }
    const accept = (...ids: string[]) => decideDataPanelProposals(aggregate, ids, 'accept', {}, now, id)
    const [owner, oil, weight, laterOwner, laterOil] = novel.dataPanelChanges
    return { novel, panel, aggregate, accept, owner, oil, weight, laterOwner, laterOil }
  }

  it('先写后章灯油仍能写前章重量，不能覆盖后章灯油', () => {
    const { novel, panel, accept, oil, weight, laterOil } = twoChapters()
    expect(accept(laterOil.id)).toBe(1)
    expect(dataPanelProposalBlock(novel, weight)).toBeNull()
    expect(accept(weight.id)).toBe(1)
    expect(panel.lastMentionChapterIndex).toBe(1)
    expect(dataPanelProposalBlock(novel, oil)).toEqual({ kind: 'later', chapterIndex: 1 })
    expect(accept(oil.id)).toBe(0)
    expect(panel.fields.map(row => row.value)).toEqual(['3', '3'])
  })

  it.each([true, false])('灯油和归属跨章更新旧值，批量与逐条一致（批量 %s）', batch => {
    const { novel, panel, accept, owner, oil, laterOwner, laterOil } = twoChapters()
    if (batch) expect(accept(owner.id, oil.id, laterOwner.id, laterOil.id)).toBe(4)
    else {
      expect(accept(owner.id)).toBe(1)
      expect(laterOwner.oldValue).toBe(equipmentSnapshot(panel, novel.dataPanels))
      expect(dataPanelProposalBlock(novel, laterOwner)).toBeNull()
      expect(accept(oil.id)).toBe(1)
      expect(dataPanelProposalBlock(novel, laterOil)).toBeNull()
      expect(accept(laterOwner.id)).toBe(1)
      expect(accept(laterOil.id)).toBe(1)
    }
    expect(laterOil).toMatchObject({ oldValue: '6', newValue: '3', status: 'accepted' })
    expect(laterOwner.oldValue).toBe(owner.newValue)
    expect(equipmentSnapshot(panel, novel.dataPanels)).toBe(laterOwner.newValue)
    expect(panel.fields[0].value).toBe('3')
  })

  function twoWeights(value: string) {
    const { novel, panel, accept } = lamp()
    const first = novel.dataPanelChanges.find(row => row.id === '重量')!
    const next = useNovelStore().addChapter(novel.id, { content: `灯重${value}斤。` })!
    const [proposal] = buildDataMemoryProposals(novel, next.chapterIndex, next.content, [
      { itemName: '灯', fieldName: '重量', newValue: value, confidence: 'clear', reason: next.content },
    ])
    const later: DataPanelChange = { ...proposal, id: id(), createdAt: now, status: 'pending',
      sourceBinding: bindDataPanelProposalSource(novel, next, proposal, 'chapter') }
    novel.dataPanelChanges.push(later)
    return { novel, panel, accept, first, later }
  }

  it.each([{ batch: false, value: '5' }, { batch: true, value: '5' }, { batch: false, value: '3' }])(
    '两章都新增重量，后章改为普通变化（批量 $batch，后章 $value 斤）', ({ batch, value }) => {
      const { novel, panel, accept, first, later } = twoWeights(value)
      if (batch) expect(accept(later.id, first.id)).toBe(2)
      else {
        expect(accept(first.id)).toBe(1)
        expect(dataPanelProposalBlock(novel, later)).toBeNull()
        expect(accept(later.id)).toBe(1)
      }
      expect(later).not.toHaveProperty('mutation')
      expect(later).toMatchObject({ fieldId: panel.fields[1].id, oldValue: '3', newValue: value, status: 'accepted' })
      expect(panel.fields.map(row => row.value)).toEqual(['9', value])
    })

  it('先应用后章的新增字段，前章仍按草稿字段名找到后章的写入', () => {
    const { novel, accept, first, later } = twoWeights('5')
    expect(accept(later.id)).toBe(1)
    expect(dataPanelProposalBlock(novel, first)).toEqual({ kind: 'later', chapterIndex: 1 })
    expect(accept(first.id)).toBe(0)
  })

  it('按作者改过的数值衔接，后章新旧值相同也能确认', () => {
    const { novel, aggregate, accept, oil, laterOil } = twoChapters()
    expect(decideDataPanelProposals(aggregate, [oil.id], 'accept', { [oil.id]: '3' }, now, id)).toBe(1)
    expect(laterOil.oldValue).toBe('3')
    expect(dataPanelProposalBlock(novel, laterOil)).toBeNull()
    expect(accept(laterOil.id)).toBe(1)
  })

  const ids = ['重量', '夜数', '灯油', '归属']
  it.each(ids.flatMap(first => ids.filter(second => first !== second).map(second => ({ first, second }))))(
    '先应用$first，再应用$second', ({ first, second }) => {
      const { accept } = lamp()
      expect(accept(first)).toBe(1)
      expect(accept(second)).toBe(1)
    })

  it('同批应用四条', () => {
    const { panel, accept } = lamp()
    expect(accept('归属', '重量', '夜数', '灯油')).toBe(4)
    expect(panel.fields.map(row => row.value)).toEqual(['5', '3', '2'])
    expect(panel.equipmentState).toBe('equipped')
  })

  it.each(['改名', '改单位', '改正文'])('应用归属前已经%s，不更新旧的灯油提案', edit => {
    const { novel, chapter, panel, field, accept } = lamp()
    const oil = novel.dataPanelChanges.find(row => row.id === '灯油')!
    const version = oil.sourceBinding!.referenceVersion
    if (edit === '改名') panel.name = '旧灯'
    if (edit === '改单位') field.unit = '升'
    if (edit === '改正文') chapter.content += '天亮了。'
    const transfer = novel.dataPanelChanges.find(row => row.id === '归属')!
    transfer.sourceBinding = bindAuthorDataPanelProposalSource(novel, transfer)
    expect(accept('归属')).toBe(1)
    expect(oil.sourceBinding!.referenceVersion).toBe(version)
    expect(accept('灯油')).toBe(0)
    expect(field.value).toBe('9')
  })

  it('别处也提了同名新字段，应用一条后另一条算失效', () => {
    const { novel, panel, accept } = lamp()
    const weight = novel.dataPanelChanges.find(row => row.id === '重量')!
    const other = { ...weight, id: '另一个重量', newValue: '4', sourceBinding: { ...weight.sourceBinding! } }
    novel.dataPanelChanges.push(other)
    expect(accept('重量')).toBe(1)
    expect(dataPanelProposalSourceIsCurrent(novel, other)).toBe(false)
    expect(accept('另一个重量')).toBe(0)
    expect(panel.fields.map(row => row.value)).toEqual(['9', '3'])
  })

  it('旧值已被另一条改掉，更新归属后仍不能覆盖', () => {
    const { novel, field, accept } = lamp()
    const oil = novel.dataPanelChanges.find(row => row.id === '灯油')!
    novel.dataPanelChanges.push({ ...oil, id: '另一个数值', newValue: '4', sourceBinding: { ...oil.sourceBinding! } })
    expect(accept('灯油', '归属')).toBe(2)
    expect(accept('另一个数值')).toBe(0)
    expect(field.value).toBe('5')
  })
})

describe('data proposal sources and draft transactions', () => {
  it('creates and versions an explicit binding and clears it when restoring a legacy version', () => {
    const { novel } = characterStateFixture()
    const [first, second] = novel.characters
    const aggregate: StoryAggregate = { novel, workspace: { candidates: [], canonMutations: [], reviewFindings: [] } }
    const panel = editDataPanel(aggregate, { action: 'create', item: { category: '角色', name: '修为' } },
      captureDataPanelBaseline(novel), now, id).item!
    const update = (characterId: string) => editDataPanel(aggregate, { action: 'update', itemId: panel.id, item: { characterId } },
      captureDataPanelBaseline(novel, panel.id), now, id)
    const restore = (versionId: string) => editDataPanel(aggregate, { action: 'restore', itemId: panel.id, versionId },
      captureDataPanelBaseline(novel, panel.id), now, id)

    update(first.id)
    const legacyVersion = panel.versions![0]
    expect(JSON.parse(legacyVersion.snapshot)).not.toHaveProperty('characterId')
    update(second.id)
    const boundVersion = panel.versions![1]
    expect(JSON.parse(boundVersion.snapshot).characterId).toBe(first.id)
    expect(restore(boundVersion.id).item?.characterId).toBe(first.id)
    expect(projectDataPanelReferences(novel, 0).items[0].characterId).toBe(first.id)
    expect(restore(legacyVersion.id).item?.characterId).toBeUndefined()
    expect(projectDataPanelReferences(novel, 0).items[0].characterId).toBeUndefined()
  })
  it('rejects an invalid binding without partially editing the panel and clears bindings when deleting a character', () => {
    const { novel } = characterStateFixture()
    const [character] = novel.characters
    const aggregate: StoryAggregate = { novel, workspace: { candidates: [], canonMutations: [], reviewFindings: [] } }
    const panel = editDataPanel(aggregate, { action: 'create', item: { category: '角色', name: '笔记', characterId: character.id } },
      captureDataPanelBaseline(novel), now, id).item!
    const before = captureDataPanelBaseline(novel, panel.id)
    expect(() => editDataPanel(aggregate, { action: 'update', itemId: panel.id, item: { name: '改名', characterId: 'missing' } },
      before, now, id)).toThrow('绑定的角色不存在，请重新选择。')
    expect(captureDataPanelBaseline(novel, panel.id)).toBe(before)
    applyEntityDefinitionEdit(novel, { action: 'delete', kind: 'character', entityId: character.id, expectedEntity: JSON.stringify(character) }, now, id)
    expect(panel.characterId).toBeUndefined()
    expect(panel.referenceHistory?.revisions.slice(-1)[0]?.changes).toContainEqual({ key: 'characterId', before: character.id })
    expect(editDataPanel(aggregate, { action: 'update', itemId: panel.id, item: { name: '新笔记' } },
      captureDataPanelBaseline(novel, panel.id), now, id).item?.name).toBe('新笔记')
    expect(projectDataPanelReferences(novel, 0).items[0].characterId).toBeUndefined()
  })
  it('protects author suggestions against foreign ownership and changed field meaning', () => {
    const { novel, field, proposal } = setup()
    proposal.sourceBinding = bindAuthorDataPanelProposalSource(novel, proposal)
    expect(dataPanelProposalSourceIsCurrent(novel, proposal)).toBe(true)
    expect(dataPanelProposalSourceIsCurrent({ ...novel, id: 'other' }, proposal)).toBe(false)
    field.note = '现在表示含装备的总值'
    expect(dataPanelProposalSourceIsCurrent(novel, proposal)).toBe(false)
  })

  it('honors field IDs ahead of an earlier same-name field and refuses ambiguous fallback', () => {
    const { novel, proposal, aggregate, field } = setup()
    const other = { ...field, id: 'other-coins' }
    novel.dataPanels[0].fields.unshift(other)
    expect(dataPanelProposalSourceIsCurrent(novel, proposal)).toBe(true)
    expect(decideDataPanelProposals(aggregate, [proposal.id], 'accept', {}, now, id)).toBe(1)
    expect(other.value).toBe('0'); expect(field.value).toBe('2')
    const ambiguous = { ...proposal, id: id(), status: 'pending' as const, fieldId: 'missing', oldValue: '0' }
    ambiguous.sourceBinding = bindAuthorDataPanelProposalSource(novel, ambiguous)
    novel.dataPanelChanges.push(ambiguous)
    expect(decideDataPanelProposals(aggregate, [ambiguous.id], 'accept', {}, now, id)).toBe(0)
  })

  it('settles elapsed intervals from confirmed chapter times and carries the remainder forward', () => {
    const { novel, chapter, aggregate, field } = setup()
    novel.dataPanelChanges = []; chapter.status = 'completed'
    const rule = { id: 'elapsed', trigger: 'elapsed_days' as const, sourceFieldName: STORY_CLOCK_SOURCE, amount: 1, interval: 3, enabled: true }
    editDataPanel(aggregate, { action: 'update', itemId: 'pack', item: { fields: [{ ...field, automationRules: [rule] }] } },
      captureDataPanelBaseline(novel, 'pack'), now, id)
    const first = confirmDataChapterTime(aggregate, { chapterId: chapter.id, chapterIndex: chapter.chapterIndex, content: chapter.content,
      mode: 'absolute', startDay: 0, endDay: 4, label: '第四日', source: 'author' }, captureDataClockBaseline(novel), now, id)
    expect(first.changed).toBe(true)
    expect(chapter.status).toBe('writing')
    expect(decideDataPanelProposals(aggregate, [novel.dataPanelChanges[0].id], 'accept', {}, now, id)).toBe(1)
    expect(novel.dataPanels[0].fields[0].value).toBe('1')
    expect(novel.dataPanels[0].fields[0].automationRules![0].lastSourceValue).toBe(3)
    const next = useNovelStore().addChapter(novel.id, { content: '林澈穿过石桥。' })!
    const second = confirmDataChapterTime(aggregate, { chapterId: next.id, chapterIndex: next.chapterIndex, content: next.content,
      mode: 'relative', elapsedDays: 3, label: '第七日', source: 'author' }, captureDataClockBaseline(novel), now, id)
    expect(second.changed).toBe(true)
    expect(novel.dataPanelChanges[0].status).toBe('pending')
    expect(novel.dataPanelChanges[0].newValue).toBe('2')
    expect(decideDataPanelProposals(aggregate, [novel.dataPanelChanges[0].id], 'accept', {}, now, id)).toBe(1)
    expect(novel.dataPanels[0].fields[0].value).toBe('2')
    expect(novel.dataPanels[0].fields[0].automationRules![0].lastSourceValue).toBe(6)
  })

  it('distinguishes no-op success from missing targets and does not append impact or history', () => {
    const { novel, aggregate } = setup(), panel = novel.dataPanels[0]
    expect(editDataPanel(aggregate, { action: 'update', itemId: panel.id, item: { name: panel.name } }, captureDataPanelBaseline(novel, panel.id), now, id))
      .toEqual({ item: panel, changed: false })
    expect(editDataStoryClock(aggregate, novel.storyClock!.currentDay, novel.storyClock!.label, captureDataClockBaseline(novel), now, id))
      .toEqual({ clock: novel.storyClock, changed: false })
    expect(aggregate.workspace.impactReports || []).toEqual([])
    expect(panel.versions || []).toEqual([])
  })

  it('binds the displayed clock label but ignores automation bookkeeping in review signatures', () => {
    const { novel, chapter, field } = setup()
    recordStoryTime(novel, { chapterId: chapter.id, chapterIndex: chapter.chapterIndex, content: chapter.content, mode: 'absolute',
      startDay: 0, endDay: 0, label: '故事起点', source: 'author' }, now, id)
    field.automationRules = [{ id: 'mention', trigger: 'on_mention', amount: 1, interval: 1, enabled: true }]
    const before = buildReviewContextVersion(novel, chapter)
    field.automationRules[0].appliedCount = 8; field.automationRules[0].pendingChapterIndex = 0
    expect(buildReviewContextVersion(novel, chapter)).toBe(before)
    const existing = novel.storyClock!.history!.find(row => row.chapterId === chapter.id)!
    recordStoryTime(novel, { chapterId: chapter.id, chapterIndex: chapter.chapterIndex, content: chapter.content, mode: 'absolute',
      startDay: 0, endDay: 0, label: '寒冬的第一夜', source: 'author', replace: true, expectedRecordId: existing.id }, now, id)
    expect(buildReviewContextVersion(novel, chapter)).not.toBe(before)
  })

  it('validates provenance and decision timestamps when importing backups', () => {
    const { novel, proposal } = setup()
    const backup = () => JSON.stringify(createTestProjectBackup([novel], []))
    expect(parseProjectBackup(backup()).novels[0].dataPanelChanges[0].sourceBinding).toEqual(proposal.sourceBinding)
    proposal.sourceBinding!.novelId = 'foreign'
    expect(() => parseProjectBackup(backup())).toThrow('其他作品')
    proposal.sourceBinding!.novelId = novel.id; proposal.updatedAt = 'invalid'
    expect(() => parseProjectBackup(backup())).toThrow('updatedAt')
  })
  it('rejects same-length rewritten prose, foreign provenance, unbound legacy proposals and renamed targets', () => {
    const { novel, chapter, proposal, field } = setup()
    expect(dataPanelProposalSourceIsCurrent(novel, proposal)).toBe(true)
    const content = chapter.content
    chapter.content = chapter.content.replace('两枚', '三枚')
    expect(dataPanelProposalSourceIsCurrent(novel, proposal)).toBe(false)
    chapter.content = content; field.name = '银钱'
    expect(dataPanelProposalSourceIsCurrent(novel, proposal)).toBe(false)
    field.name = '铜钱'
    expect(dataPanelProposalSourceIsCurrent({ ...novel, id: 'foreign' }, proposal)).toBe(false)
    expect(dataPanelProposalSourceIsCurrent(novel, { ...proposal, sourceBinding: undefined })).toBe(false)
  })

  it('requires a unique original quotation and preserves its original whitespace', () => {
    const { novel, chapter, proposal } = setup()
    chapter.content = '林澈拾起两枚\n 铜钱，放入背包。'
    const binding = bindDataPanelProposalSource(novel, chapter, proposal, 'chapter')
    expect(binding).toMatchObject({ quote: '拾起两枚\n 铜钱' })
    chapter.content += chapter.content
    expect(() => bindDataPanelProposalSource(novel, chapter, proposal, 'chapter')).toThrow('唯一')
  })

  it('accepts exactly once, stores history and invalidates written reviews with the decision', () => {
    const { novel, chapter, proposal, aggregate, field } = setup()
    chapter.contentReviewSignature = 'old-review'; chapter.status = 'finalized'
    expect(decideDataPanelProposals(aggregate, [proposal.id, proposal.id], 'accept', {}, now, id)).toBe(1)
    expect(field.value).toBe('2'); expect(proposal.status).toBe('accepted')
    expect(chapter.contentReviewSignature).toBe(''); expect(chapter.status).toBe('writing')
    expect(novel.dataPanels[0].versions).toHaveLength(1)
    expect(aggregate.workspace.impactReports).toHaveLength(1)
    expect(decideDataPanelProposals(aggregate, [proposal.id], 'accept', {}, now, id)).toBe(0)
  })

  it('prevents plan-only mentions and refuses a mismatching automation body', () => {
    const { novel, chapter, field } = setup()
    novel.dataPanels[0].name = '灵稻'
    field.automationRules = [{ id: 'mention', trigger: 'on_mention', amount: 1, interval: 1, enabled: true }]
    expect(queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.content, now, id).added).toBe(0)
    expect(() => queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.title, now, id)).toThrow('正文已变化')
  })

  it('independent fields remain confirmable after another suggestion is accepted', () => {
    const { novel, chapter, aggregate, field } = setup()
    novel.dataPanelChanges = []
    const second: DataPanelField = { ...field, id: 'silver', name: '银钱' }
    novel.dataPanels[0].fields.push(second)
    for (const entry of [field, second]) entry.automationRules = [{ id: entry.id + '-rule', trigger: 'per_chapter', amount: 1, schedule: [1, 10], interval: 1, enabled: true }]
    expect(queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.content, now, id).added).toBe(2)
    const first = novel.dataPanelChanges[0], next = novel.dataPanelChanges[1]
    expect(decideDataPanelProposals(aggregate, [first.id], 'accept', {}, now, id)).toBe(1)
    expect(dataPanelProposalSourceIsCurrent(novel, next)).toBe(true)
    expect(decideDataPanelProposals(aggregate, [next.id], 'accept', {}, now, id)).toBe(1)
    expect(novel.dataPanels[0].fields.map(row => row.value)).toEqual(['1', '1'])
    expect(novel.dataPanels[0].fields.map(row => row.automationRules![0].appliedCount)).toEqual([1, 1])
    const nextChapter = useNovelStore().addChapter(novel.id, { content: '林澈再次数钱。' })!
    expect(queueDataPanelAutomation(novel, nextChapter.chapterIndex, nextChapter.content, now, id).added).toBe(2)
    expect(novel.dataPanelChanges.slice(0, 2).map(row => row.newValue)).toEqual(['11', '11'])
  })

  it('leaves a rule pending when an earlier decision changes its source field within the batch', () => {
    const { novel, chapter, aggregate, field } = setup()
    novel.dataPanelChanges = []
    const days: DataPanelField = { id: 'days', name: '天数', value: '6', unit: '天', note: '', type: 'days' }
    novel.dataPanels[0].fields.push(days)
    const rule = { id: 'growth', trigger: 'elapsed_days' as const, sourceFieldName: '天数', amount: 1, interval: 3, lastSourceValue: 0, enabled: true }
    field.automationRules = [rule]
    queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.content, now, id)
    const automatic = novel.dataPanelChanges[0]
    const manual: DataPanelChange = { ...automatic, id: id(), fieldId: days.id, fieldName: days.name, oldValue: '6', newValue: '9', createdAt: '2026-10-30T00:00:00.000Z' }
    manual.sourceBinding = bindAuthorDataPanelProposalSource(novel, manual)
    novel.dataPanelChanges.push(manual)
    expect(decideDataPanelProposals(aggregate, [automatic.id, manual.id], 'accept', {}, now, id)).toBe(1)
    expect(automatic.status).toBe('pending'); expect(field.value).toBe('0'); expect(rule.lastSourceValue).toBe(0)
    expect(queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.content, now, id).added).toBe(1)
    expect(novel.dataPanelChanges[0].newValue).toBe('3')
    const replacement = novel.dataPanelChanges[0]
    expect(decideDataPanelProposals(aggregate, [automatic.id], 'reject', {}, now, id)).toBe(0)
    expect(field.automationRules![0].pendingChapterIndex).toBe(chapter.chapterIndex)
    expect(rule.lastSourceValue).toBe(0)
    expect(decideDataPanelProposals(aggregate, [replacement.id], 'accept', {}, now, id)).toBe(1)
    expect(field.value).toBe('3'); expect(rule.lastSourceValue).toBe(9)
  })

  it.each(['author', 'chapter'] as const)('同批先改变归属后仍可应用 %s 字段变化', kind => {
    const { novel, chapter, aggregate, proposal, field } = setup()
    const panel = novel.dataPanels[0]
    panel.category = '装备'; panel.ownerItemId = 'owner-a'; panel.equipmentState = 'stored'
    novel.dataPanels.push(...['林澈', '苏禾'].map((name, index) => ({ id: index ? 'owner-b' : 'owner-a', name, category: '角色' as const,
      fields: [], relatedKeywords: [], createdAt: now, updatedAt: now })))
    const transfer: DataPanelChange = { ...proposal, id: id(), fieldId: 'equipment', fieldName: '持有状态',
      oldValue: equipmentSnapshot(panel, novel.dataPanels), newValue: '苏禾装备',
      mutation: { kind: 'equipment', ownerItemName: '苏禾', state: 'equipped' }, createdAt: '2026-10-30T00:00:00.000Z' }
    for (const change of [transfer, proposal]) change.sourceBinding = kind === 'author'
      ? bindAuthorDataPanelProposalSource(novel, change) : bindDataPanelProposalSource(novel, chapter, change, 'chapter')
    novel.dataPanelChanges.push(transfer)
    expect(decideDataPanelProposals(aggregate, [proposal.id, transfer.id], 'accept', {}, now, id)).toBe(2)
    expect(panel.ownerItemId).toBe('owner-b'); expect(transfer.status).toBe('accepted')
    expect(field.value).toBe('2'); expect(proposal.status).toBe('accepted')
  })

  it('改过正文后只保留本章最新的推算，应用后只结算一次', () => {
    const { novel, chapter, aggregate, field, proposal } = setup()
    field.automationRules = [{ id: 'per-chapter', trigger: 'per_chapter', amount: 1, interval: 1, enabled: true }]
    const queue = () => queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.content, now, id)
    expect(queue().added).toBe(1)
    const old = novel.dataPanelChanges[0]
    chapter.content += '林澈走远了。'
    expect(queue()).toEqual({ changed: true, added: 1 })
    const replacement = novel.dataPanelChanges[0]
    expect(replacement.id).not.toBe(old.id)
    expect(novel.dataPanelChanges).toEqual([replacement, proposal])
    expect(decideDataPanelProposals(aggregate, [replacement.id], 'accept', {}, now, id)).toBe(1)
    expect(queue()).toEqual({ changed: false, added: 0 })
    expect(field.value).toBe('1')
    expect(field.automationRules[0].appliedCount).toBe(1)
  })

  it('reuses a pending calculation when its reservation is lost, without duplicate proposals', () => {
    const { novel, chapter, aggregate, field } = setup()
    novel.dataPanelChanges = []
    field.automationRules = [{ id: 'per-chapter', trigger: 'per_chapter', amount: 1, interval: 1, enabled: true }]
    queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.content, now, id)
    const proposal = novel.dataPanelChanges[0]
    delete field.automationRules[0].pendingChapterIndex
    expect(decideDataPanelProposals(aggregate, [proposal.id], 'accept', {}, now, id)).toBe(0)
    expect(queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.content, now, id)).toEqual({ changed: true, added: 0 })
    expect(novel.dataPanelChanges).toHaveLength(1)
    expect(decideDataPanelProposals(aggregate, [proposal.id], 'accept', {}, now, id)).toBe(1)
    expect(field.automationRules[0].appliedCount).toBe(1)
  })

  it.each(['equipment', 'create'] as const)('rejects a same-name replacement of an existing %s owner', kind => {
    const { novel, chapter, proposal } = setup()
    novel.dataPanels.push({ id: 'owner-a', name: '林澈', category: '角色', fields: [], relatedKeywords: [], createdAt: now, updatedAt: now })
    proposal.mutation = kind === 'equipment' ? { kind, ownerItemName: '林澈', state: 'equipped' }
      : { kind, item: { name: '铁剑', category: '装备', fields: [], relatedKeywords: [], ownerItemName: '林澈' } }
    proposal.sourceBinding = bindDataPanelProposalSource(novel, chapter, proposal, 'chapter')
    expect(proposal.sourceBinding.ownerTarget).toEqual({ name: '林澈', itemId: 'owner-a' })
    proposal.sourceBinding.ownerTarget = { itemId: 'owner-a', name: '林澈' }
    expect(dataPanelProposalSourceIsCurrent(novel, proposal)).toBe(true)
    novel.dataPanels[1].id = 'owner-b'
    expect(dataPanelProposalSourceIsCurrent(novel, proposal)).toBe(false)
  })

  it('supports an explicit owner creation and equipment creation in the same accepted batch', () => {
    const { novel, chapter, proposal, aggregate } = setup()
    const owner: DataPanelChange = { ...proposal, id: 'owner-candidate', itemId: 'new:owner', oldValue: '未记录',
      mutation: { kind: 'create', item: { name: '林澈', category: '角色', fields: [], relatedKeywords: [] } } }
    const equipment: DataPanelChange = { ...proposal, id: 'equipment-candidate', itemId: 'new:sword', oldValue: '未记录',
      mutation: { kind: 'create', item: { name: '铁剑', category: '装备', fields: [], relatedKeywords: [], ownerItemName: '林澈' } } }
    owner.sourceBinding = bindDataPanelProposalSource(novel, chapter, owner, 'chapter')
    equipment.sourceBinding = bindDataPanelProposalSource(novel, chapter, equipment, 'chapter')
    expect(equipment.sourceBinding.ownerTarget).toEqual({ name: '林澈', itemId: null })
    novel.dataPanelChanges = [equipment, owner]
    expect(decideDataPanelProposals(aggregate, [equipment.id, owner.id], 'accept', {}, now, id)).toBe(2)
    expect(novel.dataPanels.find(row => row.name === '铁剑')!.ownerItemId).toBe(novel.dataPanels.find(row => row.name === '林澈')!.id)
  })

  it('ignoring stale automation cannot consume a new rule, and permits a new calculation', () => {
    const { novel, chapter, aggregate, field } = setup()
    novel.dataPanelChanges = []
    const rule = { id: 'daily', trigger: 'per_chapter' as const, amount: 1, interval: 1, enabled: true, appliedCount: 0 }
    field.automationRules = [rule]
    queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.content, now, id)
    const previous = novel.dataPanelChanges[0]
    rule.amount = 4
    expect(decideDataPanelProposals(aggregate, [previous.id], 'reject', {}, now, id)).toBe(1)
    expect(rule.appliedCount).toBe(0)
    expect(queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.content, now, id).added).toBe(1)
    expect(novel.dataPanelChanges[0].newValue).toBe('4')
  })

  it.each(['accept', 'reject'] as const)('advances a leading zero schedule only after the author chooses %s', decision => {
    const { novel, chapter, aggregate, field } = setup()
    novel.dataPanelChanges = []
    field.automationRules = [{ id: 'zero-first', trigger: 'per_chapter', amount: 0, schedule: [0, 2], interval: 1, enabled: true, appliedCount: 0 }]
    const rule = field.automationRules[0]
    expect(queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.content, now, id).added).toBe(1)
    const proposal = novel.dataPanelChanges[0]
    expect(proposal).toMatchObject({ oldValue: '0', newValue: '0', status: 'pending' })
    expect(field.value).toBe('0'); expect(rule.appliedCount).toBe(0)
    expect(queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.content, now, id).added).toBe(0)
    expect(decideDataPanelProposals(aggregate, [proposal.id], decision, {}, now, id)).toBe(1)
    expect(field.value).toBe('0'); expect(rule.appliedCount).toBe(1)
    expect(decideDataPanelProposals(aggregate, [proposal.id], decision, {}, now, id)).toBe(0)
    expect(queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.content, now, id).added).toBe(0)
    const next = useNovelStore().addChapter(novel.id, { content: '林澈再次清点背包。' })!
    expect(queueDataPanelAutomation(novel, next.chapterIndex, next.content, now, id).added).toBe(1)
    expect(novel.dataPanelChanges[0].newValue).toBe('2')
  })

  it('settles both opposing rules when their first net change is zero', () => {
    const { novel, chapter, aggregate, field } = setup()
    novel.dataPanelChanges = []
    field.automationRules = [
      { id: 'gain', trigger: 'per_chapter', amount: 1, schedule: [1, 2], interval: 1, enabled: true },
      { id: 'loss', trigger: 'per_chapter', amount: -1, schedule: [-1, 0], interval: 1, enabled: true },
    ]
    expect(queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.content, now, id).added).toBe(1)
    expect(novel.dataPanelChanges[0].newValue).toBe('0')
    expect(decideDataPanelProposals(aggregate, [novel.dataPanelChanges[0].id], 'accept', {}, now, id)).toBe(1)
    expect(field.automationRules.map(rule => rule.appliedCount)).toEqual([1, 1])
    const next = useNovelStore().addChapter(novel.id, { content: '林澈再次清点背包。' })!
    expect(queueDataPanelAutomation(novel, next.chapterIndex, next.content, now, id).added).toBe(1)
    expect(novel.dataPanelChanges[0].newValue).toBe('2')
  })

  it('consumes all skipped chapter steps when their net change is zero', () => {
    const { novel, aggregate, field } = setup()
    novel.dataPanelChanges = []
    useNovelStore().addChapter(novel.id, { content: '林澈跨过石桥。' })
    const chapter = useNovelStore().addChapter(novel.id, { content: '林澈抵达城门。' })!
    field.automationRules = [{ id: 'skip', trigger: 'per_chapter', amount: 1, schedule: [1, -1, 3], interval: 1, enabled: true, lastEvaluatedChapterIndex: 0 }]
    expect(queueDataPanelAutomation(novel, chapter.chapterIndex, chapter.content, now, id).added).toBe(1)
    expect(novel.dataPanelChanges[0].newValue).toBe('0')
    expect(decideDataPanelProposals(aggregate, [novel.dataPanelChanges[0].id], 'accept', {}, now, id)).toBe(1)
    expect(field.automationRules[0].appliedCount).toBe(2)
    const next = useNovelStore().addChapter(novel.id, { content: '林澈检查城门。' })!
    expect(queueDataPanelAutomation(novel, next.chapterIndex, next.content, now, id).added).toBe(1)
    expect(novel.dataPanelChanges[0].newValue).toBe('3')
  })

  it('preserves partial elapsed intervals and consumes the actual multi-chapter schedule count', () => {
    const { novel, aggregate, field } = setup()
    novel.dataPanelChanges = []
    useNovelStore().addChapter(novel.id, { content: '林澈穿过小巷。' })
    useNovelStore().addChapter(novel.id, { content: '林澈进入旧城。' })
    useNovelStore().addChapter(novel.id, { content: '林澈抵达石门。' })
    const chapter3 = novel.chapters[3]
    const rule = { id: 'growth', trigger: 'per_chapter' as const, amount: 1, schedule: [1, 2, 3, 4], interval: 1, enabled: true, lastEvaluatedChapterIndex: 0, appliedCount: 0 }
    field.automationRules = [rule]
    queueDataPanelAutomation(novel, chapter3.chapterIndex, chapter3.content, now, id)
    expect(novel.dataPanelChanges[0].newValue).toBe('6')
    decideDataPanelProposals(aggregate, [novel.dataPanelChanges[0].id], 'accept', {}, now, id)
    expect(rule.appliedCount).toBe(3)
    recordStoryTime(novel, { chapterId: chapter3.id, chapterIndex: chapter3.chapterIndex, content: chapter3.content,
      mode: 'absolute', startDay: 0, endDay: 4, label: '第四日', source: 'author' }, now, id)
    const days = { id: 'days', trigger: 'elapsed_days' as const, amount: 1, interval: 3, sourceFieldName: STORY_CLOCK_SOURCE, enabled: true }
    editDataPanel(aggregate, { action: 'update', itemId: 'pack', item: { fields: [
      { ...novel.dataPanels[0].fields[0], automationRules: [days] },
    ] } }, captureDataPanelBaseline(novel, 'pack'), now, id)
    expect(queueDataPanelAutomation(novel, chapter3.chapterIndex, chapter3.content, now, id).added).toBe(1)
    decideDataPanelProposals(aggregate, [novel.dataPanelChanges[0].id], 'accept', {}, now, id)
    expect(novel.dataPanels[0].fields[0].automationRules![0].lastSourceValue).toBe(3)
  })

  it('rejects stale manual edit baselines and keeps proposal history when deleting a target', () => {
    const { novel, aggregate, field, proposal } = setup()
    const baseline = captureDataPanelBaseline(novel, 'pack')
    field.value = '7'
    expect(() => editDataPanel(aggregate, { action: 'update', itemId: 'pack', item: { name: '旧表单' } }, baseline, now, id)).toThrow('已变化')
    editDataPanel(aggregate, { action: 'delete', itemId: 'pack' }, captureDataPanelBaseline(novel, 'pack'), now, id)
    expect(novel.dataPanels).toHaveLength(0)
    expect(novel.dataPanelChanges).toEqual([proposal])
  })
})
