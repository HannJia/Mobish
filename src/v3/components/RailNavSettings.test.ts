// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { shallowMount } from '@vue/test-utils'
import RailNavSettings from './RailNavSettings.vue'
import { resetRailPrefs } from '../railPrefs'

describe('RailNavSettings', () => {
  let wrapper: ReturnType<typeof shallowMount>
  beforeEach(() => {
    localStorage.clear()
    resetRailPrefs()
    wrapper = shallowMount(RailNavSettings, { global: { stubs: {
      V3Switch: { props: ['value', 'disabled'], emits: ['update:value'], template: '<button role="switch" :disabled="disabled" @click="$emit(\'update:value\', !value)" />' },
    } } })
  })
  afterEach(() => wrapper.unmount())

  it('lists navigation entries and locks shelf', () => {
    expect(wrapper.findAll('.rail-nav-row')).toHaveLength(9)
    const shelf = wrapper.findAll('.rail-nav-row')[0]
    expect(shelf.find('.m-tag.line').exists()).toBe(true)
    expect(shelf.get('[role="switch"]').attributes('disabled')).toBeDefined()
  })

  it('updates immediately and can restore defaults', async () => {
    const write = wrapper.findAll('.rail-nav-row')[1]
    await write.get('[role="switch"]').trigger('click')
    expect(write.find('.m-tag.dai').exists()).toBe(true)
    await wrapper.get('button').trigger('click')
    expect(wrapper.findAll('.rail-nav-row')[1].find('.m-tag.qing').exists()).toBe(true)
  })
})
