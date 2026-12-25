// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { stubBrowserDatabase } from '@/test/browserDatabase'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { useConfigStore } from '@/stores/config'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { activeAiCount } from '@/services/aiActivity'
import ReviewView from './ReviewView.vue'

const { route } = vi.hoisted(() => ({ route: { params: { novelId: '' } } }))
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push: vi.fn() }) }))

const endpoint = 'http://127.0.0.1:1/offline-batch-review'
let pinia: ReturnType<typeof createPinia>
let wrapper: ReturnType<typeof mount> | undefined

beforeEach(() => {
  localStorage.clear()
  stubBrowserDatabase()
  pinia = createPinia()
  setActivePinia(pinia)
})

afterEach(async () => {
  wrapper?.unmount()
  await useNovelStore().flushPendingSaves()
  await useReconstructionWorkspaceStore().flushPendingSaves(useNovelStore().novels.map(novel => novel.id))
  disposePinia(pinia)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('says the batch stopped when the author leaves mid-request and comes back', async () => {
  let sent: AbortSignal | undefined
  vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
    sent = init!.signal!
    sent.addEventListener('abort', () => reject(sent!.reason))
  })))
  useConfigStore().addModel({ name: '离线审校替身', baseUrl: endpoint, apiKey: '', modelName: 'synthetic-review',
    maxTokens: 4096, temperature: 0, topP: 1, contextWindow: 32000 })
  const novels = useNovelStore()
  const novel = novels.addNovel({ workingTitle: '审校离开合成作品', genre: 'urban', subGenre: 'mystery', tags: [],
    targetWordCountMin: 1, targetWordCountMax: 2, settings: novels.defaultSettings(), writingStyle: novels.defaultWritingStyle() })
  route.params.novelId = novel.id
  novels.addChapter(novel.id, { title: '短章', content: '周岚关上仓库侧门，沿石阶返回住处。' })
  await novels.saveNovelNow(novel.id)
  const open = async () => {
    wrapper = mount(ReviewView, { global: { stubs: { Teleport: true, RouterLink: true } } })
    await flushPromises()
  }
  const button = (name: string) => wrapper!.findAll('button').find(item => item.text() === name)!
  await open()
  expect(wrapper!.find('.batch-note').exists()).toBe(false)
  await button('批量审校 1 章').trigger('click')
  await button('开始审校').trigger('click')
  await vi.waitFor(() => expect(sent).toBeTruthy())
  expect(wrapper!.get('.batch-note').text()).toContain('离开审校中心会停止')
  expect(activeAiCount.value).toBe(1)

  wrapper!.unmount()
  await flushPromises()
  expect(sent!.aborted).toBe(true)
  expect(activeAiCount.value).toBe(0)
  await open()
  expect(wrapper!.get('.batch-note').text()).toMatch(/现在没有在运行。已用 1 次 · [\d,]+ Token/)
  expect(button('批量审校 1 章').attributes('disabled')).toBeUndefined()
})
