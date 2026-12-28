import type { ChapterPlan, Novel } from '@/types/novel'
import type { StoryAggregate } from './storyAggregate'
import { appendPlanningVersion, createPlanningSnapshot } from './planningVersions'
import { captureStoryImpact } from './storyImpactAnalysis'
import { appendStoryImpactReport } from './storyImpactTransactions'
import type { StoryImpactChange } from '@/types/storyImpact'
import type { StoryMemoryRecord } from '@/types/storyMemory'
import type { KnowledgeBase } from '@/types/knowledge'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { createCreationDraftFromNovel, syncCreationDraftPlanning } from './reconstructionCreation'
import { registerChapterReviewInvalidation } from './chapterReviewInvalidationRequests'
import { confirmChapterPlan, requireConfirmedStory } from './reconstructionPlanning'
import { volumeChapterRanges } from './volumeParsing'
import { recordCreationUpstreamCheck } from './creationUpstreamChecks'

export type ChapterPlanInput = Omit<ChapterPlan, 'id' | 'createdAt' | 'updatedAt'>
export type ChapterPlanEdit =
  | { action: 'create'; data: ChapterPlanInput }
  | { action: 'create-batch'; plans: ChapterPlanInput[]; planningSourceVersion: string; volumeId?: string }
  | { action: 'update'; planId: string; expectedPlan: string; updates: Partial<Omit<ChapterPlan, 'id' | 'createdAt'>> }
  | { action: 'delete'; planId: string; expectedPlan?: string }
  | { action: 'complete'; chapterIndex: number }
  | { action: 'confirm-planning'; expectedVolumes: string; expectedPlans: string; confirmCreation?: boolean }

export interface ChapterPlanEditResult { changed: boolean; plans: ChapterPlan[]; created?: ChapterPlan; completed: number; reviewChapterIds?: string[] }
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const MAX_PLAN_BEATS = 12

function normalizeBeats(beats: string[]): string[] {
  return beats.map(item => item.trim()).filter(Boolean).slice(0, MAX_PLAN_BEATS)
}

/** 分卷页编辑用：概要和目标一样时当作没写；要点每行一条。 */
export function chapterPlanDetail(plan: Pick<ChapterPlan, 'objective' | 'summary' | 'beats'>): { summary: string; beatsText: string } {
  return { summary: plan.summary === plan.objective ? '' : plan.summary, beatsText: plan.beats.join('\n') }
}

/** 上面的反过来：概要留空就用目标，要点去掉行首的列表记号。 */
export function chapterPlanDetailUpdates(objective: string, detail: { summary: string; beatsText: string }): Pick<ChapterPlan, 'objective' | 'summary' | 'beats'> {
  const target = objective.trim()
  const beats = detail.beatsText.split('\n').map(line => line.replace(/^\s*(?:[-*·•]|\d+[.．、)）])(?!\d)/, ''))
  return { objective: target, summary: detail.summary.trim() || target, beats: normalizeBeats(beats) }
}

/** Inputs used by chapter planning, excluding the plans this candidate batch will add. */
export function chapterPlanningSourceVersion(novel: Novel, memories: StoryMemoryRecord[] = [], knowledge: KnowledgeBase[]): string {
  return buildAnalysisSourceVersionId(JSON.stringify([novel.id, novel.title, novel.outline, novel.volumes,
    novel.characters, novel.eventLog, novel.storyArcs, novel.chapters.map(chapter => [chapter.id, chapter.chapterIndex,
      chapter.volumeIndex, chapter.title, chapter.content, chapter.summary, chapter.summarySource, chapter.status]),
    memories, (novel.knowledgeBaseIds || []).map(id => [id, knowledge.find(base => base.id === id)])]))
}

function normalizePlan(data: ChapterPlanInput, id: string, now: string): ChapterPlan {
  const start = Math.max(0, Math.round(data.targetChapterStart))
  return { ...copy(data), id, title: data.title.trim(), objective: data.objective.trim(), summary: data.summary.trim(),
    beats: normalizeBeats(data.beats), targetChapterStart: start,
    targetChapterEnd: Math.max(start, Math.round(data.targetChapterEnd)), relatedArcIds: [...new Set(data.relatedArcIds)],
    relatedEventIds: [...new Set(data.relatedEventIds)], versions: data.versions || [], createdAt: now, updatedAt: now }
}

/** Apply a chapter-plan mutation to a private aggregate and persist its impact report with it. */
export function applyChapterPlanEdit(aggregate: StoryAggregate, edit: ChapterPlanEdit, now: string, id: () => string,
  knowledge: KnowledgeBase[]): ChapterPlanEditResult {
  const { novel, workspace } = aggregate
  const before = captureStoryImpact(novel, workspace)
  novel.chapterPlans ||= []
  const changes: StoryImpactChange[] = []
  let created: ChapterPlan | undefined
  let completed = 0

  if (edit.action === 'create-batch') {
    if (edit.planningSourceVersion !== chapterPlanningSourceVersion(novel, workspace.storyMemories, knowledge)) {
      throw new Error('生成计划所依据的大纲、正文或记忆已经变化，请重新生成并核对。')
    }
    if (edit.volumeId) {
      const range = volumeChapterRanges(novel.volumes).find(item => item.volumeId === edit.volumeId)
      if (!range) throw new Error('本卷已移除，请重新选择分卷。')
      const occupied = new Set(novel.chapterPlans.filter(plan => plan.status !== 'archived'
        && plan.targetChapterStart === (plan.targetChapterEnd ?? plan.targetChapterStart)).map(plan => plan.targetChapterStart))
      for (const plan of edit.plans) {
        const index = plan.targetChapterStart
        if (!Number.isSafeInteger(index) || index !== plan.targetChapterEnd || index < range.start || index >= range.endExclusive) {
          throw new Error(`本卷建议须逐章保存，章号需在第 ${range.start + 1}–${range.endExclusive} 章之间。`)
        }
        if (occupied.has(index)) throw new Error(`第 ${index + 1} 章已有一条独立章纲，请核对后再确认。`)
        occupied.add(index)
      }
    }
    const planKey = (plan: ChapterPlanInput) => JSON.stringify([plan.horizon, plan.title.trim().toLowerCase(), plan.targetChapterStart])
    const existing = new Set(novel.chapterPlans.filter(plan => !edit.volumeId || plan.status !== 'archived').map(planKey))
    for (const input of edit.plans) {
      if (existing.has(planKey(input))) continue
      const plan = normalizePlan(input, id(), now)
      if (!plan.title || !plan.objective) throw new Error('请检查每条计划的名称和目标。')
      novel.chapterPlans.push(plan); existing.add(planKey(plan))
      changes.push({ target: { kind: 'plan', id: plan.id, label: plan.title }, action: 'create', fields: ['$exists'] })
    }
    if (!changes.length) return { changed: false, plans: novel.chapterPlans, completed: 0 }
  } else if (edit.action === 'create') {
    const plan = normalizePlan(edit.data, id(), now)
    novel.chapterPlans.push(plan); created = plan
    changes.push({ target: { kind: 'plan', id: plan.id, label: plan.title }, action: 'create', fields: ['$exists'] })
  } else if (edit.action === 'update') {
    const plan = novel.chapterPlans.find(item => item.id === edit.planId)
    if (!plan) throw new Error('章节计划已删除，请重新打开。')
    if (edit.expectedPlan && JSON.stringify(plan) !== edit.expectedPlan) throw new Error('章节计划在编辑期间发生变化，请重新打开核对。')
    const beforePlan = createPlanningSnapshot(plan), next = { ...plan, ...copy(edit.updates) } as ChapterPlan
    const afterPlan = createPlanningSnapshot(next)
    if (beforePlan === afterPlan) return { changed: false, plans: novel.chapterPlans, completed: 0 }
    plan.versions = appendPlanningVersion(plan.versions, beforePlan, '编辑前版本', now)
    Object.assign(plan, copy(edit.updates), { updatedAt: now })
    plan.title = plan.title.trim(); plan.objective = plan.objective.trim(); plan.summary = plan.summary.trim()
    plan.targetChapterStart = Math.max(0, Math.round(plan.targetChapterStart))
    plan.targetChapterEnd = Math.max(plan.targetChapterStart, Math.round(plan.targetChapterEnd))
    plan.beats = normalizeBeats(plan.beats)
    changes.push({ target: { kind: 'plan', id: plan.id, label: plan.title }, action: 'update', fields: Object.keys(edit.updates) })
  } else if (edit.action === 'delete') {
    const plan = novel.chapterPlans.find(item => item.id === edit.planId)
    if (!plan) return { changed: false, plans: novel.chapterPlans, completed: 0 }
    if (edit.expectedPlan && JSON.stringify(plan) !== edit.expectedPlan) throw new Error('章节计划在删除期间发生变化，请重新打开核对。')
    changes.push({ target: { kind: 'plan', id: plan.id, label: plan.title }, action: 'delete', fields: ['$exists'] })
    novel.chapterPlans = novel.chapterPlans.filter(item => item.id !== plan.id)
    novel.storyStateProposals = novel.storyStateProposals?.filter(item => item.targetType !== 'chapter_plan' || item.targetId !== plan.id)
  } else if (edit.action === 'confirm-planning') {
    if (JSON.stringify(novel.volumes) !== edit.expectedVolumes || JSON.stringify(novel.chapterPlans) !== edit.expectedPlans) {
      throw new Error('分卷或章节计划已经变化，请重新核对后确认。')
    }
    if (!novel.chapterPlans.length) throw new Error('请先检查并确认至少一条章节计划。')
    if (edit.confirmCreation) {
      const draft = syncCreationDraftPlanning(workspace.creationDraft || createCreationDraftFromNovel(novel, now), novel, now)
      requireConfirmedStory(draft)
      if (!draft.volumes.length || !draft.chapterPlans.some(plan => plan.status !== 'archived')) throw new Error('请先保存分卷与章节计划。')
      // Validate every displayed plan before changing the aggregate. Scene approvals remain separate.
      for (const plan of draft.chapterPlans.filter(plan => plan.status !== 'archived')) confirmChapterPlan(draft, plan.id, now)
    }
    if (novel.chapterPlanConfirmed && !edit.confirmCreation) return { changed: false, plans: novel.chapterPlans, completed: 0 }
    novel.chapterPlanConfirmed = true
    changes.push({ target: { kind: 'novel', id: novel.id, label: novel.title }, action: 'confirm', fields: ['chapterPlanConfirmed'] })
  } else {
    for (const plan of novel.chapterPlans) if (plan.horizon === 'next' && ['planned', 'active'].includes(plan.status)
      && plan.targetChapterStart <= edit.chapterIndex && plan.targetChapterEnd >= edit.chapterIndex) {
      plan.status = 'awaiting_review'; plan.updatedAt = now; completed++
      changes.push({ target: { kind: 'plan', id: plan.id, label: plan.title }, action: 'confirm', fields: ['status'] })
    }
    if (!completed) return { changed: false, plans: novel.chapterPlans, completed: 0 }
  }

  workspace.creationDraft = syncCreationDraftPlanning(workspace.creationDraft || createCreationDraftFromNovel(novel, now), novel, now)
  if (edit.action === 'confirm-planning' && edit.confirmCreation) {
    let draft = workspace.creationDraft
    for (const plan of draft.chapterPlans.filter(plan => plan.status !== 'archived')) draft = confirmChapterPlan(draft, plan.id, now)
    workspace.creationDraft = { ...draft, stage: 'ready', lastSurface: 'ready', volumes: draft.volumes.map(volume => ({ ...volume, approval: 'approved' })),
      approval: { ...draft.approval, 'volume-outline': 'approved', 'chapter-outline': 'approved' }, updatedAt: now }
    workspace.creationDraft = recordCreationUpstreamCheck(workspace.creationDraft, novel, 'volume-outline', now)
  }
  const reviewChapterIds = edit.action === 'confirm-planning' && !edit.confirmCreation ? []
    : registerChapterReviewInvalidation(novel, novel.chapters.map(chapter => chapter.id))
  novel.updatedAt = now
  appendStoryImpactReport(aggregate, before, changes, reviewChapterIds, now, id)
  return { changed: true, plans: novel.chapterPlans, created, completed, reviewChapterIds }
}
