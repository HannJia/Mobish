import type { Novel } from '@/types/novel'
import type { CreationDraft, CreationUpstreamCheck, CreationUpstreamStage } from '@/types/reconstruction'
import { contractContent } from './storyContract'
import { skeletonContentSignature } from './creationDraft'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'

export const creationUpstreamLabels = {
  contract: '作品契约',
  skeleton: '故事骨架',
  outline: '总纲',
} as const
export type CreationUpstreamKey = keyof typeof creationUpstreamLabels

export interface CreationUpstreamReminder {
  stage: CreationUpstreamStage
  changed: Array<CreationUpstreamKey>
  labels: string[]
  firstChanged: CreationUpstreamKey
}

/** These values describe creation content only. They are intentionally not review context values. */
export function creationUpstreamVersions(draft: CreationDraft, novel?: Novel): CreationUpstreamCheck {
  const selected = draft.skeletons.find(item => item.id === draft.selectedSkeletonId)
  const authorOutline = draft.outlineCandidate?.source === 'author' ? draft.outlineCandidate.content.trim() : ''
  const outlineText = authorOutline || novel?.outline.trim() || ''
  const outline = outlineText ? buildAnalysisSourceVersionId(outlineText) : ''
  return {
    contract: buildAnalysisSourceVersionId(JSON.stringify(contractContent(draft.contract))),
    skeleton: selected ? skeletonContentSignature(selected) : '',
    outline,
    checkedAt: draft.updatedAt,
  }
}

function hasStageContent(draft: CreationDraft, novel: Novel | undefined, stage: CreationUpstreamStage): boolean {
  if (stage === 'skeleton') return draft.skeletons.some(item => item.title.trim() || item.premise.trim() || item.beats.length)
  if (stage === 'outline') return Boolean(novel?.outline.trim() || draft.outlineCandidate?.content.trim())
  return Boolean(novel?.volumes?.length)
}

export function creationUpstreamReminder(draft: CreationDraft | undefined, novel: Novel | undefined,
  stage: CreationUpstreamStage): CreationUpstreamReminder | undefined {
  if (!draft || !hasStageContent(draft, novel, stage)) return undefined
  const current = creationUpstreamVersions(draft, novel)
  const checked = draft.upstreamChecks?.[stage]
  // Older works have no check record and should remain quiet until the author confirms this stage again.
  if (!checked) return undefined
  const keys: CreationUpstreamKey[] = stage === 'skeleton'
    ? ['contract'] : stage === 'outline' ? ['contract', 'skeleton'] : ['contract', 'skeleton', 'outline']
  const changed = keys.filter(key => checked[key] !== undefined && checked[key] !== current[key])
  if (!changed.length) return undefined
  return { stage, changed, labels: changed.map(key => creationUpstreamLabels[key]), firstChanged: changed[0] }
}

export function recordCreationUpstreamCheck(draft: CreationDraft, novel: Novel | undefined,
  stage: CreationUpstreamStage, checkedAt: string): CreationDraft {
  const versions = creationUpstreamVersions(draft, novel)
  const keys: CreationUpstreamKey[] = stage === 'skeleton'
    ? ['contract'] : stage === 'outline' ? ['contract', 'skeleton'] : ['contract', 'skeleton', 'outline']
  const next: CreationUpstreamCheck = { checkedAt }
  for (const key of keys) if (versions[key] !== undefined) next[key] = versions[key]
  return { ...draft, upstreamChecks: { ...draft.upstreamChecks, [stage]: next }, updatedAt: checkedAt }
}
