import type { Novel } from '@/types/novel'
import type { CreationDraft } from '@/types/reconstruction'
import type { StoryImpactChange, StoryImpactKind } from '@/types/storyImpact'
import type { StoryAggregate } from './storyAggregate'
import type { StoryImpactSnapshot } from './storyImpactAnalysis'
import { prepareBookText, type BookTextEdit } from './bookTextReplace'
import { contractCardSignature, legacyConflictSignature } from './storyContract'
import { creationDirectionSignature } from './creationTransactions'
import { creationUpstreamVersions } from './creationUpstreamChecks'
import { saveSkeletonRevision } from './creationDraft'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { chapterPlanSourceVersion, volumeSourceVersion } from './reconstructionCreation'
import { appendPlanningVersion, createPlanningSnapshot } from './planningVersions'
import { appendEntityRevision, captureEntityRevision } from './entityProvenance'
import { captureDataPanelReferenceItem, recordDataPanelReference } from './dataPanelReference'

// 只延续原本有效的确认。旧标记恰好等于新内容时也要保持过期，反向替换可还原。
function rebase(saved: string, before: string, after: string) {
  return saved === before ? after : saved === after ? before : saved
}

function captureConfirmations(novel: Novel, draft: CreationDraft) {
  const upstream = creationUpstreamVersions(draft, novel)
  const direction = creationDirectionSignature(draft)
  const outline = buildAnalysisSourceVersionId(novel.outline.trim())
  const cards = draft.contract.cardConfirmations?.map(card => {
    const legacy = card.cardId === 'conflict' && card.signature === legacyConflictSignature(draft.contract)
    const signature = () => legacy ? legacyConflictSignature(draft.contract) : contractCardSignature(draft.contract, card.cardId)
    const before = signature()
    return () => { card.signature = rebase(card.signature, before, signature()) }
  })
  return () => {
    cards?.forEach(refresh => refresh())
    const accepted = draft.acceptedOutline
    if (accepted) {
      accepted.directionSignature = rebase(accepted.directionSignature, direction, creationDirectionSignature(draft))
      accepted.contentSignature = rebase(accepted.contentSignature, outline, buildAnalysisSourceVersionId(novel.outline.trim()))
    }
    const current = creationUpstreamVersions(draft, novel)
    for (const check of Object.values(draft.upstreamChecks || {})) {
      for (const key of ['contract', 'skeleton', 'outline'] as const) {
        if (check[key] !== undefined) check[key] = rebase(check[key], upstream[key]!, current[key]!)
      }
    }
  }
}

export function prepareTextEdits({ novel, workspace }: StoryAggregate, edits: ReadonlyArray<BookTextEdit>) {
  const draft = workspace.creationDraft
  const { changes, placeKeys } = prepareBookText(novel, draft, edits)

  function apply(before: StoryImpactSnapshot, label: string, now: string, id: () => string) {
    const impacts: StoryImpactChange[] = []
    const refresh = draft && (changes.has(draft) || changes.get(novel)?.fields.has('outline'))
      ? captureConfirmations(novel, draft) : undefined
    const report = (kind: StoryImpactKind, key: string, fields: string[]) => {
      impacts.push({ target: before.refs.get(JSON.stringify([kind, key]))!, action: 'update', fields })
    }
    for (const { owner, fields, writes } of changes.values()) {
      const [kind, row] = owner
      const write = () => writes.forEach(run => run())
      if (kind === 'chapter') continue
      if (kind === 'plan' || kind === 'volume') {
        const copy = kind === 'volume' ? draft?.volumes.find(item => item.id === 'volume:' + row.id)
          : draft?.chapterPlans.find(item => item.id === 'chapter-plan:' + row.id)
        const volumeId = copy && 'number' in copy ? copy.volumeId : undefined
        const version = () => kind === 'volume' ? volumeSourceVersion(row) : chapterPlanSourceVersion(row, volumeId)
        const previous = version()
        row.versions = appendPlanningVersion(row.versions, createPlanningSnapshot(row), label, now)
        write()
        if (kind === 'plan') row.updatedAt = now
        if (copy?.sourceVersion !== undefined) copy.sourceVersion = rebase(copy.sourceVersion, previous, version())
      } else if (kind === 'character' || kind === 'event' || kind === 'arc' || kind === 'node') {
        const previous = structuredClone(row)
        write()
        const canonical = [...fields].filter(field => field !== 'customFields' && field !== 'truth')
        if (canonical.length) appendEntityRevision(row, captureEntityRevision(kind === 'node' ? 'arc_node' : kind,
          previous, row, { kind: 'author' }, now, id(), ['$exists', ...canonical]))
        if (kind !== 'character') row.updatedAt = now
      } else if (kind === 'panel') {
        const previous = captureDataPanelReferenceItem(row)
        write()
        row.updatedAt = now
        recordDataPanelReference(row, previous, { kind: 'author' }, now, id())
      } else {
        write()
        if (kind === 'draft') {
          if (fields.has('contract')) row.contract.updatedAt = now
          if (fields.has('skeletons')) {
            const selected = row.skeletons.find(item => item.id === row.selectedSkeletonId)!
            selected.updatedAt = now
            if (selected.revisionId) {
              const saved = saveSkeletonRevision({ ...row, skeletons: [selected] }, selected, 'author', now, id)
              row.skeletonHistory = saved.skeletonHistory
              selected.revisionId = saved.skeletons[0].revisionId
            }
          }
        }
      }
      if (kind === 'draft' || kind === 'draftPlan' || kind === 'draftVolume' || kind === 'scene') draft!.updatedAt = now
      if (kind === 'draft' || kind === 'draftVolume' || kind === 'panel') {
        report('novel', novel.id, kind === 'panel' ? ['dataPanels'] : kind === 'draftVolume' ? ['creationDraft.volumes']
          : [...fields].map(field => 'creationDraft.' + field))
      } else report(kind === 'draftPlan' ? 'plan' : kind, row.id, [...fields])
    }
    refresh?.()
    return impacts
  }
  return { changes, placeKeys, apply }
}
