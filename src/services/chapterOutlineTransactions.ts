import type { ChapterOutline, ChapterPlan, Novel } from '@/types/novel'
import type { ChapterOutlineCandidate, OutlineOpeningCheck } from '@/types/reconstruction'
import type { StoryImpactChange } from '@/types/storyImpact'
import { captureStoryImpact } from './storyImpactAnalysis'
import { appendStoryImpactReport } from './storyImpactTransactions'
import type { StoryAggregate } from './storyAggregate'
import type { ChapterPlanDraft } from './storyPlanning'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { effectiveSinglePlan } from './chapterOutline'

export interface ChapterOutlineInput {
  planId?: string
  chapterNumber: number
  title: string
  outline: ChapterOutline
  expectedUpdatedAt?: string
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))

function planVersion(plan: ChapterPlan | undefined): string {
  return plan ? buildAnalysisSourceVersionId(JSON.stringify(plan)) : ''
}

/** 只有已有细纲的章末落点真的改了，才提醒下一章核对开场；第一次写细纲不算改动。 */
function openingCheck(novel: Novel, plan: ChapterPlan, chapterNumber: number,
  previousEnding: string | undefined, now: string): OutlineOpeningCheck | undefined {
  if (previousEnding === undefined || previousEnding === plan.outline!.endingState) return
  const nextNumber = chapterNumber + 1
  const chapter = novel.chapters.find(item => item.chapterIndex === nextNumber - 1)
  if (!chapter && !(novel.chapterPlans || []).some(item => item.status !== 'archived'
    && item.targetChapterStart <= nextNumber - 1 && item.targetChapterEnd >= nextNumber - 1)) return
  return { chapterNumber: nextNumber, chapterId: chapter?.content.trim() ? chapter.id : undefined, fromPlanId: plan.id, createdAt: now }
}

function addOpeningChecks(aggregate: StoryAggregate, checks: Array<OutlineOpeningCheck | undefined>): void {
  for (const check of checks) {
    if (!check) continue
    const rows = aggregate.workspace.outlineOpeningChecks ||= []
    if (!rows.some(row => row.chapterNumber === check.chapterNumber && row.fromPlanId === check.fromPlanId)) rows.push(check)
  }
}

function commitChapterOutline(novel: Novel, input: ChapterOutlineInput, source: ChapterPlan['source'], now: string,
  id: () => string): { plan: ChapterPlan; check?: OutlineOpeningCheck; change?: StoryImpactChange } {
  const plans = novel.chapterPlans || []
  const previous = input.planId ? plans.find(plan => plan.id === input.planId) : undefined
  if (input.planId && (!previous
    || (input.expectedUpdatedAt !== undefined && previous.updatedAt !== input.expectedUpdatedAt))) {
    throw new Error('这章细纲在别处改过了，请刷新后再改')
  }
  const chapter = novel.chapters.find(item => item.chapterIndex === input.chapterNumber - 1)
  const outline = clone(input.outline)
  const details = {
    title: input.title, outline,
    summary: outline.plot, beats: [...outline.keyEvents],
    chapterId: chapter?.content.trim() ? chapter.id : undefined,
    source,
  }
  const firstLine = outline.plot.split('\n')[0]
  let plan: ChapterPlan
  if (previous) {
    plan = { ...previous, ...details, objective: previous.objective || firstLine }
    if (JSON.stringify(plan) === JSON.stringify(previous)) return { plan: previous }
    plan.updatedAt = now
    plans[plans.indexOf(previous)] = plan
  } else {
    const latestWritten = Math.max(0, ...novel.chapters.filter(item => item.content.trim())
      .map(item => item.chapterIndex + 1))
    const distance = input.chapterNumber - latestWritten
    plan = {
      ...details, id: id(),
      objective: firstLine,
      horizon: distance === 1 ? 'next' : distance <= 5 ? 'near' : 'far',
      targetChapterStart: input.chapterNumber - 1, targetChapterEnd: input.chapterNumber - 1,
      relatedArcIds: [], relatedEventIds: [],
      status: 'planned', createdAt: now, updatedAt: now,
    }
    plans.push(plan)
  }
  novel.chapterPlans = plans
  novel.updatedAt = now
  const change: StoryImpactChange = { target: { kind: 'plan', id: plan.id, label: plan.title },
    action: previous ? 'update' : 'create', fields: previous ? ['outline'] : ['$exists'] }
  return { plan, change, check: openingCheck(novel, plan, input.chapterNumber, previous?.outline?.endingState, now) }
}

export function saveChapterOutline(aggregate: StoryAggregate, input: ChapterOutlineInput, now: string,
  id: () => string): ChapterPlan {
  const before = captureStoryImpact(aggregate.novel, aggregate.workspace)
  const { plan, check, change } = commitChapterOutline(aggregate.novel, input, 'user', now, id)
  if (change) appendStoryImpactReport(aggregate, before, [change], [], now, id, undefined, 'changed-inputs')
  addOpeningChecks(aggregate, [check])
  return plan
}

export function buildChapterOutlineCandidate(snapshot: Novel, chapterNumber: number,
  generated: { title: string; outline: ChapterOutline }, now: string, id: () => string): ChapterOutlineCandidate {
  const plan = effectiveSinglePlan(snapshot, chapterNumber)
  return {
    id: id(), planId: plan?.id, chapterNumber, title: generated.title,
    outline: clone(generated.outline), baseVersion: planVersion(plan), source: 'ai', status: 'pending', createdAt: now,
  }
}

export function saveChapterOutlineCandidates(aggregate: StoryAggregate, candidates: ChapterOutlineCandidate[], now: string): void {
  const rows = aggregate.workspace.chapterOutlineCandidates ||= []
  for (const candidate of candidates) {
    if (candidate.source === 'ai') {
      for (const previous of rows) {
        if (previous.chapterNumber !== candidate.chapterNumber || previous.status !== 'pending' || previous.source !== 'ai') continue
        previous.status = 'discarded'
        previous.decidedAt = now
      }
    }
    rows.push(clone(candidate))
  }
}

export function adoptChapterOutlineCandidates(aggregate: StoryAggregate, ids: string[], now: string): ChapterPlan[] {
  const candidates = (aggregate.workspace.chapterOutlineCandidates || [])
    .filter(candidate => candidate.status === 'pending' && ids.includes(candidate.id))
  if (!candidates.length) return []
  const novel = clone(aggregate.novel)
  const committed: Array<ReturnType<typeof commitChapterOutline>> = []
  for (const candidate of candidates) {
    const target = candidate.planId
      ? novel.chapterPlans?.find(plan => plan.id === candidate.planId)
      : effectiveSinglePlan(novel, candidate.chapterNumber)
    if (planVersion(target) !== candidate.baseVersion) {
      throw new Error(`第 ${candidate.chapterNumber} 章细纲在生成后发生变化，请刷新后再确认`)
    }
    committed.push(commitChapterOutline(novel, candidate, 'ai', now, () => candidate.id))
  }
  const before = captureStoryImpact(aggregate.novel, aggregate.workspace)
  Object.assign(aggregate.novel, novel)
  const changes = committed.flatMap(item => item.change ? [item.change] : [])
  if (changes.length) appendStoryImpactReport(aggregate, before, changes, [], now, () => 'outline:' + candidates[0].id, undefined, 'changed-inputs')
  addOpeningChecks(aggregate, committed.map(item => item.check))
  for (const candidate of candidates) {
    candidate.status = 'adopted'
    candidate.decidedAt = now
  }
  return committed.map(item => item.plan)
}

export function discardChapterOutlineCandidates(aggregate: StoryAggregate, ids: string[], now: string): void {
  const selected = new Set(ids)
  for (const candidate of aggregate.workspace.chapterOutlineCandidates || []) {
    if (candidate.status !== 'pending' || !selected.has(candidate.id)) continue
    candidate.status = 'discarded'
    candidate.decidedAt = now
  }
}

export function dismissOutlineOpeningCheck(aggregate: StoryAggregate, chapterNumber: number, fromPlanId: string): void {
  aggregate.workspace.outlineOpeningChecks = (aggregate.workspace.outlineOpeningChecks || [])
    .filter(check => check.chapterNumber !== chapterNumber || check.fromPlanId !== fromPlanId)
}

export function chapterPlanDraftsToOutlineCandidates(novel: Novel, drafts: ChapterPlanDraft[], source: ChapterOutlineCandidate['source'],
  now: string, id: () => string): ChapterOutlineCandidate[] {
  return drafts.filter(draft => draft.targetChapterStart === draft.targetChapterEnd).map(draft => {
    const chapterNumber = draft.targetChapterStart + 1
    const plan = effectiveSinglePlan(novel, chapterNumber)
    return {
      id: id(), planId: plan?.id, chapterNumber, title: draft.title,
      outline: {
        endingState: '', castCharacterIds: [], mustHappen: [], withheldReveals: [],
        ...clone(plan?.outline || {}),
        plot: draft.summary || draft.objective, keyEvents: [...draft.beats],
      },
      baseVersion: planVersion(plan), source, status: 'pending', createdAt: now,
    }
  })
}
