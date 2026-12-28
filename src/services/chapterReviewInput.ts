import type { Chapter, Novel } from '@/types/novel'
import type { CandidateChange, ChapterReview } from '@/types/reconstruction'
import type { StoredReviewCoverage } from './chapterReviewCoverage'
import type { ChapterReviewSubmission } from './chapterReviewTransactions'
import { buildChapterReviewSignature, buildChapterReviewSourceVersion } from './chapterReviewIdentity'
import { projectChapterReview, type ChapterReviewSources } from './chapterReviewProjection'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { buildContinuityFindings, mergeReviewFindings, parseReviewFindings } from './reconstructionFindings'
import { contentReviewVerdict } from './contentReview'
import { chapterReviewId, isFindingBlocking } from './reconstructionReview'
import { describeDecisions } from './reviewDecisions'
export type { ChapterReviewSources } from './chapterReviewProjection'

/** 契约的修改记录只用来算审校标识。它写着改名前的旧名字，发给模型的那份要去掉；没有记录时不另算。 */
function withoutContractHistory(sources: ChapterReviewSources): ChapterReviewSources | undefined {
  const draft = sources.creationDraft
  if (!draft?.contract.cardHistory?.length) return undefined
  const { cardHistory: _history, ...contract } = draft.contract
  return { ...sources, creationDraft: { ...draft, contract } }
}

/** The same chapter source, local checks and prompt builder for editor, batch and candidate inspections. */
export function buildChapterReviewInput(novel: Novel, chapter: Chapter, sources: ChapterReviewSources = {}, content = chapter.content) {
  // 投影已同步生成各段内容，作者决定只补到请求里，不参与审校标识。
  const projected = projectChapterReview(novel, { ...chapter, content }, sources)
  const { contextVersion } = projected
  const sent = withoutContractHistory(sources)
  const buildSent = sent ? projectChapterReview(novel, { ...chapter, content }, sent).buildContext : projected.buildContext
  const authorDecisions = sources.reviewFindings && describeDecisions(content, chapter.id, sources.reviewFindings)
  return {
    chapterId: chapter.id, content, ...projected,
    buildContext(text: string) {
      const context = buildSent(text)
      if (authorDecisions) context.authorDecisions = authorDecisions
      return context
    },
    signature: buildChapterReviewSignature(content, contextVersion),
    sourceVersionId: buildChapterReviewSourceVersion(content, contextVersion),
  }
}

export type ChapterReviewInput = ReturnType<typeof buildChapterReviewInput>
type ReviewChecks = Pick<ChapterReviewInput, 'chapterId' | 'content' | 'sourceVersionId' | 'localBlock' | 'alerts'>

export function mergeLocalChapterReview(input: Pick<ReviewChecks, 'localBlock'>, report: string) {
  return input.localBlock && !report.startsWith(input.localBlock)
    ? [input.localBlock, report].join('\n\n---\n\n') : report
}

export function buildChapterReviewResult(input: ReviewChecks, report: string,
  reviews: ChapterReview[], candidates: CandidateChange[], now: string, alreadyMerged = false): { report: string; review: ChapterReview } {
  const merged = alreadyMerged ? report : mergeLocalChapterReview(input, report)
  const bodyVersion = buildAnalysisSourceVersionId(input.content)
  const findings = mergeReviewFindings(
    parseReviewFindings({ chapterId: input.chapterId, sourceVersionId: bodyVersion, content: input.content, report: merged }),
    buildContinuityFindings({ chapterId: input.chapterId, sourceVersionId: bodyVersion, content: input.content, alerts: input.alerts }),
  )
  const deterministicChecksPassed = !input.localBlock && input.alerts.length === 0
  const semanticChecksPassed = contentReviewVerdict(merged) === 'passed'
  const previous = reviews.find(row => row.chapterId === input.chapterId && row.sourceVersionId === input.sourceVersionId)
  return { report: merged,
    review: { id: previous?.id || chapterReviewId(input.chapterId, input.sourceVersionId),
      chapterId: input.chapterId, sourceVersionId: input.sourceVersionId, startedAt: previous?.startedAt || now, completedAt: now,
      deterministicChecksPassed, semanticChecksPassed, findings,
      candidateChanges: candidates.filter(row => row.chapterId === input.chapterId && (!row.sourceVersionId || row.sourceVersionId === bodyVersion)),
      status: deterministicChecksPassed && semanticChecksPassed && !findings.some(isFindingBlocking) ? 'ready_to_finalize' : 'needs_revision',
    },
  }
}

export function buildChapterReviewSubmission(input: ChapterReviewInput, report: string,
  coverage: StoredReviewCoverage, reviews: ChapterReview[], candidates: CandidateChange[], now: string, alreadyMerged = false): ChapterReviewSubmission {
  return { chapterId: input.chapterId, content: input.content, coverage,
    ...buildChapterReviewResult(input, report, reviews, candidates, now, alreadyMerged) }
}
