// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import KnowledgeRestoring from './KnowledgeRestoring.vue'

const holder = vi.hoisted(() => ({ store: null as any }))
vi.mock('@/stores/cloudSync', () => ({ useCloudSyncStore: () => holder.store }))

const entries = [
  { entryId: 'a', title: '山门', category: '世界观', hash: 'h1', status: 'ready' },
  { entryId: 'b', title: '旧案', category: '', hash: 'h2', status: 'queued' },
]
beforeEach(() => {
  holder.store = reactive({
    offline: false,
    restoringLibraries: [{ key: 'knowledge:lib', id: 'lib', name: '设定集', version: 1, entries, done: 1, total: 2 }],
    openRestoringEntry: vi.fn(async (_id: string, entryId: string) => ({ id: entryId, content: '## 标题\n\n正文' })),
  })
})
const modalStub = { V3Modal: { props: ['show', 'title', 'description'], template: '<section v-if="show" class="modal"><h2>{{ title }}</h2><slot /></section>' } }

it('shows progress and opens an entry read-only', async () => {
  const wrapper = mount(KnowledgeRestoring, { global: { stubs: modalStub } })
  expect(wrapper.text()).toContain('设定集')
  expect(wrapper.text()).toContain('1 / 2')
  expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('50')
  let release!: () => void
  holder.store.openRestoringEntry.mockImplementationOnce(async (_id: string, entryId: string) => {
    await new Promise<void>(resolve => { release = resolve })
    return { id: entryId, content: '## 标题\n\n正文' }
  })
  await wrapper.findAll('.restoring-entry')[1].trigger('click')
  expect(wrapper.text()).toContain('正在下载这一节')
  release()
  await flushPromises()
  expect(holder.store.openRestoringEntry).toHaveBeenCalledWith('lib', 'b')
  expect(wrapper.get('.modal h2').text()).toBe('旧案')
  expect(wrapper.get('.restoring-content h3').text()).toBe('标题')
  wrapper.unmount()
})

it('only lets downloaded entries open while offline and explains a failure', async () => {
  holder.store.offline = true
  holder.store.openRestoringEntry.mockRejectedValueOnce(new Error('联网后可以读这一节。'))
  const wrapper = mount(KnowledgeRestoring, { global: { stubs: modalStub } })
  expect(wrapper.text()).toContain('现在没联网')
  const [ready, queued] = wrapper.findAll('.restoring-entry')
  expect(ready.attributes('disabled')).toBeUndefined()
  expect(queued.attributes('disabled')).toBeDefined()
  await ready.trigger('click')
  await flushPromises()
  expect(wrapper.get('[role="alert"]').text()).toBe('联网后可以读这一节。')
  wrapper.unmount()
})

it('renders nothing when no library is being restored', () => {
  holder.store.restoringLibraries = []
  const wrapper = mount(KnowledgeRestoring, { global: { stubs: modalStub } })
  expect(wrapper.find('.kb-restoring').exists()).toBe(false)
  wrapper.unmount()
})
