import { describe, expect, it } from 'vitest'
import { STYLE_CHECKLIST, STYLE_CHECKLIST_SOURCES } from './styleChecklist'

describe('STYLE_CHECKLIST', () => {
  it('provides five rules per category with unique ids', () => {
    const categories = ['视角', '场景', '对白', '句法', '用词', '段落']
    expect(new Set(STYLE_CHECKLIST.map(item => item.id)).size).toBe(30)
    for (const category of categories) {
      expect(STYLE_CHECKLIST.filter(item => item.category === category)).toHaveLength(5)
    }
  })

  it('provides a counterexample and known sources for each rule', () => {
    for (const item of STYLE_CHECKLIST) {
      expect(item.example).not.toBe('')
      expect(item.sources.every(source => source in STYLE_CHECKLIST_SOURCES)).toBe(true)
    }
  })
})
