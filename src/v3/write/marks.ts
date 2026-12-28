// 在当前正文中定位审校发现与候选的原文范围，供稿纸标记和页边批注使用。
// 只有显示标记时才按距离选最近的一处，修改时必须能确定原句。
import type { CandidateChange, ReviewFinding } from '@/types/reconstruction'
import type { ChapterRevision } from '@/types/novel'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import type { StyleHit } from '@/services/styleCheck'
import type { EditorMark } from '../editor/PlainTextEditor.vue'
import { createQuoteLocator, findingTitle, locateFindingQuotes, type QuoteHit } from '@/services/reconstructionFindings'

export interface Anchor { start: number; end: number }

function nearest(hits: QuoteHit[], start?: number) {
  if (hits.length < 2 || !Number.isSafeInteger(start)) return hits
  const distances = hits.map(hit => Math.abs(hit.start - start!))
  const best = Math.min(...distances)
  return hits.filter((_, index) => distances[index] === best)
}

export function locateQuote(content: string, quote: string | undefined, start?: number, end?: number): Anchor | null {
  const validRange = Number.isSafeInteger(start) && Number.isSafeInteger(end) && start! >= 0 && end! >= start! && end! <= content.length
  if (validRange && (!quote || content.slice(start, end) === quote)) {
    return quote || end! > start! ? { start: start!, end: end! } : null
  }
  if (!quote) return null
  const hits = createQuoteLocator(content)(quote)
  const matches = hits.length > 1 && content.startsWith(quote, hits[0].start) ? nearest(hits, start) : hits
  return matches.length === 1 ? { start: matches[0].start, end: matches[0].end } : null
}

export const SEVERITY_MARK: Record<ReviewFinding['severity'], string> = { blocker: 'mk-block', warning: 'mk-warn', suggestion: 'mk-hint' }

export interface AnchoredFinding { finding: ReviewFinding; anchor: Anchor | null; anchors: Anchor[] }

type Locations = ReturnType<typeof locateFindingQuotes>

function anchorsOf(content: string, finding: ReviewFinding, { found, missing }: Locations, current: boolean): Anchor[] {
  if (current && !found.length && !missing.length) {
    const range = locateQuote(content, undefined, finding.startOffset, finding.endOffset)
    return range ? [range] : []
  }
  return found.map(({ start, end }) => ({ start, end }))
}

function anchorRows(content: string, findings: ReviewFinding[], current: boolean): AnchoredFinding[] {
  const locate = createQuoteLocator(content)
  return findings.map(finding => {
    const locations = locateFindingQuotes(content, finding, quote => {
      const hits = locate(quote)
      const evidence = finding.evidence.find(item => item.sourceType === 'chapter' && item.sourceId === finding.chapterId && item.quote === quote)
      return nearest(hits, evidence?.startOffset ?? finding.startOffset)
    })
    const anchors = anchorsOf(content, finding, locations, current)
    return { finding, anchor: anchors[0] ?? null, anchors }
  }).sort((a, b) => (a.anchor?.start ?? Infinity) - (b.anchor?.start ?? Infinity))
}

/** 当前正文版本下的发现（含已处理的，用于显示 mk-ok / mk-off），按原文位置排序；未能锚定的排在最后。 */
export function anchorFindings(content: string, findings: ReviewFinding[]): AnchoredFinding[] {
  const version = buildAnalysisSourceVersionId(content)
  return anchorRows(content, findings.filter(f => f.status !== 'stale' && f.sourceVersionId === version), true)
}

/** 旧批注只按引文重新定位，不能单凭之前的偏移定位。 */
export function relocateFindings(content: string, findings: ReviewFinding[]): AnchoredFinding[] {
  return anchorRows(content, findings.filter(f => f.status === 'open' || f.status === 'deferred'), false)
}

/** 能据此改正文的位置：当前批注按记录定位；旧批注要求引文在正文里只出现一次。 */
export function fixableFindingRanges(content: string, findings: ReviewFinding[], isCurrent: (finding: ReviewFinding) => boolean,
  locations?: Map<string, Locations>): Map<string, Anchor[]> {
  const ranges = new Map<string, Anchor[]>()
  const locate = createQuoteLocator(content)
  const version = buildAnalysisSourceVersionId(content)
  for (const finding of findings) {
    const current = isCurrent(finding)
    const target = current ? finding : { ...finding, startOffset: undefined,
      evidence: finding.evidence.map(item => ({ ...item, startOffset: undefined })) }
    const result = locateFindingQuotes(content, target, locate)
    locations?.set(finding.id, result)
    if (current ? finding.status === 'stale' || finding.sourceVersionId !== version
      : finding.status !== 'open' && finding.status !== 'deferred') continue
    const anchors = anchorsOf(content, finding, result, current)
    if (anchors.length) ranges.set(finding.id, anchors)
  }
  return ranges
}

export function fixableFindingAnchors(content: string, findings: ReviewFinding[], isCurrent: (finding: ReviewFinding) => boolean): Map<string, Anchor> {
  return new Map([...fixableFindingRanges(content, findings, isCurrent)].map(([id, ranges]) => [id, ranges[0]]))
}

/** 旧版本批注的稿面标记：统一淡色，提示“待重审”。 */
export function staleFindingMarks(items: AnchoredFinding[]): EditorMark[] {
  return items.flatMap(({ finding, anchors }) => anchors.map(anchor => ({
    id: 'f:' + finding.id, ...anchor, cls: 'mk-stale', title: findingTitle(finding) + ' · 正文已改，待重审',
  })))
}

export function findingMarks(items: AnchoredFinding[]): EditorMark[] {
  return items.flatMap(({ finding: f, anchors }) => {
    const done = f.status === 'accepted' ? 'mk-ok' : f.status === 'rejected' || f.status === 'intentional' ? 'mk-off' : ''
    const cls = done || (f.type === 'foreshadowing' ? 'mk-fs' : SEVERITY_MARK[f.severity])
    return anchors.map(anchor => ({ id: 'f:' + f.id, ...anchor, cls, title: findingTitle(f) }))
  })
}

export function styleMarks(hits: Array<Pick<StyleHit, 'start' | 'end' | 'severity' | 'ruleId'> & { id: string }>): EditorMark[] {
  return hits.map(hit => ({
    id: 'style:' + hit.id,
    start: hit.start,
    end: hit.end,
    cls: hit.severity === 'suggestion' ? 'mk-style mk-style-strong' : 'mk-style',
  }))
}

export function candidateAnchor(content: string, candidate: CandidateChange): Anchor | null {
  const version = buildAnalysisSourceVersionId(content)
  if (!['proposed', 'deferred'].includes(candidate.status) || (candidate.sourceVersionId && candidate.sourceVersionId !== version)) return null
  for (const evidence of candidate.evidence) {
    if (evidence.sourceType !== 'chapter' || evidence.sourceId !== candidate.chapterId || !evidence.quote
      || (evidence.sourceVersionId && evidence.sourceVersionId !== version)) continue
    const anchor = locateQuote(content, evidence.quote, evidence.startOffset, evidence.endOffset)
    if (anchor) return anchor
  }
  return null
}

/** 精确截出变动范围，浮签与案头共用；预览本身不改变正文，也不代表可以采纳。 */
export function revisionPreview(revision: ChapterRevision, content: string, contextVersion: string) {
  const before = revision.baseContent, after = revision.proposedContent
  let start = 0, end = before.length, proposedEnd = after.length
  while (start < end && start < proposedEnd && before[start] === after[start]) start++
  // UTF-16 定位保持不变，但预览边界不能拆开代理对。
  if (start > 0 && /[\uD800-\uDBFF]/.test(before[start - 1])) start--
  while (end > start && proposedEnd > start && before[end - 1] === after[proposedEnd - 1]) { end--; proposedEnd-- }
  if (end < before.length && /[\uDC00-\uDFFF]/.test(before[end])) { end++; proposedEnd++ }
  return { start, end, before: before.slice(start, end), after: after.slice(start, proposedEnd),
    current: revision.status === 'pending' && before === content && (!revision.selection || revision.selection.contextVersion === contextVersion) }
}
