import type { ReviewFinding } from '@/types/reconstruction'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { createQuoteLocator, findingQuotes, findingTitle } from './reconstructionFindings'

export const isOpenReviewFinding = (finding: ReviewFinding) => finding.status === 'open' || finding.status === 'deferred'

export function localFindingRange(content: string, finding: ReviewFinding) {
  const local = /错别字|错字|笔误|重复用词|用词重复|重复字|赘字|标点|格式/.test(findingTitle(finding))
    && ['continuity', 'style', 'format'].includes(finding.type)
  if (!isOpenReviewFinding(finding) || !(finding.replacementText || local)) return
  if (finding.evidence.some(item => item.sourceType !== 'chapter' || item.sourceId !== finding.chapterId)) return
  const { quotes } = findingQuotes(finding)
  if (quotes.length !== 1) return
  const hits = createQuoteLocator(content)(quotes[0])
  if (hits.length !== 1 || !hits[0].exact) return
  const { start, end } = hits[0]
  const quote = content.slice(start, end)
  if (/[\r\n]/.test(quote)) return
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
