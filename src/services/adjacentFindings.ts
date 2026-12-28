import type { Chapter, Novel } from '@/types/novel'
import type { ReviewFinding } from '@/types/reconstruction'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'

export const ADJACENT_REVIEW_PREFIX = 'adjacent-review:'

export function adjacentChapterPairs(novel: Novel) {
  const chapters = [...novel.chapters].sort((a, b) => a.chapterIndex - b.chapterIndex)
  return chapters.flatMap((before, index) => {
    const after = chapters[index + 1]
    return after && after.chapterIndex === before.chapterIndex + 1 && before.content.trim() && after.content.trim()
      ? [{ before, after }] : []
  })
}

export function isAdjacentFinding(finding: ReviewFinding) {
  return finding.id.startsWith(ADJACENT_REVIEW_PREFIX)
}

export function adjacentSourcesCurrent(novel: Novel, finding: ReviewFinding) {
  const [before, after] = finding.evidence
  const pair = before && after && adjacentChapterPairs(novel).find(item => item.before.id === before.sourceId && item.after.id === after.sourceId)
  return Boolean(pair && [pair.before, pair.after].every((chapter, index) => {
    const ref = finding.evidence[index]
    return ref.sourceVersionId === buildAnalysisSourceVersionId(chapter.content)
      && chapter.content.slice(ref.startOffset, ref.endOffset) === ref.quote
  }))
}

/** 用这次的检查结果接替同一对章节原来的衔接意见，返回新的意见列表。 */
export function replaceAdjacentFindings(novel: Novel, saved: ReviewFinding[], before: Chapter, after: Chapter, result: ReviewFinding[]): ReviewFinding[] {
  const intentional: ReviewFinding[] = []
  const kept = saved.filter(row => {
    if (!isAdjacentFinding(row) || row.evidence[0].sourceId !== before.id || row.evidence[1].sourceId !== after.id
      || adjacentSourcesCurrent(novel, row)) return true
    if (row.status === 'intentional') intentional.push(row)
    return row.status === 'rejected' || row.status === 'stale'
  })
  const ids = new Set(kept.map(row => row.id))
  for (const row of result) {
    if (ids.has(row.id)) continue
    // 正文改过会换编号，只有两边原句都没变才沿用作者的说明。
    const old = intentional.find(item => item.evidence[0].quote === row.evidence[0].quote
      && item.evidence[1].quote === row.evidence[1].quote)
    kept.push(old ? { ...row, status: 'intentional', authorNote: old.authorNote } : row)
  }
  return kept
}
