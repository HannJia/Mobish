import type { CandidateChange } from '@/types/reconstruction'
import type { Character, EventLogEntry, StoryArc } from '@/types/novel'
import { candidateFieldValues, parseEditableCandidate } from '@/services/candidateEditing'
import { memoryCandidateFields } from '@/services/characterMemoryCandidateEditing'
import { eventCausalityLabels } from '@/services/eventCausalityValidation'

export function isCurrentPendingCandidate(candidate: CandidateChange, sourceVersionId: string): boolean {
  return (candidate.status === 'proposed' || candidate.status === 'deferred')
    && (!candidate.sourceVersionId || candidate.sourceVersionId === sourceVersionId)
}

const pendingCanonLabels = {
  character: '人物', fact: '事实', state: '人物状态', relationship: '关系', knowledge: '知情状态',
  foreshadowing: '伏笔', timeline: '时间', plotline: '情节线', event_causality: '因果',
} satisfies Record<CandidateChange['type'] | 'character', string>

type PendingCanonType = keyof typeof pendingCanonLabels

export function summarizePendingCanon(candidates: readonly CandidateChange[]) {
  const counts = new Map<PendingCanonType, number>()
  for (const candidate of new Map(candidates.map(item => [item.id, item])).values()) {
    let type: PendingCanonType = candidate.type
    if (type === 'fact') {
      try {
        if (parseEditableCandidate(candidate).kind === 'character') type = 'character'
      } catch {
        // Keep malformed pending facts visible so the author can review or dismiss them.
      }
    }
    counts.set(type, (counts.get(type) ?? 0) + 1)
  }
  const byType = (Object.keys(pendingCanonLabels) as PendingCanonType[]).flatMap(type => {
    const count = counts.get(type)
    return count ? [{ type, label: pendingCanonLabels[type], count }] : []
  })
  return { total: byType.reduce((total, group) => total + group.count, 0), byType }
}

export function candidatePreview(candidate: CandidateChange, characters: Character[], events: EventLogEntry[] = [], arcs: StoryArc[] = []) {
  try {
    const data = parseEditableCandidate(candidate)
    if (candidate.type === 'event_causality') {
      const eventTitle = (id: unknown, missingLabel: string) => events.find(event => event.id === id)?.title || missingLabel
      const fromTitle = eventTitle(data.fromEventId, '起因事件未找到')
      const toTitle = eventTitle(data.toEventId, '结果事件未找到')
      const relation = typeof data.relation === 'string' && Object.prototype.hasOwnProperty.call(eventCausalityLabels, data.relation)
        ? eventCausalityLabels[data.relation as keyof typeof eventCausalityLabels]
        : '因果关系待核'
      const explanation = typeof data.explanation === 'string' ? data.explanation.trim() : ''
      return { title: '事件因果候选', detail: `${fromTitle} —${relation}→ ${toTitle}${explanation ? ` · ${explanation}` : ''}` }
    }
    const fields = memoryCandidateFields(candidate, data, characters)
    const values = candidateFieldValues(fields, data)
    const characterName = (name: unknown, id: unknown) => typeof name === 'string' && name.trim()
      ? name.trim() : characters.find(character => character.id === id)?.name || '未关联角色'
    const identity = candidate.type === 'knowledge' || candidate.type === 'relationship'
      ? `角色：${characterName(data.characterName, data.characterId)}` + (candidate.type === 'relationship'
        ? ` → ${characterName(data.targetCharacterName, data.targetCharacterId)}（仅此方向）` : '') : ''
    // 情节线只存了目标编号，标题要到事件和剧情线里找。
    const target = candidate.type === 'plotline' ? [...events, ...arcs].find(item => item.id === candidate.targetId)?.title : ''
    return { title: String(target || data.title || data.name || data.fact || data.relation || '故事变化候选'),
      detail: [identity, ...fields.filter(field => values[field.key]).map(field => field.label + '：'
        + (field.options?.find(option => option.value === values[field.key])?.label || values[field.key]))].filter(Boolean).join('\n') }
  } catch { return { title: '候选格式需要核对', detail: '候选内容无法解析，请在写作台核对。' } }
}
