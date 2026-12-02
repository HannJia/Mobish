import type { ReviewFinding } from '@/types/reconstruction'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'

export const isOpenReviewFinding = (finding: ReviewFinding) => finding.status === 'open' || finding.status === 'deferred'

export function localFindingRange(content: string, finding: ReviewFinding) {
  const local = /错别字|错字|笔误|重复用词|用词重复|重复字|赘字|标点|格式/.test(finding.title)
  if (!local || !isOpenReviewFinding(finding) || !['continuity', 'style', 'format'].includes(finding.type)) return
  if (finding.evidence.some(item => item.sourceType !== 'chapter' || item.sourceId !== finding.chapterId)) return
  const quote = finding.quotedText || finding.evidence.find(item => item.quote)?.quote
  if (!quote || /[\r\n]/.test(quote)) return
  const start = content.indexOf(quote)
  if (start < 0 || content.indexOf(quote, start + 1) !== -1) return
  const end = start + quote.length
  const paragraphStart = content.lastIndexOf('\n', start - 1) + 1
  const paragraphEnd = content.indexOf('\n', end)
  return { quote, start, end, paragraph: content.slice(paragraphStart, paragraphEnd < 0 ? content.length : paragraphEnd) }
}

export function canUseReviewFinding(finding: ReviewFinding, contentVersion: string, reviewVersion: string, reviewCurrent: boolean) {
  return finding.status !== 'stale' && finding.sourceVersionId === contentVersion
    && (reviewCurrent || (!!reviewVersion && reviewVersion === finding.carriedReviewVersion))
}

export function carryReviewFindings(findings: ReviewFinding[], chapterId: string, before: string, after: string,
  previousReviewVersion: string, nextReviewVersion: string, reviewCurrent: boolean) {
  const oldVersion = buildAnalysisSourceVersionId(before)
  const newVersion = buildAnalysisSourceVersionId(after)
  for (const finding of findings) {
    if (finding.chapterId !== chapterId || !canUseReviewFinding(finding, oldVersion, previousReviewVersion, reviewCurrent)) continue
    const old = localFindingRange(before, finding)
    const next = localFindingRange(after, finding)
    if (!old || !next || old.paragraph !== next.paragraph) continue
    Object.assign(finding, { sourceVersionId: newVersion, carriedReviewVersion: nextReviewVersion,
      quotedText: next.quote, startOffset: next.start, endOffset: next.end })
    finding.evidence = finding.evidence.map(item => item.quote === next.quote
      ? { ...item, sourceVersionId: newVersion, startOffset: next.start, endOffset: next.end }
      : item)
  }
}
