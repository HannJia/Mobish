// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { EditorDraft } from '@/types/editorRecovery'
import WriteRecoveryNotice from './WriteRecoveryNotice.vue'

const dialog = vi.hoisted(() => ({ warning: vi.fn() }))
vi.mock('@/v3/feedback', () => ({ useDialog: () => dialog }))

function draft(id: string, content: string, updatedAt: string): EditorDraft {
  return { id, novelId: 'n', kind: 'chapter-form', scope: 'n:c', targetId: 'c', openedBaseline: '{}', status: 'active',
    payload: { chapterId: 'c', title: '渡口', content }, revision: 1, lastOperationId: 'op', createdAt: updatedAt, updatedAt }
}

describe('WriteRecoveryNotice', () => {
  afterEach(() => { vi.clearAllMocks(); document.body.innerHTML = '' })

  it('没有草稿时不渲染', () => {
    const wrapper = mount(WriteRecoveryNotice, { props: { drafts: [], current: '正文' } })
    expect(wrapper.find('.recovery-notice').exists()).toBe(false)
  })

  it('默认只显示小标签，点开后按时间倒序列出草稿与字数差', async () => {
    const wrapper = mount(WriteRecoveryNotice, { attachTo: document.body, props: { current: '一二三', drafts: [
      draft('old', '一二', '2026-11-30T08:00:00.000Z'), draft('new', '一二三四五', '2026-12-01T08:00:00.000Z')] } })
    expect(wrapper.find('.recovery-chip').text()).toContain('2')
    expect(wrapper.find('.recovery-pop').exists()).toBe(false)
    await wrapper.find('.recovery-chip').trigger('click')
    const items = wrapper.findAll('.recovery-item')
    expect(items.map(item => item.find('.recovery-excerpt').text())).toEqual(['一二三四五', '一二'])
    expect(items[0].text()).toContain('比当前多 2 字')
    expect(items[1].text()).toContain('比当前少 1 字')
    expect(items[0].find('mark').text()).toBe('四五')
    expect(items[1].find('mark').exists()).toBe(false)
    wrapper.unmount()
  })

  it('载入发出 restore 并收起；丢弃先确认再发出 discard', async () => {
    const target = draft('d', '没保存的正文', '2026-12-01T08:00:00.000Z')
    const wrapper = mount(WriteRecoveryNotice, { attachTo: document.body, props: { current: '', drafts: [target] } })
    await wrapper.find('.recovery-chip').trigger('click')
    await wrapper.find('.recovery-actions .danger').trigger('click')
    expect(wrapper.emitted('discard')).toBeUndefined()
    dialog.warning.mock.calls[0][0].onPositiveClick()
    expect(wrapper.emitted('discard')).toEqual([[target]])
    await wrapper.find('.recovery-actions .pri').trigger('click')
    expect(wrapper.emitted('restore')).toEqual([[target]])
    expect(wrapper.find('.recovery-pop').exists()).toBe(false)
    wrapper.unmount()
  })

  it('Esc 收起浮窗', async () => {
    const wrapper = mount(WriteRecoveryNotice, { attachTo: document.body, props: { current: '', drafts: [draft('d', '正文', '2026-12-01T08:00:00.000Z')] } })
    await wrapper.find('.recovery-chip').trigger('click')
    await wrapper.find('.recovery-pop').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('.recovery-pop').exists()).toBe(false)
    wrapper.unmount()
  })
})
