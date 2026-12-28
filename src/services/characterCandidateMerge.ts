import type { Character, Novel } from '@/types/novel'
import type { CandidateChange } from '@/types/reconstruction'

export type CharacterFieldAction = 'fill' | 'replace' | 'keep'
export interface CharacterFieldPlan { key: string; label: string; before: string; after: string; action: CharacterFieldAction }

export const characterProfileFields = [
  ['identity', '身份'], ['personality', '性格'], ['powerLevel', '实力'], ['faction', '阵营'], ['description', '描述'],
] as const

export function normalizeName(value: unknown): string {
  return String(value || '').trim().replace(/\s+/g, '').toLocaleLowerCase()
}

export function findCandidateCharacter(novel: Novel, candidate: CandidateChange): Character | undefined {
  if (candidate.type !== 'fact') return
  let value
  // 模型给的内容可能不是完整的 JSON，这种候选留给卡片提示作者核对。
  try { value = JSON.parse(candidate.proposedValue) } catch { return }
  if (value?.kind !== 'character') return
  const name = normalizeName(value.name)
  return novel.characters?.find(character => normalizeName(character.name) === name)
}

export function planCharacterFields(existing: Character, proposedValue: string): CharacterFieldPlan[] {
  const value = JSON.parse(proposedValue)
  const plans: CharacterFieldPlan[] = []
  for (const [key, label] of characterProfileFields) {
    const before = (existing[key] || '').trim()
    const after = String(value[key] || '').trim()
    if (!after || before === after) continue
    const action = !before ? 'fill' : key === 'description' || key === 'personality' ? 'keep' : 'replace'
    plans.push({ key, label, before, after, action })
  }
  return plans
}

export function mergeKeptCharacterFields(existing: Character, proposedValue: string, mode: 'keep' | 'append'): string {
  const value = JSON.parse(proposedValue)
  for (const { key, before, after, action } of planCharacterFields(existing, proposedValue)) {
    if (action !== 'keep') continue
    value[key] = mode === 'keep' || before.includes(after) ? before
      : before + (/[。！？.!?…]$/.test(before) ? '' : '。') + after
  }
  return JSON.stringify(value)
}
