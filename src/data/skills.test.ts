import { describe, expect, it } from 'vitest'
import { SKILL_SEND_LIMIT } from '@/stores/config'
import { createBuiltInSkills, upgradeSavedBuiltInSkill } from './skills'
import { STYLE_CHECKLIST } from './styleChecklist'

const oldScene = {
  id: 'builtin-scene-causality', name: '场景因果链', task: 'writing' as const, builtIn: true,
  description: '确保每个场景由目标、阻力、行动和结果组成。',
  instructions: '组织场景时明确角色当下目标，让阻力迫使角色采取行动，并让行动产生可追踪的结果。禁止用偶然事件替代关键因果。',
  enabled: false, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
}

describe('built-in writing skills', () => {
  it('replaces unmodified old default text and keeps the user switch', () => {
    const current = createBuiltInSkills().find(skill => skill.id === oldScene.id)!
    const upgraded = upgradeSavedBuiltInSkill(oldScene)
    expect(upgraded).toMatchObject({ instructions: current.instructions, description: current.description, enabled: false, updatedAt: oldScene.updatedAt })
  })

  it('keeps text the user has edited', () => {
    const edited = { ...oldScene, instructions: '我自己的规则' }
    expect(upgradeSavedBuiltInSkill(edited).instructions).toBe('我自己的规则')
    const custom = { ...oldScene, id: 'custom-1', builtIn: false }
    expect(upgradeSavedBuiltInSkill(custom)).toBe(custom)
  })

  it('keeps each instruction short enough for the injected skill block', () => {
    for (const skill of createBuiltInSkills()) expect(skill.instructions.length).toBeLessThanOrEqual(SKILL_SEND_LIMIT)
  })

  it('uses only the checklist instructions in the built-in prose skill', () => {
    const skill = createBuiltInSkills().find(item => item.id === 'builtin-prose-style')!
    expect(skill.instructions).toBe(STYLE_CHECKLIST.map(item => item.instruction).join('\n'))
  })

  it('provides five new on-demand writing modules with unique original IDs', () => {
    const skills = createBuiltInSkills().filter(skill => skill.id.startsWith('builtin-module-'))
    expect(skills.map(skill => skill.id)).toEqual([
      'builtin-module-opening', 'builtin-module-transition', 'builtin-module-dialogue-polish',
      'builtin-module-plot-logic', 'builtin-module-de-ai',
    ])
    expect(new Set(skills.map(skill => skill.id)).size).toBe(skills.length)
    for (const skill of skills) expect(skill).toMatchObject({ task: 'writing', enabled: true, onDemand: true, builtIn: true })
    expect(skills.every(skill => skill.instructions.length > 20 && !skill.instructions.includes('通过 AI 检测'))).toBe(true)
  })
})
