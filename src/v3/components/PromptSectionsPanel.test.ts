// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useConfigStore } from '@/stores/config'
import { defaultPromptSectionText, promptSectionText, setPromptOverrides } from '@/services/promptSections'
import PromptSectionsPanel from './PromptSectionsPanel.vue'

const message = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() }))
const dialog = vi.hoisted(() => ({ warning: vi.fn() }))
vi.mock('@/v3/feedback', async original => ({ ...await original<object>(), useMessage: () => message, useDialog: () => dialog }))

describe('主要提示词设置', () => {
  beforeEach(() => { vi.clearAllMocks(); setActivePinia(createPinia()); setPromptOverrides({}); localStorage.clear() })

  it('saves an edit that the next generation uses, survives a reload, and restores the default after confirmation', async () => {
    const config = useConfigStore()
    const wrapper = mount(PromptSectionsPanel)
    const area = wrapper.get('textarea')
    expect((area.element as HTMLTextAreaElement).value).toBe(defaultPromptSectionText('writing'))
    const save = () => wrapper.findAll('button').find(button => button.text() === '保存')!
    expect(save().attributes('disabled')).toBeDefined()
    await area.setValue('5. 多写对话。')
    await save().trigger('click')
    await flushPromises()
    expect(promptSectionText('writing')).toBe('5. 多写对话。')
    expect(config.exportConfig().promptOverrides).toEqual({ writing: '5. 多写对话。' })
    expect(wrapper.text()).toContain('已修改')

    // 重开软件：从保存的配置读回
    const saved = config.exportConfig()
    setPromptOverrides({})
    setActivePinia(createPinia())
    await useConfigStore().importConfig({ ...saved, promptOverrides: undefined }, () => true)
    expect(promptSectionText('writing')).toBe(defaultPromptSectionText('writing'))
    setActivePinia(createPinia())
    const reloaded = useConfigStore()
    await reloaded.importConfig(saved, () => true)
    expect(promptSectionText('writing')).toBe('5. 多写对话。')

    await config.setPromptOverride('writing', '5. 多写对话。')
    await wrapper.findAll('button').find(button => button.text() === '恢复默认')!.trigger('click')
    expect(dialog.warning).toHaveBeenCalledWith(expect.objectContaining({ title: '恢复默认' }))
    await dialog.warning.mock.calls[0][0].onPositiveClick()
    await flushPromises()
    expect(config.promptOverrides).toEqual({})
    expect(promptSectionText('writing')).toBe(defaultPromptSectionText('writing'))
  })

  it('warns before switching away from an unsaved edit and refuses an oversized one', async () => {
    const config = useConfigStore()
    const wrapper = mount(PromptSectionsPanel)
    await wrapper.get('textarea').setValue('改了没保存')
    await wrapper.findAll('[role="tab"]').find(tab => tab.text().includes('审校标准'))!.trigger('click')
    expect(dialog.warning).toHaveBeenCalledWith(expect.objectContaining({ title: '放弃没保存的修改？' }))
    expect(wrapper.get('[aria-selected="true"]').text()).toContain('正文写作要求')
    dialog.warning.mock.calls[0][0].onPositiveClick()
    await flushPromises()
    expect(wrapper.get('[aria-selected="true"]').text()).toContain('审校标准')
    expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe(defaultPromptSectionText('review'))
    await expect(config.setPromptOverride('review', 'x'.repeat(8001))).rejects.toThrow('最多 8000 字')
    expect(config.promptOverrides).toEqual({})
  })
})
