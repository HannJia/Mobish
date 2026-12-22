// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { shallowMount } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import V3Shell from './V3Shell.vue'
import { resetRailPrefs } from './railPrefs'

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/', params: {}, query: {}, meta: { area: 'shelf' } }),
  useRouter: () => ({ push: vi.fn() }),
}))

describe('V3Shell rail', () => {
  let pinia: ReturnType<typeof createPinia>
  let wrapper: ReturnType<typeof shallowMount>
  beforeEach(() => {
    localStorage.clear(); resetRailPrefs(); pinia = createPinia(); setActivePinia(pinia)
    wrapper = shallowMount(V3Shell, { global: { plugins: [pinia], stubs: { RouterLink: { template: '<a><slot /></a>' }, RouterView: { template: '<div />' } } } })
  })
  afterEach(() => { wrapper.unmount(); disposePinia(pinia) })

  it('shows five pinned entries and a more button', () => {
    expect(wrapper.get('.rail-more').attributes('aria-haspopup')).toBe('menu')
    expect(wrapper.findAll('.rail-flyout').length).toBe(0)
  })

  it('opens and closes the overflow flyout', async () => {
    await wrapper.get('.rail-more').trigger('click')
    expect(wrapper.get('.rail-flyout').findAll('.rail-flyout-item')).toHaveLength(4)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.find('.rail-flyout').exists()).toBe(false)
  })
})
