// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import StyleLearningPanel from './StyleLearningPanel.vue'
import { useStyleLearningStore } from '@/stores/styleLearning'
import { useConfigStore } from '@/stores/config'
import { emptyStyleLearning } from '@/types/styleLearning'

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
})

function seed() {
  const store = useStyleLearningStore()
  store.state = {
    ...emptyStyleLearning(), totalEditCount: 3, effectiveChars: 12000,
    samples: [
      { id: 's1', novelId: 'b', kind: 'authored', scene: '对白', text: '“先坐。”她把第二把椅子拉了出来。', sourceId: 'x', createdAt: '2026-11-30T00:00:00Z' },
      { id: 's2', novelId: 'b', kind: 'acceptedEdit', text: '他指了指门：“出去。”', aiText: '他愤怒地说：“出去！”', sourceId: 'y', createdAt: '2026-11-30T00:00:01Z' },
    ],
    profile: [{ id: 'p1', instruction: '态度听得出时用动作承接对白。', evidenceIds: ['s2'], status: 'pending', editedByAuthor: false, updatedAt: '' }],
    replacements: [
      { id: 'r1', from: '愤怒地说', to: '低声说', evidenceIds: ['s2'], count: 3, sentences: ['a', 'b'], status: 'pending', updatedAt: '' },
      { id: 'r2', from: '缓缓地', to: '慢慢', evidenceIds: [], count: 1, sentences: ['a'], status: 'collecting', updatedAt: '' },
    ],
  }
  return store
}

describe('StyleLearningPanel', () => {
  it('显示学习统计，待确认的档案与替换可确认、修改、停用，积累中的替换不显示', async () => {
    const store = seed()
    const wrapper = mount(StyleLearningPanel)
    expect(wrapper.get('.sl-stats').text()).toContain('已学习 2 段样本、3 次修改')
    expect(wrapper.text()).not.toContain('缓缓地')
    const confirm = vi.spyOn(store, 'confirmProfileEntry')
    await wrapper.findAll('.sl-list')[0].findAll('button').find(button => button.text() === '确认')!.trigger('click')
    expect(confirm).toHaveBeenCalledWith('p1')
    await wrapper.findAll('.sl-list')[0].findAll('button').find(button => button.text() === '修改')!.trigger('click')
    await wrapper.get('input[aria-label="修改档案条目"]').setValue('对白后接一个指向动作。')
    const editEntry = vi.spyOn(store, 'editProfileEntry')
    await wrapper.findAll('button').find(button => button.text() === '保存并确认')!.trigger('click')
    expect(editEntry).toHaveBeenCalledWith('p1', '对白后接一个指向动作。')
    const disable = vi.spyOn(store, 'disableReplacement')
    await wrapper.findAll('.sl-list')[1].findAll('button').find(button => button.text() === '停用')!.trigger('click')
    expect(disable).toHaveBeenCalledWith('r1')
    wrapper.unmount()
  })

  it('提炼前显示发送量与价格未知，确认后才发一次请求', async () => {
    const store = seed()
    useConfigStore().addModel({ name: '审查', baseUrl: 'http://127.0.0.1:1', apiKey: 'k', modelName: 'm', maxTokens: 2000, temperature: 0, topP: 1 })
    const extract = vi.spyOn(store, 'extractStyleProfile').mockResolvedValue(true)
    const wrapper = mount(StyleLearningPanel)
    expect(extract).not.toHaveBeenCalled()
    await wrapper.findAll('button').find(button => button.text() === '提炼文风档案…')!.trigger('click')
    expect(wrapper.get('.sl-confirm').text()).toContain('价格未知')
    await wrapper.findAll('button').find(button => button.text() === '提炼一次')!.trigger('click')
    await flushPromises()
    expect(extract).toHaveBeenCalledOnce()
    expect(wrapper.find('.sl-confirm').exists()).toBe(false)
    wrapper.unmount()
  })
})
