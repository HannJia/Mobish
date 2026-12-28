import type { Novel } from '@/types/novel'
import type { CanonMutationRecord, EvidenceRef } from '@/types/reconstruction'
import type { EntityRevision, EntitySource } from '@/types/entityProvenance'
import type { StoryAggregate } from './storyAggregate'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { keepReviewsThroughChapter, retainCompletedCandidateSource, retainFinalizedChapterStatuses } from './chapterReviewInvalidationRequests'

export function relocateChapterEvidence(content: string, evidence: EvidenceRef[]): EvidenceRef[] {
  const located: EvidenceRef[] = []
  for (const item of evidence) {
    const { quote } = item
    if (!quote) return []
    const startOffset = content.indexOf(quote)
    if (startOffset < 0 || startOffset !== content.lastIndexOf(quote)) return []
    located.push({ ...item, startOffset, endOffset: startOffset + quote.length })
  }
  return located
}

const carryMarker = ':carry:'

export function isCarriedCandidate(id: string) {
  return id.includes(carryMarker)
}

/** 沿用来的编号以它接替的那条入典记录结尾。 */
function carrySuffix(recordId: string) {
  return ':' + buildAnalysisSourceVersionId(recordId)
}

/** 沿用过的旧记录留着当历史，数条数、列清单时不和接替它的那条重复。 */
export function withoutCarriedOriginals(records: CanonMutationRecord[]): CanonMutationRecord[] {
  // 沿用只发生在同一章里，按章比对，长书也不用整本两两比较。
  const carried = new Map<string | undefined, string[]>()
  for (const { chapterId, candidateId } of records) {
    if (!isCarriedCandidate(candidateId)) continue
    const ids = carried.get(chapterId)
    if (ids) ids.push(candidateId)
    else carried.set(chapterId, [candidateId])
  }
  if (!carried.size) return records
  return records.filter(({ chapterId, id }) => {
    const ids = carried.get(chapterId)
    if (!ids) return true
    const suffix = carrySuffix(id)
    return !ids.some(candidateId => candidateId.endsWith(suffix))
  })
}

function carryEntityChanges(novel: Novel, originals: EntityRevision[], source: EntitySource, now: string, id: string) {
  const pending = []
  for (const { id: originalId, entityType, entityId, changes } of originals) {
    const entity = entityType === 'character' ? novel.characters.find(row => row.id === entityId)
      : entityType === 'event' ? novel.eventLog.find(row => row.id === entityId)
        : entityType === 'arc' ? novel.storyArcs?.find(row => row.id === entityId)
          : novel.storyArcs?.flatMap(arc => arc.nodes).find(row => row.id === entityId)
    const revisions = entity?.provenance?.revisions
    if (!revisions) return
    const index = revisions.findIndex(row => row.id === originalId)
    if (index < 0) return
    const revision = { id, entityType, entityId, source, appliedAt: now, changes }
    pending.push({ revisions, index, revision })
  }
  // 全部找到后再插入，保留后续章节和作者修改的顺序。
  for (const { revisions, index, revision } of pending) revisions.splice(index + 1, 0, JSON.parse(JSON.stringify(revision)))
  return pending.map(item => item.revision)
}

/** 改过名的人物：旧名字 → 现在的名字。旧名字又给了别人用的不算。 */
function renamedCharacters(novel: Novel) {
  const names = new Set(novel.characters.map(row => row.name))
  return new Map(novel.characters.flatMap(row => (row.provenance?.revisions ?? []).flatMap(revision => revision.changes)
    .filter(change => change.field === 'name' && typeof change.before === 'string' && change.before && !names.has(change.before))
    .map(change => [change.before as string, row.name] as const)))
}

/** 正文改过以后，原文依据还在的已核对变化直接沿用，不让作者重核一遍。返回沿用了几条。 */
export function carryConfirmedStoryChanges(aggregate: StoryAggregate, chapterId: string, now: string): number {
  const { novel, workspace } = aggregate
  const chapter = novel.chapters.find(row => row.id === chapterId)!
  const sourceVersionId = buildAnalysisSourceVersionId(chapter.content)
  const candidates = workspace.candidates.filter(row => row.chapterId === chapterId)
  // 这一版已经提取出来、正等着作者核对的，不再插进旧的。
  if (candidates.some(row => row.sourceVersionId === sourceVersionId && (row.status === 'proposed' || row.status === 'deferred'))) return 0
  // 时间和因果各有自己的核对办法，不参与沿用，也不能拿来判断最近核对的是哪一版。
  const confirmed = new Map(candidates.filter(row => (row.status === 'accepted' || row.status === 'edited')
    && row.type !== 'timeline' && row.type !== 'event_causality').map(row => [row.id, row]))
  const records = workspace.canonMutations.filter(row => confirmed.has(row.candidateId))
    .sort((a, b) => a.appliedAt.localeCompare(b.appliedAt))
  if (!records.length) return 0
  const latestVersion = confirmed.get(records[records.length - 1].candidateId)!.sourceVersionId
  if (latestVersion === sourceVersionId) return 0

  const renamed = renamedCharacters(novel), names = novel.characters.map(row => row.name).filter(Boolean).sort((a, b) => b.length - a.length)
  let carried = 0
  for (const record of records) {
    const candidate = confirmed.get(record.candidateId)!
    if (candidate.sourceVersionId !== latestVersion) continue
    const previous = record.characterState
    if (previous?.kind === 'knowledge' && previous.after.propositionDecision) continue
    const located = relocateChapterEvidence(chapter.content, candidate.evidence)
    if (!located.length) continue
    // 正文改回以前的样子时，同一版可能沿用第二次，编号跟着上一条入典记录走才不会撞。
    const id = chapterId + carryMarker + sourceVersionId + carrySuffix(record.id)
    const next = { ...candidate, id, sourceVersionId, createdAt: now, updatedAt: now,
      evidence: located.map((item, index) => ({ ...item, id: id + ':evidence:' + index, sourceVersionId })) }

    const applied: CanonMutationRecord = { ...record, id: 'canon-mutation:' + id, candidateId: id, appliedAt: now }
    if (previous) {
      const index = previous.kind === 'knowledge' ? previous.after.knownSinceChapter : previous.after.sinceChapter
      const people = previous.kind === 'knowledge'
        ? [previous.after.characterId, previous.after.proposition?.subjectId, previous.after.proposition?.objectId]
        : [previous.after.characterId, previous.after.targetCharacterId]
      // 认知、关系是整句文字，写着旧名字的沿用下来，AI 会照旧名字写；重新提取才会换成新名字。
      const { after } = previous
      const words = 'fact' in after ? [after.fact, after.belief, after.learnedFrom] : [after.relation, after.description]
      const text = names.reduce((rest, name) => rest.split(name).join('\n'), words.join('\n'))
      if ([...renamed.keys()].some(name => text.includes(name))) continue
      for (const [before, name] of renamed) if (!applied.summary.includes(name)) applied.summary = applied.summary.split(before).join(name)
      if (index !== chapter.chapterIndex || people.some(person => person && !novel.characters.some(row => row.id === person))) continue
      applied.characterState = { ...previous }
      applied.characterState.after = { ...previous.after, id: 'character-state:' + id, evidence: next.evidence }
    } else {
      if (!record.entityChanges?.length) continue
      const source: EntitySource = { kind: 'chapter', chapterId, chapterIndex: chapter.chapterIndex, sourceVersionId,
        evidence: next.evidence.map(({ quote, startOffset, endOffset }) => ({ quote: quote!, startOffset, endOffset })) }
      applied.entityChanges = carryEntityChanges(novel, record.entityChanges, source, now, 'entity-revision:' + id)
      if (!applied.entityChanges) continue
    }
    workspace.candidates.push(next)
    workspace.canonMutations.push(applied)
    carried++
  }
  if (carried) finishChapterCarry(novel, chapterId, now)
  return carried
}

/** 沿用只是接回原来就有的内容，后面的定稿、本章和前面的审校都不该因此作废。 */
export function finishChapterCarry(novel: Novel, chapterId: string, now: string) {
  retainFinalizedChapterStatuses(novel)
  keepReviewsThroughChapter(novel, chapterId)
  retainCompletedCandidateSource(novel, chapterId)
  novel.updatedAt = now
}
