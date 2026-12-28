import type { ReviewFinding } from '@/types/reconstruction'
import { createQuoteLocator, findingTitle, locateFindingQuotes } from './reconstructionFindings'

export const DEFAULT_INTENTIONAL_NOTE = '作者确认这是有意设计。'

function locatedDecisions(content: string, chapterId: string, findings: readonly ReviewFinding[], locate = createQuoteLocator(content)) {
  return findings.flatMap(finding => {
    if (finding.chapterId !== chapterId || finding.status !== 'intentional' || !finding.id.startsWith('report:')) return []
    const { found, missing } = locateFindingQuotes(content, finding, locate)
    // 没有引文的决定针对整章。
    return found.length || !missing.length ? [{ finding, found }] : []
  })
}

export function activeDecisions(content: string, chapterId: string, findings: readonly ReviewFinding[]): ReviewFinding[] {
  return locatedDecisions(content, chapterId, findings).map(row => row.finding)
}

export function describeDecisions(content: string, chapterId: string, findings: readonly ReviewFinding[]): string {
  const lines: string[] = []
  let length = 0
  for (const { finding, found } of locatedDecisions(content, chapterId, findings).slice(0, 20)) {
    const quote = found.map(hit => content.slice(hit.start, hit.end)).join('…').slice(0, 80)
    const note = finding.authorNote?.trim()
    const line = ('- ' + (quote ? '原文「' + quote + '」：' : '') + findingTitle(finding) + '。'
      + (note && note !== DEFAULT_INTENTIONAL_NOTE ? '作者的理由：' + note.slice(0, 300) : '')).replace(/[\r\n]+/g, ' ')
    if (length + line.length > 4000) break
    lines.push(line)
    length += line.length + 1
  }
  return lines.join('\n')
}

export function mergeDecisions(content: string, bodyVersion: string, previous: readonly ReviewFinding[],
  reported: readonly ReviewFinding[], chapterId: string): { reported: ReviewFinding[]; kept: ReviewFinding[] } {
  const locate = createQuoteLocator(content)
  const decisions = locatedDecisions(content, chapterId, previous, locate)
  const title = (finding: ReviewFinding) => findingTitle(finding).replace(/\s/g, '')
  // 同一正文原样重报的批注也只存一份，原有状态由 sameFinding 保留。
  const included = new Set(reported.map(row => row.id))
  const merged = reported.map(row => {
    if (!row.id.startsWith('report:')) return row
    const heading = title(row)
    const { found } = locateFindingQuotes(content, row, locate)
    const old = decisions.find(item => title(item.finding) === heading
      && item.found.some(a => found.some(b => a.start < b.end && b.start < a.end)))
    if (!old) return row
    included.add(old.finding.id)
    return { ...row, status: 'intentional' as const, authorNote: old.finding.authorNote }
  })
  const kept = decisions.filter(row => !included.has(row.finding.id)).map(({ finding, found }) => {
    const { carriedReviewVersion: _, ...decision } = finding
    const first = found[0]
    const evidence = finding.evidence.flatMap(item => {
      if (item.sourceType !== 'chapter' || item.sourceId !== chapterId || !item.quote) return [item]
      const hits = locate(item.quote)
      if (hits.length !== 1) return []
      const [{ start, end }] = hits
      return [{ ...item, sourceVersionId: bodyVersion, quote: content.slice(start, end), startOffset: start, endOffset: end }]
    })
    return { ...decision, sourceVersionId: bodyVersion, evidence, quotedText: first && content.slice(first.start, first.end),
      startOffset: first?.start, endOffset: first?.end }
  })
  return { reported: merged, kept }
}
