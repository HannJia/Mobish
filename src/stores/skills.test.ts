// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useConfigStore } from './config'
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); setActivePinia(createPinia()) })
describe('editable built-in writing skills', () => {
  it('persists built-in edits and injects the updated rules after reload without changing identity', async () => {
    const store = useConfigStore()
    const skill = store.skills[0]
    store.updateSkill(skill.id, { name: '修改后的规则', instructions: '每段包含明确行动与结果', task: 'review' })
    await store.saveConfig()
    expect(store.getSkillPrompt('review')).toContain('每段包含明确行动与结果')
    setActivePinia(createPinia())
    const reopened = useConfigStore()
    await reopened.loadConfig()
    expect(reopened.skills.find(item => item.id === skill.id)).toMatchObject({ name: '修改后的规则', builtIn: true, task: 'review' })
    expect(reopened.skills.filter(item => item.id === skill.id)).toHaveLength(1)
  })

  it('loads newly added built-ins for an older saved configuration without replacing edits', async () => {
    const store = useConfigStore()
    const saved = store.skills.filter(item => item.id === 'builtin-scene-detail').map(item => ({ ...item, enabled: false, description: '作者改过的说明' }))
    localStorage.setItem('mojian-v3-config', JSON.stringify({ models: [], assignments: {}, skills: saved }))
    setActivePinia(createPinia())
    const reopened = useConfigStore()
    await reopened.loadConfig()
    expect(reopened.skills.find(item => item.id === 'builtin-scene-detail')).toMatchObject({ enabled: false, description: '作者改过的说明' })
    for (const id of ['builtin-module-opening', 'builtin-module-transition', 'builtin-module-dialogue-polish', 'builtin-module-plot-logic', 'builtin-module-de-ai']) {
      expect(reopened.skills.some(item => item.id === id)).toBe(true)
    }
  })
})

describe('per-book and on-demand writing skills', () => {
  it('lets one book turn a skill on or off without changing other books', async () => {
    const store = useConfigStore()
    const hook = store.skills.find(item => item.id === 'builtin-chapter-hook')!
    const causality = store.skills.find(item => item.id === 'builtin-scene-causality')!
    expect(hook.enabled).toBe(false)
    store.setBookSkill('book-a', hook.id, true)
    store.setBookSkill('book-a', causality.id, false)
    expect(store.getSkillPrompt('writing', 'book-a')).toContain('【章末钩子】')
    expect(store.getSkillPrompt('writing', 'book-a')).not.toContain('【场景因果链】')
    expect(store.getSkillPrompt('writing', 'book-b')).not.toContain('【章末钩子】')
    expect(store.getSkillPrompt('writing', 'book-b')).toContain('【场景因果链】')
    expect(store.getSkillPrompt('writing')).toContain('【场景因果链】')

    // 和全局开关一致时不单独记，全局开关以后变化时这本书跟着变。
    store.setBookSkill('book-a', causality.id, true)
    expect(store.bookSkills['book-a']).toEqual({ [hook.id]: true })
    await store.saveConfig()
    setActivePinia(createPinia())
    const reopened = useConfigStore()
    await reopened.loadConfig()
    expect(reopened.bookSkills).toEqual({ 'book-a': { [hook.id]: true } })
    expect(reopened.getSkillPrompt('writing', 'book-a')).toContain('【章末钩子】')
  })

  it('sends on-demand skills only when picked, ahead of resident skills', () => {
    const store = useConfigStore()
    const detail = store.skills.find(item => item.id === 'builtin-scene-detail')!
    expect(detail).toMatchObject({ onDemand: true, enabled: true })
    expect(store.getSkillPrompt('writing')).not.toContain('【场景描写】')
    const picked = store.getSkillPrompt('writing', undefined, [detail.id])
    expect(picked.startsWith('【场景描写】')).toBe(true)
    store.setBookSkill('book-a', detail.id, false)
    expect(store.getSkillPrompt('writing', 'book-a', [detail.id])).not.toContain('【场景描写】')
  })

  it('keeps an author switching a built-in on-demand skill to resident after reload', async () => {
    const store = useConfigStore()
    store.updateSkill('builtin-scene-detail', { onDemand: false })
    await store.saveConfig()
    setActivePinia(createPinia())
    const reopened = useConfigStore()
    await reopened.loadConfig()
    expect(reopened.skills.find(item => item.id === 'builtin-scene-detail')?.onDemand).toBe(false)
    expect(reopened.getSkillPrompt('writing')).toContain('【场景描写】')
  })

  it('drops per-book switches of a deleted skill', () => {
    const store = useConfigStore()
    const custom = store.addSkill({ name: '自定义', description: '', task: 'writing', instructions: '规则', enabled: false })
    store.setBookSkill('book-a', custom.id, true)
    store.deleteSkill(custom.id)
    expect(store.bookSkills['book-a']?.[custom.id]).toBeUndefined()
  })
})
