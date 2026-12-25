// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { stubBrowserDatabase } from '@/test/browserDatabase'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { useConfigStore } from '@/stores/config'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import ReviewView from './ReviewView.vue'

const { route } = vi.hoisted(() => ({ route: { params: { novelId: '' } } }))
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push: vi.fn() }) }))

const report = '## 审核结论\n总体判断：可通过\n必改数量：0\n## 必改问题\n无'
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

const reply = (content: string, usage?: object) => new Response([
  'data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] }),
  'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage }),
  'data: [DONE]',
  '',
].join('\n\n'), { headers: { 'Content-Type': 'text/event-stream' } })

it('stops at the call limit, keeps finished parts across a restart and never requests them again', async () => {
  const requests: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)).messages[1].content)
    return reply(report + '\n## 本段事实摘要\n黎安走到旧码头。', { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 })
  }))
  useConfigStore().addModel({ name: '离线审校替身', baseUrl: endpoint, apiKey: '', modelName: 'synthetic-review',
    maxTokens: 4096, temperature: 0, topP: 1, contextWindow: 32000 })
  const novels = useNovelStore(), workspace = useReconstructionWorkspaceStore()
  const novel = novels.addNovel({ workingTitle: '审校预算合成作品', genre: 'urban', subGenre: 'mystery', tags: [],
    targetWordCountMin: 1, targetWordCountMax: 2, settings: novels.defaultSettings(), writingStyle: novels.defaultWritingStyle() })
  route.params.novelId = novel.id
  // 第一章两段加一次全章复核，第二章一段，共 4 次请求。
  novels.addChapter(novel.id, { title: '长章', content: Array.from({ length: 200 }, (_, i) => `黎安数到第${i}只木箱，记下封条的颜色。`).join('\n') })
  novels.addChapter(novel.id, { title: '短章', content: '周岚关上仓库侧门，沿石阶返回住处。' })
  await novels.saveNovelNow(novel.id)
  const open = async (name: string) => {
    wrapper = mount(ReviewView, { global: { stubs: { Teleport: true, RouterLink: true } } })
    await flushPromises()
    await wrapper.findAll('button').find(button => button.text() === name)!.trigger('click')
  }
  const start = async (calls: number) => {
    await wrapper!.findAll('[role="dialog"] input')[0].setValue(String(calls))
    await wrapper!.get('[role="dialog"] .pri').trigger('click')
  }

  await open('批量审校 2 章')
  expect(wrapper!.get('[role="dialog"]').text()).toContain('预计调用 4 次')
  await start(2)
  await vi.waitFor(() => expect(wrapper!.find('.batch-error').text()).toContain('已到本轮上限（调用 2 / 2 次'), { timeout: 10000 })
  expect(requests).toHaveLength(2)
  expect(workspace.getChapterReviews(novel.id)).toHaveLength(0)

  wrapper!.unmount()
  workspace.clearNovel(novel.id)
  await novels.initStore()
  // 重启后第一章仍存着「审校中」的分段进度，必须能接着审。
  await open('批量审校 2 章')
  expect(wrapper!.get('.batch-note').text()).toContain('现在没有在运行。已用 2 次 · 2,400 Token')
  expect(wrapper!.get('.qtable').text()).toContain('审校还没做完')
  expect(wrapper!.get('[role="dialog"]').text()).toContain('预计调用 2 次')
  expect(wrapper!.get('[role="dialog"]').text()).toContain('已用 2 次 · 2,400 Token')
  // 审完了却没存上：再来一次只补存，不重新请求模型。
  vi.spyOn(workspace, 'commitChapterReview').mockRejectedValueOnce(new Error('模拟审校保存失败'))
  await start(4)
  await vi.waitFor(() => expect(wrapper!.find('.batch-error').text()).toContain('模拟审校保存失败'), { timeout: 10000 })
  expect(requests).toHaveLength(3)
  await wrapper!.findAll('button').find(button => button.text() === '批量审校 2 章')!.trigger('click')
  expect(wrapper!.get('[role="dialog"]').text()).toContain('预计调用 1 次')
  await start(4)
  await vi.waitFor(() => expect(workspace.getChapterReviews(novel.id)).toHaveLength(2), { timeout: 10000 })
  await flushPromises()
  expect(requests).toHaveLength(4)
  expect(new Set(requests).size).toBe(4)
  const details = wrapper!.get('.run-details')
  ;(details.element as HTMLDetailsElement).open = true
  await details.trigger('toggle')
  expect(details.text()).toContain('已完成 2 / 2 步')
  expect(details.text()).toContain('已调用 4 / 4 次 · 已用 4,800 /')
})
