// @vitest-environment happy-dom
vi.mock('@/services/browserDatabaseStorage', async () => (await import('@/test/browserDatabase')).memoryBrowserDatabase())
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useConfigStore } from '@/stores/config'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { readStoryAggregate } from '@/services/storyAggregate'
import CreateView from './CreateView.vue'
import CreateFlowView from './CreateFlowView.vue'
import WriteView from '../write/WriteView.vue'
import { endings, skeletons, volume, outline, planResponse } from '@/test/fixtures/creationPipeline'

const { messages } = vi.hoisted(() => ({
  messages: { success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() },
}))
vi.mock('@/v3/feedback', async original => ({ ...await original<object>(), useMessage: () => messages,
  useDialog: () => ({ warning: vi.fn() }) }))

const endpoint = 'http://127.0.0.1:1/offline-create-pipeline'

let pinia: ReturnType<typeof createPinia>
let wrapper: ReturnType<typeof mount> | undefined
beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  pinia = createPinia()
  setActivePinia(pinia)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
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
  await vi.waitFor(() => expect(button!.attributes('disabled')).toBeUndefined())
  await button!.trigger('click')
  await flushPromises()
}

it('generates and mixes directions, confirms AI outline and plans, then opens one durable empty chapter through ordinary controls', async () => {
  const requests: Array<{ stream?: boolean; messages: Array<{ content: string }> }> = []
  const outputs = [JSON.stringify({ skeletons }), outline, outline, volume, planResponse]
  let releaseOutline!: () => void
  const outlineGate = new Promise<void>(resolve => { releaseOutline = resolve })
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    expect(url).toBe(endpoint + '/v1/chat/completions')
    const payload = JSON.parse(String(init?.body))
    const content = outputs[requests.length]
    expect(content, '出现了未授权的额外请求').toBeDefined()
    requests.push(payload)
    if (requests.length === 2) await outlineGate
    const usage = { prompt_tokens: 200, completion_tokens: 150, total_tokens: 350 }
    if (payload.stream) {
      const middle = Math.floor(content.length / 2)
      const events = [
        ...[content.slice(0, middle), content.slice(middle)].map(chunk =>
          'data: ' + JSON.stringify({ choices: [{ delta: { content: chunk }, finish_reason: null }] })),
        'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage }),
        'data: [DONE]', '',
      ]
      const headers = { 'Content-Type': 'text/event-stream' }
      if (requests.length !== 2) return new Response(events.join('\n\n'), { headers })
      const encoder = new TextEncoder()
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(events[0] + '\n\n'))
          init?.signal?.addEventListener('abort', () => controller.error(init.signal!.reason), { once: true })
        },
      }), { headers })
    }
    return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }], usage }),
      { headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetch)
  useConfigStore().addModel({ name: '离线创建响应', baseUrl: endpoint, apiKey: '', modelName: 'synthetic-create',
    maxTokens: 4096, temperature: 0, topP: 1, contextWindow: 32000 })
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/', component: { template: '<p>书架入口</p>' } },
    { path: '/create', component: CreateView },
    { path: '/generate/:novelId', component: CreateFlowView },
    { path: '/write/:novelId/:chapterId', component: WriteView },
  ] })
  await router.push('/create')
  wrapper = mount(defineComponent({ template: '<router-view />' }), { attachTo: document.body, global: {
    plugins: [pinia, router], stubs: { Teleport: true, InspirationChat: true },
  } })
  await flushPromises()
  await wrapper.get('input[name="creation-setup-method"][value="blank"]').setValue()
  await click('准备空白作品 →')
  await wrapper.get('input[aria-label="新作品名称"]').setValue('合成AI创建·旧码头')
  await click('保存输入并创建，进入作品契约')
  await vi.waitFor(() => expect(wrapper!.find('.story-contract').exists()).toBe(true), { timeout: 10000 })
  const novels = useNovelStore()
  const workspace = useReconstructionWorkspaceStore()
  const novelId = String(router.currentRoute.value.params.novelId)
  await wrapper.get('[aria-label="编辑类型与读者"]').trigger('click')
  await wrapper.get('textarea[aria-label="作品类型"]').setValue('悬疑')
  await wrapper.get('[aria-label="编辑主线冲突"]').trigger('click')
  await wrapper.get('textarea[aria-label="主线冲突"]').setValue('黎安追查码头失踪木箱的来源。')
  await wrapper.get('[aria-label="编辑结局方向"]').trigger('click')
  await wrapper.get('textarea[aria-label="结局方向"]').setValue(endings[1])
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
  expect(fetch).not.toHaveBeenCalled()
  await click('生成故事骨架候选')
  await vi.waitFor(() => expect(workspace.getCreationDraft(novelId)?.skeletons).toHaveLength(3), { timeout: 10000 })
  expect(requests).toHaveLength(1)
  const generated = await readStoryAggregate(novelId)
  const attempt = generated.workspace.creationDraft!.skeletonAttempts![0]
  expect(attempt).toMatchObject({ status: 'completed', finishReason: 'stop', output: outputs[0] })
  expect(attempt.candidateIds).toHaveLength(3)
  expect(generated.novel!.outline).toBe('')
  expect(generated.workspace.creationDraft!.approval.skeleton).not.toBe('approved')
  const candidates = generated.workspace.creationDraft!.skeletons
  const cardTitles = wrapper.findAll('.cards .c-title').map(card => card.text())
  await wrapper.findAll('.cards .c-actions .pri')[1].trigger('click')
  await click('确认此方案为正式方向')
  expect(wrapper.findAll('.cards .c-title').map(card => card.text())).toEqual(cardTitles)
  expect(wrapper.get('.cards .card.confirmed .seal').text()).toBe('乙')
  expect(wrapper.get('.cards .card.confirmed .c-title').text()).toBe(cardTitles[1])
  const persisted = (await readStoryAggregate(novelId)).workspace.creationDraft!
  expect(persisted.skeletons.map(item => item.id)).toEqual(candidates.map(item => item.id))
  expect(persisted.selectedSkeletonId).toBe(candidates[1].id)
  const [first, second] = persisted.skeletons
  await wrapper.get('[aria-label="整列选用：收据追查"]').trigger('click')
  await vi.waitFor(() => expect(wrapper!.get('[aria-label="结局方向 · 双册对照"]').attributes('disabled')).toBeUndefined())
  await wrapper.get('[aria-label="结局方向 · 双册对照"]').trigger('click')
  await click('组合为新的可编辑候选')
  await vi.waitFor(() => expect(workspace.getCreationDraft(novelId)?.skeletons).toHaveLength(4), { timeout: 10000 })
  await wrapper.get('.skeleton-edit textarea[aria-label="方案名称"]').setValue('作者混合·共同核对')
  await click('保存作者版本')
  await click('确认此方案为正式方向')
  expect(wrapper.get('.seg button[aria-pressed="true"]').text()).toBe('方案对照')
  expect(wrapper.get('.cards .card.confirmed').text()).toContain('作者混合·共同核对')
  expect(wrapper.get('.cards .card.confirmed').text()).toContain('✓ 正式方向')
  expect(wrapper.get('.cards .card.confirmed').text()).not.toContain('方案台编辑中')
  expect(wrapper.get('.skeleton-picker .footer .zhu').text()).toBe('按已确认方向生成大纲')
  expect(wrapper.find('.outline-wait').exists()).toBe(false)
  await click('方案台')
  expect(wrapper.get('.skeleton-picker .footer .zhu').text()).toBe('按已确认方向生成大纲')
  await click('返回对照')
  await wrapper.get('button[aria-label="整列选用：双册对照"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('.desk h2').text()).toContain('双册对照')
  expect(wrapper.get('.skeleton-picker .footer .zhu').text()).toBe('确认此方案为正式方向')
  await wrapper.get('[aria-label="结局方向 · 收据追查"]').trigger('click')
  expect(wrapper.get('.skeleton-picker .footer .zhu').attributes('disabled')).toBeDefined()
  await wrapper.get('.index .is-confirmed').trigger('click')
  await flushPromises()
  expect(wrapper.get('.skeleton-picker .footer .zhu').text()).toBe('按已确认方向生成大纲')
  const confirmed = await readStoryAggregate(novelId)
  const direction = confirmed.workspace.creationDraft!
  const mixed = direction.skeletons.find(row => row.id === direction.selectedSkeletonId)!
  expect(mixed).toMatchObject({ title: '作者混合·共同核对', premise: first.premise, ending: second.ending, approval: 'approved' })
  const mixedRevision = direction.skeletonHistory!.find(row => row.kind === 'mixed')!
  expect(mixedRevision.sources.find(row => row.field === 'ending')?.revisionId).toBe(second.revisionId)
  expect(mixedRevision.sources.filter(row => row.field === 'beat')).toHaveLength(first.beats.length)
  expect(mixedRevision.sources.filter(row => row.field !== 'ending').every(row => row.revisionId === first.revisionId)).toBe(true)
  expect(confirmed.novel!.outline).toBe('')
  expect(requests).toHaveLength(1)
  await click('按已确认方向生成大纲')
  // 首段内容到达前：方案对照区中央弹出等待提示，顶部不再有单独的停止栏。
  await vi.waitFor(() => expect(wrapper!.find('.outline-wait').exists()).toBe(true))
  expect(wrapper.get('.outline-wait').text()).toContain('正在生成大纲')
  expect(wrapper.get('.outline-wait button').text()).toBe('停止生成')
  expect(wrapper.findAll('button').some(item => item.text().includes('停止生成并保留输出'))).toBe(false)
  releaseOutline()
  await vi.waitFor(() => expect(wrapper!.get('.output-content').text()).toContain('黎安发现码头'))
  expect(wrapper.find('.outline-wait').exists()).toBe(false)
  expect(wrapper.findAll('button').some(item => item.text() === '停止生成并保留输出')).toBe(true)
  expect(workspace.getCreationDraft(novelId)?.outlineCandidate).toBeUndefined()
  await click('停止生成并保留输出')
  await vi.waitFor(() => expect(wrapper!.get('.skeleton-picker .footer .zhu').attributes('disabled')).toBeUndefined())
  expect(workspace.getCreationDraft(novelId)?.outlineCandidate).toBeUndefined()
  expect((await readStoryAggregate(novelId)).workspace.creationDraft?.editorDrafts)
    .toEqual(expect.arrayContaining([expect.objectContaining({ surface: 'outline', outlineText: outline.slice(0, Math.floor(outline.length / 2)) })]))
  await click('按已确认方向生成大纲')
  await vi.waitFor(() => expect(workspace.getCreationDraft(novelId)?.outlineCandidate?.complete).toBe(true), { timeout: 10000 })
  expect(wrapper.find('.outline-wait').exists()).toBe(false)
  expect(requests).toHaveLength(3)
  const outlinePrompt = requests[2].messages.map(row => row.content).join('\n')
  expect(outlinePrompt).toContain(mixed.title)
  expect(outlinePrompt).toContain(second.ending)
  expect(outlinePrompt).not.toContain(first.ending)
  expect((await readStoryAggregate(novelId)).novel!.outline).toBe('')
  await click('返回重选方向')
  expect(wrapper.get('.skeleton-picker .footer .zhu').text()).toBe('检查大纲候选')
  await click('检查大纲候选')
  await click('确认并规划分卷')
  await vi.waitFor(() => expect(wrapper!.find('.creation-planning').exists()).toBe(true), { timeout: 10000 })
  expect(novels.getNovel(novelId)?.outline).toBe(outline)
  expect(novels.getNovel(novelId)?.volumes).toHaveLength(1)
  expect(novels.getNovel(novelId)?.chapters).toHaveLength(0)
  expect(requests).toHaveLength(3)
  await click('AI 重新规划全部')
  await vi.waitFor(() => expect(requests).toHaveLength(4), { timeout: 10000 })
  await vi.waitFor(() => expect(novels.getNovel(novelId)?.volumes[0].theme).toBe('共同核对证据'), { timeout: 10000 })
  await click('AI 生成本卷章纲')
  await vi.waitFor(() => expect(wrapper!.find('[aria-label="待确认章节计划建议"]').exists()).toBe(true), { timeout: 10000 })
  expect(novels.getNovel(novelId)?.chapterPlans).toHaveLength(0)
  expect(novels.getNovel(novelId)?.chapterPlanConfirmed).toBeFalsy()
  await click('确认选中的 1 条')
  await vi.waitFor(() => expect(novels.getNovel(novelId)?.chapterPlans).toHaveLength(1), { timeout: 10000 })
  expect(novels.getNovel(novelId)?.chapters).toHaveLength(0)
  await click('确认分卷与章纲')
  await vi.waitFor(() => expect(wrapper!.find('.ready-card').exists()).toBe(true), { timeout: 10000 })
  await click('开始写第一章')
  await vi.waitFor(() => expect(wrapper!.find('.pte-doc[aria-label="正文"]').exists()).toBe(true), { timeout: 10000 })
  expect((wrapper.get('input[aria-label="章节标题"]').element as HTMLInputElement).value).toBe('清点木箱')
  expect(wrapper.get('.pte-doc').text()).toBe('')
  const chapterId = String(router.currentRoute.value.params.chapterId)
  const stored = await readStoryAggregate(novelId)
  expect(stored.novel!.chapters).toHaveLength(1)
  expect(stored.novel!.chapters[0]).toMatchObject({ id: chapterId, title: '清点木箱', content: '' })
  expect(stored.novel!.chapterPlans?.[0]).toMatchObject({ title: '清点木箱', source: 'ai' })
  expect(stored.novel!.chapterPlanConfirmed).toBe(true)
  expect(stored.workspace.creationDraft?.approval).toMatchObject({ contract: 'approved', skeleton: 'approved', 'chapter-outline': 'approved' })
  expect(stored.workspace.canonMutations).toHaveLength(0)
  await wrapper.get('input[aria-label="章节标题"]').setValue('清点木箱·作者核对')
  await wrapper.get('input[aria-label="章节标题"]').trigger('blur')
  await vi.waitFor(async () => expect((await readStoryAggregate(novelId)).novel!.chapters[0])
    .toMatchObject({ id: chapterId, title: '清点木箱·作者核对', content: '' }), { timeout: 10000 })
  await router.push('/')
  await flushPromises()
  workspace.clearNovel(novelId)
  await novels.initStore()
  await router.push('/generate/' + novelId)
  await vi.waitFor(() => expect(wrapper!.find('.ready-card').exists()).toBe(true), { timeout: 10000 })
  await click('打开写作台')
  await vi.waitFor(() => expect(router.currentRoute.value.params.chapterId).toBe(chapterId))
  await vi.waitFor(() => expect(wrapper!.find('.pte-doc').exists()).toBe(true), { timeout: 10000 })
  expect((wrapper.get('input[aria-label="章节标题"]').element as HTMLInputElement).value).toBe('清点木箱·作者核对')
  expect(wrapper.get('.pte-doc').text()).toBe('')
  expect(novels.getNovel(novelId)?.chapters).toHaveLength(1)
  expect(fetch).toHaveBeenCalledTimes(5)
  expect(requests.map(row => Boolean(row.stream))).toEqual([true, true, true, true, false])
  expect(messages.error).not.toHaveBeenCalled()
}, 60_000) // 完整走一遍创建流程（真实存储），单独运行约 5 秒，并行时需要更多时间
