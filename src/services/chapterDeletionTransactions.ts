import type { ArchivedChapter, ArchivedChapterReference, ArchivedDraftPlanStatus, ArchivedPlanStatus, Chapter, ChapterArchiveMetadata, ChapterPlan, Novel } from '@/types/novel'
import type { ReconstructionWorkspaceSnapshot } from '@/types/reconstruction'
import type { StoryImpactChange } from '@/types/storyImpact'
import type { StoryAggregate } from './storyAggregate'
import { reviewLookaheadChanged } from './context'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { chapterPlanSourceVersion } from './reconstructionCreation'
import { reviewCreationDraft } from './reconstructionPlanning'
import { buildChapterReviewSignature, buildReviewContextVersion, type ReviewKnowledgeRevisions } from './reconstructionReviewVersion'
import { captureStoryImpact } from './storyImpactAnalysis'
import { appendStoryImpactReport } from './storyImpactTransactions'
import { storyMemorySignature } from './storyMemory'
import { invalidateStoryTimeSources } from './storyTime'
import { remapStagesForDeletedChapter, remapStagesForInsertedChapter } from './volumeStages'

/** Opaque opening/request snapshot. IDs, never display positions, select the deletion. */
export interface ChapterDeletionBaseline {
  readonly novelId: string
  readonly chapterId?: string
  readonly novel: string
  readonly workspace: string
}

export function captureChapterDeletionBaseline(novel: Novel, chapterId?: string, workspace = ''): ChapterDeletionBaseline {
  return Object.freeze({ novelId: novel.id, chapterId, novel: JSON.stringify(novel), workspace })
}

export function assertChapterDeletionBaseline(novel: Novel, chapterId: string | undefined, baseline: ChapterDeletionBaseline) {
  if (baseline.novelId !== novel.id || baseline.chapterId !== chapterId || baseline.novel !== JSON.stringify(novel)) {
    throw new Error('章节、顺序或故事依据已经变化，请重新打开删除确认。')
  }
}

export type ChapterNumberRange = readonly [first: number, last: number] // 1-based, inclusive
export interface ChapterDeletionPreview {
  kind: 'tail' | 'middle' | 'all'
  deleted: { id: string; number: number; title: string; wordCount: number; hasOutline: boolean }[]
  movedOutlineChapterCount: number
  outlineMoves: { before: ChapterNumberRange; after: ChapterNumberRange }[]
  changedRangePlans: { title: string; before: ChapterNumberRange; after: ChapterNumberRange | null }[]
  reviewItems: string[]
  blockingReason?: string
}

// Deletion leaves an exact hit at the same number. On insertion only that field,
// still at that number, may stay there. A following chapter can now have the same number.
type KeepAtBoundary = (ref: ArchivedChapterReference) => boolean
function referenceKey(ref: ArchivedChapterReference) {
  return JSON.stringify(ref.kind === 'reveal' ? [ref.kind, ref.ids, ref.index, ref.version] : [ref.kind, ref.ids])
}

function remapChapterPlans(novel: Novel, workspace: ReconstructionWorkspaceSnapshot, chapterNumber: number,
  preview: Pick<ChapterDeletionPreview, 'movedOutlineChapterCount' | 'outlineMoves' | 'changedRangePlans'>,
  changes: StoryImpactChange[], offset: -1 | 1, keep: KeepAtBoundary) {
  const firstMoved = offset === -1 ? chapterNumber + 1 : chapterNumber
  const remapRange = (first: number, last: number): ChapterNumberRange | null =>
    offset === -1 && first === chapterNumber && last === chapterNumber
      ? null : [first + offset * Number(first >= firstMoved), last + offset * Number(last >= chapterNumber)]
  const archivedPlans: ArchivedPlanStatus[] = []
  const archivedDraftPlans: ArchivedDraftPlanStatus[] = []
  const moved = new Set<number>()
  const movedPlans = new Map<string, { before: ChapterPlan; after: ChapterPlan }>()
  if (novel.chapterPlans) novel.chapterPlans = novel.chapterPlans.map(plan => {
    if (plan.status === 'archived') return plan
    const before: ChapterNumberRange = [plan.targetChapterStart + 1, plan.targetChapterEnd + 1]
    const after = remapRange(...before)
    const fields: string[] = []
    let next = plan
    if (!after) {
      archivedPlans.push({ id: plan.id, status: plan.status })
      next = { ...plan, status: 'archived' }
      fields.push('status')
    } else {
      if (after[0] !== before[0] || after[1] !== before[1]) {
        next = { ...plan, targetChapterStart: after[0] - 1, targetChapterEnd: after[1] - 1 }
        if (before[0] !== after[0]) fields.push('targetChapterStart')
        if (before[1] !== after[1]) fields.push('targetChapterEnd')
        movedPlans.set('chapter-plan:' + plan.id, { before: plan, after: next })
        if (before[0] === before[1]) moved.add(before[0])
        else preview.changedRangePlans.push({ title: plan.title, before, after })
      }
      const outline = plan.outline
      if (outline?.withheldReveals.some(reveal => reveal.untilChapterNumber >= chapterNumber)) {
        // Reveals have no IDs. Compare the post-deletion list, not the pre-deletion
        // numbers, so two identical clues originally due one chapter apart stay distinct.
        let version: string | undefined
        const withheldReveals = outline.withheldReveals.map((reveal, index) => {
          const number = reveal.untilChapterNumber
          if (number < chapterNumber) return reveal
          if (number === chapterNumber) {
            version ??= buildAnalysisSourceVersionId(JSON.stringify(outline.withheldReveals.map(row =>
              [row.content, row.untilChapterNumber - Number(offset === -1 && row.untilChapterNumber > chapterNumber)])))
            if (keep({ kind: 'reveal', ids: [plan.id], index, version })) return reveal
          }
          return { ...reveal, untilChapterNumber: number + offset }
        })
        if (withheldReveals.some((row, index) => row !== outline.withheldReveals[index])) {
          next = { ...next, outline: { ...outline, withheldReveals } }
          fields.push('outline')
        }
      }
    }
    if (fields.length) changes.push({ target: { kind: 'plan', id: plan.id, label: plan.title }, action: 'update', fields })
    return next
  })
  preview.movedOutlineChapterCount = moved.size
  for (const number of [...moved].sort((a, b) => a - b)) {
    const last = preview.outlineMoves[preview.outlineMoves.length - 1]
    if (last && last.before[1] === number - 1) {
      last.before = [last.before[0], number]
      last.after = [last.after[0], number + offset]
    } else preview.outlineMoves.push({ before: [number, number], after: [number + offset, number + offset] })
  }

  const remapRows = <T extends { chapterNumber: number }>(rows: T[]) => rows
    .filter(row => offset === 1 || row.chapterNumber !== chapterNumber)
    .map(row => row.chapterNumber >= firstMoved ? { ...row, chapterNumber: row.chapterNumber + offset } : row)
  if (workspace.chapterOutlineCandidates) workspace.chapterOutlineCandidates = remapRows(workspace.chapterOutlineCandidates)
  if (workspace.outlineOpeningChecks) workspace.outlineOpeningChecks = remapRows(workspace.outlineOpeningChecks)
  const draft = workspace.creationDraft
  if (draft) workspace.creationDraft = { ...draft, chapterPlans: draft.chapterPlans.map(plan => {
    if (plan.status === 'archived') return plan
    const end = plan.endNumber ?? plan.number
    const range = remapRange(plan.number, end)
    if (!range) {
      archivedDraftPlans.push({ id: plan.id, status: plan.status })
      return { ...plan, status: 'archived' }
    }
    if (range[0] === plan.number && range[1] === end) return plan
    const next = { ...plan, number: range[0] }
    if (plan.endNumber !== undefined) next.endNumber = range[1]
    const move = movedPlans.get(plan.id)
    if (move && plan.sourceVersion === chapterPlanSourceVersion(move.before, plan.volumeId)) {
      next.sourceVersion = chapterPlanSourceVersion(move.after, plan.volumeId)
    }
    return next
  }) }
  return { archivedPlans, archivedDraftPlans }
}

function remapChapterReferences(novel: Novel, chapterIndex: number, offset: -1 | 1,
  reviewItems: string[], keep: KeepAtBoundary, previousIndex?: number) {
  const removed = `被删的第 ${chapterIndex + 1} 章`
  const check = `在${removed}，请核对`
  const planned = `原计划在${removed}，现在落在新的第 ${chapterIndex + 1} 章，请核对`
  const remap = <K extends string>(row: Partial<Record<NoInfer<K>, number>>, field: K,
    reference?: ArchivedChapterReference, message?: string) => {
    const index = row[field]
    if (index === undefined || index < chapterIndex) return
    if (index === chapterIndex && reference && keep(reference)) {
      if (offset === -1 && message) reviewItems.push(message)
    } else if (offset === 1 || index > chapterIndex) row[field] = index + offset
    else if (previousIndex === undefined) delete row[field]
    else row[field] = previousIndex
  }
  novel.characters = novel.characters.map(character => {
    const next = { ...character }
    remap(next, 'firstAppearChapter', { kind: 'character', ids: [character.id] }, `人物「${character.name}」首次出场${check}`)
    return next
  })
  novel.eventLog = novel.eventLog.map(event => {
    const next = { ...event }, label = `事件「${event.title}」`
    const ids = [event.id]
    remap(next, 'targetChapter', { kind: 'eventTarget', ids }, label + planned)
    remap(next, 'chapterIndex', { kind: 'eventRecord', ids }, label + '的记录' + check)
    remap(next, 'lastProgressChapterIndex', { kind: 'eventProgress', ids }, label + '的进展记录' + check)
    remap(next, 'resolvedChapterIndex', { kind: 'eventResolution', ids }, label + '的解决记录' + check)
    return next
  })
  if (novel.storyArcs) novel.storyArcs = novel.storyArcs.map(arc => ({ ...arc, nodes: arc.nodes.map(node => {
    const next = { ...node }, label = `里程碑「${node.title}」`
    const ids = [arc.id, node.id]
    remap(next, 'targetChapter', { kind: 'nodeTarget', ids }, label + planned)
    remap(next, 'actualChapter', { kind: 'nodeActual', ids }, label + '的实际落点' + check)
    return next
  }) }))
  if (novel.dataPanels) novel.dataPanels = novel.dataPanels.map(item => {
    const next = { ...item, fields: item.fields.map(field => field.automationRules ? {
      ...field, automationRules: field.automationRules.map(rule => {
        const next = { ...rule }
        remap(next, 'pendingChapterIndex', { kind: 'pendingRule', ids: [item.id, field.id, rule.id] }, `数据规则「${item.name}／${field.name}」${planned}`)
        remap(next, 'lastEvaluatedChapterIndex')
        return next
      }),
    } : field) }
    remap(next, 'lastMentionChapterIndex', { kind: 'panelMention', ids: [item.id] }, `数据「${item.name}」上次提及${check}`)
    return next
  })
  if (novel.dataPanelChanges) novel.dataPanelChanges = novel.dataPanelChanges.map(change => {
    const next = { ...change }
    remap(next, 'chapterIndex', { kind: 'panelChange', ids: [change.id] }, `数据决定「${change.itemName}／${change.fieldName}」的记录${check}`)
    return next
  })
  if (novel.storyStateProposals) novel.storyStateProposals = novel.storyStateProposals.map(proposal => {
    const next = { ...proposal }
    remap(next, 'chapterIndex', { kind: 'proposal', ids: [proposal.id] }, `故事提案「${proposal.targetTitle}」的记录${check}`)
    return next
  })
  if (novel.storyClock) {
    novel.storyClock = { ...novel.storyClock }
    remap(novel.storyClock, 'lastChapterIndex')
  }
}

function invalidChapterOrder(chapters: Chapter[]): boolean {
  const ids = new Set<string>(), indices = new Set<number>()
  for (const chapter of chapters) {
    if (!chapter.id.trim() || ids.has(chapter.id) || !Number.isSafeInteger(chapter.chapterIndex)
      || chapter.chapterIndex < 0 || indices.has(chapter.chapterIndex)) return true
    ids.add(chapter.id); indices.add(chapter.chapterIndex)
  }
  return false
}

function hasActiveChapterRun(workspace: ReconstructionWorkspaceSnapshot, affected: Chapter[]): boolean {
  for (const run of workspace.aiRuns || []) if (['queued', 'running', 'paused', 'needs_author'].includes(run.status)) {
    const { targetId, chapterStart, chapterEnd } = run
    if (affected.some(chapter => chapter.id === targetId || (chapterStart !== undefined && chapterEnd !== undefined
      && chapter.chapterIndex >= chapterStart && chapter.chapterIndex <= chapterEnd))) return true
  }
  return false
}

/**
 * Only for the insert/remove plans below: the prefix keeps the very same chapter objects.
 * Skip only the contiguous prefix whose review inputs cannot have changed. From the
 * first possible difference onwards, compare as usual (including effects on later
 * chapters of clearing a review). Unknown or chapter-backed dependencies start at 0.
 */
function firstReviewIndex(novel: Novel, workspace: ReconstructionWorkspaceSnapshot, next: Novel, boundary: number) {
  if (!next.chapters.some(row => row.chapterIndex < boundary)) return boundary
  if (next.chapters.some((row, index) => row.chapterIndex < boundary && row !== novel.chapters[index])) return 0
  if (workspace.canonMutations.length || reviewCreationDraft(workspace.creationDraft) || novel.dataPanels?.length
    || novel.storyClock?.history?.some(item => item.kind !== 'origin')
    || novel.volumes.some(volume => volume.stages?.length)) return 0
  if (novel.characters.some((row, index) => {
    const first = row.firstAppearChapter, moved = next.characters[index].firstAppearChapter
    return row.provenance || (first !== moved
      && (Math.min(first, moved) < boundary || (first <= 1) !== (moved <= 1)))
  })) return 0
  // Earlier reviews can only see a subset of these same current, bound sources.
  const memories = workspace.storyMemories
  if (memories?.length && storyMemorySignature(novel, memories, boundary) !== storyMemorySignature(next, memories, boundary)) return 0

  let first = boundary
  // Remappers preserve order and reuse untouched plans. Even withheld clues
  // don't enter buildReviewContext until their plan starts.
  for (const [index, plan] of (novel.chapterPlans || []).entries()) {
    const moved = next.chapterPlans![index]
    if (plan !== moved) first = Math.min(first, plan.targetChapterStart, moved.targetChapterStart)
  }
  // Historical events and semantic records enter strictly after their chapter.
  // Check forward-looking prompts separately, using their own selection rules.
  for (const [index, event] of novel.eventLog.entries()) {
    if (event.provenance || event.source === 'ai' || !event.title.trim()) return 0
    const moved = next.eventLog[index]
    if (event.chapterIndex !== moved.chapterIndex || event.targetChapter !== moved.targetChapter
      || event.lastProgressChapterIndex !== moved.lastProgressChapterIndex || event.resolvedChapterIndex !== moved.resolvedChapterIndex) {
      first = Math.min(first, event.chapterIndex + 1, moved.chapterIndex + 1)
    }
  }
  const movedArcs = new Set<string>()
  for (const [index, arc] of (novel.storyArcs || []).entries()) {
    if (arc.provenance || !arc.title.trim()) return 0
    for (const [i, node] of arc.nodes.entries()) {
      if (node.provenance || !node.title.trim() || node.status === 'completed') return 0
      const moved = next.storyArcs![index].nodes[i]
      if (node.targetChapter === moved.targetChapter && node.actualChapter === moved.actualChapter) continue
      movedArcs.add(arc.id)
      first = Math.min(first, (node.actualChapter ?? node.targetChapter) + 1, (moved.actualChapter ?? moved.targetChapter) + 1)
    }
  }
  if (!Number.isSafeInteger(first) || reviewLookaheadChanged(novel, next, movedArcs)) return 0
  return first
}

export interface ChapterOrderReview {
  changed: Set<string>
  /** Only the unresolved, written prefix needs a final check after status/time changes. */
  beforeSignatures: Map<string, string>
}

/** Only these two standalone operations may supply an already checked set to the coordinator.
 * Composed edits must still use the ordinary transaction and its full before/after comparison. */
export class ChapterOrderOperation<R> {
  private constructor(private readonly steps: (aggregate: StoryAggregate, knowledge: ReviewKnowledgeRevisions) =>
    Generator<void, { value: R; review?: ChapterOrderReview }, void>) {}

  run(aggregate: StoryAggregate, knowledge: ReviewKnowledgeRevisions) {
    return this.steps(aggregate, knowledge)
  }

  static delete(chapterId: string | undefined, baseline: ChapterDeletionBaseline, id: () => string, start: () => void) {
    return new ChapterOrderOperation<boolean>((aggregate, knowledge) =>
      deleteChapterSteps(aggregate, chapterId, baseline, new Date().toISOString(), id, knowledge, start))
  }

  static restore(archivedId: string, baseline: ChapterRestoreBaseline, id: () => string, start: () => void) {
    return new ChapterOrderOperation<boolean>((aggregate, knowledge) =>
      restoreChapterSteps(aggregate, archivedId, baseline, new Date().toISOString(), id, knowledge, start))
  }
}

function* changedReviewChapterIds(novel: Novel, workspace: ReconstructionWorkspaceSnapshot, next: Novel,
  nextWorkspace: ReconstructionWorkspaceSnapshot, knowledge: ReviewKnowledgeRevisions, boundary: number,
  only?: ReadonlySet<string>) {
  const first = firstReviewIndex(novel, workspace, next, boundary)
  const original = new Map(novel.chapters.map(chapter => [chapter.id, chapter]))
  const context = (book: Novel, snapshot: ReconstructionWorkspaceSnapshot, chapter: Chapter) =>
    buildReviewContextVersion(book, chapter, knowledge, snapshot.creationDraft, snapshot.canonMutations, snapshot.storyMemories)
  const changed = new Set<string>(), beforeSignatures = new Map<string, string>()
  for (const chapter of next.chapters) {
    if (only && !only.has(chapter.id)) continue
    const before = original.get(chapter.id)
    // projectChapterReview binds [id, chapterIndex] even for empty or oversized manuscripts.
    if (!before || before.chapterIndex !== chapter.chapterIndex) {
      changed.add(chapter.id)
    } else if (chapter.chapterIndex >= first) {
      const previous = context(novel, workspace, before)
      if (!only && before.content.trim()) beforeSignatures.set(chapter.id, buildChapterReviewSignature(before.content, previous))
      yield
      if (previous !== context(next, nextWorkspace, chapter)) changed.add(chapter.id)
      yield
    }
  }
  return { changed, beforeSignatures }
}

/** Synchronous domain callers use the same steps as the time-sliced store transaction. */
function finish<T>(steps: Generator<void, T, void>): T {
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

function updateChapterChangeState(novel: Novel, workspace: ReconstructionWorkspaceSnapshot,
  changed: ReadonlySet<string>, now: string, deleted?: ReadonlySet<string>) {
  invalidateStoryTimeSources(novel)
  novel.currentWordCount = novel.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0)
  novel.updatedAt = now
  for (const chapter of novel.chapters) if (changed.has(chapter.id)) {
    chapter.contentReviewSignature = ''
    chapter.contentReviewCoverage = undefined
    chapter.reviewRewriteBlockedSignature = ''
    if (['completed', 'reviewed', 'finalized'].includes(chapter.status)) chapter.status = chapter.content.trim() ? 'writing' : 'draft'
    chapter.updatedAt = now
  }
  for (const candidate of workspace.candidates) if ((changed.has(candidate.chapterId || '') || deleted?.has(candidate.chapterId || '')
    || (deleted && candidate.evidence.some(evidence => evidence.sourceType === 'chapter' && deleted.has(evidence.sourceId))))
    && (candidate.status === 'proposed' || candidate.status === 'deferred')) {
    candidate.status = 'stale'
    candidate.updatedAt = now
  }
}

function* computeChapterDeletion(novel: Novel, workspace: ReconstructionWorkspaceSnapshot,
  chapterId: string | undefined, knowledge: ReviewKnowledgeRevisions, previewOnly: boolean) {
  const removed = novel.chapters.filter(chapter => chapterId === undefined || chapter.id === chapterId)
    .sort((a, b) => a.chapterIndex - b.chapterIndex)
  const deleted = new Set(removed.map(chapter => chapter.id))
  const remaining = novel.chapters.filter(chapter => !deleted.has(chapter.id)).sort((a, b) => a.chapterIndex - b.chapterIndex)
  const deletedIndex = removed[0]?.chapterIndex
  const renumbered = remaining.filter(chapter => deletedIndex !== undefined && chapter.chapterIndex > deletedIndex)
  const movedIds = new Set(renumbered.map(chapter => chapter.id))
  const preview: ChapterDeletionPreview = {
    kind: chapterId === undefined ? 'all' : renumbered.length ? 'middle' : 'tail',
    deleted: removed.map(chapter => ({
      id: chapter.id, number: chapter.chapterIndex + 1, title: chapter.title, wordCount: chapter.wordCount,
      hasOutline: (novel.chapterPlans || []).some(plan => plan.status !== 'archived'
        && plan.targetChapterStart === chapter.chapterIndex && plan.targetChapterEnd === chapter.chapterIndex),
    })),
    movedOutlineChapterCount: 0, outlineMoves: [], changedRangePlans: [], reviewItems: [],
  }
  const next = { ...novel, chapters: remaining.map(chapter => movedIds.has(chapter.id)
    ? { ...chapter, chapterIndex: chapter.chapterIndex - 1 } : chapter) }
  const nextWorkspace = { ...workspace }
  const changes: StoryImpactChange[] = []
  const result = { preview, deleted, removed, remaining, next, nextWorkspace, changes,
    review: { changed: new Set<string>(), beforeSignatures: new Map<string, string>() },
    archivedPlanning: {} as ChapterArchiveMetadata }
  const block = (reason: string) => {
    preview.blockingReason = reason
    return result
  }
  if (!removed.length) return result
  if (invalidChapterOrder(novel.chapters)) return block('章节编号或顺序有误，请先核对目录。')
  const affected = [...removed, ...renumbered]
  if (affected.some(chapter => chapter.status === 'locked')) return block('删除会移除或调整已锁定的章节，请先解锁。')
  if (hasActiveChapterRun(workspace, affected)) return block('有正在进行的 AI 任务涉及这些章节，请先完成或取消任务。')
  changes.push(...removed.map((chapter): StoryImpactChange => ({
    target: { kind: 'chapter', id: chapter.id, label: `第 ${chapter.chapterIndex + 1} 章 ${chapter.title || '未命名'}` },
    action: 'delete', fields: ['$exists', 'content'],
  })))
  for (const chapter of renumbered) {
    changes.push({ target: { kind: 'chapter', id: chapter.id, label: chapter.title || '未命名' }, action: 'update', fields: ['chapterIndex'] })
  }
  if (preview.kind === 'middle') {
    const index = removed[0].chapterIndex
    const previous = remaining.filter(chapter => chapter.chapterIndex < index).pop()
    const stages = remapStagesForDeletedChapter(novel.volumes, index)
    next.volumes = stages.volumes
    for (const title of stages.removed) preview.reviewItems.push(`阶段「${title}」调整后没有剩余章节，已移除，请核对`)
    const entries: ArchivedChapterReference[] = []
    const keep: KeepAtBoundary = ref => {
      if (!previewOnly) entries.push(ref)
      return true
    }
    result.archivedPlanning = remapChapterPlans(next, nextWorkspace, index + 1, preview, changes, -1, keep)
    remapChapterReferences(next, index, -1, preview.reviewItems, keep, previous?.chapterIndex)
    if (entries.length) result.archivedPlanning.archivedReferences = { nextChapterId: renumbered[0].id, entries }
  }
  // A custom cross-chapter evidence link absent from the shared context signature
  // cannot be invalidated safely by merely clearing the chapter's display flag.
  const citing = new Set<string>()
  for (const review of workspace.chapterReviews || []) if (!deleted.has(review.chapterId)
    && review.findings.some(finding => finding.evidence.some(evidence => evidence.sourceType === 'chapter' && deleted.has(evidence.sourceId)))) {
    citing.add(review.chapterId)
  }
  if (previewOnly && !citing.size) return result
  // The dialog only consumes the blocking decision, never the full invalidation set.
  result.review = yield* changedReviewChapterIds(novel, workspace, next, nextWorkspace, knowledge,
    removed[0].chapterIndex, previewOnly ? citing : undefined)
  for (const id of citing) if (!result.review.changed.has(id)) {
    return block('其他章节的审校仍引用将删除的正文，请先核对相关审校。')
  }
  return result
}

export function previewChapterDeletion(novel: Novel, workspace: ReconstructionWorkspaceSnapshot,
  chapterId?: string, knowledge: ReviewKnowledgeRevisions = []): ChapterDeletionPreview {
  return finish(computeChapterDeletion(novel, workspace, chapterId, knowledge, true)).preview
}

/** Mutate only a private aggregate; the caller saves and then publishes it. */
export function deleteChaptersWithImpact(aggregate: StoryAggregate, chapterId: string | undefined,
  baseline: ChapterDeletionBaseline, now: string, id: () => string, knowledge: ReviewKnowledgeRevisions = []): boolean {
  return finish(deleteChapterSteps(aggregate, chapterId, baseline, now, id, knowledge)).value
}

function* deleteChapterSteps(aggregate: StoryAggregate, chapterId: string | undefined,
  baseline: ChapterDeletionBaseline, now: string, id: () => string, knowledge: ReviewKnowledgeRevisions, start?: () => void) {
  const { novel, workspace } = aggregate
  if (!novel.chapters.some(chapter => chapterId === undefined || chapter.id === chapterId)) return { value: false }
  start?.()
  assertChapterDeletionBaseline(novel, chapterId, baseline)
  const { preview, deleted, removed, remaining, next, nextWorkspace, review, changes, archivedPlanning } =
    yield* computeChapterDeletion(novel, workspace, chapterId, knowledge, false)
  if (preview.blockingReason) throw new Error(preview.blockingReason)
  const before = captureStoryImpact(novel, workspace)
  const archivedChapters = [...(novel.archivedChapters || []), ...removed.map(chapter => ({
    ...JSON.parse(JSON.stringify(chapter)), archivedAt: now, ...archivedPlanning,
  }))].sort((a, b) => a.archivedAt.localeCompare(b.archivedAt) || a.id.localeCompare(b.id))
  for (const [index, chapter] of remaining.entries()) if (chapter.chapterIndex !== next.chapters[index].chapterIndex) {
    chapter.chapterIndex = next.chapters[index].chapterIndex
    chapter.updatedAt = now
  }
  Object.assign(novel, next, { chapters: remaining, archivedChapters })
  Object.assign(workspace, nextWorkspace)
  updateChapterChangeState(novel, workspace, review.changed, now, deleted)
  // Review rows, findings, author notes, Canon mutations and memories retain their
  // original IDs/versions/decisions. Missing or reordered sources are historical,
  // never rebound to the chapter which happens to inherit the old display number.
  appendStoryImpactReport(aggregate, before, changes, [...review.changed], now, id, undefined, 'changed-inputs')
  return { value: true, review }
}

export interface ChapterRestorePreview {
  kind: 'tail' | 'middle'
  chapter: { id: string; number: number; title: string; wordCount: number }
  outline: 'restored' | 'occupied' | 'none' | 'unknown'
  movedOutlineChapterCount: number
  outlineMoves: { before: ChapterNumberRange; after: ChapterNumberRange }[]
  changedRangePlans: { title: string; before: ChapterNumberRange; after: ChapterNumberRange }[]
  reviewItems: string[]
  blockingReason?: string
}

export interface ChapterRestoreBaseline {
  readonly novelId: string
  readonly archivedId: string
  readonly novel: string
  readonly workspace: string
}

export function captureChapterRestoreBaseline(novel: Novel, archivedId: string, workspace = ''): ChapterRestoreBaseline {
  return Object.freeze({ novelId: novel.id, archivedId, novel: JSON.stringify(novel), workspace })
}

export function assertChapterRestoreBaseline(novel: Novel, archivedId: string, baseline: ChapterRestoreBaseline): void {
  if (baseline.novelId !== novel.id || baseline.archivedId !== archivedId || baseline.novel !== JSON.stringify(novel)) {
    throw new Error('章节、顺序或故事依据已经变化，请重新打开恢复确认。')
  }
}

function restoreChapterPlans(novel: Novel, workspace: ReconstructionWorkspaceSnapshot, archived: ArchivedChapter,
  position: number, preview: ChapterRestorePreview, changes: StoryImpactChange[]) {
  const plans = novel.chapterPlans
  const occupied = plans?.some(plan => plan.status !== 'archived'
    && plan.targetChapterStart === position && plan.targetChapterEnd === position)
  if (archived.archivedPlans === undefined) {
    preview.outline = occupied ? 'restored' : 'unknown'
    if (!occupied) preview.reviewItems.push('原来的细纲可能已归档，请在结构页核对')
  } else {
    const statuses = new Map(archived.archivedPlans.map(plan => [plan.id, plan.status]))
    const isArchivedOriginal = (plan: ChapterPlan) => plan.status === 'archived'
      && plan.targetChapterStart === plan.targetChapterEnd && statuses.has(plan.id)
    if (!plans?.some(isArchivedOriginal)) preview.outline = 'none'
    else if (occupied) {
      preview.outline = 'occupied'
      preview.reviewItems.push(`第 ${position + 1} 章已有细纲，原来的细纲保留在归档里，请在结构页核对`)
    } else {
      preview.outline = 'restored'
      novel.chapterPlans = plans.map(plan => {
        if (!isArchivedOriginal(plan)) return plan
        const fields = ['status']
        if (plan.targetChapterStart !== position) fields.push('targetChapterStart', 'targetChapterEnd')
        changes.push({ target: { kind: 'plan', id: plan.id, label: plan.title }, action: 'update', fields })
        return { ...plan, status: statuses.get(plan.id)!, targetChapterStart: position, targetChapterEnd: position }
      })
    }
  }

  const draft = workspace.creationDraft
  const number = position + 1
  if (draft && archived.archivedDraftPlans && !draft.chapterPlans.some(plan => plan.status !== 'archived'
    && plan.number === number && (plan.endNumber ?? plan.number) === number)) {
    const statuses = new Map(archived.archivedDraftPlans.map(plan => [plan.id, plan.status]))
    workspace.creationDraft = { ...draft, chapterPlans: draft.chapterPlans.map(plan => {
      const status = statuses.get(plan.id)
      return status !== undefined && plan.status === 'archived' && plan.number === (plan.endNumber ?? plan.number)
        ? { ...plan, status, number, ...(plan.endNumber !== undefined && { endNumber: number }) } : plan
    }) }
  }
}

function computeChapterRestore(novel: Novel, workspace: ReconstructionWorkspaceSnapshot, archived: ArchivedChapter) {
  const ordered = [...novel.chapters].sort((a, b) => a.chapterIndex - b.chapterIndex)
  const position = Math.min(archived.chapterIndex, (ordered[ordered.length - 1]?.chapterIndex ?? -1) + 1)
  const affected = ordered.filter(chapter => chapter.chapterIndex >= position)
  const insertionIndex = ordered.length - affected.length
  const preview: ChapterRestorePreview = {
    kind: affected.length ? 'middle' : 'tail',
    chapter: { id: archived.id, number: position + 1, title: archived.title, wordCount: archived.wordCount },
    outline: 'unknown', movedOutlineChapterCount: 0, outlineMoves: [], changedRangePlans: [], reviewItems: [],
  }
  const block = (reason: string) => {
    preview.blockingReason = reason
    return { preview, transaction: undefined }
  }
  if (invalidChapterOrder(ordered) || invalidChapterOrder([archived])) return block('章节编号或顺序有误，请先核对目录。')
  if (ordered.some(chapter => chapter.id === archived.id)) return block('这一章和目录里的章节重复，无法恢复。')
  if (affected.some(chapter => chapter.status === 'locked')) return block('恢复会调整已锁定的章节，请先解锁。')
  if (hasActiveChapterRun(workspace, affected)) return block('有正在进行的 AI 任务涉及这些章节，请先完成或取消任务。')

  const { archivedAt: _archivedAt, archivedPlans: _archivedPlans, archivedDraftPlans: _archivedDraftPlans, archivedReferences, ...chapter } = archived
  chapter.chapterIndex = position
  const renumbered = affected.map(row => ({ ...row, chapterIndex: row.chapterIndex + 1 }))
  const next: Novel = {
    ...novel,
    chapters: [...ordered.slice(0, insertionIndex), chapter, ...renumbered],
    archivedChapters: novel.archivedChapters!.filter(row => row.id !== archived.id),
  }
  const nextWorkspace = { ...workspace }
  const changes: StoryImpactChange[] = [{
    target: { kind: 'chapter', id: chapter.id, label: `第 ${position + 1} 章 ${chapter.title || '未命名'}` },
    action: 'create', fields: ['$exists', 'content'],
  }]
  for (const row of renumbered) {
    changes.push({ target: { kind: 'chapter', id: row.id, label: row.title || '未命名' }, action: 'update', fields: ['chapterIndex'] })
  }
  if (preview.kind === 'middle') {
    next.volumes = remapStagesForInsertedChapter(novel.volumes, position)
    const anchored = archivedReferences?.nextChapterId === affected[0].id
    const keys = new Set(anchored ? archivedReferences.entries.map(referenceKey) : [])
    const keep: KeepAtBoundary = ref => keys.size > 0 && keys.delete(referenceKey(ref))
    remapChapterPlans(next, nextWorkspace, position + 1, preview, changes, 1, keep)
    remapChapterReferences(next, position, 1, preview.reviewItems, keep)
    if (archivedReferences && (!anchored || keys.size)) preview.reviewItems.push('删除后目录或故事关联已变动，未匹配的关联按现有章号顺延，请核对')
  }
  restoreChapterPlans(next, nextWorkspace, archived, position, preview, changes)
  if (chapter.volumeIndex >= 0 && !novel.volumes.some(volume => volume.volumeIndex === chapter.volumeIndex)) {
    chapter.volumeIndex = ordered[insertionIndex - 1]?.volumeIndex ?? ordered[insertionIndex]?.volumeIndex ?? chapter.volumeIndex
    preview.reviewItems.push(`原来的分卷已不存在，已放进第 ${chapter.volumeIndex + 1} 卷，请核对`)
  }
  return { preview, transaction: { next, nextWorkspace, changes, renumbered, position } }
}

export function previewChapterRestore(novel: Novel, workspace: ReconstructionWorkspaceSnapshot,
  archivedId: string, _knowledge: ReviewKnowledgeRevisions = []): ChapterRestorePreview {
  const archived = novel.archivedChapters!.find(chapter => chapter.id === archivedId)!
  return computeChapterRestore(novel, workspace, archived).preview
}

/** Mutate only a private aggregate; the caller saves and then publishes it. */
export function restoreArchivedChapterWithImpact(aggregate: StoryAggregate, archivedId: string,
  baseline: ChapterRestoreBaseline, now: string, id: () => string, knowledge: ReviewKnowledgeRevisions = []): boolean {
  return finish(restoreChapterSteps(aggregate, archivedId, baseline, now, id, knowledge)).value
}

function* restoreChapterSteps(aggregate: StoryAggregate, archivedId: string,
  baseline: ChapterRestoreBaseline, now: string, id: () => string, knowledge: ReviewKnowledgeRevisions, start?: () => void) {
  const { novel, workspace } = aggregate
  const archived = novel.archivedChapters?.find(chapter => chapter.id === archivedId)
  if (!archived) return { value: false }
  start?.()
  assertChapterRestoreBaseline(novel, archivedId, baseline)
  const { preview, transaction } = computeChapterRestore(novel, workspace, archived)
  if (!transaction) throw new Error(preview.blockingReason)
  const { next, nextWorkspace, changes, renumbered, position } = transaction
  const review = yield* changedReviewChapterIds(novel, workspace, next, nextWorkspace, knowledge, position)
  const before = captureStoryImpact(novel, workspace)
  for (const chapter of renumbered) chapter.updatedAt = now
  Object.assign(novel, next)
  Object.assign(workspace, nextWorkspace)
  updateChapterChangeState(novel, workspace, review.changed, now)
  appendStoryImpactReport(aggregate, before, changes, [...review.changed], now, id, undefined, 'changed-inputs')
  return { value: true, review }
}

