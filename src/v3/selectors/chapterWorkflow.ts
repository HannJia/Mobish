// 写作台生命周期与定稿检查。只读派生，不改数据。
// 门槛与 commitChapterCompletion / finalizeStoryChapter 一致：这里只用于展示和决定主按钮，
// 真正的校验仍在事务里执行，界面显示“可定稿”不代表跳过事务校验。
import type { Chapter, Novel } from '@/types/novel'
import type { CandidateChange, CanonMutationRecord, ChapterReview, ChapterWorkflowStatus, ReviewFinding } from '@/types/reconstruction'
import type { StoryImpactReport } from '@/types/storyImpact'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import { buildChapterReviewSignature, buildChapterReviewSourceVersion, matchesChapterReviewBody } from '@/services/chapterReviewIdentity'
import { isReviewCoverageComplete, normalizeStoredReviewCoverage } from '@/services/chapterReviewAcceptance'
import { isFindingBlocking, reviewChecksPassed } from '@/services/reconstructionReview'
import { getChapterSummaryStatus } from '@/services/derivedSources'
import { isCurrentPendingCandidate, summarizePendingCanon } from './candidatePreview'
import { isOpenReviewFinding } from '@/services/reviewFindingCarry'

export interface ChapterWorkflowInput {
  chapter: Chapter
  /** 编辑器中的正文，可能尚未保存 */
  content: string
  contextVersion: string
  /** 本章是否有章纲（StructuredChapterPlan 或旧章节计划） */
  hasPlan: boolean
  storyTimeKnown: boolean
  latestReview?: ChapterReview
  findings: ReviewFinding[]
  candidates: CandidateChange[]
  hasPendingRevision: boolean
  reviewRunning?: boolean
}

export type GateState = 'ok' | 'todo' | 'block'
export interface GateItem { key: string; label: string; state: GateState; detail: string }

export interface ChapterWorkflow {
  status: ChapterWorkflowStatus
  locked: boolean
  saved: boolean
  reviewCurrent: boolean
  coverage: { completed: number; total: number; covered: number; chars: number } | null
  blockers: ReviewFinding[]
  openFindings: ReviewFinding[]
  pendingCandidates: CandidateChange[]
  gate: GateItem[]
  /** 定稿后正文被全书替换改过，入典的故事变化还是按旧正文记的，AI 不会参考。 */
  storyOutdated: boolean
  /** 主按钮：完成本章 / 定稿 / 无 */
  primary: 'complete' | 'finalize' | null
}

export const WORKFLOW_STEPS: Array<{ status: ChapterWorkflowStatus; label: string }> = [
  { status: 'idea', label: '构思' }, { status: 'outlined', label: '章纲' }, { status: 'drafting', label: '起草' },
  { status: 'reviewing', label: '审校' }, { status: 'needs_revision', label: '待修订' },
  { status: 'ready_to_finalize', label: '可定稿' }, { status: 'finalized', label: '定稿' },
]

function reviewDetail(review: ChapterReview, passed: boolean): string {
  if (!review.deterministicChecksPassed) return '自动检查发现问题，请先修改正文后重审。'
  const count = review.requiredFindingIds?.length
  const waived = new Set(review.findings.filter(item => item.status === 'intentional').map(item => item.id))
  // 标过「有意设计」的不再算；AI 判通过但仍有阻塞批注时按批注数说明。
  const remaining = count ? review.requiredFindingIds!.filter(id => !waived.has(id)).length : review.findings.filter(isFindingBlocking).length
  if (!passed) return remaining
    ? `还有 ${remaining} 条必改问题。改好正文后重审，或把确实有意保留的标为「有意设计」。`
    : '审校报告没有写清必改问题，请重审本章。'
  if (review.semanticChecksPassed) return '当前正文已审校通过'
  return review.adviceOnly ? '已审校，只有建议，没有必改问题' : `作者确认保留 ${count} 处有意设计`
}

export function hasChapterPlan(novel: Novel, chapter: Chapter): boolean {
  return Boolean(novel.chapterPlans?.some(plan => plan.targetChapterStart <= chapter.chapterIndex && plan.targetChapterEnd >= chapter.chapterIndex)
    || chapter.sceneNotes?.length)
}

export function deriveChapterWorkflow(input: ChapterWorkflowInput): ChapterWorkflow {
  const { chapter, content } = input
  const locked = chapter.status === 'locked'
  const saved = content === chapter.content
  const version = buildAnalysisSourceVersionId(content)
  // 开章时上下文由 getter 按需提供。没有可匹配的覆盖记录时，既不能显示进度，也不能判为已审校。
  const stored = normalizeStoredReviewCoverage(chapter.contentReviewCoverage)
  const context = stored?.totalCharacters === content.length ? input.contextVersion : undefined
  const signature = context !== undefined ? buildChapterReviewSignature(content, context) : undefined

  const current = input.findings.filter(f => f.sourceVersionId === version && f.status !== 'stale')
  const blockers = current.filter(isFindingBlocking)
  const pendingCandidates = input.candidates.filter(candidate => isCurrentPendingCandidate(candidate, version))

  const coverageComplete = saved && signature !== undefined && chapter.contentReviewSignature === signature
    && isReviewCoverageComplete(chapter.contentReviewCoverage, signature, content)
  const review = input.latestReview
  const reviewCurrent = coverageComplete && !!review && context !== undefined
    && review.sourceVersionId === buildChapterReviewSourceVersion(content, context)
  const openFindings = input.findings.filter(isOpenReviewFinding)
  const coverage = stored && stored.signature === signature
    ? { completed: stored.completedChunks, total: stored.totalChunks, covered: stored.coveredCharacters, chars: stored.totalCharacters } : null
  const reviewPassed = reviewCurrent && reviewChecksPassed({ ...review!, findings: current })
    && (review!.status === 'ready_to_finalize' || review!.status === 'approved')

  let status: ChapterWorkflowStatus
  if (chapter.status === 'finalized' || locked) status = 'finalized'
  else if (!content.trim()) status = input.hasPlan ? 'outlined' : 'idea'
  else if (input.reviewRunning) status = 'reviewing'
  else if (reviewCurrent && (blockers.length || review!.status === 'needs_revision' || review!.status === 'failed')) status = 'needs_revision'
  else if (reviewPassed) status = 'ready_to_finalize'
  else if (coverage && !reviewCurrent) status = 'reviewing'
  else status = 'drafting'

  const summary = saved ? getChapterSummaryStatus(chapter) : 'stale'
  // 完成本章会自己先审校；已经完成、只差定稿的不会，要作者重审。
  const finalizing = chapter.status === 'completed' && saved
  const gate: GateItem[] = [
    { key: 'saved', label: '正文已保存', state: saved ? 'ok' : 'todo', detail: saved ? '已保存' : '有未保存的修改' },
    { key: 'time', label: '故事时间', state: input.storyTimeKnown ? 'ok' : 'todo', detail: input.storyTimeKnown ? '已确认' : '完成前需确认本章经过的天数' },
    { key: 'review', label: '全章审校', state: reviewPassed ? 'ok' : reviewCurrent ? 'block' : 'todo',
      detail: reviewCurrent ? reviewDetail({ ...review!, findings: current }, reviewPassed) : coverage ? `已覆盖 ${coverage.completed}/${coverage.total} 段` : finalizing ? '当前正文尚未审校' : '完成本章时自动审校' },
    { key: 'blockers', label: '阻塞问题', state: blockers.length ? 'block' : 'ok', detail: blockers.length ? `${blockers.length} 条待处理` : '无' },
    { key: 'summary', label: '章节总结', state: summary === 'current' ? 'ok' : 'todo', detail: summary === 'current' ? '已是当前版本' : '完成本章时生成' },
    { key: 'candidates', label: '故事变化候选', state: pendingCandidates.length ? 'block' : 'ok',
      detail: pendingCandidates.length ? `${pendingCandidates.length} 条待接受或拒绝` : '无待处理' },
    { key: 'revision', label: '待确认修订', state: input.hasPendingRevision ? 'block' : 'ok', detail: input.hasPendingRevision ? '先采纳或放弃浮签' : '无' },
  ]

  const confirmed = input.candidates.some(item => (item.status === 'accepted' || item.status === 'edited') && item.sourceVersionId && item.sourceVersionId !== version)
  const storyOutdated = chapter.status === 'finalized' && saved && confirmed && !(reviewCurrent && review!.status === 'approved')
    && !input.candidates.some(item => item.sourceVersionId === version && item.status !== 'stale')
  let primary: ChapterWorkflow['primary'] = null
  if ((status !== 'finalized' || storyOutdated) && !locked) primary = finalizing ? 'finalize' : 'complete'

  return { status, locked, saved, reviewCurrent, coverage, blockers, openFindings, pendingCandidates, gate, storyOutdated, primary }
}

export function selectChapterPendingCanon(novelId: string, chapterId: string, content: string, candidates: readonly CandidateChange[]) {
  const version = buildAnalysisSourceVersionId(content)
  return candidates.filter(candidate => candidate.chapterId === chapterId && (!candidate.novelId || candidate.novelId === novelId)
    && isCurrentPendingCandidate(candidate, version))
}

export function chapterPendingCanonRoute(novelId: string, chapterId: string) {
  return { name: 'V3Write', params: { novelId, chapterId }, query: { tab: 'candidate' } } as const
}

/** Returns an optional reminder, independent of the chapter's completion gates. */
export function deriveChapterPendingCanon(novelId: string, chapter: Pick<Chapter, 'id' | 'content'>,
  candidates: readonly CandidateChange[], label: '本章' | '上一章' = '本章') {
  const counts = summarizePendingCanon(selectChapterPendingCanon(novelId, chapter.id, chapter.content, candidates))
  return { ...counts, chapterId: chapter.id, route: counts.total ? chapterPendingCanonRoute(novelId, chapter.id) : null,
    summary: counts.total ? `${label}还有 ${counts.total} 条${counts.byType.map(group => group.label).join('/')}变化未确认入典。确认后，AI 可在后续写作中参考。` : '' }
}

export function derivePreviousChapterPendingCanon(novel: Pick<Novel, 'id' | 'chapters'>, currentChapterId: string,
  candidates: readonly CandidateChange[]) {
  const current = novel.chapters.find(chapter => chapter.id === currentChapterId)
  if (!current) return null
  let previous: Chapter | undefined
  for (const chapter of novel.chapters) {
    if (chapter.chapterIndex < current.chapterIndex && (!previous || chapter.chapterIndex > previous.chapterIndex)) previous = chapter
  }
  return previous ? deriveChapterPendingCanon(novel.id, previous, candidates, '上一章') : null
}

type ChapterMutation = Pick<CanonMutationRecord, 'chapterId' | 'appliedAt'>
type ReviewImpact = Pick<StoryImpactReport, 'createdAt' | 'reviewChapterIds'>

type ChapterSummaryStatusCacheEntry = {
  content: Chapter['content']
  summary: Chapter['summary']
  summarySource: Chapter['summarySource']
  status: ReturnType<typeof getChapterSummaryStatus>
}

// 避免同一章节重复算正文指纹
const chapterSummaryStatusCache = new WeakMap<Chapter, ChapterSummaryStatusCacheEntry>()

function getCachedChapterSummaryStatus(chapter: Chapter) {
  const cached = chapterSummaryStatusCache.get(chapter)
  if (cached && cached.content === chapter.content && cached.summary === chapter.summary
    && cached.summarySource === chapter.summarySource) return cached.status

  const status = getChapterSummaryStatus(chapter)
  chapterSummaryStatusCache.set(chapter, {
    content: chapter.content,
    summary: chapter.summary,
    summarySource: chapter.summarySource,
    status,
  })
  return status
}

function changedEarlierChapters(novel: Pick<Novel, 'chapters'>, chapter: Chapter, completedAt: string,
  canonMutations?: readonly ChapterMutation[]): number[] {
  const applied = new Set(canonMutations?.filter(row => row.appliedAt > completedAt).map(row => row.chapterId))
  // 重新审校、重新完成会刷新 updatedAt，不能单独据此判断正文和总结是否改过。
  return novel.chapters.filter(row => row.chapterIndex < chapter.chapterIndex && (applied.has(row.id) || row.updatedAt > completedAt))
    .filter(row => {
      if (applied.has(row.id) || row.summarySource === undefined || row.summarySource.createdAt > completedAt) return true
      return getCachedChapterSummaryStatus(row) !== 'current'
    })
    .map(row => row.chapterIndex).sort((a, b) => a - b)
}

export interface ReopenedChapter {
  /** 按章序排列，空数组表示设定或资料改过。 */
  earlier: number[]
}

function mayBeReopened(chapter: Chapter) {
  return chapter.status === 'writing' && !chapter.contentReviewSignature && !!chapter.summarySource
    && !!chapter.summary.trim() && !!chapter.content.trim()
}

function matchingReviewTime(chapter: Chapter, review: ChapterReview | undefined) {
  if (!review?.completedAt || review.status === 'failed' || review.status === 'running') return
  if (getChapterSummaryStatus(chapter) === 'current' && matchesChapterReviewBody(review.sourceVersionId, chapter.content)) return review.completedAt
}

function* impactsAfter(reports: readonly ReviewImpact[], time: string) {
  for (let i = reports.length - 1; i >= 0 && reports[i].createdAt > time; i--) yield reports[i]
}

export function reopenedChapter(novel: Pick<Novel, 'chapters'>, chapter: Chapter, latestReview: ChapterReview | undefined,
  impactReports: readonly ReviewImpact[], canonMutations?: readonly ChapterMutation[]): ReopenedChapter | null {
  if (!mayBeReopened(chapter) || !impactReports.length) return null
  const time = matchingReviewTime(chapter, latestReview)
  if (!time) return null
  for (const report of impactsAfter(impactReports, time)) {
    if (report.reviewChapterIds.includes(chapter.id)) return { earlier: changedEarlierChapters(novel, chapter, time, canonMutations) }
  }
  return null
}

export function reopenedChapterIds(novel: Pick<Novel, 'chapters'>, chapterReviews: readonly ChapterReview[],
  impactReports: readonly ReviewImpact[]): Set<string> {
  const ids = new Set<string>()
  const candidates = novel.chapters.filter(mayBeReopened)
  if (!candidates.length || !impactReports.length) return ids

  const latest = new Map<string, ChapterReview>()
  for (const review of chapterReviews) {
    const previous = latest.get(review.chapterId)
    if (!previous || (review.completedAt || review.startedAt).localeCompare(previous.completedAt || previous.startedAt) > 0) {
      latest.set(review.chapterId, review)
    }
  }
  const times = new Map<string, string>()
  let oldest: string | undefined
  for (const chapter of candidates) {
    const time = matchingReviewTime(chapter, latest.get(chapter.id))
    if (!time) continue
    times.set(chapter.id, time)
    if (!oldest || time < oldest) oldest = time
  }
  if (!oldest) return ids
  for (const report of impactsAfter(impactReports, oldest)) {
    for (const id of report.reviewChapterIds) {
      const time = times.get(id)
      if (time && report.createdAt > time) ids.add(id)
    }
    if (ids.size === times.size) break
  }
  return ids
}

export function reopenedText({ earlier }: ReopenedChapter): string {
  const reason = !earlier.length ? '设定或资料改过' : earlier.length > 5 ? `前面 ${earlier.length} 章改过`
    : `前面第 ${earlier.map(index => index + 1).join('、')} 章改过`
  return reason + '，本章退回写作中，正文没变'
}

/** 定稿的章审校依据变了：状态不撤，只说明为什么可以重审。空字符串表示不用提。 */
export function finalizedRecheckReason(novel: Pick<Novel, 'chapters'>, chapter: Chapter, reviewCurrent: boolean,
  latestReview: ChapterReview | undefined, canonMutations?: readonly ChapterMutation[],
): '' | '正文替换过' | '前面改过' | '设定或资料改过' {
  if (chapter.status !== 'finalized' || reviewCurrent || !latestReview || !chapter.content.trim()) return ''
  if (!matchesChapterReviewBody(latestReview.sourceVersionId, chapter.content)) return '正文替换过'
  const { completedAt } = latestReview
  if (completedAt && changedEarlierChapters(novel, chapter, completedAt, canonMutations).length) return '前面改过'
  return '设定或资料改过'
}

/** 本章自己没改，只是前面这一章的故事时间还没重新确认。 */
export function storyTimeWaitText(waiting: Pick<Chapter, 'chapterIndex'>): string {
  return `第 ${waiting.chapterIndex + 1} 章的故事时间还没确认。确认后结束日没变的话，本章会自动接上，不用再填。`
}

/** 目录树的状态点颜色 */
export function chapterDot(chapter: Pick<Chapter, 'status' | 'content' | 'contentReviewSignature'>): 'done' | 'recheck' | 'lock' | 'work' | 'ok' | 'empty' {
  if (chapter.status === 'locked') return 'lock'
  if (chapter.status === 'finalized') return !chapter.contentReviewSignature && chapter.content.trim() ? 'recheck' : 'done'
  if (chapter.status === 'completed' || chapter.status === 'reviewed') return 'ok'
  return chapter.content.trim() ? 'work' : 'empty'
}
