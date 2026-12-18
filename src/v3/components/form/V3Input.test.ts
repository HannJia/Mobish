// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import V3Input from './V3Input.vue'

function composingInput(target: HTMLInputElement | HTMLTextAreaElement, value: string) {
  target.value = value
  target.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
}

describe('V3Input 组合输入', () => {
  it('Chromium 在 compositionend 之后没有 input 时也只提交一次上屏汉字', async () => {
    const wrapper = mount(V3Input, { props: { value: '' } })
    const input = wrapper.get('input')
    await input.trigger('compositionstart')
    composingInput(input.element, 'yu')
    composingInput(input.element, '雨')
    expect(wrapper.emitted('update:value')).toBeUndefined()

    await input.trigger('compositionend')
    expect(wrapper.emitted('update:value')).toEqual([['雨']])
  })

  it('提交 textarea 的上屏文字，忽略紧接的同值 input 和 blur', async () => {
    const wrapper = mount(V3Input, { props: { value: '', type: 'textarea' } })
    const textarea = wrapper.get('textarea')
    await textarea.trigger('compositionstart')
    composingInput(textarea.element, '雨')
    await textarea.trigger('compositionend')
    await textarea.trigger('input')
    await textarea.trigger('blur')
    expect(wrapper.emitted('update:value')).toEqual([['雨']])
    await textarea.setValue('雨停了')
    expect(wrapper.emitted('update:value')).toEqual([['雨'], ['雨停了']])
  })

  it('取消组词时只同步恢复后的原值，后续输入仍可更新', async () => {
    const wrapper = mount(V3Input, { props: { value: '原文' } })
    const input = wrapper.get('input')
    await input.trigger('compositionstart')
    composingInput(input.element, '原文yu')
    expect(wrapper.emitted('update:value')).toBeUndefined()
    composingInput(input.element, '原文')
    await input.trigger('compositionend')
    expect(wrapper.emitted('update:value')).toEqual([['原文']])
    await input.setValue('原文。')
    expect(wrapper.emitted('update:value')).toEqual([['原文'], ['原文。']])
  })
})
