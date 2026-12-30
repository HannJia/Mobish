import type { Novel } from '@/types/novel'
import type { CreationDraft } from '@/types/reconstruction'
import { splitRules } from './reconstructionCreation'

export interface WorldSettingsForm {
  worldType: string
  worldScale: string
  socialStructure: string
  techLevel: string
  factionConflicts: string
  systemName: string
  levelHierarchy: string
  combatStyleDesc: string
  auxiliarySystems: string
  /** 每行一条 */
  worldRules: string
  /** 每行一条，没有契约时为 undefined */
  forbiddenTopics?: string
  otherSettings: string
}

export function readWorldSettings(novel: Novel, creationDraft?: CreationDraft): { form: WorldSettingsForm; extraRules: string[] } {
  const { worldBuilding, powerSystem, coreConflict, otherSettings } = novel.settings
  const { specialRules, ...background } = worldBuilding
  const contract = creationDraft?.contract
  const form = {
    ...background, factionConflicts: coreConflict.factionConflicts, ...powerSystem,
    worldRules: contract ? contract.worldRules.join('\n') : specialRules,
    forbiddenTopics: contract?.forbiddenTopics.join('\n'), otherSettings,
  }
  if (!contract) return { form, extraRules: [] }

  const rules = new Set(splitRules(form.worldRules))
  const extraRules = [...new Set(splitRules(specialRules))].filter(rule => !rules.has(rule))
  return { form, extraRules }
}

export function formatWorldSettings(novel: Novel, limit: number): string {
  const { worldBuilding: world, powerSystem: power, coreConflict, otherSettings } = novel.settings
  const lines = [
    ['世界类型', world.worldType], ['世界规模', world.worldScale], ['社会结构', world.socialStructure],
    ['科技水平', world.techLevel], ['势力对立', coreConflict.factionConflicts],
    ['体系名称', power.systemName], ['等级划分', power.levelHierarchy], ['战斗风格', power.combatStyleDesc],
    ['辅助体系', power.auxiliarySystems], ['其他设定', otherSettings],
  ].filter(([, value]) => value.trim()).map(([label, value]) => label + '：' + value.trim())
  if (!lines.length) return ''

  const title = '【世界设定（作者写的固定背景，写到相关内容时要一致；不要在正文里照抄或整段介绍）】'
  // 先扣掉短项，余下篇幅由长项均分，输出仍按原顺序。
  let remaining = limit - title.length - lines.length
  let share = remaining
  const lengths = lines.map(line => line.length).sort((a, b) => a - b)
  for (const [index, length] of lengths.entries()) {
    share = Math.floor(remaining / (lengths.length - index))
    if (length > share) break
    remaining -= length
  }
  return [title, ...lines.map(line => line.length > share ? line.slice(0, share - 1) + '…' : line)].join('\n')
}
