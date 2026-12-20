import { describe, expect, it } from 'vitest'
import { createEmptyCreationDraft, type CreationDraft } from '@/types/reconstruction'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { creationUpstreamReminder, recordCreationUpstreamCheck } from './creationUpstreamChecks'
import { validateReconstructionCreationDraft } from './reconstructionBackupValidation'
import { reviewCreationDraft } from './reconstructionPlanning'
import { creationDirectionSignature } from './creationTransactions'
import type { Novel } from '@/types/novel'

const now = '2026-12-19T12:00:00.000Z'
const novel = (outline = '总纲一') => ({
  id: 'novel-1', outline, volumes: [{ id: 'v1', volumeIndex: 0, title: '第一卷' }],
} as unknown as Novel)

function draft(): CreationDraft {
  const value = createEmptyCreationDraft({ id: 'creation:novel-1', now })
  value.contract = { ...value.contract, title: '旧城', genre: '悬疑', approval: 'approved', centralConflict: '寻找真相', endingDirection: '揭开真相' }
  value.approval = { contract: 'approved' }
  value.skeletons = [{ id: 's1', title: '追信', premise: '追查一封信', logline: '追查', promise: '揭谜', ending: '真相', beats: [], approval: 'approved', updatedAt: now }]
  value.selectedSkeletonId = 's1'
  value.approval.skeleton = 'approved'
  value.acceptedOutline = { contentSignature: buildAnalysisSourceVersionId('总纲一'), directionSignature: 'direction', confirmedAt: now }
  value.volumes = [{ id: 'volume:v1', title: '第一卷', objective: '寻找', conflict: '', openingState: '', endingState: '', chapterPlanIds: [], plotlineIds: [], approval: 'approved' }]
  return value
}

describe('creation upstream reminders', () => {
  it('checks each downstream stage and lists only changed upstream content', () => {
    let value = draft()
    value = recordCreationUpstreamCheck(value, novel(), 'skeleton', now)
    value.contract = { ...value.contract, centralConflict: '改后的冲突' }
    expect(creationUpstreamReminder(value, novel(), 'skeleton')?.labels).toEqual(['作品契约'])

    value = draft()
    value = recordCreationUpstreamCheck(value, novel(), 'outline', now)
    value.skeletons[0] = { ...value.skeletons[0], premise: '改后的前提' }
    expect(creationUpstreamReminder(value, novel(), 'outline')?.labels).toEqual(['故事骨架'])

    value = draft()
    value = recordCreationUpstreamCheck(value, novel(), 'volume-outline', now)
    value.contract = { ...value.contract, centralConflict: '新的冲突' }
    value.skeletons[0] = { ...value.skeletons[0], ending: '新的结局' }
    const reminder = creationUpstreamReminder(value, { ...novel(), outline: '新的总纲' }, 'volume-outline')
    expect(reminder?.labels).toEqual(['作品契约', '故事骨架', '总纲'])
  })

  it('clears automatically when an upstream change is restored', () => {
    let value = draft()
    value = recordCreationUpstreamCheck(value, novel(), 'outline', now)
    value.contract = { ...value.contract, title: '新标题' }
    expect(creationUpstreamReminder(value, novel(), 'outline')).toBeTruthy()
    value.contract = { ...value.contract, title: '旧城' }
    expect(creationUpstreamReminder(value, novel(), 'outline')).toBeUndefined()
  })

  it('also notices when an upstream section is cleared', () => {
    let value = draft()
    value = recordCreationUpstreamCheck(value, novel(), 'outline', now)
    value.skeletons = []
    expect(creationUpstreamReminder(value, novel(), 'outline')?.labels).toEqual(['故事骨架'])
  })

  it('keeps old works quiet until a downstream stage is confirmed again', () => {
    const value = draft()
    value.contract = { ...value.contract, title: '改过的标题' }
    expect(creationUpstreamReminder(value, novel(), 'skeleton')).toBeUndefined()
  })

  it('refreshes the stored check after confirmation or acknowledgement', () => {
    let value = draft()
    value = recordCreationUpstreamCheck(value, novel(), 'skeleton', now)
    value.contract = { ...value.contract, title: '新标题' }
    expect(creationUpstreamReminder(value, novel(), 'skeleton')).toBeTruthy()
    value = recordCreationUpstreamCheck(value, novel(), 'skeleton', now)
    expect(creationUpstreamReminder(value, novel(), 'skeleton')).toBeUndefined()
    expect(value.skeletons).toHaveLength(1)
  })

  it('treats an author-saved outline candidate as the current outline for volume reminders', () => {
    let value = draft()
    value = recordCreationUpstreamCheck(value, novel(), 'volume-outline', now)
    value.outlineCandidate = { content: '作者保存的新总纲', source: 'author', contextBaseline: '', directionSignature: '', updatedAt: now }
    expect(creationUpstreamReminder(value, novel(), 'volume-outline')?.labels).toEqual(['总纲'])
  })

  it('round-trips the optional check through backup validation and excludes it from review input', () => {
    const value = recordCreationUpstreamCheck(draft(), novel(), 'volume-outline', now)
    const direction = creationDirectionSignature(value)
    expect(() => validateReconstructionCreationDraft(value)).not.toThrow()
    const reopened = JSON.parse(JSON.stringify(value)) as CreationDraft
    expect(reopened.upstreamChecks).toEqual(value.upstreamChecks)
    expect(() => validateReconstructionCreationDraft(reopened)).not.toThrow()
    expect(reviewCreationDraft({ ...value, approval: { contract: 'approved', skeleton: 'approved' } })).not.toHaveProperty('upstreamChecks')
    expect(creationDirectionSignature(reopened)).toBe(direction)
  })
})
