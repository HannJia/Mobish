// @vitest-environment happy-dom
vi.mock('@/services/browserDatabaseStorage', async () => (await import('@/test/browserDatabase')).memoryBrowserDatabase())
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useNovelStore } from '@/stores/novel'
import { useConfigStore } from '@/stores/config'
import * as quickOutline from '@/services/quickOutline'
import QuickOutlinePreview from '@/v3/create/QuickOutlinePreview.vue'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { readStoryAggregate } from '@/services/storyAggregate'
import CreateView from './CreateView.vue'
import CreateFlowView from './CreateFlowView.vue'

const { messages } = vi.hoisted(() => ({
  messages: { success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() },
}))
vi.mock('@/v3/feedback', async original => ({ ...await original<object>(), useMessage: () => messages,
  useDialog: () => ({ warning: vi.fn() }) }))

let pinia: ReturnType<typeof createPinia>
let wrapper: ReturnType<typeof mount> | undefined
beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  pinia = createPinia()
  setActivePinia(pinia)
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn()
})
afterEach(async () => {
  wrapper?.unmount()
  await flushPromises()
  await useNovelStore().flushPendingSaves()
  await useReconstructionWorkspaceStore().flushPendingSaves(useNovelStore().novels.map(novel => novel.id))
  disposePinia(pinia)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
async function click(text: string) {
  const button = wrapper!.findAll('button').find(item => item.text().trim() === text)
  expect(button, '按钮不存在 ' + text).toBeDefined()
  expect(button!.attributes('disabled')).toBeUndefined()
  await button!.trigger('click')
  await flushPromises()
}

it('直接进入导入页，重选、取消和读取失败都不会把文件来源与内容弄混', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/create', component: CreateView }] })
  await router.push('/create')
  wrapper = mount(defineComponent({ template: '<router-view />' }), { global: {
    plugins: [pinia, router], stubs: { Teleport: true, InspirationChat: true },
  } })
  await wrapper.get('input[name="creation-writing-mode"][value="ai"]').setValue(true)
  await click('直接导入或粘贴')
  expect(wrapper.get('.creation-combination').text()).toContain('AI 模式')
  const input = wrapper.get('input[type="file"]')
  expect(input.attributes('hidden')).toBeDefined()
  const load = async (...files: File[]) => {
    Object.defineProperty(input.element, 'files', { configurable: true, value: files })
    await input.trigger('change')
    await flushPromises()
  }
  await load(new File(['书名：夜渡'], '夜渡.txt'))
  expect(wrapper.get('.file-choice').text()).toContain('已导入 夜渡.txt')
  await load()
  await load(new File(['新大纲'], '夜渡.pdf'))
  expect(wrapper.get('.file-choice').text()).toContain('已导入 夜渡.txt')
  expect(wrapper.get('.outline-import [role="alert"]').text()).toContain('当前输入已保留')
  expect(wrapper.get('textarea').element.value).toBe('书名：夜渡')
  await load(new File(['书名：修订版'], '夜渡.txt'))
  expect(wrapper.get('textarea').element.value).toBe('书名：修订版')
  expect(wrapper.find('.outline-import [role="alert"]').exists()).toBe(false)
  const late = new File(['旧稿'], '旧稿.txt')
  let release!: (buffer: ArrayBuffer) => void
  vi.spyOn(late, 'arrayBuffer').mockImplementation(() => new Promise(resolve => { release = resolve }))
  await load(late)
  await wrapper.get('textarea').setValue('书名：手改版')
  release(new TextEncoder().encode('书名：旧稿').buffer)
  await flushPromises()
  expect(wrapper.get('.file-choice').text()).toContain('已导入 夜渡.txt')
  expect(wrapper.get('textarea').element.value).toBe('书名：手改版')
  await click('将当前文字另存为粘贴来源')
  expect(wrapper.get('.file-choice').text()).not.toContain('夜渡.txt')
  expect(useNovelStore().novels).toHaveLength(0)
})

it('区分整理和补全，切换标签后仍能停止，迟到结果不会覆盖新操作或作者输入', async () => {
  useConfigStore().addModel({ name: '测试', modelName: 'synthetic', baseUrl: 'https://example.test', apiKey: '',
    maxTokens: 4096, temperature: 0.7, topP: 0.9 })
  const preview = quickOutline.previewQuickOutline('书名：夜渡\n类型：悬疑\n主线冲突：谁在掌舵？\n第一章 渡口：上船')
  let finish!: (result: { audience: string }) => void
  let finishSort!: (result: { audience: string; coreTheme: string }) => void
  const fill = vi.spyOn(quickOutline, 'fillOutlineGaps')
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockImplementationOnce(() => new Promise(resolve => { finishSort = resolve }))
  wrapper = mount(QuickOutlinePreview, { props: { preview, saving: false } })
  expect(wrapper.get('.assist').text()).toContain('大纲模型「synthetic」（备注为「测试」）')
  expect(wrapper.get('.quick > .m-form-grid').text()).toContain('主题（选填）')
  expect(wrapper.find('details [aria-label="主题"]').exists()).toBe(false)
  await wrapper.get('[aria-label="主题"]').setValue('迟到的证词')
  await click('AI 补全缺项')
  expect(wrapper.get('.m-modal-f [role="status"]').text()).toBe('正在补全…')
  expect(fill.mock.calls[0][1].modelName).toBe('synthetic')
  expect(wrapper.text()).not.toContain('停止整理')
  expect(wrapper.get('.m-modal-f .zhu').attributes('disabled')).toBeDefined()
  await click('原文')
  expect(wrapper.get('.m-modal-f').text()).toContain('停止补全')
  expect(wrapper.get('.m-modal-b').text()).not.toContain('停止补全')
  await click('停止补全')
  expect(fill.mock.calls[0][2].aborted).toBe(true)
  expect(wrapper.get('.m-modal-f').text()).toContain('已停止补全')
  await click('作品契约')
  await click('AI 按原纲整理')
  finish({ audience: '迟到的回复' })
  await flushPromises()
  await click('骨架与章节')
  expect(wrapper.get('.m-modal-f [role="status"]').text()).toBe('正在整理…')
  expect(wrapper.get('.m-modal-f').text()).toContain('停止整理')
  expect(preview.fields.audience).toBe('')
  finishSort({ coreTheme: '模型建议', audience: '悬疑读者' })
  await flushPromises()
  expect(fill.mock.calls.map(call => call[3])).toEqual([true, false])
  expect(preview.fields).toMatchObject({ coreTheme: '迟到的证词', audience: '悬疑读者' })
  expect(wrapper.get('.m-modal-f .zhu').attributes('disabled')).toBeUndefined()
  expect(wrapper.get('.m-modal-f').text()).not.toContain('停止')
})

it('模型备注与模型 ID 一致时只显示一次', () => {
  useConfigStore().addModel({ name: 'outline-demo', modelName: 'outline-demo', baseUrl: 'https://example.test', apiKey: '',
    maxTokens: 4096, temperature: 0.7, topP: 0.9 })
  const preview = quickOutline.previewQuickOutline('书名：夜渡')
  wrapper = mount(QuickOutlinePreview, { props: { preview, saving: false } })
  expect(wrapper.get('.assist').text().match(/outline-demo/g)).toHaveLength(1)
  expect(wrapper.get('.assist').text()).not.toContain('备注')
})

it('previews the pasted outline locally and opens the first chapter only on confirmation', async () => {
  const fetch = vi.fn(() => { throw new Error('本地预览不应发出请求') })
  vi.stubGlobal('fetch', fetch)
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/create', component: CreateView },
    { path: '/write/:novelId/:chapterId', component: { template: '<p>写作台入口</p>' } },
  ] })
  await router.push('/create')
  wrapper = mount(defineComponent({ template: '<router-view />' }), { attachTo: document.body, global: {
    plugins: [pinia, router], stubs: { Teleport: true, InspirationChat: true },
  } })
  await flushPromises()
  await wrapper.get('input[name="creation-setup-method"][value="outline"]').setValue()
  await click('读取或粘贴大纲 →')
  const source = '书名：夜船\n类型：悬疑\n主线冲突：谁在掌舵？\n第一章 雨夜：上船'
  await wrapper.get('[aria-label="导入大纲文字"]').setValue(source)
  await click('按原纲快速创书')
  expect(useNovelStore().novels).toHaveLength(0)
  await wrapper.get('.quick [aria-label="书名"]').setValue('夜航')
  await click('骨架与章节')
  await wrapper.get('.chapter input').setValue('起航')
  await wrapper.get('.m-modal-f button').trigger('click')
  await click('按原纲快速创书')
  expect(useNovelStore().novels).toHaveLength(0)
  await click('确认并开始写作')
  await vi.waitFor(() => expect(router.currentRoute.value.path).toContain('/write/'), { timeout: 10000 })
  const { novel, workspace } = await readStoryAggregate(String(router.currentRoute.value.params.novelId))
  expect(novel?.title).toBe('夜航')
  expect(novel?.outline).toBe(source)
  expect(novel?.chapters).toMatchObject([{ title: '起航', content: '', id: router.currentRoute.value.params.chapterId }])
  expect(workspace.creationDraft?.skeletons).toHaveLength(1)
  expect(fetch).not.toHaveBeenCalled()
}, 20000)

it('creates a blank project, confirms contract and manual direction, saves a plan and opens one durable blank chapter', async () => {
  const fetch = vi.fn(() => { throw new Error('手工创建流程不应请求网络') })
  vi.stubGlobal('fetch', fetch)
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/', component: { template: '<p>书架入口</p>' } },
    { path: '/create', component: CreateView },
    { path: '/generate/:novelId', component: CreateFlowView },
    { path: '/write/:novelId/:chapterId', component: { template: '<p data-test="writing-destination">写作台入口</p>' } },
  ] })
  await router.push('/create')
  wrapper = mount(defineComponent({ template: '<router-view />' }), { attachTo: document.body, global: {
    plugins: [pinia, router], stubs: { Teleport: true, InspirationChat: true },
  } })
  await flushPromises()
  await wrapper.get('input[name="creation-setup-method"][value="blank"]').setValue()
  await click('准备空白作品 →')
  await wrapper.get('input[aria-label="新作品名称"]').setValue('合成创建·旧码头')
  await click('保存输入并创建，进入作品契约')
  await vi.waitFor(() => expect(wrapper!.find('.story-contract').exists()).toBe(true), { timeout: 10000 })
  const novels = useNovelStore()
  const novelId = String(router.currentRoute.value.params.novelId)
  expect(novels.novels).toHaveLength(1)
  expect(novels.getNovel(novelId)?.writingMode).toBe('manual')
  await wrapper.get('[aria-label="编辑类型与读者"]').trigger('click')
  await wrapper.get('textarea[aria-label="作品类型"]').setValue('悬疑')
  await wrapper.get('[aria-label="编辑主线冲突"]').trigger('click')
  await wrapper.get('textarea[aria-label="主线冲突"]').setValue('黎安追查码头失踪木箱的来源。')
  await wrapper.get('[aria-controls="contract-origin-drawer"]').trigger('click')
  await wrapper.get('[aria-label="故事起始日"]').setValue('7.25')
  await click('保存起点')
  await vi.waitFor(() => expect(novels.getNovel(novelId)?.storyClock?.origin?.day).toBe(7.25))
  await wrapper.get('[aria-label="编辑结局方向"]').trigger('click')
  await wrapper.get('textarea[aria-label="结局方向"]').setValue('黎安公开交接记录，找回木箱。')
  for (const button of wrapper.findAll('.card-heading .confirm-toggle')) {
    await button.trigger('click')
    await flushPromises()
    const acceptBlank = wrapper.find('.blank-confirm .blank-accept')
    if (acceptBlank.exists()) {
      await acceptBlank.trigger('click')
      await flushPromises()
    }
  }
  expect(wrapper.get('.confirmation-count').text()).toContain('9 / 9')
  await click('确认契约并继续')
  await vi.waitFor(() => expect(wrapper!.find('.manual-outline').exists()).toBe(true), { timeout: 10000 })
  await wrapper.get('textarea[aria-label="手写或粘贴大纲"]').setValue([
    '## 推荐书名', '合成创建·旧码头', '## 小说简介', '黎安在码头清点木箱，发现交接册中的编号被涂改，决定追查原始记录。',
    '## 第一卷：追查', '预估章节数：1章', '预估字数：0.3万字', '黎安沿交接记录寻找原始收据。',
    '## 结局方向', '黎安公开交接记录，找回木箱。',
  ].join('\n'))
  await click('保存大纲并核对骨架')
  await vi.waitFor(() => expect(wrapper!.find('.skeleton-picker').exists()).toBe(true), { timeout: 10000 })
  await wrapper.get('.skeleton-edit textarea[aria-label="读者承诺"]').setValue('解开旧码头交接记录的谜团。')
  await click('保存作者版本')
  await click('确认此方案为正式方向')
  await click('确认并规划分卷')
  await vi.waitFor(() => expect(wrapper!.find('.creation-planning').exists()).toBe(true), { timeout: 10000 })
  expect(novels.getNovel(novelId)?.volumes).toHaveLength(1)
  expect(novels.getNovel(novelId)?.chapters).toHaveLength(0)
  await click('手写一条')
  await wrapper.get('input[aria-label="章纲标题"]').setValue('清点木箱')
  await wrapper.get('textarea[aria-label="这几章的目标"]').setValue('发现编号被涂改并保留原始收据。')
  await click('保存')
  await vi.waitFor(() => expect(novels.getNovel(novelId)?.chapterPlans).toHaveLength(1), { timeout: 10000 })
  await click('确认分卷与章纲')
  await vi.waitFor(() => expect(wrapper!.find('.ready-card').exists()).toBe(true), { timeout: 10000 })
  await click('开始写第一章')
  await vi.waitFor(() => expect(wrapper!.find('[data-test="writing-destination"]').exists()).toBe(true), { timeout: 10000 })
  const chapterId = String(router.currentRoute.value.params.chapterId)
  const stored = await readStoryAggregate(novelId)
  expect(stored.novel!.chapters).toHaveLength(1)
  expect(stored.novel!.chapters[0]).toMatchObject({ id: chapterId, title: '清点木箱', content: '' })
  expect(stored.novel!.chapterPlanConfirmed).toBe(true)
  expect(stored.novel!.storyClock?.origin?.day).toBe(7.25)
  expect(stored.workspace.creationDraft?.approval).toMatchObject({ contract: 'approved', skeleton: 'approved', 'chapter-outline': 'approved' })
  expect(stored.workspace.canonMutations).toHaveLength(0)
  const workspace = useReconstructionWorkspaceStore()
  workspace.clearNovel(novelId)
  await novels.initStore()
  await router.push('/generate/' + novelId)
  await vi.waitFor(() => expect(wrapper!.find('.ready-card').exists()).toBe(true), { timeout: 10000 })
  await click('打开写作台')
  await vi.waitFor(() => expect(router.currentRoute.value.params.chapterId).toBe(chapterId))
  expect(novels.getNovel(novelId)?.chapters).toHaveLength(1)
  expect(fetch).not.toHaveBeenCalled()
  expect(messages.error).not.toHaveBeenCalled()
}, 60_000) // 完整走一遍创建流程（真实存储），单独运行约 5 秒，并行时需要更多时间
