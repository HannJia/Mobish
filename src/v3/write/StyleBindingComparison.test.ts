// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { measureStyle } from '@/services/styleArchive'
import { useStyleArchiveStore } from '@/stores/styleArchive'
import type { StyleBinding } from '@/types/styleProfile'
import StyleBindingComparison from './StyleBindingComparison.vue'

const short = '他推门。灯亮着。没人说话。\n雨停了。'
const binding: StyleBinding = { profileId: 'p1', name: '冷静白描', source: 'reference', writingRules: '短句', boundAt: '2026-12-01T00:00:00.000Z', profileUpdatedAt: '2026-12-01T00:00:00.000Z' }

describe('对照绑定文风', () => {
  beforeEach(() => { localStorage.clear(); setActivePinia(createPinia()) })

  it('compares the chapter with the stats snapshot taken at binding', () => {
    const wrapper = mount(StyleBindingComparison, { props: { binding: { ...binding, stats: measureStyle([{ label: '档案', text: short }]) },
      content: '他一把推开那扇早已腐朽不堪的木门，大声喊着每一个人的名字，却始终没有任何人回答他。' } })
    const rows = wrapper.findAll('tbody tr').map(row => row.findAll('th, td').map(cell => cell.text()))
    expect(rows.map(row => row[0])).toEqual(['平均句长', '短句占比', '长句占比', '平均段长', '每百字叹号', '每百字引号'])
    expect(rows[0][3]).toMatch(/^偏长 \d+%$/)
    expect(wrapper.text()).toContain('只在本机计算，不花钱')
  })

  it('falls back to the library profile for an older binding, and explains when neither has stats', () => {
    const none = mount(StyleBindingComparison, { props: { binding, content: short } })
    expect(none.text()).toContain('绑定时还没有记下统计数据')
    useStyleArchiveStore().save({ id: 'p1', name: '冷静白描', description: '', source: 'reference', sourceLabel: '', stats: measureStyle([{ label: '档案', text: short }]),
      sections: { overview: '', syntax: '', diction: '', rhetoric: '', rhythm: '', distance: '', tone: '' }, writingRules: '短句', anchors: [],
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' })
    const library = mount(StyleBindingComparison, { props: { binding, content: short } })
    expect(library.findAll('tbody tr').every(row => row.text().includes('接近'))).toBe(true)
  })
})
