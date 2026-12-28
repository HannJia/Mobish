import type { Chapter, DataPanelChange, Novel } from '@/types/novel'
import type { CandidateChange, CanonMutationRecord, EvidenceRef } from '@/types/reconstruction'
import type { StoryAggregate } from './storyAggregate'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { findCharacterReference } from './candidateReferences'
import { formatCharacterAnalysisReferences, formatCharacterStateContext } from './reconstructionCharacterState'
import { verifyEvidence } from './reconstructionCanon'
import { isCarriedCandidate, relocateChapterEvidence } from './chapterStoryCarry'
import { markCandidateStaleIfSourceChanged } from './reconstructionReview'
import { withCurrentStoryEntities } from './effectiveStory'
import { bindDataPanelProposalSource, dataPanelProposalSourceIsCurrent, dataPanelProposalTarget, reconcileDataPanelProposals, sameDataPanelChange } from './dataPanelProposalSource'

export type AnalysisDataProposal = Omit<DataPanelChange, 'id' | 'createdAt' | 'status'>
export interface ChapterAnalysisSubmission {
  chapterId: string
  sourceVersionId: string
  baseline: string
  candidates: CandidateChange[]
  dataProposals: AnalysisDataProposal[]
}

export function formatChapterAnalysisPlans(novel: Novel, chapterIndex: number): string {
  return (withCurrentStoryEntities(novel, chapterIndex).eventLog || [])
    .filter(event => event.type === '伏笔' && (event.status === 'planted' || event.status === 'developing'))
    .map(event => '- ID(' + event.id + '): 「' + event.title + '」- 当前状态：' + (event.status === 'planted' ? '已埋下' : '推进中'))
    .join('\n')
}

export function captureChapterAnalysisBaseline(novel: Novel, chapter: Chapter, canon: CanonMutationRecord[] = []): string {
  return JSON.stringify([novel.id, chapter.id, chapter.chapterIndex, chapter.title, chapter.content, chapter.storyDay,
    novel.settings.protagonist.name, novel.dataPanels, novel.eventLog, novel.storyClock,
    formatCharacterAnalysisReferences(novel, chapter.chapterIndex), formatCharacterStateContext(novel, canon, chapter.chapterIndex),
    formatChapterAnalysisPlans(novel, chapter.chapterIndex)])
}

function normalizeCandidateIdentityValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    const normalized = value.map(normalizeCandidateIdentityValue)
    return normalized.every(item => item === null || ['string', 'number', 'boolean'].includes(typeof item))
      ? normalized.sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
      : normalized
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, normalizeCandidateIdentityValue(item)]))
  }
  if (typeof value === 'string') return value.trim().replace(/\s+/g, ' ')
  return value
}

function candidateIdentityValue(candidate: CandidateChange): unknown {
  try { return normalizeCandidateIdentityValue(JSON.parse(candidate.proposedValue)) }
  catch { return normalizeCandidateIdentityValue(candidate.proposedValue) }
}

/**
 * Candidate IDs are tied to a model response's ordering and evidence IDs. The
 * durable identity used for an analysis retry must survive those changes while
 * remaining bound to the same manuscript version. This lets a Canon update
 * change the analysis baseline without re-adding the same author decision.
 */
export function chapterAnalysisCandidateIdentity(candidate: CandidateChange): string {
  return JSON.stringify([
    candidate.novelId,
    candidate.chapterId,
    candidate.type,
    candidate.sourceVersionId,
    candidate.targetId,
    candidateIdentityValue(candidate),
    candidate.evidence
      .map(({ id: _id, label: _label, ...evidence }) => normalizeCandidateIdentityValue(evidence))
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
  ])
}

const duplicateNote = '和之前核对过的是同一件事，不用再核对。'

export function reviewedChapterChanges(chapter: Chapter, version: string, candidates: CandidateChange[]) {
  const reviewed: CandidateChange[] = []
  for (const row of candidates) {
    if (row.chapterId !== chapter.id) continue
    if ((row.status === 'accepted' || row.status === 'edited') && row.sourceVersionId === version) reviewed.push(row)
    if (row.status === 'rejected' && row.authorNote !== duplicateNote) {
      const evidence = relocateChapterEvidence(chapter.content, row.evidence)
      if (evidence.length) reviewed.push({ ...row, evidence })
    }
  }
  return reviewed
}

function evidenceOverlaps(content: string, left: EvidenceRef, right: EvidenceRef) {
  const a = left.startOffset ?? content.indexOf(left.quote!)
  const b = right.startOffset ?? content.indexOf(right.quote!)
  const length = Math.min(a + left.quote!.length, b + right.quote!.length) - Math.max(a, b)
  return length * 2 >= Math.min(left.quote!.length, right.quote!.length)
}

const profileFields = ['identity', 'personality', 'powerLevel', 'faction', 'description', 'gender'] as const
const changingFields = ['identity', 'powerLevel', 'faction'] as const

function changeSubject(novel: Novel, candidate: CandidateChange) {
  const { type, targetId } = candidate
  if (type === 'timeline' || type === 'event_causality') return
  if (type === 'plotline') return { key: JSON.stringify([type, targetId]) }
  const value = candidateIdentityValue(candidate) as Record<string, string>
  if (type === 'foreshadowing' || (type === 'fact' && value.kind !== 'character')) return { key: 'event' }

  const person = (id?: string, name?: string) => findCharacterReference(novel, id, name)?.id || id || name?.replace(/\s/g, '')
  const who = person(value.characterId || targetId, value.characterName || value.name)
  if (!who) return
  if (type === 'knowledge') return { key: JSON.stringify([type, who]) }
  if (type === 'relationship') {
    const other = person(value.targetCharacterId, value.targetCharacterName)
    if (other) return { key: JSON.stringify([type, who, other]) }
    return
  }
  return { key: JSON.stringify(['character', who]), card: novel.characters.find(row => row.id === who), value }
}

function repeatsReviewedChange(novel: Novel, chapter: Chapter, reviewed: CandidateChange[]) {
  const previous = reviewed.map(row => ({ row, key: changeSubject(novel, row)?.key }))
  return (candidate: CandidateChange) => {
    if (!previous.length) return false
    const subject = changeSubject(novel, candidate)
    if (!subject) return false
    return previous.some(({ row, key }) => {
      if (key !== subject.key) return false
      if (subject.value && row.status !== 'rejected') {
        const { card, value } = subject
        if (!card) return true
        const known = [card.name, ...(card.aliases || []), card.status, ...profileFields.map(field => card[field]?.trim())]
        if (profileFields.some(field => value[field] && !card[field]?.trim() && !known.includes(value[field]))) return false
        const changed = changingFields.some(field => {
          const before = card[field]?.trim()
          return before && value[field] && before !== value[field]
        })
        if (!changed) return true
      }
      return row.evidence.some(left => candidate.evidence.some(right => evidenceOverlaps(chapter.content, left, right)))
    })
  }
}

export function commitChapterAnalysis(aggregate: StoryAggregate, input: ChapterAnalysisSubmission, now: string, id: () => string) {
  const { novel, workspace } = aggregate
  const chapter = novel.chapters.find(item => item.id === input.chapterId)
  if (!chapter || chapter.status === 'locked') throw new Error('分析来源章节不存在或已锁定。')
  if (input.sourceVersionId !== buildAnalysisSourceVersionId(chapter.content)
    || input.baseline !== captureChapterAnalysisBaseline(novel, chapter, workspace.canonMutations)) throw new Error('分析所依据的正文或故事资料已变化，请核对后重新分析。')
  const current = new Map(workspace.candidates.map(candidate => [candidate.id, candidate]))
  const reviewed = reviewedChapterChanges(chapter, input.sourceVersionId, workspace.candidates)
  const repeats = repeatsReviewedChange(novel, chapter, reviewed)
  const identities = new Set(workspace.candidates
    .filter(row => row.status !== 'proposed' && row.status !== 'stale' && !isCarriedCandidate(row.id))
    .map(chapterAnalysisCandidateIdentity))
  const additions: CandidateChange[] = []
  for (const candidate of input.candidates) {
    if (candidate.novelId !== novel.id || candidate.chapterId !== chapter.id || candidate.sourceVersionId !== input.sourceVersionId
      || candidate.status !== 'proposed') throw new Error('故事候选不属于本次章节分析。')
    if (candidate.evidence.length) verifyEvidence(novel, candidate)
    else if (candidate.confidence === 'confirmed') throw new Error('已核实候选缺少正文证据。')
    const previous = current.get(candidate.id), identity = chapterAnalysisCandidateIdentity(candidate)
    if (previous) {
      if (chapterAnalysisCandidateIdentity(previous) !== identity) throw new Error('故事候选编号已有不同内容，未覆盖作者记录。')
      continue
    }
    if (identities.has(identity)) continue
    current.set(candidate.id, candidate)
    additions.push(repeats(candidate) ? { ...candidate, status: 'rejected', authorNote: duplicateNote, updatedAt: now } : candidate)
    identities.add(identity)
  }
  let data = reconcileDataPanelProposals(novel, chapter, 'chapter')
  // 沿用的记录换过来源，不能挡住本次提取的新结果。
  const original = new Set(novel.dataPanelChanges)
  const newData: DataPanelChange[] = []
  const content = chapter.content.replace(/\s/g, '')
  for (const proposal of input.dataProposals) {
    if (proposal.chapterIndex !== chapter.chapterIndex || !proposal.reason.trim()
      || !content.includes(proposal.reason.replace(/\s/g, ''))) throw new Error('数据提案缺少当前章节的原文依据。')
    const sourceBinding = bindDataPanelProposalSource(novel, chapter, proposal, 'chapter')
    const target = dataPanelProposalTarget(proposal)
    const duplicate = data.some(item => {
      const source = item.sourceBinding
      if (source?.kind === 'automation') return item.status === 'pending' && source.chapterId === chapter.id
        && sameDataPanelChange(item, proposal) && dataPanelProposalSourceIsCurrent(novel, item)
      if (source?.kind !== 'chapter' || source.chapterId !== chapter.id || !original.has(item)
        || dataPanelProposalTarget(item) !== target) return false
      if (item.status === 'pending') return true
      if (item.chapterIndex === proposal.chapterIndex && JSON.stringify(source) === JSON.stringify(sourceBinding)) return true
      const create = item.mutation?.kind === 'create'
      if (create && item.status === 'accepted' && novel.dataPanels.some(panel => panel.id === item.itemId)) return true
      return (create || item.newValue === proposal.newValue) && content.includes(source.quote.replace(/\s/g, ''))
    })
    if (duplicate) continue
    const change: DataPanelChange = { ...JSON.parse(JSON.stringify(proposal)), sourceBinding, id: id(), createdAt: now, status: 'pending', confidence: proposal.confidence || 'clear' }
    newData.unshift(change)
  }
  if (newData.length) {
    const targets = new Set(newData.map(dataPanelProposalTarget))
    data = newData.concat(data.filter(item => original.has(item) || !targets.has(dataPanelProposalTarget(item))))
  }
  let stale = 0
  const candidates = workspace.candidates.map(candidate => {
    if (candidate.chapterId !== chapter.id || !candidate.sourceVersionId || candidate.sourceVersionId === input.sourceVersionId
      || !['proposed', 'deferred'].includes(candidate.status)) return candidate
    stale++; return markCandidateStaleIfSourceChanged(candidate, input.sourceVersionId)
  })
  if (stale || additions.length) workspace.candidates = [...candidates, ...additions]
  const dataChanged = data !== novel.dataPanelChanges
  if (dataChanged) { novel.dataPanelChanges = data; novel.updatedAt = now }
  return { changed: Boolean(stale || additions.length || dataChanged),
    candidates: additions.filter(row => row.status === 'proposed').length, dataChanges: newData.length }
}
