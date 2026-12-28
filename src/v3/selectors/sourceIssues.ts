import type { Novel } from '@/types/novel'
import type { CandidateChange, CanonMutationRecord } from '@/types/reconstruction'
import type { EntitySourceIssue } from '@/services/entityProvenance'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'

/** 已按现在的正文重新核对并定稿的章。旧正文留下的记录只是历史，不用作者再核对。 */
export function recheckedChapters(novel: Pick<Novel, 'chapters'>, candidates: readonly CandidateChange[]): Set<string> {
  const versions = new Map(novel.chapters.filter(chapter => chapter.status === 'finalized' || chapter.status === 'locked')
    .map(chapter => [chapter.id, buildAnalysisSourceVersionId(chapter.content)]))
  return new Set(candidates.flatMap(row => row.chapterId && (row.status === 'accepted' || row.status === 'edited')
    && row.sourceVersionId && versions.get(row.chapterId) === row.sourceVersionId ? [row.chapterId] : []))
}

/** 还要核对的条数、要重新完成哪几章，和只剩历史的条目。人物、事件一条只算一次，不按字段数。 */
export function summarizeSourceIssues(novel: Pick<Novel, 'chapters' | 'characters' | 'eventLog' | 'storyArcs'>, rechecked: ReadonlySet<string>,
  records: readonly Pick<CanonMutationRecord, 'chapterId'>[], issues: readonly EntitySourceIssue[]) {
  const chapterIds = new Set<string>(), open = new Set<string>(), settled = new Set<string>(), unplaced = new Set<string>()
  const arcs = novel.storyArcs ?? []
  const entities = new Map([...novel.characters, ...novel.eventLog, ...arcs, ...arcs.flatMap(arc => arc.nodes)].map(entity => [entity.id, entity]))
  let count = 0
  for (const { chapterId } of records) {
    if (chapterId && rechecked.has(chapterId)) continue
    count++
    if (chapterId) chapterIds.add(chapterId)
  }
  for (const issue of issues) {
    if (issue.reason === 'future_source') continue
    const source = issue.revisionId ? entities.get(issue.entityId)?.provenance?.revisions.find(row => row.id === issue.revisionId)?.source : undefined
    if (source?.kind !== 'chapter') unplaced.add(issue.entityId)
    else if (rechecked.has(source.chapterId)) settled.add(issue.entityId)
    else { open.add(issue.entityId); chapterIds.add(source.chapterId) }
  }
  // 没写来源的问题跟着同一条的其他问题走：那条已经是历史了，就不再提。
  for (const id of unplaced) if (!settled.has(id)) open.add(id)
  for (const id of open) settled.delete(id)
  const chapters = novel.chapters.filter(chapter => chapterIds.has(chapter.id)).map(chapter => chapter.chapterIndex + 1).sort((a, b) => a - b)
  return { count: count + open.size, chapters, settled }
}
