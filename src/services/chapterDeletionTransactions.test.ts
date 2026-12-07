// NOTE: 中段删除只减去被删章所占的编号。任务区间按已有章节删除前的编号判断。
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { ChapterPlan, Novel } from '@/types/novel'
import type { CandidateChange, ChapterOutlineCandidate, ChapterReview, ReviewFinding } from '@/types/reconstruction'
import { createEmptyCreationDraft } from '@/types/reconstruction'
import { characterStateFixture, knowledgeCandidate } from '@/test/characterStateFixture'
import type { StoryAggregate } from './storyAggregate'
import { captureChapterDeletionBaseline, deleteChaptersWithImpact, previewChapterDeletion } from './chapterDeletionTransactions'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { buildChapterReviewSignature, buildChapterReviewSourceVersion, buildReviewContextVersion } from './reconstructionReviewVersion'
import { canFinalizeChapter } from './reconstructionReview'
import { getCharacterStateSnapshot } from './reconstructionCharacterState'
import { acceptStoryChange } from './storyDecisions'
import { appendEntityRevision, captureEntityRevision } from './entityProvenance'
import { withCurrentStoryEntities } from './effectiveStory'
import { createStoryMemoryBinding, getStoryMemoryStatus } from './storyMemory'
import { adoptChapterOutlineCandidates } from './chapterOutlineTransactions'
import { buildWritingContext } from './context'
import { buildPlotSkeletonFromOutline, syncCreationDraftPlanning } from './reconstructionCreation'
import { getApprovedPlanning } from './reconstructionPlanning'

const now = '2026-10-31T09:00:00.000Z'
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value))
let sequence = 0
const id = () => 'deletion-test-' + ++sequence

function fixture(): StoryAggregate {
  const { novel } = characterStateFixture()
  return { novel: copy(novel), workspace: { candidates: [], canonMutations: [], chapterReviews: [], reviewFindings: [], aiRuns: [] } }
}
function remove(aggregate: StoryAggregate, chapterId?: string) {
  return deleteChaptersWithImpact(aggregate, chapterId, captureChapterDeletionBaseline(aggregate.novel, chapterId), now, id)
}
function review(aggregate: StoryAggregate, index: number): ChapterReview {
  const chapter = aggregate.novel.chapters[index]
  const context = buildReviewContextVersion(aggregate.novel, chapter, [], aggregate.workspace.creationDraft,
    aggregate.workspace.canonMutations, aggregate.workspace.storyMemories)
  chapter.contentReview = '【审核通过】合成报告。'
  chapter.contentReviewSignature = buildChapterReviewSignature(chapter.content, context)
  chapter.status = 'finalized'
  const result: ChapterReview = { id: 'review-' + chapter.id, chapterId: chapter.id, startedAt: now, completedAt: now,
    sourceVersionId: buildChapterReviewSourceVersion(chapter.content, context), deterministicChecksPassed: true,
    semanticChecksPassed: true, status: 'approved', findings: [], candidateChanges: [] }
  aggregate.workspace.chapterReviews!.push(result)
  return result
}

function planFor(first: number, last = first): ChapterPlan {
  return {
    id: `plan-${first}-${last}`, title: `章纲 ${first}–${last}`, objective: '', summary: '', beats: [], horizon: 'near',
    targetChapterStart: first - 1, targetChapterEnd: last - 1, relatedArcIds: [], relatedEventIds: [],
    status: 'planned', source: 'user', createdAt: now, updatedAt: now,
    outline: { plot: `细纲专属〔${first}〕`, keyEvents: [], endingState: '', castCharacterIds: [], mustHappen: [], withheldReveals: [] },
  }
}

function numberedBook(numbers = Array.from({ length: 60 }, (_, index) => index + 1)): StoryAggregate {
  const aggregate = fixture(), { novel } = aggregate
  const template = novel.chapters[0]
  novel.chapters = Array.from({ length: 40 }, (_, chapterIndex) => ({
    ...template, id: `chapter-${chapterIndex + 1}`, chapterIndex, title: `第 ${chapterIndex + 1} 章`,
  }))
  novel.chapterPlans = numbers.map(number => {
    const plan = planFor(number)
    if (number <= 40) plan.chapterId = novel.chapters[number - 1].id
    return plan
  })
  return aggregate
}

function outlineCandidate(plan: ChapterPlan): ChapterOutlineCandidate {
  return {
    id: id(), planId: plan.id, chapterNumber: plan.targetChapterStart + 1, title: plan.title, outline: copy(plan.outline!),
    baseVersion: buildAnalysisSourceVersionId(JSON.stringify(plan)), source: 'ai', status: 'pending', createdAt: now,
  }
}

function expectBlocked(aggregate: StoryAggregate, chapterId: string, reason: string) {
  const before = copy(aggregate)
  const preview = previewChapterDeletion(aggregate.novel, aggregate.workspace, chapterId)
  expect(preview.blockingReason).toBe(reason)
  expect(preview.blockingReason).not.toMatch(/[a-z]/)
  expect(() => remove(aggregate, chapterId)).toThrow(new RegExp(`^${reason}$`))
  expect(aggregate).toEqual(before)
}

describe('chapter deletion domain boundary', () => {
  beforeEach(() => { setActivePinia(createPinia()); sequence = 0 })

  it('deletes by stable ID, compacts chronological order and records actual changed review inputs', () => {
    const aggregate = fixture(), { novel, workspace } = aggregate
    const [first, middle, last] = novel.chapters
    const firstReview = review(aggregate, 0), lastReview = review(aggregate, 2)
    const firstSnapshot = copy(first), lastSource = lastReview.sourceVersionId
    novel.chapters.reverse() // physical array position is not chapter identity/order
    expect(remove(aggregate, middle.id)).toBe(true)
    expect(novel.chapters.map(row => [row.id, row.chapterIndex])).toEqual([[first.id, 0], [last.id, 1]])
    expect(novel.currentWordCount).toBe(first.wordCount + last.wordCount)
    expect(first).toEqual(firstSnapshot)
    expect(last).toMatchObject({ status: 'writing', contentReviewSignature: '', reviewRewriteBlockedSignature: '' })
    expect(last.contentReviewCoverage).toBeUndefined()
    expect(workspace.chapterReviews).toEqual([firstReview, lastReview])
    const current = buildChapterReviewSourceVersion(last.content, buildReviewContextVersion(novel, last))
    expect(current).not.toBe(lastSource)
    expect(canFinalizeChapter(lastReview, current)).toBe(false)
    expect(workspace.impactReports).toHaveLength(1)
    expect(workspace.impactReports![0]).toMatchObject({ reviewPolicy: 'changed-inputs', reviewChapterIds: [last.id],
      changes: [{ target: { kind: 'chapter', id: middle.id }, action: 'delete', fields: ['$exists', 'content'] },
        { target: { kind: 'chapter', id: last.id }, action: 'update', fields: ['chapterIndex'] }] })
    expect(workspace.impactReports![0].beforeVersion).not.toBe(workspace.impactReports![0].afterVersion)
  })

  it('preserves Canon, accepted decisions, evidence and memories while removing their effective source', () => {
    const aggregate = fixture(), { novel, workspace } = aggregate
    const removed = novel.chapters[1]
    const candidate = knowledgeCandidate(novel, 1)
    workspace.candidates.push(candidate)
    acceptStoryChange(aggregate, candidate.id, now)
    const scope = { kind: 'book' as const, throughChapterId: removed.id }
    workspace.storyMemories = [{ id: 'memory', novelId: novel.id, title: '合成旧回顾', scope, summary: '城主仍然在世。',
      source: createStoryMemoryBinding(novel, scope, '城主仍然在世。', 'author', now), history: [] }]
    const finding: ReviewFinding = { id: 'intentional', chapterId: removed.id, sourceVersionId: buildAnalysisSourceVersionId(removed.content),
      type: 'plot', severity: 'warning', title: '合成问题', explanation: '保留伏笔', evidence: candidate.evidence,
      blocksFinalization: false, status: 'intentional', authorNote: '作者有意设计，不得删除决定。' }
    workspace.reviewFindings.push(finding)
    review(aggregate, 1).findings.push(copy(finding))
    const history = copy({ canon: workspace.canonMutations, decisions: workspace.reviewFindings,
      reviews: workspace.chapterReviews, memories: workspace.storyMemories, accepted: workspace.candidates })
    expect(remove(aggregate, removed.id)).toBe(true)
    expect(workspace.canonMutations).toEqual(history.canon)
    expect(workspace.reviewFindings).toEqual(history.decisions)
    expect(workspace.chapterReviews).toEqual(history.reviews)
    expect(workspace.candidates).toEqual(history.accepted)
    expect(workspace.storyMemories).toEqual(history.memories)
    expect(getCharacterStateSnapshot(novel, workspace.canonMutations, 100).knowledge).toEqual([])
    expect(getCharacterStateSnapshot(novel, workspace.canonMutations, 100).invalid[0].issue).toBe('来源章节已删除')
    expect(getStoryMemoryStatus(novel, workspace.storyMemories![0])).not.toBe('current')
  })

  it('retains chapter-backed entity history and excludes a deleted source from Canon projection', () => {
    const aggregate = fixture(), { novel } = aggregate, chapter = novel.chapters[1]
    const event: Novel['eventLog'][number] = { id: 'source-event', title: '书信', description: '城主仍然在世', chapterIndex: 1,
      type: '主线', characters: [], source: 'ai', status: 'developing', timestamp: now }
    appendEntityRevision(event, captureEntityRevision('event', undefined, event, { kind: 'chapter', chapterId: chapter.id,
      chapterIndex: 1, sourceVersionId: buildAnalysisSourceVersionId(chapter.content),
      evidence: [{ quote: '苏禾向林澈出示书信，城主仍然在世。' }] }, now, 'event-provenance'))
    novel.eventLog.push(event)
    const original = copy(event)
    expect(withCurrentStoryEntities(novel).eventLog).toHaveLength(1)
    expect(remove(aggregate, chapter.id)).toBe(true)
    expect(novel.eventLog).toEqual([original])
    expect(withCurrentStoryEntities(novel).eventLog).toEqual([])
  })

  it('keeps pending source evidence but makes deleted or renumbered candidates stale', () => {
    const aggregate = fixture(), { novel, workspace } = aggregate
    const removed = novel.chapters[1], moved = novel.chapters[2]
    const make = (chapterId: string, status: CandidateChange['status']): CandidateChange => ({ id: id(), chapterId, novelId: novel.id,
      type: 'fact', proposedValue: '合成候选', status, createdAt: now, updatedAt: now,
      evidence: [{ id: id(), sourceType: 'chapter', sourceId: chapterId, quote: '合成引文' }] })
    workspace.candidates.push(make(removed.id, 'proposed'), make(moved.id, 'deferred'), make(removed.id, 'rejected'))
    const oldEvidence = copy(workspace.candidates.map(row => row.evidence))
    remove(aggregate, removed.id)
    expect(workspace.candidates.map(row => row.status)).toEqual(['stale', 'stale', 'rejected'])
    expect(workspace.candidates.map(row => row.evidence)).toEqual(oldEvidence)
  })

  it('deletes an empty tail without moving future plans, reveals, targets or tasks', () => {
    const { novel, workspace } = numberedBook(Array.from({ length: 20 }, (_, index) => index + 41))
    const tail = novel.chapters[39]
    tail.content = ''
    tail.wordCount = 0
    novel.chapterPlans![0].outline!.withheldReveals = [{ content: '旧钥匙', untilChapterNumber: 48 }]
    novel.eventLog = [{ id: 'event', chapterIndex: 0, targetChapter: 44, title: '来信', description: '', characters: [], type: '主线', timestamp: now, source: 'user' }]
    novel.storyArcs = [{ id: 'arc', title: '主线', description: '', type: 'main', importance: 1, status: 'active', reactivateAt: '', characterIds: [],
      nodes: [{ id: 'node', title: '到港', description: '', targetChapter: 44, status: 'pending', createdAt: now, updatedAt: now }], createdAt: now, updatedAt: now }]
    workspace.aiRuns = [{ id: 'future', mode: 'autonomous', taskType: 'draft', status: 'running', chapterStart: 40, chapterEnd: 59, createdAt: now, updatedAt: now }]
    const before = copy(novel)
    const preview = previewChapterDeletion(novel, workspace, tail.id)
    expect(preview).toMatchObject({ kind: 'tail', movedOutlineChapterCount: 0, outlineMoves: [], changedRangePlans: [],
      deleted: [{ id: tail.id, number: 40, wordCount: 0, hasOutline: false }] })
    expect(preview.blockingReason).toBeUndefined()
    expect(remove({ novel, workspace }, tail.id)).toBe(true)
    expect(novel.chapterPlans).toEqual(before.chapterPlans)
    expect(novel.eventLog).toEqual(before.eventLog)
    expect(novel.storyArcs).toEqual(before.storyArcs)
  })

  it('moves written and future outlines with their chapter numbers on a middle delete', () => {
    const aggregate = numberedBook(), { novel, workspace } = aggregate
    const deleted = novel.chapters[9]
    const [early] = novel.chapterPlans!
    early.outline!.withheldReveals = [{ content: '稍后', untilChapterNumber: 15 },
      { content: '此处', untilChapterNumber: 10 }]
    const cross = planFor(8, 12)
    novel.chapterPlans!.push(cross)
    const original = copy(novel.chapterPlans!.slice(0, 60))
    novel.eventLog = [{ id: 'event', chapterIndex: 0, targetChapter: 9, title: '送出信件', description: '', characters: [], type: '主线', timestamp: now, source: 'user' }]
    novel.storyArcs = [{ id: 'arc', title: '主线', description: '', type: 'main', importance: 1, status: 'active', reactivateAt: '', characterIds: [],
      nodes: [{ id: 'node', title: '到港', description: '', targetChapter: 19, status: 'pending', createdAt: now, updatedAt: now }], createdAt: now, updatedAt: now }]
    const [hit, moved] = novel.chapterPlans!.slice(9, 11).map(outlineCandidate)
    workspace.chapterOutlineCandidates = [hit, moved]
    workspace.outlineOpeningChecks = [
      { chapterNumber: 10, fromPlanId: original[8].id, chapterId: deleted.id, createdAt: now },
      { chapterNumber: 11, fromPlanId: original[9].id, chapterId: novel.chapters[10].id, createdAt: now },
    ]
    const before = copy(aggregate)
    const preview = previewChapterDeletion(novel, workspace, deleted.id)
    expect(aggregate).toEqual(before)
    expect(preview).toMatchObject({ kind: 'middle', deleted: [{ id: deleted.id, number: 10, hasOutline: true }], movedOutlineChapterCount: 50,
      outlineMoves: [{ before: [11, 60], after: [10, 59] }], changedRangePlans: [{ title: cross.title, before: [8, 12], after: [8, 11] }] })
    expect(preview.reviewItems).toContain('事件「送出信件」原计划在被删的第 10 章，现在落在新的第 10 章，请核对')
    expect(remove(aggregate, deleted.id)).toBe(true)
    expect(novel.chapterPlans![9]).toEqual({ ...original[9], status: 'archived' })
    expect(novel.chapterPlans!.slice(10, 60).map(plan => [plan.id, plan.targetChapterStart + 1, plan.targetChapterEnd + 1, plan.chapterId]))
      .toEqual(original.slice(10).map(plan => [plan.id, plan.targetChapterStart, plan.targetChapterEnd, plan.chapterId]))
    for (const chapter of novel.chapters) {
      expect(novel.chapterPlans!.find(plan => plan.status !== 'archived' && plan.chapterId === chapter.id)!.targetChapterStart).toBe(chapter.chapterIndex)
    }
    expect(novel.chapterPlans![0].outline!.withheldReveals.map(reveal => reveal.untilChapterNumber)).toEqual([14, 10])
    expect(novel.eventLog[0].targetChapter).toBe(9)
    expect(novel.storyArcs![0].nodes[0].targetChapter).toBe(18)
    expect(workspace.chapterOutlineCandidates).toEqual([{ ...moved, chapterNumber: 10 }])
    expect(workspace.outlineOpeningChecks).toEqual([{ ...before.workspace.outlineOpeningChecks![1], chapterNumber: 10 }])
    expect(workspace.impactReports![0].changes).toContainEqual(expect.objectContaining({
      target: expect.objectContaining({ kind: 'plan', id: original[9].id }), action: 'update', fields: ['status'] }))
  })

  it('previews the same archived plan and ranges that the commit produces, keeping gaps between runs', () => {
    const aggregate = numberedBook([8, 10, 11, 12, 15, 16]), { novel, workspace } = aggregate
    const ranges = [planFor(8, 10), planFor(10, 12), planFor(8, 12)]
    novel.chapterPlans!.push(...ranges, { ...planFor(11), id: 'duplicate-11' })
    const deleted = novel.chapters[9]
    const preview = previewChapterDeletion(novel, workspace, deleted.id)
    expect(preview.outlineMoves).toEqual([
      { before: [11, 12], after: [10, 11] }, { before: [15, 16], after: [14, 15] },
    ])
    expect(preview.movedOutlineChapterCount).toBe(4)
    expect(remove(aggregate, deleted.id)).toBe(true)
    const plans = novel.chapterPlans!
    expect(plans.filter(plan => plan.status === 'archived').map(plan => plan.targetChapterStart + 1)).toEqual(preview.deleted.map(chapter => chapter.number))
    const numbers = [11, 12, 15, 16]
    expect(numbers.map(number => plans.find(plan => plan.id === planFor(number).id)!.targetChapterStart + 1))
      .toEqual(preview.outlineMoves.flatMap(({ after: [first, last] }) => Array.from({ length: last - first + 1 }, (_, index) => first + index)))
    expect(preview.changedRangePlans).toEqual([
      { title: ranges[0].title, before: [8, 10], after: [8, 9] },
      { title: ranges[1].title, before: [10, 12], after: [10, 11] },
      { title: ranges[2].title, before: [8, 12], after: [8, 11] },
    ])
    for (const [index, range] of ranges.entries()) {
      const plan = plans.find(plan => plan.id === range.id)!
      expect([plan.targetChapterStart + 1, plan.targetChapterEnd + 1]).toEqual(preview.changedRangePlans[index].after)
    }
  })

  it('keeps a moved candidate on its original base version so adoption detects the conflict', () => {
    const aggregate = numberedBook([10, 11]), { novel, workspace } = aggregate
    const candidate = outlineCandidate(novel.chapterPlans![1])
    workspace.chapterOutlineCandidates = [candidate]
    expect(remove(aggregate, novel.chapters[9].id)).toBe(true)
    expect(workspace.chapterOutlineCandidates).toEqual([{ ...candidate, chapterNumber: 10 }])
    expect(() => adoptChapterOutlineCandidates(aggregate, [candidate.id], now)).toThrow('第 10 章细纲在生成后发生变化')
  })

  it('uses the moved outline in writing context for the original chapter 11', () => {
    const aggregate = numberedBook([10, 11]), { novel } = aggregate
    const chapter = novel.chapters[10]
    expect(remove(aggregate, novel.chapters[9].id)).toBe(true)
    const { chapterGuidance } = buildWritingContext(novel, chapter)
    expect(chapterGuidance).toContain('细纲专属〔11〕')
    expect(chapterGuidance).not.toContain('细纲专属〔10〕')
  })

  it('keeps approved structured plans and their scene links at the new address', () => {
    const aggregate = numberedBook([10, 11]), { novel, workspace } = aggregate
    // 写了细纲的章纲走细纲路径，getApprovedPlanning 只给没有细纲的已批准章纲，这里用不带细纲的计划。
    for (const plan of novel.chapterPlans!) delete plan.outline
    const draft = syncCreationDraftPlanning(createEmptyCreationDraft({ id: 'creation', now }), novel, now)
    const skeleton = buildPlotSkeletonFromOutline(novel, novel.outline, now)
    draft.contract.approval = 'approved'
    draft.skeletons = [{ ...skeleton, approval: 'approved' }]
    draft.selectedSkeletonId = skeleton.id
    draft.approval = { contract: 'approved', skeleton: 'approved', 'volume-outline': 'approved', 'chapter-outline': 'approved', 'scene-outline': 'approved' }
    const plan = draft.chapterPlans[1]
    plan.approval = 'approved'
    plan.scenePlanIds = ['scene-11']
    workspace.creationDraft = draft
    expect(remove(aggregate, novel.chapters[9].id)).toBe(true)
    const moved = workspace.creationDraft.chapterPlans[1]
    expect(moved).toMatchObject({ number: 10, endNumber: 10, approval: 'approved', scenePlanIds: ['scene-11'] })
    expect(workspace.creationDraft.chapterPlans[0].status).toBe('archived')
    expect(getApprovedPlanning(workspace.creationDraft, 9, novel)!.chapters.map(item => item.id)).toContain(plan.id)
    const synced = syncCreationDraftPlanning(workspace.creationDraft, novel, now)
    expect(synced.chapterPlans[1]).toMatchObject({ approval: 'approved', scenePlanIds: ['scene-11'], sourceVersion: moved.sourceVersion })
  })

  // 原先阻止删除的数字关联现在按章号迁移，命中被删章的关联保留原编号并提示核对。
  it('remaps raw chapter references and rewinds evaluation and clock cursors', () => {
    const aggregate = fixture(), { novel, workspace } = aggregate
    novel.characters[0].firstAppearChapter = 2
    novel.eventLog.push({
      id: 'event', chapterIndex: 1, title: '作者事件', description: '', characters: [], type: '主线', timestamp: now, source: 'user',
      lastProgressChapterIndex: 2, resolvedChapterIndex: 2,
    })
    novel.storyClock = { currentDay: 3, label: '第 4 天', lastChapterIndex: 1, updatedAt: now }
    novel.chapters[2].storyDaysElapsed = 2
    novel.dataPanels = [{ id: 'panel', name: '资源', category: '资源', fields: [{ id: 'field', name: '数量', value: '1', unit: '', note: '',
      automationRules: [
        { id: 'rule', trigger: 'per_chapter', amount: 1, interval: 1, enabled: true, pendingChapterIndex: 1, lastEvaluatedChapterIndex: 1 },
      ] }], relatedKeywords: [], lastMentionChapterIndex: 2, createdAt: now, updatedAt: now }]
    novel.dataPanelChanges = [{ id: 'data-decision', itemId: 'panel', fieldId: 'field', itemName: '资源', fieldName: '数量', oldValue: '0', newValue: '1',
      reason: '合成依据', chapterIndex: 2, status: 'accepted', createdAt: now }]
    novel.storyStateProposals = [{ id: 'proposal', targetId: 'plan', targetTitle: '计划', targetType: 'chapter_plan', field: 'status', oldValue: 'active',
      newValue: 'completed', reason: '', evidence: '', chapterIndex: 2, status: 'pending', source: 'ai', createdAt: now, updatedAt: now }]
    const deleted = novel.chapters[1]
    expect(previewChapterDeletion(novel, workspace, deleted.id).reviewItems).toContain('事件「作者事件」的记录在被删的第 2 章，请核对')
    expect(remove(aggregate, deleted.id)).toBe(true)
    expect(novel.characters[0].firstAppearChapter).toBe(1)
    expect(novel.eventLog[0]).toMatchObject({ chapterIndex: 1, lastProgressChapterIndex: 1, resolvedChapterIndex: 1 })
    expect(novel.storyClock!.lastChapterIndex).toBe(0)
    expect(novel.chapters[1].storyDaysElapsed).toBe(2)
    const data = novel.dataPanels[0]
    expect(data.lastMentionChapterIndex).toBe(1)
    expect(data.fields[0].automationRules![0]).toMatchObject({ pendingChapterIndex: 1, lastEvaluatedChapterIndex: 0 })
    expect(novel.dataPanelChanges[0].chapterIndex).toBe(1)
    expect(novel.storyStateProposals[0].chapterIndex).toBe(1)
  })

  it('clears cursors that reached the deleted first chapter', () => {
    const aggregate = fixture(), { novel } = aggregate
    novel.storyClock = { currentDay: 0, label: '第 1 天', lastChapterIndex: 0, updatedAt: now }
    novel.dataPanels = [{ id: 'panel', name: '资源', category: '资源', fields: [{ id: 'field', name: '数量', value: '1', unit: '', note: '',
      automationRules: [{ id: 'rule', trigger: 'per_chapter', amount: 1, interval: 1, enabled: true, lastEvaluatedChapterIndex: 0 }] }], relatedKeywords: [], createdAt: now, updatedAt: now }]
    expect(remove(aggregate, novel.chapters[0].id)).toBe(true)
    expect(novel.storyClock).not.toHaveProperty('lastChapterIndex')
    expect(novel.dataPanels[0].fields[0].automationRules![0]).not.toHaveProperty('lastEvaluatedChapterIndex')
  })

  it('clears all chapters once and keeps plan ranges in place', () => {
    const aggregate = numberedBook([1, 11, 41])
    const { novel, workspace } = aggregate
    novel.chapterPlans!.push(planFor(8, 12))
    const plans = copy(novel.chapterPlans)
    const baseline = captureChapterDeletionBaseline(aggregate.novel)
    const preview = previewChapterDeletion(novel, workspace)
    expect(preview).toMatchObject({ kind: 'all', movedOutlineChapterCount: 0, outlineMoves: [], changedRangePlans: [] })
    expect(preview.deleted).toHaveLength(40)
    expect(deleteChaptersWithImpact(aggregate, undefined, baseline, now, id)).toBe(true)
    expect(novel.chapters).toEqual([])
    expect(novel.currentWordCount).toBe(0)
    expect(novel.chapterPlans).toEqual(plans)
    expect(deleteChaptersWithImpact(aggregate, undefined, baseline, now, id)).toBe(false)
    expect(workspace.impactReports).toHaveLength(1)
    expect(workspace.impactReports![0].changes).toHaveLength(40)
  })

  it.each(['target', 'renumbered'] as const)('blocks a locked %s chapter in preview and commit', kind => {
    const aggregate = fixture()
    aggregate.novel.chapters[kind === 'target' ? 1 : 2].status = 'locked'
    expectBlocked(aggregate, aggregate.novel.chapters[1].id, '删除会移除或调整已锁定的章节，请先解锁。')
  })

  it.each(['queued', 'running', 'paused', 'needs_author'] as const)('blocks an affected %s AI task in preview and commit', status => {
    const aggregate = fixture(), { novel, workspace } = aggregate
    const [, deleted, moved] = novel.chapters
    const scope = status === 'paused' ? { chapterStart: 2, chapterEnd: 2 }
      : status === 'running' ? { chapterStart: 1, chapterEnd: 1 } : { targetId: status === 'queued' ? deleted.id : moved.id }
    workspace.aiRuns = [{ ...scope, id: 'run', mode: 'autonomous', taskType: 'draft', status, createdAt: now, updatedAt: now }]
    expectBlocked(aggregate, deleted.id, '有正在进行的 AI 任务涉及这些章节，请先完成或取消任务。')
  })

  it('blocks deletion when another current review still cites the deleted text', () => {
    const aggregate = fixture()
    const [first, deleted] = aggregate.novel.chapters
    review(aggregate, 0).findings.push({
      id: 'cross-chapter', chapterId: first.id, sourceVersionId: buildAnalysisSourceVersionId(first.content), type: 'plot', severity: 'warning',
      title: '跨章证据', explanation: '后文引用', blocksFinalization: false, status: 'intentional',
      evidence: [{ id: 'chapter-evidence', sourceType: 'chapter', sourceId: deleted.id, quote: deleted.content }],
    })
    expectBlocked(aggregate, deleted.id, '其他章节的审校仍引用将删除的正文，请先核对相关审校。')
  })

  it.each(['id', 'index'] as const)('rejects ambiguous stable chapter %s values before mutation', kind => {
    const aggregate = fixture()
    if (kind === 'id') aggregate.novel.chapters[2].id = aggregate.novel.chapters[1].id
    else aggregate.novel.chapters[2].chapterIndex = 1
    expectBlocked(aggregate, aggregate.novel.chapters[1].id, '章节编号或顺序有误，请先核对目录。')
  })

  it('binds operation scope and refuses changed context, reorder, inserted chapters and lock state', () => {
    for (const update of [
      (novel: Novel) => { novel.chapters[1].content += '改稿' },
      (novel: Novel) => { novel.chapters.reverse() },
      (novel: Novel) => { novel.chapters.push({ ...novel.chapters[2], id: 'new', chapterIndex: 3 }) },
      (novel: Novel) => { novel.chapters[1].status = 'locked' },
      (novel: Novel) => { novel.outline = '新大纲' },
    ]) {
      const aggregate = fixture(), target = aggregate.novel.chapters[1].id
      const baseline = captureChapterDeletionBaseline(aggregate.novel, target)
      update(aggregate.novel)
      const before = copy(aggregate)
      expect(() => deleteChaptersWithImpact(aggregate, target, baseline, now, id)).toThrow('变化')
      expect(aggregate).toEqual(before)
    }
    const aggregate = fixture(), baseline = captureChapterDeletionBaseline(aggregate.novel, aggregate.novel.chapters[1].id)
    expect(() => deleteChaptersWithImpact(aggregate, undefined, baseline, now, id)).toThrow('变化')
  })
})
