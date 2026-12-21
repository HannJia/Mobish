// 自动写作运行中心的只读派生：章节流水线阶段、预算、停止条件。不修改任何 Store。
// 阶段来自任务里保存的候选稿和检查点，不再按章节状态猜测。
import type { Chapter, Novel } from '@/types/novel'
import type { AiRun, AiRunRequest, CandidateChange } from '@/types/reconstruction'
import { resolveChapterLengthPolicy } from '@/services/chapterLength'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import { chapterPendingCanonRoute, selectChapterPendingCanon } from './chapterWorkflow'
import { isCurrentPendingCandidate, summarizePendingCanon } from './candidatePreview'

export type PipelineStepId = 'outline' | 'writing' | 'review' | 'revision' | 'author'
export type PipelineStepState = 'done' | 'current' | 'waiting' | ''
export type PipelineStage = 'queued' | 'writing' | 'reviewing' | 'waiting_author' | 'accepted' | 'rejected' | 'blocked' | 'existing' | 'outside'

export const PIPELINE_STEPS: Array<{ id: PipelineStepId; label: string }> = [
  { id: 'outline', label: '章纲' }, { id: 'writing', label: '生成' }, { id: 'review', label: '审校' },
  { id: 'revision', label: '修订候选' }, { id: 'author', label: '等你确认' },
]

export interface PipelineRow {
  chapter: Chapter
  stage: PipelineStage
  stageLabel: string
  steps: PipelineStepState[]
  draftWords: number | null
  /** 本章审校后提示条数；没有结构化审核记录时为 null。 */
  findingCount: number | null
  /** 本章是否在任务范围内；范围外只展示，不显示任务阶段。 */
  inRun: boolean
  note: string
}

const CHECKPOINT = /^chapter-(\d+):(started|completed|reviewed|checkpoint|review-needs-author|needs-author)$/

export function checkpointOf(run: AiRun | undefined): { chapterIndex: number; phase: string } | null {
  const match = run?.checkpoint?.match(CHECKPOINT)
  return match ? { chapterIndex: Number(match[1]), phase: match[2] } : null
}

/** Pending drafts must be accepted before their changes can be processed in the writing desk. */
export function deriveCheckpointPendingCanon(novel: Pick<Novel, 'id' | 'chapters'>, run: AiRun | undefined,
  candidates: readonly CandidateChange[]) {
  const point = checkpointOf(run)
  if (!run || !point || (run.status !== 'needs_author' && run.status !== 'paused')
    || (run.targetId !== undefined && run.targetId !== novel.id)) return { total: 0, chapters: [], summary: '' }
  const chapterById = new Map(novel.chapters.map(chapter => [chapter.id, chapter]))
  const formalIds = new Set(candidates.filter(candidate => !candidate.novelId || candidate.novelId === novel.id).map(candidate => candidate.id))
  const chapters = (run.chapterDrafts ?? []).flatMap(draft => {
      const chapter = chapterById.get(draft.chapterId)
      if (!chapter || chapter.chapterIndex !== draft.chapterIndex || draft.status === 'rejected'
        || draft.chapterIndex < (run.chapterStart ?? 0) || draft.chapterIndex > (run.chapterEnd ?? point.chapterIndex)
        || draft.chapterIndex > point.chapterIndex) return []

      const formal = selectChapterPendingCanon(novel.id, chapter.id, chapter.content, candidates)
      const draftVersion = buildAnalysisSourceVersionId(draft.content)
      const draftCandidates = draft.status === 'pending' && draft.stage === 'analyzed' && chapter.content === draft.baseContent
        ? (draft.review?.candidateChanges ?? []).filter(candidate => candidate.chapterId === chapter.id
          && (!candidate.novelId || candidate.novelId === novel.id) && !formalIds.has(candidate.id)
          && isCurrentPendingCandidate(candidate, draftVersion)) : []
      const counts = summarizePendingCanon([...formal, ...draftCandidates])
      return counts.total ? [{ ...counts, chapterId: chapter.id, chapterIndex: chapter.chapterIndex,
        writeRoute: formal.length ? chapterPendingCanonRoute(novel.id, chapter.id) : null,
        draftId: draftCandidates.length ? draft.id : null }] : []
    }).sort((left, right) => left.chapterIndex - right.chapterIndex)
  const total = chapters.reduce((count, chapter) => count + chapter.total, 0)
  return { total, chapters, summary: total ? `本次任务已有 ${chapters.length} 章共 ${total} 条记忆候选待确认入典。` : '' }
}

function hasPlan(novel: Novel, chapter: Chapter) {
  return Boolean(novel.chapterPlans?.some(plan => plan.targetChapterStart <= chapter.chapterIndex && plan.targetChapterEnd >= chapter.chapterIndex))
    || Boolean(chapter.sceneNotes?.length)
}

export function derivePipeline(novel: Novel, run: AiRun | undefined): PipelineRow[] {
  const chapters = [...novel.chapters].sort((a, b) => a.chapterIndex - b.chapterIndex)
  const start = run?.chapterStart ?? 0
  const end = run?.chapterEnd ?? Math.min(chapters.length - 1, 5)
  const point = checkpointOf(run)
  const rows = chapters.filter(chapter => chapter.chapterIndex >= start && chapter.chapterIndex <= end)
  return rows.map((chapter): PipelineRow => {
    const draft = run?.chapterDrafts?.find(row => row.chapterId === chapter.id)
    const planned = hasPlan(novel, chapter)
    const outline: PipelineStepState = planned ? 'done' : ''
    const blank: PipelineRow = { chapter, stage: 'queued', stageLabel: '排队', steps: [outline, '', '', '', ''], draftWords: null, findingCount: null, inRun: true, note: planned ? '' : '尚无章纲' }
    if (!run) {
      // 没有任务时只展示章节自身：已有正文的章不会被自动任务覆盖。
      return chapter.content.trim()
        ? { ...blank, stage: 'existing', stageLabel: '已有正文', steps: [outline, '', '', '', ''], inRun: false, note: '自动任务不会覆盖已有正文' }
        : { ...blank, inRun: false }
    }
    if (draft) {
      const words = draft.content.replace(/\s+/g, '').length
      const excess = words - resolveChapterLengthPolicy(novel.chapterLengthPolicy).maxWords
      const lengthNote = excess > 0 ? `超出字数上限 ${excess.toLocaleString()} 字` : ''
      const findings = draft.review?.findings.length ?? null
      if (draft.status === 'accepted') return { ...blank, stage: 'accepted', stageLabel: '已写入正文', steps: ['done', 'done', 'done', 'done', 'done'], draftWords: words, findingCount: findings, note: '' }
      if (draft.status === 'rejected') return { ...blank, stage: 'rejected', stageLabel: '已拒绝', steps: ['done', 'done', 'done', 'done', ''], draftWords: words, findingCount: findings, note: '候选稿已被拒绝' }
      if (draft.stage === 'generated') return { ...blank, stage: 'reviewing', stageLabel: '待审校', steps: ['done', 'done', 'current', '', ''], draftWords: words, findingCount: null, note: lengthNote }
      const blocked = point?.chapterIndex === chapter.chapterIndex && point.phase === 'review-needs-author'
      // 未被阻塞时不再加阶段标签：“候选稿 · N 字”和“等你确认”已经说明了状态。
      return { ...blank, stage: 'waiting_author', stageLabel: blocked ? '审校待处理' : '', steps: ['done', 'done', 'done', 'done', 'waiting'], draftWords: words, findingCount: findings,
        note: draft.analysisError ? '故事变化提取未完成' : lengthNote }
    }
    if (chapter.content.trim()) return { ...blank, stage: 'existing', stageLabel: '已有正文', steps: [outline, '', '', '', ''], note: '自动任务不会覆盖已有正文' }
    const active = run.status === 'running' && point?.chapterIndex === chapter.chapterIndex && point.phase === 'started'
    if (active) return { ...blank, stage: 'writing', stageLabel: '生成中', steps: [outline, 'current', '', '', ''] }
    if (!planned && chapter.chapterIndex > (point?.chapterIndex ?? start)) return { ...blank, stage: 'blocked', stageLabel: '需先确认章纲' }
    return blank
  })
}

const ATTENTION: ReadonlySet<PipelineStage> = new Set(['writing', 'reviewing', 'waiting_author', 'blocked'])

/**
 * 运行中心首页只列当前附近的章：正在处理和等你处理的章总是列出，
 * 再从当前章的前一章起补到 size 章；全部处理完时列最后 size 章。
 */
export function focusPipeline(rows: PipelineRow[], run: AiRun | undefined, size = 8): { rows: PipelineRow[]; hidden: number } {
  if (rows.length <= size) return { rows, hidden: 0 }
  const point = checkpointOf(run)
  let focus = rows.findIndex(row => ATTENTION.has(row.stage))
  if (focus < 0 && point) focus = rows.findIndex(row => row.chapter.chapterIndex === point.chapterIndex)
  if (focus < 0) focus = rows.findIndex(row => row.stage === 'queued')
  if (focus < 0) focus = rows.length - 1
  const start = Math.max(0, Math.min(focus - 1, rows.length - size))
  const visible = rows.filter((row, index) => (index >= start && index < start + size) || ATTENTION.has(row.stage))
  return { rows: visible, hidden: rows.length - visible.length }
}

export const phaseLabel: Record<AiRunRequest['phase'], string> = { writing: '生成', review: '审校', analysis: '故事变化' }

export interface LedgerRow { key: string; label: string; tokens: number; reserved: boolean; conservative?: boolean }

/** 按“章 · 阶段”汇总请求账本；预留尚未结算的请求单独标注。 */
export function deriveLedger(run: AiRun | undefined): LedgerRow[] {
  const rows = new Map<string, LedgerRow>()
  for (const request of run?.requests || []) {
    if (request.status === 'not_sent') continue
    const conservative = request.usageSource === 'estimated' && (request.status === 'failed' || request.status === 'interrupted')
    const suffix = request.status === 'pending' ? ':pending' : conservative ? ':' + request.status + ':estimated' : ''
    const key = request.chapterIndex + ':' + request.phase + suffix
    const statusLabel = request.status === 'interrupted' ? '已中止' : request.status === 'failed' ? '失败' : ''
    const row = rows.get(key) || {
      key,
      label: `${request.chapterIndex + 1} · ${phaseLabel[request.phase]}${conservative ? ` · ${statusLabel} · 保守估算` : ''}`,
      tokens: 0,
      reserved: false,
      ...(conservative ? { conservative: true } : {}),
    }
    row.tokens += request.status === 'pending' ? request.reservedTokens : request.inputTokens + request.outputTokens
    if (request.status === 'pending') row.reserved = true
    rows.set(key, row)
  }
  return [...rows.values()]
}

export interface BudgetView {
  cap: number | undefined
  settled: number
  reserved: number
  remaining: number | undefined
  settledPercent: number
  reservedPercent: number
  requests: number
  requestLimit: number | undefined
}

export function deriveBudget(run: AiRun | undefined): BudgetView {
  const cap = run?.tokenBudget
  const reserved = (run?.requests || []).filter(request => request.status === 'pending').reduce((sum, request) => sum + request.reservedTokens, 0)
  // The persisted total already includes every pending request's reservation.
  const settled = Math.max(0, (run?.usedTokens || 0) - reserved)
  const percent = (value: number) => cap ? Math.min(100, Math.round(value / cap * 1000) / 10) : 0
  return {
    cap, settled, reserved,
    remaining: cap === undefined ? undefined : Math.max(0, cap - settled - reserved),
    settledPercent: percent(settled), reservedPercent: Math.min(percent(reserved), 100 - percent(settled)),
    requests: run?.requests?.length || 0, requestLimit: run?.requestLimit,
  }
}

export function stopConditions(run: AiRun | undefined): string[] {
  return [
    '有需要你处理的问题',
    run?.tokenBudget || run?.requestLimit ? '预算或请求额度用尽' : '预算或请求额度用尽（开始任务时设定）',
    run?.checkpointEvery ? `每 ${run.checkpointEvery} 章设检查点` : '未设检查点，连续执行',
    '范围结束',
  ]
}

export function lengthRange(novel: Novel): string {
  const policy = resolveChapterLengthPolicy(novel.chapterLengthPolicy)
  return `${policy.minWords.toLocaleString()} – ${policy.maxWords.toLocaleString()} 字（目标 ${policy.targetWords.toLocaleString()}）`
}
